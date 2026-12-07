// 하루 결과 계산 (기획서 3.2절 결과 결정 순서).
// 진행 중인 날은 저장된 풀이·면제·보정으로 그때그때 계산하고, 확정되면 daily_results에 고정한다.
// 확정 후에는 자동으로 바뀌지 않고 관리자 보정으로만 바뀐다.

import { and, eq, gte, inArray, lte, sql } from 'drizzle-orm';
import { countSolves, latestTierUntil, solveQualifies, type TierObservation } from '../domain/attribution.js';
import {
  applyRelaxation,
  decideOutcome,
  minLevelFor,
  type FinalOutcome,
  type Outcome,
  type TierRule,
} from '../domain/rules.js';
import { dayEnd, weekDays, type Day, type Instant } from '../domain/time.js';
import {
  dailyResults,
  exemptions,
  members,
  problems,
  solves,
  tierObservations,
  type DailyResult,
  type DutyPeriod,
  type Exemption,
  type Member,
  type Season,
} from '../infra/db/schema.js';
import type { Db } from '../infra/db/client.js';
import type { AppContext } from './context.js';
import { inDutyPeriod, periodsByMember, periodsOf } from './members.js';
import { seasonForDay } from './seasons.js';
import { TIER_RULES, UNRATED_MIN_LEVEL } from '../config/study-rules.js';

export interface DayEnv {
  day: Day;
  season: Season | null;
  rules: TierRule[];
  /** 그날에 걸친 승인된 면제·완화 (전체 + 개인) */
  exemptions: Exemption[];
}

export function loadDayEnv(db: Db, day: Day): DayEnv {
  const season = seasonForDay(db, day);
  const rules = [...TIER_RULES];
  const ex = db
    .select()
    .from(exemptions)
    .where(and(eq(exemptions.status, 'APPROVED'), lte(exemptions.startDay, day), gte(exemptions.endDay, day)))
    .all();
  return { day, season, rules, exemptions: ex };
}

export interface SolveRecord {
  problemKey: string;
  bojId: number | null;
  title: string;
  level: number;
  tier: number | null;
  counted: boolean;
  occurredAt: Instant;
  revokedAt: Instant | null;
}

export interface SolveView extends SolveRecord {
  qualifies: boolean;
}

export interface MemberDayData {
  member: Member;
  periods: DutyPeriod[];
  row: DailyResult | null;
  solves: SolveRecord[];
  tierObs: TierObservation[];
}

export interface DayView {
  memberId: number;
  day: Day;
  outcome: Outcome;
  tier: number | null;
  minLevel: number;
  qualified: number;
  total: number;
  finalized: boolean;
  exemptReason: string | null;
  override: { outcome: FinalOutcome; reason: string | null; by: string | null } | null;
  solves: SolveView[];
}

