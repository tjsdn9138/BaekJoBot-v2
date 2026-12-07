// 면제·난이도 완화 (기획서 M-03). 관리자가 직접 등록·취소한다 (회원 신청 기능은 운영진 결정으로 없음).
// 확정된 날짜는 면제로 바꾸지 않고 관리자 보정으로 처리한다.

import { and, desc, eq, gte, inArray, lte } from 'drizzle-orm';
import { escapeMd } from '../domain/format.js';
import { levelName } from '../domain/tier.js';
import { diffDays, formatDayDots, isValidDay, type Day } from '../domain/time.js';
import {
  dailyResults,
  exemptions,
  members,
  type Exemption,
  type ExemptionKind,
  type ExemptionStatus,
} from '../infra/db/schema.js';
import type { Db } from '../infra/db/client.js';
import { audit } from './audit.js';
import type { AppContext } from './context.js';
import type { Result } from './seasons.js';

export const KIND_LABEL: Record<ExemptionKind, string> = { EXEMPT: '면제', LOWER_LEVEL: '난이도 완화' };
export const STATUS_LABEL: Record<ExemptionStatus, string> = { APPROVED: '적용 중', CANCELED: '취소' };

const MAX_RANGE_DAYS = 62;

export function getExemption(db: Db, id: number): Exemption | null {
  return db.select().from(exemptions).where(eq(exemptions.id, id)).get() ?? null;
}

/** 기간 안의 확정된 날짜 (memberId가 null이면 아무 회원이라도 확정된 날짜) */
function finalizedDays(db: Db, memberId: number | null, start: Day, end: Day): Day[] {
  const rows = db
    .selectDistinct({ day: dailyResults.day })
    .from(dailyResults)
    .where(
      and(
        eq(dailyResults.finalized, true),
        gte(dailyResults.day, start),
        lte(dailyResults.day, end),
        memberId === null ? undefined : eq(dailyResults.memberId, memberId),
      ),
    )
    .orderBy(dailyResults.day)
    .all();
  return rows.map((r) => r.day);
}

function validateRange(start: Day, end: Day): string | null {
  if (!isValidDay(start) || !isValidDay(end)) return '날짜 형식이 올바르지 않아요.';
  if (start > end) return '시작일이 종료일보다 늦어요.';
  if (diffDays(end, start) >= MAX_RANGE_DAYS) return `기간은 최대 ${MAX_RANGE_DAYS}일까지 정할 수 있어요.`;
  return null;
}

function finalizedError(days: Day[]): string {
  const list = days.slice(0, 5).map(formatDayDots).join(', ');
  return `이미 확정된 날짜(${list}${days.length > 5 ? ' 등' : ''})가 포함되어 있어요. 확정된 날짜는 /관리 보정 으로 처리해 주세요.`;
}

export function describeExemption(e: Exemption, handle: string | null): string {
  const target = e.memberId === null ? '전체' : escapeMd(handle ?? `회원 #${e.memberId}`);
  const level =
    e.kind === 'LOWER_LEVEL' && e.overrideLevel !== null ? ` (${levelName(e.overrideLevel)})` : '';
  return `#${e.id} [${STATUS_LABEL[e.status]}] ${target} · ${formatDayDots(e.startDay)} ~ ${formatDayDots(e.endDay)} · ${KIND_LABEL[e.kind]}${level} · ${escapeMd(e.reason)}`;
}

export interface ExemptionInput {
  /** null이면 전체 (예: 시험기간) */
  memberId: number | null;
  startDay: Day;
  endDay: Day;
  kind: ExemptionKind;
  /** 난이도 완화일 때 완화 난이도 */
  level: number | null;
  reason: string;
}

/** 관리자가 면제·완화를 등록한다. 등록하는 즉시 적용된다 */
export function createExemption(ctx: AppContext, actorId: string, input: ExemptionInput): Result<Exemption> {
  const rangeError = validateRange(input.startDay, input.endDay);
  if (rangeError) return { ok: false, error: rangeError };
  if (!input.reason.trim()) return { ok: false, error: '사유를 입력해 주세요.' };
  if (input.kind === 'LOWER_LEVEL' && input.level === null)
    return { ok: false, error: '난이도 완화는 완화 난이도를 정해야 해요.' };
  const fin = finalizedDays(ctx.db, input.memberId, input.startDay, input.endDay);
  if (fin.length > 0) return { ok: false, error: finalizedError(fin) };
  const now = ctx.clock.now();
  const e = ctx.db
    .insert(exemptions)
    .values({
      memberId: input.memberId,
      startDay: input.startDay,
      endDay: input.endDay,
      kind: input.kind,
      overrideLevel: input.kind === 'LOWER_LEVEL' ? input.level : null,
      reason: input.reason.trim(),
      status: 'APPROVED',
      createdBy: actorId,
      createdAt: now,
    })
    .returning()
    .get();
  audit(ctx, actorId, 'exemption.create', `exemption:${e.id}`, null, e);
  return { ok: true, value: e };
}

/** 취소. 이미 확정된 날짜의 결과는 자동으로 바뀌지 않는다 */
export function cancelExemption(
  ctx: AppContext,
  actorId: string,
  id: number,
): Result<{ exemption: Exemption; finalized: Day[] }> {
  const e = getExemption(ctx.db, id);
  if (!e) return { ok: false, error: `#${id}를 찾을 수 없어요.` };
  if (e.status !== 'APPROVED') return { ok: false, error: `#${id}는 이미 취소되었어요.` };
  const after = ctx.db
    .update(exemptions)
    .set({ status: 'CANCELED', canceledBy: actorId, canceledAt: ctx.clock.now() })
    .where(eq(exemptions.id, id))
    .returning()
    .get();
  if (!after) return { ok: false, error: `#${id}를 찾을 수 없어요.` };
  audit(ctx, actorId, 'exemption.cancel', `exemption:${id}`, e, after);
  return {
    ok: true,
    value: { exemption: after, finalized: finalizedDays(ctx.db, e.memberId, e.startDay, e.endDay) },
  };
}

export function listExemptions(
  db: Db,
  statuses: ExemptionStatus[],
  limit = 25,
): Array<{ e: Exemption; handle: string | null }> {
  const rows = db
    .select({ e: exemptions, handle: members.handle })
    .from(exemptions)
    .leftJoin(members, eq(members.id, exemptions.memberId))
    .where(statuses.length > 0 ? inArray(exemptions.status, statuses) : undefined)
    .orderBy(desc(exemptions.id))
    .limit(limit)
    .all();
  return rows.map((r) => ({ e: r.e, handle: r.handle ?? null }));
}
