// 벌금 계산·청구서 (기획서 A-03, U-05). 납부·미납·경고는 운영진이 봇 밖에서 관리한다 (운영진 결정).

import { and, eq, gte, lte } from 'drizzle-orm';
import { countFineDays, fineAmount, type FineDay } from '../domain/fine.js';
import { FINE } from '../config/study-rules.js';
import type { Outcome } from '../domain/rules.js';
import { weekDays, weekStartOf, type Day } from '../domain/time.js';
import { members, weeklyBills, type Member, type Season, type WeeklyBill } from '../infra/db/schema.js';
import type { Db } from '../infra/db/client.js';
import type { AppContext } from './context.js';
import { dayViewsForAll, memberWeekViews, type DayView } from './results.js';
import { seasonForDay } from './seasons.js';

export interface WeekFine {
  weekStart: Day;
  dutyDays: number;
  failDays: number;
  amount: number;
  /** 주간 정산이 끝나 청구서가 있는지 */
  settled: boolean;
  days: Array<{ day: Day; outcome: Outcome | null }>;
}

function graceEndFor(db: Db, day: Day): Day | null {
  return seasonForDay(db, day)?.graceEndDay ?? null;
}

export function summarizeWeek(
  db: Db,
  weekStart: Day,
  views: Array<{ day: Day; view: DayView | null }>,
): Omit<WeekFine, 'settled'> {
  const fineDays: FineDay[] = [];
  for (const { day, view } of views) {
    if (view) fineDays.push({ day, outcome: view.outcome, graceEndDay: graceEndFor(db, day) });
  }
  const failDays = countFineDays(fineDays);
  return {
    weekStart,
    dutyDays: fineDays.length,
    failDays,
    amount: fineAmount(failDays, FINE.baseFine, FINE.maxExp),
    days: views.map(({ day, view }) => ({ day, outcome: view?.outcome ?? null })),
  };
}

export function billFor(db: Db, memberId: number, weekStart: Day): WeeklyBill | null {
  return (
    db
      .select()
      .from(weeklyBills)
      .where(and(eq(weeklyBills.memberId, memberId), eq(weeklyBills.weekStart, weekStart)))
      .get() ?? null
  );
}

/** 한 회원의 한 주 벌금 (정산 전이면 지금까지 확정된 실패로 계산한 예상 벌금) */
export function memberWeekFine(ctx: AppContext, member: Member, weekStart: Day): WeekFine {
  const summary = summarizeWeek(ctx.db, weekStart, memberWeekViews(ctx, member, weekStart));
  const bill = billFor(ctx.db, member.id, weekStart);
  if (bill)
    return {
      ...summary,
      failDays: bill.failDays,
      amount: bill.amount,
      dutyDays: bill.dutyDays,
      settled: true,
    };
  return { ...summary, settled: false };
}

/** 정산된 청구서를 다시 계산한다 (확정 결과를 관리자가 보정했을 때). 청구서가 없으면 null */
export function recomputeBill(
  ctx: AppContext,
  member: Member,
  weekStart: Day,
): { before: number; after: number; failDays: number } | null {
  const bill = billFor(ctx.db, member.id, weekStart);
  if (!bill) return null;
  const s = summarizeWeek(ctx.db, weekStart, memberWeekViews(ctx, member, weekStart));
  ctx.db
    .update(weeklyBills)
    .set({ failDays: s.failDays, amount: s.amount, dutyDays: s.dutyDays, updatedAt: ctx.clock.now() })
    .where(and(eq(weeklyBills.memberId, member.id), eq(weeklyBills.weekStart, weekStart)))
    .run();
  return { before: bill.amount, after: s.amount, failDays: s.failDays };
}

export interface WeekRow {
  member: Member;
  dutyDays: number;
  failDays: number;
  amount: number;
}

/** 한 주 전체 회원의 벌금. 정산된 주는 청구서, 아니면 예상 벌금 */
export function weekTable(ctx: AppContext, weekStart: Day): { settled: boolean; rows: WeekRow[] } {
  const bills = ctx.db
    .select({ bill: weeklyBills, member: members })
    .from(weeklyBills)
    .innerJoin(members, eq(members.id, weeklyBills.memberId))
    .where(eq(weeklyBills.weekStart, weekStart))
    .all();
  if (bills.length > 0) {
    return {
      settled: true,
      rows: bills.map(({ bill, member }) => ({
        member,
        dutyDays: bill.dutyDays,
        failDays: bill.failDays,
        amount: bill.amount,
      })),
    };
  }
  const perMember = new Map<number, { member: Member; views: Array<{ day: Day; view: DayView | null }> }>();
  for (const day of weekDays(weekStart)) {
    for (const { member, view } of dayViewsForAll(ctx, day)) {
      const entry = perMember.get(member.id) ?? { member, views: [] };
      entry.views.push({ day, view });
      perMember.set(member.id, entry);
    }
  }
  const rows: WeekRow[] = [];
  for (const { member, views } of perMember.values()) {
    const s = summarizeWeek(ctx.db, weekStart, views);
    rows.push({ member, dutyDays: s.dutyDays, failDays: s.failDays, amount: s.amount });
  }
  return { settled: false, rows };
}

/** 시즌 안의 주 시작일 범위 */
export function seasonWeekRange(season: Season): { from: Day; to: Day } {
  return { from: weekStartOf(season.startDay), to: weekStartOf(season.endDay) };
}

/** 시즌 누적 벌금 (정산된 청구서 합) */
export function seasonTotals(
  db: Db,
  season: Season,
): Map<number, { member: Member; total: number; weeks: number }> {
  const { from, to } = seasonWeekRange(season);
  const rows = db
    .select({ bill: weeklyBills, member: members })
    .from(weeklyBills)
    .innerJoin(members, eq(members.id, weeklyBills.memberId))
    .where(and(gte(weeklyBills.weekStart, from), lte(weeklyBills.weekStart, to)))
    .all();
  const map = new Map<number, { member: Member; total: number; weeks: number }>();
  for (const { bill, member } of rows) {
    const e = map.get(member.id) ?? { member, total: 0, weeks: 0 };
    e.total += bill.amount;
    if (bill.amount > 0) e.weeks++;
    map.set(member.id, e);
  }
  return map;
}

export function memberBills(db: Db, memberId: number, from: Day, to: Day): WeeklyBill[] {
  return db
    .select()
    .from(weeklyBills)
    .where(
      and(
        eq(weeklyBills.memberId, memberId),
        gte(weeklyBills.weekStart, from),
        lte(weeklyBills.weekStart, to),
      ),
    )
    .orderBy(weeklyBills.weekStart)
    .all();
}

/** 기간 안 주차별 청구서 (CSV 내보내기용) */
export function billsBetween(db: Db, from: Day, to: Day): Array<{ bill: WeeklyBill; member: Member }> {
  return db
    .select({ bill: weeklyBills, member: members })
    .from(weeklyBills)
    .innerJoin(members, eq(members.id, weeklyBills.memberId))
    .where(and(gte(weeklyBills.weekStart, weekStartOf(from)), lte(weeklyBills.weekStart, to)))
    .all();
}
