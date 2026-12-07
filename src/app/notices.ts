// 일일 공지·주간 정산 공지 (기획서 A-02·A-03, 생김새는 v1 백조봇).
// 한 번 보낸 공지는 내용이 바뀌면(보류 해소, 관리자 보정으로 결과·벌금 변경) 새로 보내지 않고 원래 메시지를 고친다.
// 마지막으로 보낸(또는 고친) 내용의 해시를 저장해 두고, 다시 만든 내용과 다를 때만 고친다.

import { createHash } from 'node:crypto';
import { asc, eq } from 'drizzle-orm';
import type { ListNoticeSpec } from '../domain/chunker.js';
import { dailyNotice, weeklyNotice, type DailyEntry } from '../domain/format.js';
import { formatDay, toIso, type Day } from '../domain/time.js';
import { members, weeklyBills } from '../infra/db/schema.js';
import { PAYMENT_ACCOUNT } from '../config/study-rules.js';
import { getKv, setKv } from './audit.js';
import type { AppContext } from './context.js';
import { alertAdmins, enqueueNotice, enqueueNoticeEdit, isEnqueued } from './outbox.js';
import { dayViewsForAll } from './results.js';

interface NoticeState {
  hash: string;
  version: number;
  /** 처음 공지한 시각 (고쳐도 꼬리말 시각은 그대로) */
  postedAt: string;
}

function hashOf(spec: ListNoticeSpec): string {
  return createHash('sha1').update(JSON.stringify(spec)).digest('hex');
}

function readState(ctx: AppContext, key: string): NoticeState | null {
  const raw = getKv(ctx, `notice:${key}`);
  return raw ? (JSON.parse(raw) as NoticeState) : null;
}

function writeState(ctx: AppContext, key: string, state: NoticeState): void {
  setKv(ctx, `notice:${key}`, JSON.stringify(state));
}

/** 처음 보낸다. 이미 보냈으면 false */
function post(ctx: AppContext, key: string, build: (timestamp: string) => ListNoticeSpec): boolean {
  // 전송 기록은 오래되면 지워지므로, 보낸 적이 있는지는 공지 상태로 판단한다
  if (readState(ctx, key)) return false;
  const postedAt = toIso(ctx.clock.now());
  const spec = build(postedAt);
  if (!enqueueNotice(ctx, key, ctx.config.discord.noticeChannelId, spec)) return false;
  writeState(ctx, key, { hash: hashOf(spec), version: 0, postedAt });
  return true;
}

/** 보낸 공지의 내용이 바뀌었으면 원래 메시지를 고친다. 아직 안 보냈거나 기록이 지워진 공지는 건드리지 않는다 */
function sync(ctx: AppContext, key: string, build: (timestamp: string) => ListNoticeSpec): boolean {
  const state = readState(ctx, key);
  if (!state || !isEnqueued(ctx, `${key}#1`)) return false;
  const spec = build(state.postedAt);
  const hash = hashOf(spec);
  if (hash === state.hash) return false;
  const version = state.version + 1;
  enqueueNoticeEdit(ctx, key, `${key}:edit${version}`, ctx.config.discord.noticeChannelId, spec);
  writeState(ctx, key, { ...state, hash, version });
  return true;
}

// ---------------------------------------------------------------------------
// 일일 공지

type ViewList = ReturnType<typeof dayViewsForAll>;

function toEntry(v: ViewList[number]): DailyEntry {
  const outcome = v.view.finalized ? v.view.outcome : 'HOLD';
  return {
    handle: v.member.handle,
    outcome: outcome === 'PENDING' ? 'HOLD' : outcome,
    qualified: v.view.qualified,
    total: v.view.total,
    reason: v.view.exemptReason,
  };
}

function dailySpec(ctx: AppContext, day: Day, timestamp: string): ListNoticeSpec {
  // 등록 순서 (v1 공지와 같은 순서)
  const views = [...dayViewsForAll(ctx, day)].sort((a, b) => a.member.id - b.member.id);
  return dailyNotice({ day, entries: views.map(toEntry), timestamp });
}

/** 일일 공지를 보낸다. 보류된 회원이 있으면 관리자에게 알린다 */
export function postDailyNotice(ctx: AppContext, day: Day): void {
  if (!post(ctx, `daily:${day}`, (ts) => dailySpec(ctx, day, ts))) return;
  const held = dayViewsForAll(ctx, day).filter((v) => !v.view.finalized);
  if (held.length > 0) {
    alertAdmins(
      ctx,
      `hold:${day}`,
      `${formatDay(day)} 결과 보류 ${held.length}명: ${held.map((v) => v.member.handle).join(', ')} (solved.ac 확인 실패)`,
    );
  }
}

/** 보류 해소·관리자 보정으로 결과가 바뀌었으면 원래 일일 공지를 고친다 */
export function syncDailyNotice(ctx: AppContext, day: Day): boolean {
  return sync(ctx, `daily:${day}`, (ts) => dailySpec(ctx, day, ts));
}

// ---------------------------------------------------------------------------
// 주간 정산 공지

function weeklySpec(ctx: AppContext, weekStart: Day, timestamp: string): ListNoticeSpec {
  const rows = ctx.db
    .select({ handle: members.handle, amount: weeklyBills.amount, failDays: weeklyBills.failDays })
    .from(weeklyBills)
    .innerJoin(members, eq(members.id, weeklyBills.memberId))
    .where(eq(weeklyBills.weekStart, weekStart))
    .orderBy(asc(members.id))
    .all();
  return weeklyNotice({ weekStart, bills: rows, account: PAYMENT_ACCOUNT, timestamp });
}

/** 청구서를 만든 뒤 주간 정산 공지를 보낸다 */
export function postWeeklyNotice(ctx: AppContext, weekStart: Day): void {
  post(ctx, `weekly:${weekStart}`, (ts) => weeklySpec(ctx, weekStart, ts));
}

/** 관리자 보정으로 청구서가 바뀌었으면 원래 주간 정산 공지를 고친다 */
export function syncWeeklyNotice(ctx: AppContext, weekStart: Day): boolean {
  return sync(ctx, `weekly:${weekStart}`, (ts) => weeklySpec(ctx, weekStart, ts));
}
