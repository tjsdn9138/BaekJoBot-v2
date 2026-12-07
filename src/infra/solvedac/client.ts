// solved.ac API v4 HTTP 클라이언트. 모든 요청에 앱 자격 증명(x-client-id, x-client-secret)이 필요하다.

import { z } from 'zod';
import type { Config } from '../../config/env.js';
import type { Logger } from '../logger.js';
import type { RateLimiter } from './rate-limiter.js';
import {
  ErrorBodySchema,
  FeedPageSchema,
  SolvedAcError,
  UserSchema,
  type FeedPage,
  type FeedQuery,
  type SolvedAcApi,
  type SolvedUser,
} from './types.js';

export type RequestOutcome = 'ok' | 'error' | 'rate_limited';

export interface ClientHooks {
  onRequest?(outcome: RequestOutcome): void;
  onRateLimited?(retryAfterMs: number): void;
  onAuthError?(message: string): void;
  onContractError?(path: string, message: string): void;
}

const TIMEOUT_MS = 10_000;

export class SolvedAcClient implements SolvedAcApi {
  constructor(
    private readonly cfg: Config['solvedac'],
    private readonly limiter: RateLimiter,
    private readonly log: Logger,
    private readonly hooks: ClientHooks = {},
  ) {}

  getUser(handle: string): Promise<SolvedUser> {
    return this.request(`/api/v4/users/${encodeURIComponent(handle)}`, UserSchema);
  }

  getFeed(handle: string, q: FeedQuery): Promise<FeedPage> {
    const params = new URLSearchParams();
    if (q.from) params.set('from', q.from);
    if (q.to) params.set('to', q.to);
    if (q.before) params.set('before', q.before);
    if (q.limit) params.set('limit', String(q.limit));
    const qs = params.toString();
    return this.request(
      `/api/v4/users/${encodeURIComponent(handle)}/activity/feed${qs ? `?${qs}` : ''}`,
      FeedPageSchema,
    );
  }

  private async request<T>(path: string, schema: z.ZodType<T>): Promise<T> {
    await this.limiter.take(1);
    let res: Response;
    try {
      res = await fetch(this.cfg.baseUrl + path, {
        headers: {
          accept: 'application/json',
          'x-client-id': this.cfg.clientId,
          'x-client-secret': this.cfg.clientSecret,
          'user-agent': 'baekjo-bot/2.0',
        },
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
    } catch (e) {
      this.hooks.onRequest?.('error');
      throw new SolvedAcError(`solved.ac 연결 실패: ${(e as Error).message}`, 'NETWORK');
    }

    if (res.status === 429) {
      const retryAfterSec = Number(res.headers.get('retry-after'));
      const ms = (Number.isFinite(retryAfterSec) && retryAfterSec > 0 ? retryAfterSec : 60) * 1000;
      this.limiter.pause(ms);
      this.hooks.onRequest?.('rate_limited');
      this.hooks.onRateLimited?.(ms);
      throw new SolvedAcError('solved.ac 호출 제한(429)', 'RATE_LIMITED', 429);
    }
    if (res.status === 404) {
      this.hooks.onRequest?.('ok');
      throw new SolvedAcError('solved.ac에서 찾을 수 없음', 'NOT_FOUND', 404);
    }

    const body: unknown = await res.json().catch(() => null);

    if (res.status === 401 || res.status === 403) {
      const err = ErrorBodySchema.safeParse(body);
      const msg = err.success ? `${err.data.error.code}: ${err.data.error.message}` : `HTTP ${res.status}`;
      this.hooks.onRequest?.('error');
      this.hooks.onAuthError?.(msg);
      throw new SolvedAcError(`solved.ac 인증 오류 (${msg})`, 'AUTH', res.status);
    }
    if (!res.ok) {
      this.hooks.onRequest?.('error');
      throw new SolvedAcError(`solved.ac 오류 HTTP ${res.status}`, 'HTTP', res.status);
    }

    const parsed = schema.safeParse(body);
    if (!parsed.success) {
      const msg = z.prettifyError(parsed.error);
      this.log.error({ path, msg }, 'solved.ac 응답 형식이 예상과 다름');
      this.hooks.onRequest?.('error');
      this.hooks.onContractError?.(path, msg);
      throw new SolvedAcError('solved.ac 응답 형식이 예상과 달라요', 'CONTRACT', res.status);
    }
    this.hooks.onRequest?.('ok');
    return parsed.data;
  }
}
