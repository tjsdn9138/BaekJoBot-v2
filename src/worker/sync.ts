// 풀이 동기화 (기획서 A-01, 4.3절을 v4 활동 피드 방식으로 조정)
// 1) 프로필 조회: 티어·핸들 확인  2) 활동 피드 조회: 풀이 시각으로 날짜를 정해 기록
// 회원 한 명의 실패는 그 회원만 재시도 간격을 늘리고 다른 회원 처리는 계속한다.

import { and, eq, gte, isNotNull, lte, or } from 'drizzle-orm';
import {
  attributeDay,
  isCountedProblem,
  judgeNumber,
  tierAt,
  type TierObservation,
} from '../domain/attribution.js';
import {
  addDays,
  dayEnd,
  formatDay,
  kstMinuteOfDay,
  MINUTE_MS,
  parseIsoInstant,
  studyDayOf,
  type Day,
  type Instant,
} from '../domain/time.js';
import {
  members,
  problems,
  profiles,
  solves,
  syncStates,
  tierObservations,
  type Member,
  type SyncState,
} from '../infra/db/schema.js';
import {
  bojHandleOf,
  pickTitle,
  SolvedAcError,
  tierFromPayload,
  type FeedEvent,
  type SolvedAcApi,
  type SolvedUser,
} from '../infra/solvedac/types.js';
import type { AppContext } from '../app/context.js';
import { handleMissingDm } from '../domain/format.js';
import { UNRATED_MIN_LEVEL } from '../config/study-rules.js';
import { hasOpenOrRecentDuty, periodsByMember, periodsOf } from '../app/members.js';
import { alertAdmins, sendDm } from '../app/outbox.js';
import { computeDayView, getRow, loadDayEnv, loadTierObs, memberDayView } from '../app/results.js';

const FEED_PAGE_LIMIT = 100;
const FEED_MAX_PAGES = 20;
const FAIL_ALERT_THRESHOLD = 5;
/** 한 번의 확인에서 이보다 많은 풀이가 같은 시각에 발견되면 관리자에게 알린다 (저지 계정 연동 등) */
const BULK_SOLVE_THRESHOLD = 20;

export interface SyncDeps {
  ctx: AppContext;
  solved: SolvedAcApi;
}

export type SyncResult = 'ok' | 'missing' | 'error';

// ---------------------------------------------------------------------------
// 다음 확인 대상 고르기: 요청(/스트릭, 관리자) 먼저, 그다음 확인 시각이 된 회원

type Candidate = { member: Member; state: SyncState };

function loadCandidates(ctx: AppContext, now: Instant, requestedOnly: boolean): Candidate[] {
  const rows = ctx.db
    .select({ member: members, state: syncStates })
    .from(syncStates)
    .innerJoin(members, eq(members.id, syncStates.memberId))
    .where(
      requestedOnly
        ? isNotNull(syncStates.requestedAt)
        : or(isNotNull(syncStates.requestedAt), lte(syncStates.nextCheckAt, now)),
    )
    .all();
  if (rows.length === 0) return [];
  const today = studyDayOf(now);
  const periods = periodsByMember(ctx.db);
  return rows
    .filter((r) => r.member.status === 'ACTIVE' || hasOpenOrRecentDuty(periods.get(r.member.id) ?? [], today))
    .sort((a, b) => {
      const ar = a.state.requestedAt !== null ? 0 : 1;
      const br = b.state.requestedAt !== null ? 0 : 1;
      return (
        ar - br ||
        (a.state.requestedAt ?? 0) - (b.state.requestedAt ?? 0) ||
        a.state.nextCheckAt - b.state.nextCheckAt
      );
    });
}

// ---------------------------------------------------------------------------
// 확인 간격 (4.3절 기본값)