/** 의무일이면 결과를, 의무 제외일이면 null을 돌려준다 (순수 계산) */
export function computeDayView(
  env: DayEnv,
  d: MemberDayData,
  unratedMinLevel: number,
  now: Instant,
): DayView | null {
  if (!env.season || !inDutyPeriod(d.periods, env.day)) return null;
  const applicable = env.exemptions.filter((e) => e.memberId === null || e.memberId === d.member.id);
  const exemptEntry = applicable.find((e) => e.kind === 'EXEMPT');
  const relaxLevels = applicable
    .filter((e) => e.kind === 'LOWER_LEVEL' && e.overrideLevel !== null)
    .map((e) => e.overrideLevel as number);
  const relax = relaxLevels.length > 0 ? Math.min(...relaxLevels) : null;
  const minFor = (tier: number | null): number =>
    applyRelaxation(minLevelFor(tier, env.rules, unratedMinLevel), relax);

  const solveViews: SolveView[] = d.solves
    .filter((s) => s.revokedAt === null)
    .sort((a, b) => a.occurredAt - b.occurredAt)
    .map((s) => ({ ...s, qualifies: solveQualifies({ ...s, revoked: false }, minFor) }));
  const { qualified, total } = countSolves(
    solveViews.map((s) => ({ ...s, revoked: false })),
    minFor,
  );
  const row = d.row;
  const override = row?.overrideOutcome
    ? { outcome: row.overrideOutcome, reason: row.overrideReason, by: row.overriddenBy }
    : null;

  if (row?.finalized) {
    return {
      memberId: d.member.id,
      day: env.day,
      outcome: row.outcome,
      tier: row.tier,
      minLevel: row.minLevel,
      qualified: row.qualified,
      total: row.total,
      finalized: true,
      exemptReason: row.exemptReason,
      override,
      solves: solveViews,
    };
  }

  const firstQualified = solveViews.find((s) => s.qualifies && s.counted);
  const displayTier = firstQualified
    ? firstQualified.tier
    : latestTierUntil(d.tierObs, Math.min(now, dayEnd(env.day) - 1));
  const phase = row?.holdSince != null ? 'hold' : 'open';
  const outcome = decideOutcome({
    duty: true,
    override: override?.outcome ?? null,
    exempt: exemptEntry !== undefined,
    qualified,
    phase,
  }) as Outcome;
  let exemptReason: string | null = null;
  if (outcome === 'EXEMPT') {
    if (override) exemptReason = '보정';
    else if (exemptEntry) exemptReason = exemptEntry.memberId === null ? exemptEntry.reason : '개인 면제';
  }
  return {
    memberId: d.member.id,
    day: env.day,
    outcome,
    tier: displayTier,
    minLevel: minFor(displayTier),
    qualified,
    total,
    finalized: false,
    exemptReason,
    override,
    solves: solveViews,
  };
}

/** 확정할 때의 결과: 진행 중·보류는 실패가 된다 */
export function finalOutcomeOf(view: DayView): FinalOutcome {
  return view.outcome === 'PENDING' || view.outcome === 'HOLD' ? 'FAIL' : view.outcome;
}

// ---------------------------------------------------------------------------
// 불러오기

function loadSolves(db: Db, day: Day, memberIds: number[] | null): Map<number, SolveRecord[]> {
  const rows = db
    .select({
      memberId: solves.memberId,
      problemKey: solves.problemKey,
      level: solves.level,
      tier: solves.tier,
      counted: solves.counted,
      occurredAt: solves.occurredAt,
      revokedAt: solves.revokedAt,
      title: problems.title,
      bojId: problems.bojId,
    })
    .from(solves)
    .leftJoin(problems, eq(problems.key, solves.problemKey))
    .where(
      memberIds === null
        ? eq(solves.day, day)
        : and(eq(solves.day, day), inArray(solves.memberId, memberIds)),
    )
    .all();
  const map = new Map<number, SolveRecord[]>();
  for (const r of rows) {
    const list = map.get(r.memberId) ?? [];
    list.push({
      problemKey: r.problemKey,
      bojId: r.bojId ?? null,
      title: r.title ?? `#${r.problemKey}`,
      level: r.level,
      tier: r.tier,
      counted: r.counted,
      occurredAt: r.occurredAt,
      revokedAt: r.revokedAt,
    });
    map.set(r.memberId, list);
  }
  return map;
}

function loadRows(db: Db, day: Day, memberIds: number[] | null): Map<number, DailyResult> {
  const rows = db
    .select()
    .from(dailyResults)
    .where(
      memberIds === null
        ? eq(dailyResults.day, day)
        : and(eq(dailyResults.day, day), inArray(dailyResults.memberId, memberIds)),
    )
    .all();
  return new Map(rows.map((r) => [r.memberId, r]));
}

export function loadTierObs(db: Db, memberIds: number[] | null): Map<number, TierObservation[]> {
  const rows = db
    .select({ memberId: tierObservations.memberId, at: tierObservations.at, tier: tierObservations.tier })
    .from(tierObservations)
    .where(memberIds === null ? undefined : inArray(tierObservations.memberId, memberIds))
    .all();
  const map = new Map<number, TierObservation[]>();
  for (const r of rows) {
    const list = map.get(r.memberId) ?? [];
    list.push({ at: r.at, tier: r.tier });
    map.set(r.memberId, list);
  }
  return map;
}

