// 회원 명령어 (기획서 부록 A.1, 생김새는 v1 백조봇을 따름). 조회는 DB만 읽고 바로 응답한다.
// solved.ac는 등록할 때만 직접 확인하고, /스트릭 즉시 확인은 작업 루프에 요청만 남긴다.

import {
  ActionRowBuilder,
  ModalBuilder,
  TextInputBuilder,
  TextInputStyle,
  type ChatInputCommandInteraction,
  type Interaction,
  type ModalSubmitInteraction,
} from 'discord.js';
import { eq } from 'drizzle-orm';
import { DATE_FORMAT_ERROR } from '../domain/format.js';
import { minLevelFor } from '../domain/rules.js';
import { formatHHmm, MINUTE_MS, parseHHmm, studyDayOf, weekStartOf } from '../domain/time.js';
import { members, profiles, syncStates, type Member } from '../infra/db/schema.js';
import { memberBills, memberWeekFine, seasonTotals, weekTable } from '../app/fines.js';
import { memberByDiscordId, periodsOf, registerMember, requestSync } from '../app/members.js';
import { memberDayView, memberWeekViews } from '../app/results.js';
import { relevantSeason, seasonForDay } from '../app/seasons.js';
import { TIER_RULES, UNRATED_MIN_LEVEL } from '../config/study-rules.js';
import type { BotDeps } from './deps.js';
import { isAdmin } from './deps.js';
import {
  nonDutyReason,
  renderInfo,
  renderMyFine,
  renderRecord,
  renderRegistered,
  renderRemind,
  renderStreak,
  renderTierLimit,
  seasonFinePages,
  weekFinePages,
  type Requester,
} from './render.js';
import { cooldownText, EPHEMERAL, resolveDateOption } from './ui.js';

const REGISTER_MODAL = 'register';

/** 꼬리말 "○○님이 요청"의 ○○: 디스코드 사용자명 (v1과 같음) */
export function requesterOf(i: Interaction): Requester {
  return { name: i.user.username, avatar: i.user.displayAvatarURL() };
}

async function rejectWithCooldown(
  deps: BotDeps,
  i: ChatInputCommandInteraction | ModalSubmitInteraction,
  name: string,
  ms: number,
): Promise<boolean> {
  if (isAdmin(i, deps.ctx.config.discord.adminRoleId)) return false;
  const left = deps.cooldowns.hit(name, i.user.id, ms, deps.ctx.clock.now());
  if (left > 0) {
    await i.reply({ content: cooldownText(left), flags: EPHEMERAL });
    return true;
  }
  return false;
}

function lookupTarget(
  deps: BotDeps,
  i: ChatInputCommandInteraction,
): { member: Member | null; self: boolean; name: string } {
  const user = i.options.getUser('유저') ?? i.user;
  return {
    member: memberByDiscordId(deps.ctx.db, user.id),
    self: user.id === i.user.id,
    name: user.displayName,
  };
}

async function notRegistered(i: ChatInputCommandInteraction, self: boolean, name: string): Promise<void> {
  await i.reply({
    content: self
      ? '아직 등록하지 않았어요. /등록 으로 먼저 등록해 주세요.'
      : `${name}님은 등록된 회원이 아니에요.`,
    flags: EPHEMERAL,
  });
}

/** 지금 적용되는 최소 난이도: 오늘이 의무일이면 오늘 판정 기준(완화 포함), 아니면 현재 티어로 */
function currentMinLevel(
  deps: BotDeps,
  member: Member,
  tier: number | null,
): { minLevel: number; base: number } {
  const base = minLevelFor(tier ?? 0, TIER_RULES, UNRATED_MIN_LEVEL);
  const view = memberDayView(deps.ctx, member, studyDayOf(deps.ctx.clock.now()));
  return { minLevel: view?.minLevel ?? base, base };
}

// ---------------------------------------------------------------------------
// /등록

