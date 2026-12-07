// 테스트 도구: 가짜 시계, 가짜 solved.ac, 가짜 디스코드, 메모리 DB
// 외부 실호출 없이 하루·한 주 흐름을 시뮬레이션한다 (기획서 7.4절).

import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parseConfig, type Config } from '../src/config/env.js';
import type { AppContext } from '../src/app/context.js';
import { registerMember } from '../src/app/members.js';
import type { MessagePayload } from '../src/domain/chunker.js';
import { parseIsoInstant, studyDayOf, toIso, type Day, type Instant } from '../src/domain/time.js';
import { openDatabase } from '../src/infra/db/client.js';
import type { Member, Season } from '../src/infra/db/schema.js';
import { outbox, seasons } from '../src/infra/db/schema.js';
import { DiscordSendError, type DiscordGateway } from '../src/infra/discord/gateway.js';
import { silentLogger } from '../src/infra/logger.js';
import {
  SolvedAcError,
  type FeedEvent,
  type FeedPage,
  type FeedQuery,
  type SolvedAcApi,
  type SolvedUser,
} from '../src/infra/solvedac/types.js';

/** 한국 시간 벽시계 → 시각 */
export function kst(y: number, m: number, d: number, hh = 0, mm = 0, ss = 0, ms = 0): Instant {
  return Date.UTC(y, m - 1, d, hh - 9, mm, ss, ms);
}

export const ADMIN_CHANNEL = '900000000000000002';
export const NOTICE_CHANNEL = '900000000000000001';

export function testConfig(overrides: Record<string, string> = {}): Config {
  return parseConfig({
    DISCORD_TOKEN: 'test-token',
    DISCORD_APP_ID: '100000000000000001',
    GUILD_ID: '100000000000000002',
    NOTICE_CHANNEL_ID: NOTICE_CHANNEL,
    ADMIN_CHANNEL_ID: ADMIN_CHANNEL,
    ADMIN_ROLE_ID: '100000000000000003',
    TIER_ROLE_IDS:
      '200000000000000001,200000000000000002,200000000000000003,200000000000000004,200000000000000005,200000000000000006,200000000000000007',
    SOLVEDAC_CLIENT_ID: 'id',
    SOLVEDAC_CLIENT_SECRET: 'secret',
    ...overrides,
  });
}

export class FakeClock {
  constructor(public t: Instant) {}
  now(): Instant {
    return this.t;
  }
  set(t: Instant): void {
    this.t = t;
  }
  advance(ms: number): void {
    this.t += ms;
  }
}

export function makeCtx(
  start: Instant,
  configOverrides: Record<string, string> = {},
): { ctx: AppContext; clock: FakeClock } {
  const clock = new FakeClock(start);
  const ctx: AppContext = {
    db: openDatabase(':memory:'),
    config: testConfig({
      BACKUP_DIR: join(tmpdir(), `baekjo-test-${process.pid}-${Math.random().toString(36).slice(2)}`),
      ...configOverrides,
    }),
    log: silentLogger(),
    clock,
  };
  return { ctx, clock };
}

/** 테스트용 시즌 (지난 날짜 검사를 건너뛰고 바로 넣는다. 검사 자체는 test/scenarios/admin.test.ts) */
export function makeSeason(
  ctx: AppContext,
  startDay: Day,
  endDay: Day,
  graceEndDay: Day | null = null,
): Season {
  return ctx.db
    .insert(seasons)
    .values({ name: '테스트 시즌', startDay, endDay, graceEndDay, createdAt: ctx.clock.now() })
    .returning()
    .get();
}

// ---------------------------------------------------------------------------
// 가짜 solved.ac

interface FakeUser {
  user: SolvedUser;
  events: FeedEvent[];
  /** 이벤트 id → solved.ac에 보이기 시작하는 시각 (반영 지연 흉내) */
  visibleAt: Map<number, Instant>;
  /** 티어 변경 기록 (그 시각부터 프로필에 반영) */
  tierHistory: Array<{ at: Instant; tier: number }>;
}

export interface ProblemSpec {
  id: number;
  level: number;
  oj?: string;
  subId?: string;
  title?: string;
}

export class FakeSolvedAc implements SolvedAcApi {
  readonly users = new Map<string, FakeUser>();
  private nextEventId = 1;
  private nextUserId = 1000;
  calls = 0;
  /** 0 ~ 1: 호출 실패 확률 */
  errorRate = 0;
  private seed = 12345;
  /** true면 모든 호출 실패 (장애 상황) */
  down = false;
  /** 호출마다 가짜 시계를 이만큼 진행 (호출 한도·지연 흉내) */
  latencyMs = 0;

  constructor(private readonly clock: FakeClock) {}

  private random(): number {
    this.seed = (this.seed * 1103515245 + 12345) % 2147483648;
    return this.seed / 2147483648;
  }

  addUser(handle: string, tier: number): SolvedUser {
    const user: SolvedUser = { id: this.nextUserId++, handle, tier, rating: 0, solvedCount: 0, bio: null };
    this.users.set(handle.toLowerCase(), { user, events: [], visibleAt: new Map(), tierHistory: [] });
    return user;
  }

  private get(handle: string): FakeUser {
    const u = this.users.get(handle.toLowerCase());
    if (!u) throw new SolvedAcError('not found', 'NOT_FOUND', 404);
    return u;
  }

