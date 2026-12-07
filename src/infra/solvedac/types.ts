// solved.ac API v4 응답 형식 (https://backstage.solved.ac/api/v4/openapi 기준, 2026-12-03 확인)
// 봇이 쓰는 필드만 검증하고 나머지는 통과시킨다. 형식이 바뀌면 ContractError로 관리자에게 알린다.

import { z } from 'zod';

export const UserSchema = z.looseObject({
  id: z.number(),
  handle: z.string(),
  tier: z.number().int().nullable(),
  rating: z.number().int(),
  solvedCount: z.number().int(),
  bio: z.string().nullable().optional(),
  profileImageUrl: z.string().nullable().optional(),
  /** 연동된 저지 계정 (백준 핸들은 ojId 'boj') */
  ojAccounts: z.array(z.looseObject({ ojId: z.string(), handle: z.string() })).optional(),
});
export type SolvedUser = z.infer<typeof UserSchema>;

export const JudgeIdSchema = z.looseObject({
  ojId: z.string(),
  problemId: z.string(),
  subId: z.string().optional(),
});

export const FeedProblemSchema = z.looseObject({
  problemId: z.number().int(),
  subId: z.string(),
  judgeIds: z.array(JudgeIdSchema),
  level: z.number().int().min(0).max(30),
  givesNoRating: z.boolean(),
  titles: z.array(
    z.looseObject({
      language: z.string(),
      title: z.string(),
      isOriginal: z.boolean(),
    }),
  ),
});
export type FeedProblem = z.infer<typeof FeedProblemSchema>;

export const FeedEventSchema = z.looseObject({
  id: z.number().int(),
  /** solved | unsolved | vote | rating | tier | solvedMilestone | voteMilestone (새 종류도 허용) */
  type: z.string(),
  occurredAt: z.string(),
  problem: FeedProblemSchema.nullable(),
  payload: z.unknown().optional(),
});
export type FeedEvent = z.infer<typeof FeedEventSchema>;

export const FeedPageSchema = z.looseObject({
  events: z.array(FeedEventSchema),
  nextCursor: z.string().nullable(),
});
export type FeedPage = z.infer<typeof FeedPageSchema>;

export const ErrorBodySchema = z.looseObject({
  error: z.looseObject({ code: z.string(), message: z.string() }),
});

export interface FeedQuery {
  /** YYYY-MM-DD */
  from?: string;
  to?: string;
  before?: string;
  /** 1 ~ 500 */
  limit?: number;
}

/** 봇이 쓰는 solved.ac 기능. 테스트에서는 가짜 구현으로 바꾼다 */
export interface SolvedAcApi {
  getUser(handle: string): Promise<SolvedUser>;
  getFeed(handle: string, query: FeedQuery): Promise<FeedPage>;
}

export class SolvedAcError extends Error {
  constructor(
    message: string,
    readonly kind: 'NOT_FOUND' | 'RATE_LIMITED' | 'AUTH' | 'CONTRACT' | 'HTTP' | 'NETWORK',
    readonly status: number | null = null,
  ) {
    super(message);
    this.name = 'SolvedAcError';
  }
}

/** 연동된 백준 계정 핸들 (없으면 null) */
export function bojHandleOf(user: SolvedUser): string | null {
  return user.ojAccounts?.find((a) => a.ojId === 'boj')?.handle ?? null;
}

/** 문제 제목: 한국어 → 원문 → 첫 번째 */
export function pickTitle(p: FeedProblem): string {
  return (
    p.titles.find((t) => t.language === 'ko')?.title ??
    p.titles.find((t) => t.isOriginal)?.title ??
    p.titles[0]?.title ??
    `#${p.problemId}${p.subId}`
  );
}

/**
 * 'tier' 이벤트의 새 티어. payload 형식이 명세에 없어서(any) 흔한 키를 차례로 본다.
 * 해석할 수 없으면 null (프로필 조회로 얻은 티어만 쓴다).
 */
export function tierFromPayload(payload: unknown): number | null {
  if (!payload || typeof payload !== 'object') return null;
  const p = payload as Record<string, unknown>;
  for (const key of ['tier', 'to', 'newTier', 'after', 'current']) {
    const v = p[key];
    if (typeof v === 'number' && Number.isInteger(v) && v >= 0 && v <= 31) return v;
  }
  return null;
}