export function nextCheckAt(ctx: AppContext, member: Member, now: Instant): Instant {
  const cfg = ctx.config.sync;
  const today = studyDayOf(now);
  const view = memberDayView(ctx, member, today);
  if (!view || view.outcome === 'SUCCESS' || view.outcome === 'EXEMPT') return now + cfg.doneIntervalMs;
  const minute = kstMinuteOfDay(now);
  const interval = minute >= 5 * 60 && minute < 6 * 60 ? cfg.deadlineIntervalMs : cfg.pendingIntervalMs;
  // 아직 미인정이면 마감(06:00) + 유예 직후에 반드시 한 번 확인해 전날을 확정할 수 있게 한다
  const cutoff = dayEnd(today) + ctx.config.rules.finalizeGraceMs;
  return Math.min(now + interval, cutoff);
}

// ---------------------------------------------------------------------------
// 한 회원 동기화

function recordFailure(
  ctx: AppContext,
  member: Member,
  state: SyncState,
  err: unknown,
  startedAt: Instant,
): void {
  const failCount = state.failCount + 1;
  const backoff = Math.min(30 * MINUTE_MS, MINUTE_MS * 2 ** Math.min(failCount - 1, 5));
  const message = err instanceof Error ? err.message : String(err);
  ctx.db
    .update(syncStates)
    .set({
      failCount,
      lastError: message.slice(0, 500),
      lastErrorAt: startedAt,
      nextCheckAt: startedAt + backoff,
      requestedAt: null,
    })
    .where(eq(syncStates.memberId, member.id))
    .run();
  ctx.log.warn({ memberId: member.id, handle: member.handle, failCount, err: message }, '동기화 실패');
  if (failCount !== FAIL_ALERT_THRESHOLD) return;
  const day = studyDayOf(startedAt);
  const kind = err instanceof SolvedAcError ? err.kind : null;
  const status = err instanceof SolvedAcError ? err.status : null;
  if (kind === 'AUTH' || kind === 'RATE_LIMITED' || kind === 'CONTRACT') {
    // 인증 오류·호출 제한·응답 형식 오류는 solved.ac 클라이언트가 이미 한 번 알렸다
    return;
  }
  if (kind === 'NETWORK' || (kind === 'HTTP' && (status ?? 0) >= 500)) {
    // solved.ac 쪽 장애는 모든 회원에게 공통이므로 하루 한 번만 알린다
    alertAdmins(
      ctx,
      `sync-global:${day}`,
      `solved.ac에 연결하지 못해 확인이 계속 실패하고 있어요 (${message}). solved.ac 상태를 확인해 주세요. 06:00 전후라면 일부 회원이 보류될 수 있어요.`,
    );
    return;
  }
  // 그 회원에게만 생긴 문제
  alertAdmins(
    ctx,
    `sync-fail:${member.id}:${day}`,
    `동기화 ${failCount}회 연속 실패: ${member.handle} (${message})`,
  );
}

function markHandleMissing(ctx: AppContext, member: Member, startedAt: Instant, why: string): void {
  ctx.db.update(members).set({ handleOk: false }).where(eq(members.id, member.id)).run();
  ctx.db
    .update(syncStates)
    .set({
      lastError: why,
      lastErrorAt: startedAt,
      nextCheckAt: startedAt + ctx.config.sync.missingIntervalMs,
      requestedAt: null,
    })
    .where(eq(syncStates.memberId, member.id))
    .run();
  if (member.handleOk) {
    alertAdmins(
      ctx,
      `handle-missing:${member.id}:${member.handle}`,
      `핸들 확인 필요: ${member.handle} (${why}) → /관리 회원 핸들변경`,
    );
    sendDm(
      ctx,
      `handle-missing-dm:${member.id}:${member.handle}`,
      member.discordId,
      handleMissingDm(member.handle, startedAt),
    );
  }
}

function upsertProblem(ctx: AppContext, ev: FeedEvent, now: Instant): { key: string; level: number } | null {
  const p = ev.problem;
  if (!p) return null;
  const key = `${p.problemId}${p.subId}`;
  const values = {
    problemId: p.problemId,
    subId: p.subId,
    bojId: judgeNumber(p.judgeIds, 'boj'),
    title: pickTitle(p),
    level: p.level,
    givesNoRating: p.givesNoRating,
    updatedAt: now,
  };
  ctx.db
    .insert(problems)
    .values({ key, ...values })
    .onConflictDoUpdate({ target: problems.key, set: values })
    .run();
  return { key, level: p.level };
}