  /** at 시각에 문제를 푼 것으로 기록. visibleAt을 주면 그때부터 피드에 보인다 */
  solve(handle: string, at: Instant, p: ProblemSpec, visibleAt?: Instant): FeedEvent {
    const u = this.get(handle);
    const ev: FeedEvent = {
      id: this.nextEventId++,
      type: 'solved',
      occurredAt: toIso(at),
      problem: {
        problemId: p.id,
        subId: p.subId ?? '',
        judgeIds: [{ ojId: p.oj ?? 'boj', problemId: String(p.id), subId: p.subId ?? '' }],
        level: p.level,
        givesNoRating: false,
        titles: [{ language: 'ko', title: p.title ?? `문제 ${p.id}`, isOriginal: true }],
      },
    };
    u.events.push(ev);
    if (visibleAt !== undefined) u.visibleAt.set(ev.id, visibleAt);
    u.user.solvedCount++;
    return ev;
  }

  unsolve(handle: string, at: Instant, p: ProblemSpec): void {
    const u = this.get(handle);
    const solved = u.events.find((e) => e.type === 'solved' && e.problem?.problemId === p.id);
    u.events.push({
      id: this.nextEventId++,
      type: 'unsolved',
      occurredAt: toIso(at),
      problem: solved?.problem ?? null,
    });
    u.user.solvedCount--;
  }

  /** 티어 변경 (피드 이벤트도 남김) */
  setTier(handle: string, at: Instant, tier: number, withFeedEvent = true): void {
    const u = this.get(handle);
    u.tierHistory.push({ at, tier });
    if (withFeedEvent)
      u.events.push({
        id: this.nextEventId++,
        type: 'tier',
        occurredAt: toIso(at),
        problem: null,
        payload: { tier },
      });
  }

  private maybeFail(): void {
    this.calls++;
    if (this.latencyMs > 0) this.clock.advance(this.latencyMs);
    if (this.down || (this.errorRate > 0 && this.random() < this.errorRate)) {
      throw new SolvedAcError('injected failure', 'HTTP', 503);
    }
  }

  async getUser(handle: string): Promise<SolvedUser> {
    this.maybeFail();
    const u = this.get(handle);
    const now = this.clock.now();
    const change = u.tierHistory
      .filter((h) => h.at <= now)
      .sort((a, b) => a.at - b.at)
      .pop();
    return { ...u.user, tier: change ? change.tier : u.user.tier };
  }

  async getFeed(handle: string, q: FeedQuery): Promise<FeedPage> {
    this.maybeFail();
    const u = this.get(handle);
    const now = this.clock.now();
    // 아직 일어나지 않은 이벤트는 보이지 않는다. 날짜 필터는 스터디 날짜 기준으로 흉내 낸다.
    const visible = u.events
      .filter((e) => (u.visibleAt.get(e.id) ?? parseIsoInstant(e.occurredAt) ?? 0) <= now)
      .filter((e) => !q.from || studyDayOf(parseIsoInstant(e.occurredAt) ?? 0) >= q.from)
      .sort((a, b) => b.id - a.id);
    const start = q.before ? Number(q.before) : 0;
    const limit = q.limit ?? 100;
    const page = visible.slice(start, start + limit);
    const next = start + limit < visible.length ? String(start + limit) : null;
    return { events: page, nextCursor: next };
  }
}

// ---------------------------------------------------------------------------
// 가짜 디스코드

export class FakeGateway implements DiscordGateway {
  /** 보낸 메시지 (보낸 순서). payload는 수정되면 바뀐다 */
  readonly sent: Array<{ id: string; target: string; payload: MessagePayload }> = [];
  readonly edits: Array<{ id: string; target: string; payload: MessagePayload }> = [];
  readonly roles = new Map<string, number | null>();
  /** 지워진 메시지 (수정하면 Unknown Message) */
  readonly deleted = new Set<string>();
  failNext = 0;
  blockedDm = new Set<string>();
  private nextId = 1;

  async send(target: string, payload: MessagePayload): Promise<string> {
    if (this.failNext > 0) {
      this.failNext--;
      throw new DiscordSendError('temporary', false, null);
    }
    if (target.startsWith('dm:') && this.blockedDm.has(target.slice(3))) {
      throw new DiscordSendError('DM blocked', true, 50007, true);
    }
    const id = `m${this.nextId++}`;
    this.sent.push({ id, target, payload });
    return id;
  }

  async edit(channelId: string, messageId: string, payload: MessagePayload): Promise<void> {
    const m = this.sent.find((x) => x.id === messageId && x.target === channelId);
    if (!m || this.deleted.has(messageId)) throw new DiscordSendError('Unknown Message', true, 10008);
    m.payload = payload;
    this.edits.push({ id: messageId, target: channelId, payload });
  }

  async setTierRole(discordId: string, group: number | null): Promise<void> {
    this.roles.set(discordId, group);
  }

  /** 지금 채널에 보이는 메시지들 (수정 반영) */
  to(target: string): MessagePayload[] {
    return this.sent.filter((s) => s.target === target).map((s) => s.payload);
  }

  titles(target: string): string[] {
    return this.to(target).flatMap((p) => (p.embeds ?? []).map((e) => e.title ?? ''));
  }
}

export async function register(
  ctx: AppContext,
  solved: FakeSolvedAc,
  discordId: string,
  handle: string,
  tier: number,
): Promise<Member> {
  if (!solved.users.has(handle.toLowerCase())) solved.addUser(handle, tier);
  const r = await registerMember(ctx, solved, discordId, handle);
  if (!r.ok) throw new Error(r.error);
  return r.member;
}

export function outboxKeys(ctx: AppContext): string[] {
  return ctx.db
    .select({ k: outbox.dedupeKey })
    .from(outbox)
    .all()
    .map((r) => r.k);
}
