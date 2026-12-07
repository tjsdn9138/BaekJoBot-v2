// 리마인드 DM (기획서 U-08, A-06)
// 설정한 시각까지 그날 인정을 받지 못한 회원에게만 하루 1회 보낸다.
// 인정된 회원·면제일·의무 제외일에는 보내지 않는다. 보내기 10분 전에 미리 확인을 요청해 최신 상태로 판단한다.

import { and, eq, isNotNull } from 'drizzle-orm';
import { remindDm } from '../domain/format.js';
import { dayEnd, MINUTE_MS, studyDayOf, timeInStudyDay, type Instant } from '../domain/time.js';
import { members, syncStates } from '../infra/db/schema.js';
import type { AppContext } from '../app/context.js';
import { isEnqueued, sendDm } from '../app/outbox.js';
import { memberDayView } from '../app/results.js';

const PREFETCH_MS = 10 * MINUTE_MS;

export function runRemind(ctx: AppContext, now: Instant): void {
  const today = studyDayOf(now);
  if (now >= dayEnd(today)) return;
  const targets = ctx.db
    .select({ member: members, state: syncStates })
    .from(members)
    .innerJoin(syncStates, eq(syncStates.memberId, members.id))
    .where(and(eq(members.status, 'ACTIVE'), isNotNull(members.remindTime)))
    .all();
  for (const { member, state } of targets) {
    if (!member.remindTime) continue;
    const at = timeInStudyDay(today, member.remindTime);
    if (now < at - PREFETCH_MS) continue;
    const key = `remind:${member.id}:${today}`;
    if (isEnqueued(ctx, key)) continue;
    const view = memberDayView(ctx, member, today);
    if (!view || view.outcome !== 'PENDING') continue;
    if (now < at) {
      // 보내기 전에 한 번 확인해 둔다
      if (state.requestedAt === null && (state.lastCheckedAt ?? 0) < at - PREFETCH_MS) {
        ctx.db.update(syncStates).set({ requestedAt: now }).where(eq(syncStates.memberId, member.id)).run();
      }
      continue;
    }
    sendDm(
      ctx,
      key,
      member.discordId,
      remindDm(member.handle, today, view.minLevel, state.lastCheckedAt, now),
    );
  }
}
