// 주간 정산 (기획서 A-03, 3.4절 "주간 정산")
// 그 주 7일이 모두 확정되고 보류가 없을 때 회원별 청구서를 만들고 공지한다.
// 시각 차이(06:00 → 06:05)에 의존하지 않는다. (회원, 주) 유니크라 다시 실행해도 결과가 같다.

import { weeklyNotice } from '../domain/format.js';
import {
  addDays,
  dayEnd,
  studyDayOf,
  toIso,
  weekDays,
  weekStartOf,
  type Day,
  type Instant,
} from '../domain/time.js';
import { weeklyBills, type Member } from '../infra/db/schema.js';
import { getKv, setKv } from '../app/audit.js';
import type { AppContext } from '../app/context.js';
import { summarizeWeek } from '../app/fines.js';
import { enqueueNotice } from '../app/outbox.js';
import { dayViewsForAll, type DayView } from '../app/results.js';
import { listSeasons } from '../app/seasons.js';
import { PAYMENT_ACCOUNT } from '../config/study-rules.js';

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
    if (r === 'not-ready') break;
    setKv(ctx, `settled:${ws}`, String(now));
  }
  setKv(ctx, CURSOR_KEY, ws);
}

export function settleWeek(ctx: AppContext, weekStart: Day): 'not-ready' | 'empty' | 'settled' {
  const perMember = new Map<number, { member: Member; views: Array<{ day: Day; view: DayView | null }> }>();
  for (const day of weekDays(weekStart)) {
    for (const { member, view } of dayViewsForAll(ctx, day)) {
      if (!view.finalized) return 'not-ready';
      const e = perMember.get(member.id) ?? { member, views: [] };
      e.views.push({ day, view });
      perMember.set(member.id, e);
    }
  }
  if (perMember.size === 0) return 'empty';

  const now = ctx.clock.now();
  const bills: Array<{ handle: string; amount: number; failDays: number }> = [];
  ctx.db.transaction(() => {
    // 등록 순서 (v1 공지와 같은 순서)
    const ordered = [...perMember.values()].sort((a, b) => a.member.id - b.member.id);
    for (const { member, views } of ordered) {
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
      bills.push({ handle: member.handle, amount: s.amount, failDays: s.failDays });
    }
  });

  enqueueNotice(
    ctx,
    `weekly:${weekStart}`,
    ctx.config.discord.noticeChannelId,
    weeklyNotice({ weekStart, bills, account: PAYMENT_ACCOUNT, timestamp: toIso(now) }),
  );
  return 'settled';
}
