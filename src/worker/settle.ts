// 주간 정산 (기획서 A-03, 3.4절 "주간 정산")
// 그 주 7일이 모두 확정되고 보류가 없을 때 회원별 청구서를 만들고 공지한다.
// 시각 차이(06:00 → 06:05)에 의존하지 않는다. (회원, 주) 유니크라 다시 실행해도 결과가 같다.
// 주가 끝나고 이틀이 지나도 정산하지 못하면 관리자에게 알린다.

import {
  addDays,
  DAY_MS,
  dayEnd,
  formatDayDots,
  studyDayOf,
  weekDays,
  weekStartOf,
  type Day,
  type Instant,
} from '../domain/time.js';
import { weeklyBills, type Member } from '../infra/db/schema.js';
import { getKv, setKv } from '../app/audit.js';
import type { AppContext } from '../app/context.js';
import { summarizeWeek } from '../app/fines.js';
import { alertAdmins } from '../app/outbox.js';
import { postWeeklyNotice } from '../app/notices.js';
import { dayViewsForAll, type DayView } from '../app/results.js';
import { listSeasons } from '../app/seasons.js';

const CURSOR_KEY = 'settle:cursor';

export function runSettle(ctx: AppContext, now: Instant): void {
  const seasons = listSeasons(ctx.db);
  const first = seasons[0];
  if (!first) return;
  const lastComplete = addDays(weekStartOf(studyDayOf(now)), -7);
  let ws = getKv(ctx, CURSOR_KEY) ?? weekStartOf(first.startDay);
  for (; ws <= lastComplete; ws = addDays(ws, 7)) {
    if (getKv(ctx, `settled:${ws}`)) continue;
    if (now < dayEnd(addDays(ws, 6)) + ctx.config.rules.finalizeGraceMs) break;
    const r = settleWeek(ctx, ws);
    if (r.status === 'not-ready') {
      alertIfStuck(ctx, ws, r.pending, now);
      break;
    }
    setKv(ctx, `settled:${ws}`, String(now));
  }
  setKv(ctx, CURSOR_KEY, ws);
}

/** 주가 끝나고 이만큼 지나도 정산하지 못하면 관리자에게 알린다 */
const STUCK_AFTER_MS = 2 * DAY_MS;

function alertIfStuck(ctx: AppContext, weekStart: Day, pending: Pending[], now: Instant): void {
  if (now < dayEnd(addDays(weekStart, 6)) + STUCK_AFTER_MS) return;
  const list = pending
    .slice(0, 10)
    .map((p) => `${p.handle} ${formatDayDots(p.day)}`)
    .join(', ');
  alertAdmins(
    ctx,
    `settle-stuck:${weekStart}`,
    `${formatDayDots(weekStart)} 주 정산이 멈춰 있어요. 확정되지 않은 날: ${list}${pending.length > 10 ? ' 등' : ''} → /관리 보정 으로 정해 주세요.`,
  );
}

interface Pending {
  handle: string;
  day: Day;
}

export function settleWeek(
  ctx: AppContext,
  weekStart: Day,
): { status: 'settled' | 'empty' } | { status: 'not-ready'; pending: Pending[] } {
  const perMember = new Map<number, { member: Member; views: Array<{ day: Day; view: DayView | null }> }>();
  const pending: Pending[] = [];
  for (const day of weekDays(weekStart)) {
    for (const { member, view } of dayViewsForAll(ctx, day)) {
      if (!view.finalized) pending.push({ handle: member.handle, day });
      const e = perMember.get(member.id) ?? { member, views: [] };
      e.views.push({ day, view });
      perMember.set(member.id, e);
    }
  }
  if (pending.length > 0) return { status: 'not-ready', pending };
  if (perMember.size === 0) return { status: 'empty' };

  const now = ctx.clock.now();
  ctx.db.transaction(() => {
    for (const { member, views } of perMember.values()) {
      const s = summarizeWeek(ctx.db, weekStart, views);
      ctx.db
        .insert(weeklyBills)
        .values({
          memberId: member.id,
          weekStart,
          dutyDays: s.dutyDays,
          failDays: s.failDays,
          amount: s.amount,
          settledAt: now,
          updatedAt: now,
        })
        .onConflictDoNothing()
        .run();
    }
  });
  postWeeklyNotice(ctx, weekStart);
  return { status: 'settled' };
}
