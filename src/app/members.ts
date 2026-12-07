// 회원 등록·상태 관리 (기획서 U-01, A-10, M-06)
// 본인 인증은 하지 않는다 (8장 8번 결정: 인증 없음). 핸들 존재만 solved.ac로 확인한다.

import { and, asc, eq, isNull } from 'drizzle-orm';
import { addDays, formatDay, studyDayOf, type Day } from '../domain/time.js';
import { tierName } from '../domain/tier.js';
import {
  dutyPeriods,
  members,
  profiles,
  syncStates,
  tierObservations,
  type DutyPeriod,
  type Member,
} from '../infra/db/schema.js';
import type { Db } from '../infra/db/client.js';
import { bojHandleOf, SolvedAcError, type SolvedAcApi, type SolvedUser } from '../infra/solvedac/types.js';
import { audit } from './audit.js';
import type { AppContext } from './context.js';
import { alertAdmins } from './outbox.js';

export const STATUS_LABEL: Record<Member['status'], string> = {
  ACTIVE: '활동',
  LEFT: '탈퇴',
  KICKED: '퇴출',
  BANNED: '영구 퇴출',
};

export function handleKeyOf(handle: string): string {
  return handle.trim().toLowerCase();
}

export function memberByDiscordId(db: Db, discordId: string): Member | null {
  return db.select().from(members).where(eq(members.discordId, discordId)).get() ?? null;
}

export function memberByHandle(db: Db, handle: string): Member | null {
  return (
    db
      .select()
      .from(members)
      .where(eq(members.handleKey, handleKeyOf(handle)))
      .get() ?? null
  );
}

export function allMembers(db: Db): Member[] {
  return db.select().from(members).orderBy(asc(members.handleKey)).all();
}

export function periodsByMember(db: Db): Map<number, DutyPeriod[]> {
  const map = new Map<number, DutyPeriod[]>();
  for (const p of db.select().from(dutyPeriods).all()) {
    const list = map.get(p.memberId) ?? [];
    list.push(p);
    map.set(p.memberId, list);
  }
  return map;
}

export function periodsOf(db: Db, memberId: number): DutyPeriod[] {
  return db.select().from(dutyPeriods).where(eq(dutyPeriods.memberId, memberId)).all();
}

/** 의무 기간에 포함되는 날인지 (시즌 여부는 따로 확인) */
export function inDutyPeriod(periods: readonly DutyPeriod[], day: Day): boolean {
  return periods.some((p) => p.startDay <= day && (p.endDay === null || day <= p.endDay));
}

/** 마지막 의무일 이후 며칠까지 동기화를 계속할지 (확정 대기) */
export function hasOpenOrRecentDuty(periods: readonly DutyPeriod[], today: Day): boolean {
  return periods.some((p) => p.endDay === null || p.endDay >= addDays(today, -3));
}

export function requestSync(ctx: AppContext, memberId: number): void {
  const now = ctx.clock.now();
  ctx.db
    .update(syncStates)
    .set({ requestedAt: now, nextCheckAt: now })
    .where(eq(syncStates.memberId, memberId))
    .run();
}

// ---------------------------------------------------------------------------
// 등록

export type RegisterResult =
  { ok: true; member: Member; user: SolvedUser; firstDutyDay: Day } | { ok: false; error: string };

