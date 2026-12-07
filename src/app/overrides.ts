// 결과 보정 (기획서 M-04, v1 스트릭 리페어 대체).
// 가짜 풀이를 만들지 않고 회원·날짜의 결과를 직접 바꾸며 사유를 남긴다. 보류 결정도 여기서 한다.
// 이미 나간 일일 공지·주간 정산 공지는 원래 메시지를 고쳐 반영한다.

import type { FinalOutcome } from '../domain/rules.js';
import { dayEnd, weekStartOf, type Day } from '../domain/time.js';
import { dailyResults, members, type Member } from '../infra/db/schema.js';
import { audit } from './audit.js';
import type { AppContext } from './context.js';
import { recomputeBill } from './fines.js';
import { syncDailyNotice, syncWeeklyNotice } from './notices.js';
import { inDutyPeriod, periodsByMember } from './members.js';
import { getRow, memberDayView } from './results.js';
import type { Result } from './seasons.js';

function syncNotices(ctx: AppContext, day: Day): void {
  syncDailyNotice(ctx, day);
  syncWeeklyNotice(ctx, weekStartOf(day));
}

export interface OverrideOutcome {
  member: Member;
  before: string;
  after: FinalOutcome;
  bill: { before: number; after: number } | null;
}

export function overrideResult(
  ctx: AppContext,
  actorId: string,
  member: Member,
  day: Day,
  outcome: FinalOutcome,
  reason: string,
  opts: { syncNotices?: boolean } = {},
): Result<OverrideOutcome> {
  if (!reason.trim()) return { ok: false, error: '사유를 입력해 주세요.' };
  const view = memberDayView(ctx, member, day);
  if (!view)
    return {
      ok: false,
      error: `${member.handle}의 ${day}는 의무일이 아니에요 (시즌 밖, 의무 시작 전, 탈퇴 이후 등).`,
    };
  const now = ctx.clock.now();
  const ended = now >= dayEnd(day);
  const before = getRow(ctx.db, member.id, day);

  const overrideFields = {
    overrideOutcome: outcome,
    overrideReason: reason.trim(),
    overriddenBy: actorId,
    overriddenAt: now,
  };
  // 이미 끝난 날은 보정과 함께 확정한다. 오늘(진행 중)은 보정만 저장하고 조회 때 반영한다.
  const finalFields = ended
    ? {
        outcome,
        finalized: true,
        finalizedAt: before?.finalizedAt ?? now,
        holdSince: null,
        exemptReason: outcome === 'EXEMPT' ? '보정' : null,
      }
    : {};
  ctx.db
    .insert(dailyResults)
    .values({
      memberId: member.id,
      day,
      tier: view.tier,
      minLevel: view.minLevel,
      outcome: ended ? outcome : view.outcome,
      qualified: view.qualified,
      total: view.total,
      ...overrideFields,
      ...finalFields,
    })
    .onConflictDoUpdate({
      target: [dailyResults.memberId, dailyResults.day],
      set: { ...overrideFields, ...finalFields },
    })
    .run();

  const bill = recomputeBill(ctx, member, weekStartOf(day));
  // 이미 나간 일일 공지·주간 정산 공지에도 반영한다
  if (opts.syncNotices ?? true) syncNotices(ctx, day);
  audit(ctx, actorId, 'result.override', `member:${member.id}:${day}`, before ?? { outcome: view.outcome }, {
    outcome,
    reason,
    bill,
  });
  return {
    ok: true,
    value: {
      member,
      before: before?.overrideOutcome ?? view.outcome,
      after: outcome,
      bill: bill ? { before: bill.before, after: bill.after } : null,
    },
  };
}

/** 그날 의무가 있는 모든 회원을 보정 (전체 보정) */
export function overrideAll(
  ctx: AppContext,
  actorId: string,
  day: Day,
  outcome: FinalOutcome,
  reason: string,
): Result<OverrideOutcome[]> {
  if (!reason.trim()) return { ok: false, error: '사유를 입력해 주세요.' };
  const periods = periodsByMember(ctx.db);
  const targets = ctx.db
    .select()
    .from(members)
    .all()
    .filter((m) => inDutyPeriod(periods.get(m.id) ?? [], day));
  const results: OverrideOutcome[] = [];
  ctx.db.transaction(() => {
    for (const m of targets) {
      const r = overrideResult(ctx, actorId, m, day, outcome, reason, { syncNotices: false });
      if (r.ok) results.push(r.value);
    }
  });
  syncNotices(ctx, day);
  if (results.length === 0) return { ok: false, error: '그날 의무가 있는 회원이 없어요.' };
  return { ok: true, value: results };
}