/** 확정된 날의 결과가 새 풀이 정보로 달라질 수 있으면 관리자에게 알린다 (확정 결과는 자동으로 바꾸지 않음) */
function checkFinalizedDay(ctx: AppContext, member: Member, day: Day, reason: string): void {
  const row = getRow(ctx.db, member.id, day);
  if (!row?.finalized || row.overrideOutcome) return;
  const env = loadDayEnv(ctx.db, day);
  const live = computeDayView(
    env,
    {
      member,
      periods: periodsOf(ctx.db, member.id),
      row: { ...row, finalized: false, holdSince: null },
      solves: ctx.db
        .select()
        .from(solves)
        .where(and(eq(solves.memberId, member.id), eq(solves.day, day)))
        .all()
        .map((s) => ({ ...s, bojId: null, title: s.problemKey })),
      tierObs: loadTierObs(ctx.db, [member.id]).get(member.id) ?? [],
    },
    UNRATED_MIN_LEVEL,
    ctx.clock.now(),
  );
  if (!live) return;
  const liveSuccess = live.outcome === 'SUCCESS' || live.outcome === 'EXEMPT';
  const storedSuccess = row.outcome === 'SUCCESS' || row.outcome === 'EXEMPT';
  if (liveSuccess !== storedSuccess) {
    alertAdmins(
      ctx,
      `late:${member.id}:${day}:${row.outcome}`,
      `확정 후 바뀐 풀이: ${member.handle} ${formatDay(day)} — ${reason}. 확정 결과는 ${row.outcome === 'FAIL' ? '실패' : '성공'}로 남아 있어요 → 필요하면 /관리 보정`,
    );
  }
}

async function fetchFeedEvents(solved: SolvedAcApi, handle: string, fromDay: Day): Promise<FeedEvent[]> {
  const events: FeedEvent[] = [];
  let before: string | undefined;
  for (let page = 0; page < FEED_MAX_PAGES; page++) {
    const res = await solved.getFeed(handle, {
      from: fromDay,
      limit: FEED_PAGE_LIMIT,
      ...(before ? { before } : {}),
    });
    events.push(...res.events);
    if (!res.nextCursor || res.events.length === 0) break;
    before = res.nextCursor;
  }
  return events;
}