const HANDLE_RE = /^[^\s/?#%\\]{1,64}$/;

export async function registerMember(
  ctx: AppContext,
  solved: SolvedAcApi,
  discordId: string,
  handleInput: string,
): Promise<RegisterResult> {
  const handle = handleInput.trim();
  if (!HANDLE_RE.test(handle)) return { ok: false, error: '핸들 형식이 올바르지 않아요.' };

  const existing = memberByDiscordId(ctx.db, discordId);
  if (existing) {
    if (existing.status === 'ACTIVE')
      return { ok: false, error: `이미 ${existing.handle} 핸들로 등록되어 있어요.` };
    if (existing.status === 'BANNED') return { ok: false, error: '영구 퇴출된 계정이라 등록할 수 없어요.' };
    return { ok: false, error: '이전에 등록한 기록이 있어요. 관리자에게 복귀 처리를 요청해 주세요.' };
  }
  const taken = memberByHandle(ctx.db, handle);
  if (taken) {
    return {
      ok: false,
      error:
        taken.status === 'BANNED'
          ? '영구 퇴출된 핸들이라 등록할 수 없어요.'
          : '이미 다른 회원이 등록한 핸들이에요.',
    };
  }

  let user: SolvedUser;
  try {
    user = await solved.getUser(handle);
  } catch (e) {
    if (e instanceof SolvedAcError && e.kind === 'NOT_FOUND')
      return { ok: false, error: `solved.ac에서 '${handle}' 핸들을 찾을 수 없어요.` };
    ctx.log.warn({ err: e }, '등록 중 solved.ac 오류');
    return { ok: false, error: 'solved.ac가 응답하지 않아요. 잠시 후 다시 시도해 주세요.' };
  }

  const sameAccount = ctx.db.select().from(members).where(eq(members.solvedacId, user.id)).get();
  if (sameAccount) {
    return {
      ok: false,
      error:
        sameAccount.status === 'BANNED'
          ? '영구 퇴출된 solved.ac 계정이라 등록할 수 없어요.'
          : '이 solved.ac 계정은 이미 다른 회원으로 등록되어 있어요.',
    };
  }
  // 핸들 확인 중에 다른 요청이 먼저 등록했을 수 있으므로 다시 확인
  if (memberByDiscordId(ctx.db, discordId) || memberByHandle(ctx.db, user.handle)) {
    return { ok: false, error: '이미 등록된 계정이나 핸들이에요.' };
  }

  const now = ctx.clock.now();
  // 의무 시작일: 등록 시점이 속한 스터디 날짜의 다음 날 (8장 14번)
  const firstDutyDay = addDays(studyDayOf(now), 1);
  const tier = user.tier ?? 0;
  const member = ctx.db.transaction((tx) => {
    const m = tx
      .insert(members)
      .values({
        discordId,
        handle: user.handle,
        handleKey: handleKeyOf(user.handle),
        solvedacId: user.id,
        joinedAt: now,
        baselineAt: now,
      })
      .returning()
      .get();
    tx.insert(dutyPeriods).values({ memberId: m.id, startDay: firstDutyDay, endDay: null }).run();
    tx.insert(profiles)
      .values({
        memberId: m.id,
        tier,
        rating: user.rating,
        solvedCount: user.solvedCount,
        syncedAt: now,
        profileImageUrl: user.profileImageUrl ?? null,
        bojHandle: bojHandleOf(user),
      })
      .run();
    tx.insert(tierObservations).values({ memberId: m.id, at: now, tier, source: 'PROFILE' }).run();
    tx.insert(syncStates).values({ memberId: m.id, lastCheckedAt: now, nextCheckAt: now }).run();
    return m;
  });
  ctx.log.info({ memberId: member.id, handle: member.handle, tier: tierName(tier) }, '회원 등록');
  return { ok: true, member, user, firstDutyDay };
}

// ---------------------------------------------------------------------------
// 탈퇴·퇴출·복귀

function closeOpenPeriod(db: Db, memberId: number, endDay: Day): void {
  db.update(dutyPeriods)
    .set({ endDay })
    .where(and(eq(dutyPeriods.memberId, memberId), isNull(dutyPeriods.endDay)))
    .run();
}

/** 서버 탈퇴: 나간 시점이 속한 스터디 날짜까지 의무, 다음 날부터 제외 (3.1절) */
export function markLeft(ctx: AppContext, member: Member, at: number, note = ''): void {
  if (member.status !== 'ACTIVE') return;
  const lastDay = studyDayOf(at);
  ctx.db.transaction((tx) => {
    tx.update(members).set({ status: 'LEFT', leftAt: at }).where(eq(members.id, member.id)).run();
    closeOpenPeriod(ctx.db, member.id, lastDay);
  });
  alertAdmins(
    ctx,
    `left:${member.id}:${at}`,
    `서버 탈퇴: ${member.handle} (${formatDay(addDays(lastDay, 1))}부터 의무 제외)${note}`,
  );
}

/** 이보다 많이(그리고 이 비율 이상) 사라졌으면 설정 문제로 보고 자동 처리하지 않는다 */
const RECONCILE_MIN_COUNT = 5;
const RECONCILE_MAX_RATIO = 0.2;

/**
 * 봇이 꺼져 있는 동안 서버를 나간 회원을 탈퇴로 반영한다 (A-10).
 * 활동 회원이 한꺼번에 많이 사라졌으면 GUILD_ID 오설정이나 디스코드 오류일 수 있으므로
 * 처리하지 않고 관리자에게 알린다.
 */
export function reconcileLeft(
  ctx: AppContext,
  presentIds: ReadonlySet<string>,
): { left: number; suspicious: boolean } {
  const active = ctx.db.select().from(members).where(eq(members.status, 'ACTIVE')).all();
  const missing = active.filter((m) => !presentIds.has(m.discordId));
  if (missing.length > RECONCILE_MIN_COUNT && missing.length > active.length * RECONCILE_MAX_RATIO) {
    alertAdmins(
      ctx,
      `reconcile-guard:${studyDayOf(ctx.clock.now())}`,
      `봇 시작 시 서버에서 활동 회원 ${missing.length}명(전체 ${active.length}명)을 찾지 못해 탈퇴 처리를 하지 않았어요. GUILD_ID와 SERVER MEMBERS INTENT 설정을 확인해 주세요. (예: ${missing
        .slice(0, 5)
        .map((m) => m.handle)
        .join(', ')})`,
    );
    return { left: 0, suspicious: true };
  }
  for (const m of missing) markLeft(ctx, m, ctx.clock.now(), ' (봇 시작 시 확인)');
  return { left: missing.length, suspicious: false };
}

export function kickMember(
  ctx: AppContext,
  actorId: string,
  member: Member,
  reason: string,
  permanent: boolean,
): { lastDutyDay: Day } {
  const now = ctx.clock.now();
  const lastDay = studyDayOf(now);
  const status = permanent ? 'BANNED' : 'KICKED';
  ctx.db.transaction((tx) => {
    tx.update(members).set({ status, leftAt: now }).where(eq(members.id, member.id)).run();
    closeOpenPeriod(ctx.db, member.id, lastDay);
  });
  audit(
    ctx,
    actorId,
    permanent ? 'member.ban' : 'member.kick',
    `member:${member.id}`,
    { status: member.status },
    {
      status,
      reason,
      lastDutyDay: lastDay,
    },
  );
  return { lastDutyDay: lastDay };
}

/** 복귀: 다음 스터디 날짜부터 다시 의무 */
export function restoreMember(ctx: AppContext, actorId: string, member: Member): { firstDutyDay: Day } {
  const now = ctx.clock.now();
  const firstDutyDay = addDays(studyDayOf(now), 1);
  ctx.db.transaction((tx) => {
    closeOpenPeriod(ctx.db, member.id, studyDayOf(now));
    tx.update(members).set({ status: 'ACTIVE', leftAt: null }).where(eq(members.id, member.id)).run();
    tx.insert(dutyPeriods).values({ memberId: member.id, startDay: firstDutyDay, endDay: null }).run();
    tx.update(syncStates)
      .set({ nextCheckAt: now, failCount: 0 })
      .where(eq(syncStates.memberId, member.id))
      .run();
  });
  audit(
    ctx,
    actorId,
    'member.restore',
    `member:${member.id}`,
    { status: member.status },
    { status: 'ACTIVE', firstDutyDay },
  );
  return { firstDutyDay };
}

export async function changeHandle(
  ctx: AppContext,
  solved: SolvedAcApi,
  actorId: string,
  member: Member,
  newHandle: string,
): Promise<{ ok: true; handle: string; sameAccount: boolean } | { ok: false; error: string }> {
  const handle = newHandle.trim();
  if (!HANDLE_RE.test(handle)) return { ok: false, error: '핸들 형식이 올바르지 않아요.' };
  const taken = memberByHandle(ctx.db, handle);
  if (taken && taken.id !== member.id) return { ok: false, error: '이미 다른 회원이 쓰는 핸들이에요.' };
  let user: SolvedUser;
  try {
    user = await solved.getUser(handle);
  } catch (e) {
    if (e instanceof SolvedAcError && e.kind === 'NOT_FOUND')
      return { ok: false, error: `solved.ac에서 '${handle}' 핸들을 찾을 수 없어요.` };
    return { ok: false, error: 'solved.ac가 응답하지 않아요. 잠시 후 다시 시도해 주세요.' };
  }
  const other = ctx.db.select().from(members).where(eq(members.solvedacId, user.id)).get();
  if (other && other.id !== member.id)
    return { ok: false, error: '이 solved.ac 계정은 다른 회원으로 등록되어 있어요.' };

  const now = ctx.clock.now();
  const sameAccount = member.solvedacId === user.id;
  ctx.db
    .update(members)
    .set({
      handle: user.handle,
      handleKey: handleKeyOf(user.handle),
      solvedacId: user.id,
      handleOk: true,
      // 다른 solved.ac 계정으로 바뀌면 그 계정의 과거 풀이는 기준선으로 본다
      ...(sameAccount ? {} : { baselineAt: now }),
    })
    .where(eq(members.id, member.id))
    .run();
  ctx.db
    .update(syncStates)
    .set({ requestedAt: now, nextCheckAt: now, failCount: 0 })
    .where(eq(syncStates.memberId, member.id))
    .run();
  audit(
    ctx,
    actorId,
    'member.handle',
    `member:${member.id}`,
    { handle: member.handle, solvedacId: member.solvedacId },
    {
      handle: user.handle,
      solvedacId: user.id,
    },
  );
  return { ok: true, handle: user.handle, sameAccount };
}