export async function cmdRegister(deps: BotDeps, i: ChatInputCommandInteraction): Promise<void> {
  const existing = memberByDiscordId(deps.ctx.db, i.user.id);
  if (existing?.status === 'ACTIVE') {
    await i.reply({ content: `이미 ${existing.handle} 핸들로 등록되어 있어요.`, flags: EPHEMERAL });
    return;
  }
  const modal = new ModalBuilder()
    .setCustomId(REGISTER_MODAL)
    .setTitle('백조 스터디 등록')
    .addComponents(
      new ActionRowBuilder<TextInputBuilder>().addComponents(
        new TextInputBuilder()
          .setCustomId('handle')
          .setLabel('solved.ac(백준) 핸들')
          .setStyle(TextInputStyle.Short)
          .setRequired(true)
          .setMaxLength(64),
      ),
    );
  await i.showModal(modal);
}

export async function submitRegister(deps: BotDeps, i: ModalSubmitInteraction): Promise<void> {
  if (await rejectWithCooldown(deps, i, '등록', MINUTE_MS)) return;
  await i.deferReply({ flags: EPHEMERAL });
  const r = await registerMember(deps.ctx, deps.solved, i.user.id, i.fields.getTextInputValue('handle'));
  if (!r.ok) {
    await i.editReply(r.error);
    return;
  }
  const hasSeason = (seasonForDay(deps.ctx.db, r.firstDutyDay) ?? relevantSeason(deps.ctx)) !== null;
  await i.editReply({
    embeds: [
      renderRegistered({
        member: r.member,
        tier: r.user.tier,
        minLevel: minLevelFor(r.user.tier ?? 0, TIER_RULES, UNRATED_MIN_LEVEL),
        firstDutyDay: r.firstDutyDay,
        hasSeason,
        requester: requesterOf(i),
        now: deps.ctx.clock.now(),
        icon: (t) => deps.tierEmojis.get(t),
      }),
    ],
  });
}

export function isRegisterModal(customId: string): boolean {
  return customId === REGISTER_MODAL;
}

// ---------------------------------------------------------------------------
// /정보

/** 서버 닉네임 (없으면 디스코드 표시 이름) */
function nicknameOf(gm: unknown, fallback: string): string {
  if (gm && typeof gm === 'object') {
    const m = gm as { displayName?: unknown; nick?: unknown };
    if (typeof m.displayName === 'string' && m.displayName) return m.displayName;
    if (typeof m.nick === 'string' && m.nick) return m.nick;
  }
  return fallback;
}

export async function cmdInfo(deps: BotDeps, i: ChatInputCommandInteraction): Promise<void> {
  const { member, self, name } = lookupTarget(deps, i);
  if (!member) return notRegistered(i, self, name);
  const { ctx } = deps;
  const profile = ctx.db.select().from(profiles).where(eq(profiles.memberId, member.id)).get();
  // 누적 벌금: 이번 시즌에 정산된 주의 합계
  const season = relevantSeason(ctx);
  const seasonFine = season ? (seasonTotals(ctx.db, season).get(member.id)?.total ?? 0) : 0;
  const target = i.options.getUser('유저') ?? i.user;
  const targetMember = i.options.getMember('유저') ?? (target.id === i.user.id ? i.member : null);
  await i.reply({
    embeds: [
      renderInfo({
        member,
        nickname: nicknameOf(targetMember, target.displayName),
        bojHandle: profile?.bojHandle ?? null,
        profileImageUrl: profile?.profileImageUrl ?? null,
        tier: profile?.tier ?? null,
        rating: profile?.rating ?? null,
        solvedCount: profile?.solvedCount ?? null,
        minLevel: currentMinLevel(deps, member, profile?.tier ?? null).minLevel,
        seasonFine,
        requester: requesterOf(i),
        now: ctx.clock.now(),
        icon: (t) => deps.tierEmojis.get(t),
      }),
    ],
  });
}

// ---------------------------------------------------------------------------
// /스트릭