export async function syncMember(deps: SyncDeps, member: Member, state: SyncState): Promise<SyncResult> {
  const { ctx, solved } = deps;
  const startedAt = ctx.clock.now();

  let user: SolvedUser;
  try {
    user = await solved.getUser(member.handle);
  } catch (e) {
    if (e instanceof SolvedAcError && e.kind === 'NOT_FOUND') {
      markHandleMissing(ctx, member, startedAt, 'solved.ac에서 찾을 수 없음');
      return 'missing';
    }
    recordFailure(ctx, member, state, e, startedAt);
    return 'error';
  }
  if (member.solvedacId !== null && user.id !== member.solvedacId) {
    markHandleMissing(ctx, member, startedAt, '핸들의 solved.ac 계정이 바뀜');
    return 'missing';
  }

  // 피드: 직전 확인 날짜 이틀 전부터 (날짜 필터 기준 차이와 반영 지연 대비). 중복은 유니크 키로 걸러진다.
  const baselineDay = studyDayOf(member.baselineAt);
  const lastDay = studyDayOf(state.lastCheckedAt ?? member.baselineAt);
  const fromDay = addDays(lastDay < baselineDay ? baselineDay : lastDay, -2);
  let events: FeedEvent[];
  try {
    events = await fetchFeedEvents(solved, user.handle, fromDay);
  } catch (e) {
    recordFailure(ctx, member, state, e, startedAt);
    return 'error';
  }

  const affected = new Set<Day>();
  const lateReasons = new Map<Day, string>();
  const tier = user.tier ?? 0;
  ctx.db.transaction(() => {
    // 프로필·핸들
    const profile = {
      tier,
      rating: user.rating,
      solvedCount: user.solvedCount,
      syncedAt: startedAt,
      profileImageUrl: user.profileImageUrl ?? null,
      bojHandle: bojHandleOf(user),
    };
    ctx.db
      .insert(profiles)
      .values({ memberId: member.id, ...profile })
      .onConflictDoUpdate({ target: profiles.memberId, set: profile })
      .run();
    if (user.handle !== member.handle || !member.handleOk || member.solvedacId === null) {
      ctx.db
        .update(members)
        .set({
          handle: user.handle,
          handleKey: user.handle.toLowerCase(),
          handleOk: true,
          solvedacId: user.id,
        })
        .where(eq(members.id, member.id))
        .run();
    }

    const obs: TierObservation[] = loadTierObs(ctx.db, [member.id]).get(member.id) ?? [];
    const addObs = (at: Instant, t: number, source: 'PROFILE' | 'FEED'): void => {
      if (obs.some((o) => o.at === at && o.tier === t)) return;
      ctx.db.insert(tierObservations).values({ memberId: member.id, at, tier: t, source }).run();
      obs.push({ at, tier: t });
    };

    const sorted = events
      .map((ev) => ({ ev, t: parseIsoInstant(ev.occurredAt) }))
      .filter((x): x is { ev: FeedEvent; t: Instant } => {
        if (x.t === null) {
          ctx.log.error({ occurredAt: x.ev.occurredAt }, '활동 피드 시각 형식 오류');
          alertAdmins(
            ctx,
            `contract:occurredAt:${studyDayOf(startedAt)}`,
            `solved.ac 피드 시각 형식이 예상과 달라요: ${x.ev.occurredAt}`,
          );
          return false;
        }
        return true;
      })
      .sort((a, b) => a.t - b.t || a.ev.id - b.ev.id);

    // 피드의 티어 변화 먼저 반영 (풀이 시점 티어를 정확히 하기 위해)
    for (const { ev, t } of sorted) {
      if (ev.type !== 'tier' || t < member.baselineAt) continue;
      const newTier = tierFromPayload(ev.payload);
      if (newTier !== null) addObs(t, newTier, 'FEED');
    }

    const seenEventIds = new Set(
      ctx.db
        .select({ eventId: solves.eventId })
        .from(solves)
        .where(and(eq(solves.memberId, member.id), gte(solves.day, addDays(fromDay, -1))))
        .all()
        .map((r) => r.eventId),
    );
    const bulk = new Map<Instant, number>();
    for (const { ev, t } of sorted) {
      if (t < member.baselineAt) continue; // 등록 이전 풀이 = 기준선
      if ((ev.type !== 'solved' && ev.type !== 'unsolved') || !ev.problem) continue;
      // 이미 처리한 이벤트는 건너뛴다 (피드는 직전 확인 이틀 전부터 다시 받으므로)
      if (ev.type === 'solved' && seenEventIds.has(ev.id)) continue;
      const key = `${ev.problem.problemId}${ev.problem.subId}`;
      const existing = ctx.db
        .select()
        .from(solves)
        .where(and(eq(solves.memberId, member.id), eq(solves.problemKey, key)))
        .get();

      if (ev.type === 'solved') {
        const day = attributeDay(t);
        const counted = isCountedProblem(ev.problem.judgeIds, ctx.config.solvedac.countedJudges);
        const solveTier = tierAt(obs, t);
        if (!existing) {
          const prob = upsertProblem(ctx, ev, startedAt) ?? { key, level: ev.problem.level };
          ctx.db
            .insert(solves)
            .values({
              memberId: member.id,
              problemKey: prob.key,
              occurredAt: t,
              day,
              level: prob.level,
              tier: solveTier,
              counted,
              eventId: ev.id,
              discoveredAt: startedAt,
            })
            .run();
          affected.add(day);
          lateReasons.set(day, `${prob.key}번 풀이가 늦게 확인됨`);
          bulk.set(t, (bulk.get(t) ?? 0) + 1);
        } else if (existing.revokedAt !== null && t >= existing.revokedAt) {
          // 해결 취소 후 다시 해결
          const prob = upsertProblem(ctx, ev, startedAt) ?? { key, level: ev.problem.level };
          ctx.db
            .update(solves)
            .set({
              occurredAt: t,
              day,
              level: prob.level,
              tier: solveTier,
              counted,
              eventId: ev.id,
              revokedAt: null,
            })
            .where(eq(solves.id, existing.id))
            .run();
          affected.add(existing.day);
          affected.add(day);
          lateReasons.set(day, `${prob.key}번 다시 해결됨`);
        }
      } else if (existing && existing.revokedAt === null && existing.occurredAt <= t) {
        ctx.db.update(solves).set({ revokedAt: t }).where(eq(solves.id, existing.id)).run();
        affected.add(existing.day);
        lateReasons.set(existing.day, `${key}번 해결이 취소됨(재채점 등)`);
      }
    }
    for (const [t, n] of bulk) {
      if (n >= BULK_SOLVE_THRESHOLD) {
        alertAdmins(
          ctx,
          `bulk:${member.id}:${t}`,
          `${member.handle}: 같은 시각에 풀이 ${n}개가 한꺼번에 기록됨 (${formatDay(attributeDay(t))}). 저지 계정 연동 등으로 과거 풀이가 들어왔는지 확인해 주세요.`,
        );
      }
    }
    if (tier !== (obs.length > 0 ? latestTier(obs) : null)) addObs(startedAt, tier, 'PROFILE');

    const latest = ctx.db.select().from(syncStates).where(eq(syncStates.memberId, member.id)).get();
    ctx.db
      .update(syncStates)
      .set({
        lastCheckedAt: startedAt,
        failCount: 0,
        lastError: null,
        // 확인 중에 새로 들어온 요청은 남겨 둔다
        requestedAt:
          latest?.requestedAt !== null && (latest?.requestedAt ?? 0) > startedAt
            ? (latest?.requestedAt ?? null)
            : null,
        nextCheckAt: nextCheckAt(ctx, { ...member, handle: user.handle }, ctx.clock.now()),
      })
      .where(eq(syncStates.memberId, member.id))
      .run();
  });

  for (const day of affected) checkFinalizedDay(ctx, member, day, lateReasons.get(day) ?? '풀이 변경');
  return 'ok';
}