export function memberDayView(ctx: AppContext, member: Member, day: Day): DayView | null {
  const env = loadDayEnv(ctx.db, day);
  return computeDayView(
    env,
    {
      member,
      periods: periodsOf(ctx.db, member.id),
      row: loadRows(ctx.db, day, [member.id]).get(member.id) ?? null,
      solves: loadSolves(ctx.db, day, [member.id]).get(member.id) ?? [],
      tierObs: loadTierObs(ctx.db, [member.id]).get(member.id) ?? [],
    },
    UNRATED_MIN_LEVEL,
    ctx.clock.now(),
  );
}

export function memberWeekViews(
  ctx: AppContext,
  member: Member,
  weekStart: Day,
): Array<{ day: Day; view: DayView | null }> {
  return weekDays(weekStart).map((day) => ({ day, view: memberDayView(ctx, member, day) }));
}

/** 그날 의무가 있는 모든 회원의 결과 */
export function dayViewsForAll(ctx: AppContext, day: Day): Array<{ member: Member; view: DayView }> {
  const env = loadDayEnv(ctx.db, day);
  if (!env.season) return [];
  const periods = periodsByMember(ctx.db);
  const all = ctx.db.select().from(members).all();
  const dutyMembers = all.filter((m) => inDutyPeriod(periods.get(m.id) ?? [], day));
  if (dutyMembers.length === 0) return [];
  const rows = loadRows(ctx.db, day, null);
  const solveMap = loadSolves(ctx.db, day, null);
  const obs = loadTierObs(
    ctx.db,
    dutyMembers.map((m) => m.id),
  );
  const now = ctx.clock.now();
  const out: Array<{ member: Member; view: DayView }> = [];
  for (const m of dutyMembers) {
    const view = computeDayView(
      env,
      {
        member: m,
        periods: periods.get(m.id) ?? [],
        row: rows.get(m.id) ?? null,
        solves: solveMap.get(m.id) ?? [],
        tierObs: obs.get(m.id) ?? [],
      },
      UNRATED_MIN_LEVEL,
      now,
    );
    if (view) out.push({ member: m, view });
  }
  return out;
}

// ---------------------------------------------------------------------------
// 저장

/** 결과를 확정해 저장한다. 이미 확정된 결과는 건드리지 않는다. */
export function finalizeView(ctx: AppContext, view: DayView): void {
  const now = ctx.clock.now();
  const outcome = finalOutcomeOf(view);
  const values = {
    tier: view.tier,
    minLevel: view.minLevel,
    outcome,
    qualified: view.qualified,
    total: view.total,
    finalized: true,
    finalizedAt: now,
    holdSince: null,
    exemptReason: outcome === 'EXEMPT' ? view.exemptReason : null,
  };
  ctx.db
    .insert(dailyResults)
    .values({ memberId: view.memberId, day: view.day, ...values })
    .onConflictDoUpdate({
      target: [dailyResults.memberId, dailyResults.day],
      set: values,
      where: eq(dailyResults.finalized, false),
    })
    .run();
}

/** 보류로 표시한다 (확정 시점까지 확인을 마치지 못함) */
export function markHold(ctx: AppContext, view: DayView): void {
  const now = ctx.clock.now();
  ctx.db
    .insert(dailyResults)
    .values({
      memberId: view.memberId,
      day: view.day,
      tier: view.tier,
      minLevel: view.minLevel,
      outcome: 'HOLD',
      qualified: view.qualified,
      total: view.total,
      holdSince: now,
    })
    .onConflictDoUpdate({
      target: [dailyResults.memberId, dailyResults.day],
      set: { outcome: 'HOLD', holdSince: sql`coalesce(${dailyResults.holdSince}, ${now})` },
      where: eq(dailyResults.finalized, false),
    })
    .run();
}

export function getRow(db: Db, memberId: number, day: Day): DailyResult | null {
  return (
    db
      .select()
      .from(dailyResults)
      .where(and(eq(dailyResults.memberId, memberId), eq(dailyResults.day, day)))
      .get() ?? null
  );
}