async function waitForCheck(
  deps: BotDeps,
  memberId: number,
  since: number,
  timeoutMs: number,
): Promise<'done' | 'error' | 'timeout'> {
  const end = Date.now() + timeoutMs;
  while (Date.now() < end) {
    const st = deps.ctx.db.select().from(syncStates).where(eq(syncStates.memberId, memberId)).get();
    if ((st?.lastCheckedAt ?? 0) >= since) return 'done';
    if ((st?.lastErrorAt ?? 0) >= since) return 'error';
    await new Promise((r) => setTimeout(r, 1000));
  }
  return 'timeout';
}

export async function cmdStreak(deps: BotDeps, i: ChatInputCommandInteraction): Promise<void> {
  const { member, self, name } = lookupTarget(deps, i);
  if (!member) return notRegistered(i, self, name);
  const { ctx } = deps;
  const now = ctx.clock.now();
  const date = resolveDateOption(i.options.getString('날짜'), now);
  if (!date.ok) {
    await i.reply({ content: DATE_FORMAT_ERROR, flags: EPHEMERAL });
    return;
  }
  const day = date.day;
  const embed = (note?: string) =>
    renderStreak({
      member,
      day,
      view: memberDayView(ctx, member, day),
      nonDuty: nonDutyReason(day, seasonForDay(ctx.db, day), periodsOf(ctx.db, member.id), member),
      requester: requesterOf(i),
      now: ctx.clock.now(),
      ...(note ? { note } : {}),
    });

  // 본인·오늘이면 solved.ac를 바로 다시 확인한다 (쿨타임 5분)
  if (self && day === studyDayOf(now) && member.status === 'ACTIVE') {
    const left = isAdmin(i, ctx.config.discord.adminRoleId)
      ? 0
      : deps.cooldowns.hit('스트릭-확인', i.user.id, ctx.config.sync.selfCheckCooldownMs, now);
    if (left === 0) {
      await i.deferReply();
      await i.editReply('🔄 solved.ac에서 확인 중이에요...');
      const since = ctx.clock.now();
      requestSync(ctx, member.id);
      const r = await waitForCheck(deps, member.id, since, 25_000);
      const note =
        r === 'error'
          ? '⚠️ solved.ac 확인에 실패해서 저장된 결과예요.'
          : r === 'timeout'
            ? '🔄 아직 확인 중이에요. 잠시 후 다시 확인해 주세요.'
            : undefined;
      await i.editReply({ content: '', embeds: [embed(note)] });
      return;
    }
    await i.reply({ embeds: [embed(`(바로 다시 확인은 ${cooldownText(left)})`)] });
    return;
  }
  await i.reply({ embeds: [embed()] });
}

// ---------------------------------------------------------------------------
// /기록

export async function cmdRecord(deps: BotDeps, i: ChatInputCommandInteraction): Promise<void> {
  if (await rejectWithCooldown(deps, i, '기록', 10_000)) return;
  const { member, self, name } = lookupTarget(deps, i);
  if (!member) return notRegistered(i, self, name);
  const date = resolveDateOption(i.options.getString('날짜'), deps.ctx.clock.now());
  if (!date.ok) {
    await i.reply({ content: DATE_FORMAT_ERROR, flags: EPHEMERAL });
    return;
  }
  const ws = weekStartOf(date.day);
  const fine = memberWeekFine(deps.ctx, member, ws);
  await i.reply({
    embeds: [
      renderRecord({
        member,
        days: memberWeekViews(deps.ctx, member, ws),
        fine: { amount: fine.amount, settled: fine.settled },
        requester: requesterOf(i),
        now: deps.ctx.clock.now(),
      }),
    ],
  });
}

// ---------------------------------------------------------------------------
// /벌금

