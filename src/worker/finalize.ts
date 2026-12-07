// 일일 확정·공지 (기획서 A-02, 3.4절 "일일 확정"·"보류 해소")
// 06:00 + 유예 이후 확인을 마친 회원부터 전날 결과를 확정한다.
// 06:00 + 보류 기준(기본 1시간)까지 확인하지 못한 회원은 보류로 두고 나머지를 먼저 확정·공지한다.
// 보류는 확인되는 대로 확정해 원래 공지 메시지를 고치고, 24시간이 넘으면 관리자에게 결정을 요청한다.

import { and, eq, inArray } from 'drizzle-orm';
import { dailyNotice, type DailyEntry } from '../domain/format.js';
import { addDays, dayEnd, formatDay, studyDayOf, toIso, type Day, type Instant } from '../domain/time.js';
import { dailyResults, syncStates } from '../infra/db/schema.js';
import { getKv, setKv } from '../app/audit.js';
import type { AppContext } from '../app/context.js';
import { alertAdmins, enqueueNotice, enqueueNoticeEdit } from '../app/outbox.js';
import { dayViewsForAll, finalizeView, getRow, markHold } from '../app/results.js';
import { listSeasons } from '../app/seasons.js';

const CURSOR_KEY = 'finalize:cursor';

export interface FinalizeOptions {
  /**
   * 이 시각 전에는 보류로 바꾸지 않는다. 봇이 꺼져 있다가 07:00 이후에 켜지면
   * 호출 한도 때문에 전원을 확인하는 데 몇 분이 걸리므로, 그동안 보류가 쏟아지지 않게 한다.
   */
  holdNotBefore?: Instant;
}

export function runFinalize(ctx: AppContext, now: Instant, opts: FinalizeOptions = {}): void {
  const seasons = listSeasons(ctx.db);
  const first = seasons[0];
  if (!first) return;
  const today = studyDayOf(now);
  const start = getKv(ctx, CURSOR_KEY) ?? first.startDay;
  let firstOpen: Day | null = null;
  for (let d = start; d < today; d = addDays(d, 1)) {
    const done = finalizeDay(ctx, d, now, opts);
    if (!done && firstOpen === null) firstOpen = d;
  }
  setKv(ctx, CURSOR_KEY, firstOpen ?? today);
}

/** 그날이 모두 확정되었으면(보류 없음) true */
export function finalizeDay(ctx: AppContext, day: Day, now: Instant, opts: FinalizeOptions = {}): boolean {
  const { finalizeGraceMs, holdAfterMs, holdEscalateMs } = ctx.config.rules;
  const cutoff = dayEnd(day) + finalizeGraceMs;
  if (now < cutoff) return false;
  const holdAt = Math.max(dayEnd(day) + holdAfterMs, opts.holdNotBefore ?? 0);

  const views = dayViewsForAll(ctx, day);
  if (views.length === 0) return true;
  const states = new Map(
    ctx.db
      .select()
      .from(syncStates)
      .where(
        inArray(
          syncStates.memberId,
          views.map((v) => v.member.id),
        ),
      )
      .all()
      .map((s) => [s.memberId, s]),
  );

  let waiting = 0;
  ctx.db.transaction(() => {
    for (const { member, view } of views) {
      if (view.finalized) continue;
      const state = states.get(member.id);
      const checkedAfterCutoff = (state?.lastCheckedAt ?? 0) >= cutoff;
      if (view.override || view.outcome === 'SUCCESS' || view.outcome === 'EXEMPT' || checkedAfterCutoff) {
        finalizeView(ctx, view);
      } else if (now >= holdAt) {
        if (view.outcome !== 'HOLD') markHold(ctx, view);
        const row = getRow(ctx.db, member.id, day);
        if (row?.holdSince != null && now - row.holdSince >= holdEscalateMs && row.holdAlertedAt === null) {
          alertAdmins(
            ctx,
            `hold-escalate:${member.id}:${day}`,
            `보류 24시간 초과: ${member.handle} ${formatDay(day)} → /관리 보정 으로 결정 필요`,
          );
          ctx.db
            .update(dailyResults)
            .set({ holdAlertedAt: now })
            .where(and(eq(dailyResults.memberId, member.id), eq(dailyResults.day, day)))
            .run();
        }
      } else {
        waiting++;
        // 마감 이후 확인이 아직이면 바로 확인하도록 앞당긴다
        if (state && state.nextCheckAt > now) {
          ctx.db.update(syncStates).set({ nextCheckAt: now }).where(eq(syncStates.memberId, member.id)).run();
        }
      }
    }
  });
  if (waiting > 0) return false;

  const after = dayViewsForAll(ctx, day);
  const held = after.filter((v) => !v.view.finalized);
  postDailyNotice(ctx, day, after);
  updateDailyNotice(ctx, day, after);
  return held.length === 0;
}

type ViewList = ReturnType<typeof dayViewsForAll>;

/** 등록 순서 (v1 공지와 같은 순서) */
function byRegistration(xs: ViewList): ViewList {
  return [...xs].sort((a, b) => a.member.id - b.member.id);
}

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

function postDailyNotice(ctx: AppContext, day: Day, views: ViewList): void {
  const sorted = byRegistration(views);
  const held = sorted.filter((v) => !v.view.finalized);
  const timestamp = toIso(ctx.clock.now());
  const posted = enqueueNotice(
    ctx,
    `daily:${day}`,
    ctx.config.discord.noticeChannelId,
    dailyNotice({ day, entries: sorted.map(toEntry), timestamp }),
  );
  if (posted && held.length > 0) {
    setKv(ctx, `daily:holds:${day}`, JSON.stringify(held.map((v) => v.member.id)));
    setKv(ctx, `daily:posted-at:${day}`, timestamp);
    alertAdmins(
      ctx,
      `hold:${day}`,
      `${formatDay(day)} 결과 보류 ${held.length}명: ${held.map((v) => v.member.handle).join(', ')} (solved.ac 확인 실패)`,
    );
  }
}

/**
 * 보류가 풀리면 따로 공지하지 않고 원래 일일 공지 메시지를 고친다.
 * 보류가 여러 명이면 풀릴 때마다 고치고, 꼬리말 시각은 처음 공지한 시각을 그대로 둔다.
 */
function updateDailyNotice(ctx: AppContext, day: Day, views: ViewList): void {
  const raw = getKv(ctx, `daily:holds:${day}`);
  if (!raw) return;
  const before = JSON.parse(raw) as number[];
  if (before.length === 0) return;
  const stillHeld = views.filter((v) => !v.view.finalized).map((v) => v.member.id);
  if (stillHeld.length >= before.length) return;
  const version = Number(getKv(ctx, `daily:version:${day}`) ?? '0') + 1;
  const timestamp = getKv(ctx, `daily:posted-at:${day}`) ?? toIso(ctx.clock.now());
  enqueueNoticeEdit(
    ctx,
    `daily:${day}`,
    `daily:${day}:edit${version}`,
    ctx.config.discord.noticeChannelId,
    dailyNotice({ day, entries: byRegistration(views).map(toEntry), timestamp }),
  );
  setKv(ctx, `daily:version:${day}`, String(version));
  setKv(ctx, `daily:holds:${day}`, JSON.stringify(stillHeld));
}