function latestTier(obs: readonly TierObservation[]): number | null {
  let best: TierObservation | undefined;
  for (const o of obs) if (!best || o.at >= best.at) best = o;
  return best?.tier ?? null;
}

/**
 * 확인할 회원이 없거나 시간이 다 될 때까지 차례로 동기화한다.
 * 확인 시각이 된 회원 목록은 한 번만 불러오고, 그 사이 들어온 요청(/스트릭)은 매번 먼저 확인한다.
 */
export async function runSyncBatch(
  deps: SyncDeps,
  deadline: Instant,
  opts: { requestedOnly?: boolean } = {},
): Promise<{ processed: number; failed: number }> {
  const { ctx } = deps;
  const done = new Set<number>();
  let due: Candidate[] | null = null;
  let failed = 0;
  while (ctx.clock.now() < deadline) {
    let next: Candidate | undefined = loadCandidates(ctx, ctx.clock.now(), true).find(
      (c) => !done.has(c.member.id),
    );
    if (!next && !opts.requestedOnly) {
      due ??= loadCandidates(ctx, ctx.clock.now(), false);
      while (due.length > 0 && !next) {
        const c = due.shift();
        if (c && !done.has(c.member.id)) next = c;
      }
    }
    if (!next) break;
    done.add(next.member.id);
    // 목록을 불러온 뒤 상태가 바뀌었을 수 있으므로 최신 값으로 처리
    const fresh = ctx.db.select().from(syncStates).where(eq(syncStates.memberId, next.member.id)).get();
    const member = ctx.db.select().from(members).where(eq(members.id, next.member.id)).get();
    if (!fresh || !member) continue;
    try {
      const r = await syncMember(deps, member, fresh);
      if (r === 'error') failed++;
    } catch (e) {
      failed++;
      ctx.log.error({ err: e, memberId: member.id }, '동기화 중 예기치 못한 오류');
      recordFailure(ctx, member, fresh, e, ctx.clock.now());
    }
  }
  return { processed: done.size, failed };
}