export async function cmdFine(deps: BotDeps, i: ChatInputCommandInteraction): Promise<void> {
  if (await rejectWithCooldown(deps, i, '벌금', 10_000)) return;
  const { ctx } = deps;
  const now = ctx.clock.now();
  const date = resolveDateOption(i.options.getString('날짜'), now);
  if (!date.ok) {
    await i.reply({ content: DATE_FORMAT_ERROR, flags: EPHEMERAL });
    return;
  }
  const scope = i.options.getString('범위') ?? 'me';
  const ws = weekStartOf(date.day);
  const requester = requesterOf(i);
  const season = seasonForDay(ctx.db, date.day) ?? relevantSeason(ctx);

  if (scope === 'me') {
    const member = memberByDiscordId(ctx.db, i.user.id);
    if (!member) return notRegistered(i, true, '');
    const w = memberWeekFine(ctx, member, ws);
    const bills = season ? memberBills(ctx.db, member.id, weekStartOf(season.startDay), season.endDay) : [];
    await i.reply({
      embeds: [
        renderMyFine({
          member,
          seasonName: season?.name ?? null,
          seasonTotal: bills.reduce((s, b) => s + b.amount, 0),
          week: {
            weekStart: ws,
            amount: w.amount,
            settled: w.settled,
            isCurrent: ws === weekStartOf(studyDayOf(now)),
          },
          bills: [...bills].reverse(),
          requester,
          now,
        }),
      ],
      flags: EPHEMERAL,
    });
    return;
  }

  if (scope === 'week') {
    const t = weekTable(ctx, ws);
    const rows = [...t.rows]
      .sort((a, b) => a.member.id - b.member.id)
      .map((r) => ({ handle: r.member.handle, amount: r.amount }));
    await i.reply(deps.pagers.create(i.user.id, weekFinePages(ws, rows, t.settled, requester, now), now));
    return;
  }

  if (!season) {
    await i.reply({ content: '시즌이 없어요.', flags: EPHEMERAL });
    return;
  }
  const rows = [...seasonTotals(ctx.db, season).values()].map((x) => ({
    handle: x.member.handle,
    total: x.total,
  }));
  await i.reply(deps.pagers.create(i.user.id, seasonFinePages(season.name, rows, requester, now), now));
}

// ---------------------------------------------------------------------------
// /알림설정

export async function cmdRemind(deps: BotDeps, i: ChatInputCommandInteraction): Promise<void> {
  if (await rejectWithCooldown(deps, i, '알림설정', 10_000)) return;
  const member = memberByDiscordId(deps.ctx.db, i.user.id);
  if (!member || member.status !== 'ACTIVE') {
    await i.reply({ content: '활동 중인 회원만 설정할 수 있어요.', flags: EPHEMERAL });
    return;
  }
  const input = i.options.getString('시각', true).trim();
  let hhmm: string | null;
  if (['끄기', '해제', 'off', '없음'].includes(input.toLowerCase())) {
    hhmm = null;
  } else {
    const t = parseHHmm(input);
    if (!t) {
      await i.reply({ content: '시각 형식을 알 수 없어요. 예: 22:00, 23:30, 끄기', flags: EPHEMERAL });
      return;
    }
    hhmm = formatHHmm(t.hh, t.mm);
  }
  deps.ctx.db.update(members).set({ remindTime: hhmm }).where(eq(members.id, member.id)).run();
  await i.reply({
    embeds: [renderRemind(member, hhmm, requesterOf(i), deps.ctx.clock.now())],
    flags: EPHEMERAL,
  });
}

// ---------------------------------------------------------------------------
// /풀이제한 (나만 보기): 지금 내 최소 난이도

export async function cmdTierLimit(deps: BotDeps, i: ChatInputCommandInteraction): Promise<void> {
  if (await rejectWithCooldown(deps, i, '풀이제한', 10_000)) return;
  const member = memberByDiscordId(deps.ctx.db, i.user.id);
  if (!member) return notRegistered(i, true, '');
  const tier =
    deps.ctx.db.select().from(profiles).where(eq(profiles.memberId, member.id)).get()?.tier ?? null;
  const { minLevel, base } = currentMinLevel(deps, member, tier);
  await i.reply({
    embeds: [
      renderTierLimit({
        member,
        tier,
        minLevel,
        baseMinLevel: base,
        rule: tier !== null && tier > 0 ? (TIER_RULES.find((r) => r.tier === tier) ?? null) : null,
        requester: requesterOf(i),
        now: deps.ctx.clock.now(),
        icon: (t) => deps.tierEmojis.get(t),
      }),
    ],
    flags: EPHEMERAL,
  });
}
