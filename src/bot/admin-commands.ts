// 관리자 명령어 (기획서 부록 A.2). 응답은 나만 보기, 모든 변경은 변경 이력(audit_log)에 남는다.

import { AttachmentBuilder, type ChatInputCommandInteraction } from 'discord.js';
import { eq, isNotNull } from 'drizzle-orm';
import { formatWon } from '../domain/fine.js';
import { DATE_FORMAT_ERROR } from '../domain/format.js';
import { OUTCOME_LABEL, type FinalOutcome } from '../domain/rules.js';
import { levelName, parseLevelInput } from '../domain/tier.js';
import {
  addDays,
  diffDays,
  formatDayDots,
  parseFutureDateInput,
  studyDayOf,
  weekStartOf,
  type Day,
} from '../domain/time.js';
import {
  members,
  syncStates,
  type Member,
  type MemberStatus,
  type ExemptionStatus,
  type Season,
} from '../infra/db/schema.js';
import {
  cancelExemption,
  createExemption,
  describeExemption,
  listExemptions,
  STATUS_LABEL as EXEMPTION_STATUS_LABEL,
} from '../app/exemptions.js';
import { billsBetween } from '../app/fines.js';
import {
  allMembers,
  changeHandle,
  kickMember,
  memberByDiscordId,
  periodsByMember,
  requestSync,
  restoreMember,
  STATUS_LABEL,
} from '../app/members.js';
import { overrideAll, overrideResult } from '../app/overrides.js';
import { createSeason, getSeason, listSeasons, relevantSeason, updateSeason } from '../app/seasons.js';
import { isAdmin, type BotDeps } from './deps.js';
import { EPHEMERAL, resolveDateOption } from './ui.js';
import { requesterOf } from './member-commands.js';
import { exemptionLine, listPages, memberLine, seasonLine } from './render.js';

type Reply = (content: string) => Promise<unknown>;

function parseDay(input: string | null, now: number): Day | null | 'invalid' {
  if (input === null) return null;
  const r = parseFutureDateInput(input, now);
  return r.ok ? r.day : 'invalid';
}

function targetSeason(deps: BotDeps, id: number | null): Season | null {
  return id !== null ? getSeason(deps.ctx.db, id) : relevantSeason(deps.ctx);
}

function memberOf(deps: BotDeps, i: ChatInputCommandInteraction, required: true): Member | null;
function memberOf(deps: BotDeps, i: ChatInputCommandInteraction, required: false): Member | null | undefined;
function memberOf(
  deps: BotDeps,
  i: ChatInputCommandInteraction,
  required: boolean,
): Member | null | undefined {
  const user = i.options.getUser('유저', required);
  if (!user) return undefined;
  return memberByDiscordId(deps.ctx.db, user.id);
}

export async function cmdAdmin(deps: BotDeps, i: ChatInputCommandInteraction): Promise<void> {
  if (!isAdmin(i, deps.ctx.config.discord.adminRoleId)) {
    await i.reply({ content: '관리자만 사용할 수 있어요.', flags: EPHEMERAL });
    return;
  }
  const group = i.options.getSubcommandGroup(false);
  const sub = i.options.getSubcommand();
  const key = group ? `${group}.${sub}` : sub;
  const handler = HANDLERS[key];
  if (!handler) {
    await i.reply({ content: '알 수 없는 명령이에요.', flags: EPHEMERAL });
    return;
  }
  await handler(deps, i);
}

type Handler = (deps: BotDeps, i: ChatInputCommandInteraction) => Promise<void>;

const reply =
  (i: ChatInputCommandInteraction): Reply =>
  (content) =>
    i.reply({ content: content.slice(0, 2000), flags: EPHEMERAL });

// ---------------------------------------------------------------------------
// 시즌

const seasonCreate: Handler = async (deps, i) => {
  const now = deps.ctx.clock.now();
  const start = parseDay(i.options.getString('시작일', true), now);
  const end = parseDay(i.options.getString('종료일', true), now);
  const grace = parseDay(i.options.getString('벌금없는기간끝'), now);
  if (start === 'invalid' || end === 'invalid' || grace === 'invalid' || start === null || end === null)
    return void (await reply(i)(DATE_FORMAT_ERROR));
  const r = createSeason(deps.ctx, i.user.id, {
    name: i.options.getString('이름', true),
    startDay: start,
    endDay: end,
    graceEndDay: grace,
  });
  await reply(i)(r.ok ? `시즌을 만들었어요.\n${seasonLine(r.value, studyDayOf(now))}` : r.error);
};

const seasonUpdate: Handler = async (deps, i) => {
  const now = deps.ctx.clock.now();
  const id = i.options.getInteger('시즌', true);
  const before = getSeason(deps.ctx.db, id);
  if (!before) return void (await reply(i)('시즌을 찾을 수 없어요.'));
  const graceRaw = i.options.getString('벌금없는기간끝');
  const start = parseDay(i.options.getString('시작일'), now);
  const end = parseDay(i.options.getString('종료일'), now);
  const grace = graceRaw !== null && graceRaw.trim() === '없음' ? null : parseDay(graceRaw, now);
  if (start === 'invalid' || end === 'invalid' || grace === 'invalid')
    return void (await reply(i)(DATE_FORMAT_ERROR));
  const patch = {
    ...(i.options.getString('이름') ? { name: i.options.getString('이름', true) } : {}),
    ...(start ? { startDay: start } : {}),
    ...(end ? { endDay: end } : {}),
    ...(graceRaw !== null ? { graceEndDay: grace } : {}),
  };
  const today = studyDayOf(now);
  const touchesPast =
    (start && (start < today || before.startDay < today)) ||
    (end && end < today) ||
    (graceRaw !== null && before.startDay < today);
  const apply = (): string => {
    const r = updateSeason(deps.ctx, i.user.id, id, patch);
    return r.ok
      ? `시즌을 바꿨어요.\n전: ${seasonLine(r.value.before, today)}\n후: ${seasonLine(r.value.after, today)}`
      : r.error;
  };
  if (touchesPast) {
    await i.reply(
      deps.confirms.ask(
        i.user.id,
        `⚠️ 이미 지난 날짜에 영향을 주는 변경이에요. 확정된 결과와 정산된 벌금은 자동으로 바뀌지 않아요.\n현재: ${seasonLine(before, today)}\n적용할까요?`,
        apply,
        now,
      ),
    );
    return;
  }
  await reply(i)(apply());
};

const seasonList: Handler = async (deps, i) => {
  const now = deps.ctx.clock.now();
  const all = listSeasons(deps.ctx.db);
  const pages = listPages(
    { title: '시즌 목록', summary: `시즌: ${all.length}개`, requester: requesterOf(i), now },
    all.map((x) => seasonLine(x, studyDayOf(now))),
  );
  await i.reply({ ...deps.pagers.create(i.user.id, pages, now), flags: EPHEMERAL });
};

// ---------------------------------------------------------------------------
// 면제

const exemptionCreate: Handler = async (deps, i) => {
  const now = deps.ctx.clock.now();
  const start = parseDay(i.options.getString('시작일', true), now);
  const end = parseDay(i.options.getString('종료일', true), now);
  if (start === 'invalid' || end === 'invalid' || !start || !end)
    return void (await reply(i)(DATE_FORMAT_ERROR));
  const user = i.options.getUser('유저');
  const member = user ? memberByDiscordId(deps.ctx.db, user.id) : null;
  if (user && !member) return void (await reply(i)('등록된 회원이 아니에요.'));
  const levelRaw = i.options.getString('완화난이도');
  const level = levelRaw ? parseLevelInput(levelRaw) : null;
  if (levelRaw && level === null) return void (await reply(i)('완화 난이도를 알 수 없어요. 예: 브론즈 1'));
  const r = createExemption(deps.ctx, i.user.id, {
    memberId: member?.id ?? null,
    startDay: start,
    endDay: end,
    kind: i.options.getString('종류', true) as 'EXEMPT' | 'LOWER_LEVEL',
    reason: i.options.getString('사유', true),
    level,
  });
  await reply(i)(r.ok ? `등록했어요: ${describeExemption(r.value, member?.handle ?? null)}` : r.error);
};

const exemptionList: Handler = async (deps, i) => {
  const now = deps.ctx.clock.now();
  const status = (i.options.getString('상태') ?? 'APPROVED') as ExemptionStatus | 'ALL';
  const rows = listExemptions(deps.ctx.db, status === 'ALL' ? [] : [status], 100);
  const label = status === 'ALL' ? '전체' : EXEMPTION_STATUS_LABEL[status];
  const pages = listPages(
    { title: '면제 목록', summary: `${label}: ${rows.length}건`, requester: requesterOf(i), now },
    rows.map((r) => exemptionLine(r.e, r.handle, levelName)),
  );
  await i.reply({ ...deps.pagers.create(i.user.id, pages, now), flags: EPHEMERAL });
};

const exemptionCancel: Handler = async (deps, i) => {
  const r = cancelExemption(deps.ctx, i.user.id, i.options.getInteger('번호', true));
  if (!r.ok) return void (await reply(i)(r.error));
  const note = r.value.finalized.length
    ? `\n이미 확정된 날짜(${r.value.finalized.map(formatDayDots).join(', ')})의 결과는 그대로예요. 필요하면 /관리 보정 으로 바꿔 주세요.`
    : '';
  await reply(i)(`취소했어요: #${r.value.exemption.id}${note}`);
};

// ---------------------------------------------------------------------------
// 보정

function billText(b: { before: number; after: number } | null): string {
  if (!b) return '';
  return b.before === b.after
    ? ` · 벌금 변동 없음 (${formatWon(b.after)})`
    : ` · 벌금 ${formatWon(b.before)} → ${formatWon(b.after)}`;
}

const overrideCmd: Handler = async (deps, i) => {
  const now = deps.ctx.clock.now();
  const date = resolveDateOption(i.options.getString('날짜'), now);
  if (!date.ok) return void (await reply(i)(DATE_FORMAT_ERROR));
  const outcome = i.options.getString('결과', true) as FinalOutcome;
  const reason = i.options.getString('사유', true);
  const all = i.options.getBoolean('전체') ?? false;
  const user = i.options.getUser('유저');
  if (all && user) return void (await reply(i)('유저와 전체 중 하나만 정해 주세요.'));
  if (!all && !user) return void (await reply(i)('유저를 정하거나 전체를 선택해 주세요.'));
  if (all) {
    const periods = periodsByMember(deps.ctx.db);
    const count = allMembers(deps.ctx.db).filter((m) =>
      (periods.get(m.id) ?? []).some(
        (p) => p.startDay <= date.day && (p.endDay === null || date.day <= p.endDay),
      ),
    ).length;
    await i.reply(
      deps.confirms.ask(
        i.user.id,
        `${formatDayDots(date.day)} 의무 회원 ${count}명 전체를 **${OUTCOME_LABEL[outcome]}**(으)로 보정해요. 사유: ${reason}\n적용할까요?`,
        () => {
          const r = overrideAll(deps.ctx, i.user.id, date.day, outcome, reason);
          if (!r.ok) return r.error;
          const changed = r.value.filter((x) => x.bill && x.bill.before !== x.bill.after);
          return [
            `${formatDayDots(date.day)} ${r.value.length}명을 ${OUTCOME_LABEL[outcome]}(으)로 보정했어요.`,
            ...changed.slice(0, 30).map((x) => `${x.member.handle}${billText(x.bill)}`),
          ].join('\n');
        },
        now,
      ),
    );
    return;
  }
  const member = user ? memberByDiscordId(deps.ctx.db, user.id) : null;
  if (!member) return void (await reply(i)('등록된 회원이 아니에요.'));
  const r = overrideResult(deps.ctx, i.user.id, member, date.day, outcome, reason);
  if (!r.ok) return void (await reply(i)(r.error));
  const beforeLabel = OUTCOME_LABEL[r.value.before as keyof typeof OUTCOME_LABEL] ?? r.value.before;
  await reply(i)(
    `${member.handle} ${formatDayDots(date.day)}: ${beforeLabel} → **${OUTCOME_LABEL[outcome]}** (사유: ${reason})${billText(r.value.bill)}`,
  );
};

// ---------------------------------------------------------------------------
// 회원

const memberHandle: Handler = async (deps, i) => {
  const member = memberOf(deps, i, true);
  if (!member) return void (await reply(i)('등록된 회원이 아니에요.'));
  await i.deferReply({ flags: EPHEMERAL });
  const r = await changeHandle(deps.ctx, deps.solved, i.user.id, member, i.options.getString('새핸들', true));
  await i.editReply(
    r.ok
      ? `${member.handle} → **${r.handle}**${r.sameAccount ? ' (같은 solved.ac 계정)' : ' (다른 solved.ac 계정: 지금 이전 풀이는 기준선으로 처리)'}`
      : r.error,
  );
};

function kickHandler(permanent: boolean): Handler {
  return async (deps, i) => {
    const member = memberOf(deps, i, true);
    if (!member) return void (await reply(i)('등록된 회원이 아니에요.'));
    if (member.status === 'BANNED' || (!permanent && member.status === 'KICKED'))
      return void (await reply(i)(`${member.handle}는 이미 ${STATUS_LABEL[member.status]} 상태예요.`));
    const reason = i.options.getString('사유', true);
    const label = permanent ? '영구 퇴출' : '퇴출';
    await i.reply(
      deps.confirms.ask(
        i.user.id,
        `${member.handle}를 ${label}해요 (사유: ${reason}). 오늘까지 의무, 다음 날짜부터 제외돼요.${permanent ? ' 디스코드 계정과 핸들의 재등록이 막혀요.' : ''} 진행할까요?`,
        () => {
          const r = kickMember(deps.ctx, i.user.id, member, reason, permanent);
          return `${member.handle}를 ${label}했어요. ${formatDayDots(addDays(r.lastDutyDay, 1))}부터 의무 제외. 남은 벌금 처리는 운영진이 직접 해 주세요.`;
        },
        deps.ctx.clock.now(),
      ),
    );
  };
}

const memberRestore: Handler = async (deps, i) => {
  const member = memberOf(deps, i, true);
  if (!member) return void (await reply(i)('등록된 회원이 아니에요.'));
  if (member.status === 'ACTIVE') return void (await reply(i)('이미 활동 중이에요.'));
  const r = restoreMember(deps.ctx, i.user.id, member);
  await reply(i)(`${member.handle}를 복귀시켰어요. 의무 시작일: ${formatDayDots(r.firstDutyDay)}`);
};

const memberList: Handler = async (deps, i) => {
  const now = deps.ctx.clock.now();
  const status = (i.options.getString('상태') ?? 'ACTIVE') as MemberStatus | 'ALL';
  const periods = periodsByMember(deps.ctx.db);
  const list = allMembers(deps.ctx.db)
    .filter((m) => status === 'ALL' || m.status === status)
    .sort((a, b) => a.id - b.id);
  const label = status === 'ALL' ? '전체' : STATUS_LABEL[status];
  const pages = listPages(
    { title: '회원 목록', summary: `${label}: ${list.length}명`, requester: requesterOf(i), now },
    list.map((m) => memberLine(m, (periods.get(m.id) ?? []).map((p) => p.startDay).sort()[0] ?? null)),
  );
  await i.reply({
    ...deps.pagers.create(i.user.id, pages, now),
    flags: EPHEMERAL,
    allowedMentions: { parse: [] },
  });
};

// ---------------------------------------------------------------------------
// 동기화

const syncCmd: Handler = async (deps, i) => {
  const user = i.options.getUser('유저');
  const { ctx } = deps;
  if (user) {
    const member = memberByDiscordId(ctx.db, user.id);
    if (!member) return void (await reply(i)('등록된 회원이 아니에요.'));
    requestSync(ctx, member.id);
    return void (await reply(i)(`${member.handle} 확인을 요청했어요. 몇 초 안에 반영돼요.`));
  }
  const targets = ctx.db.select().from(members).where(eq(members.status, 'ACTIVE')).all();
  for (const m of targets) requestSync(ctx, m.id);
  await i.reply({
    content: `전체 ${targets.length}명 확인을 요청했어요. 호출 한도 안에서 차례로 처리해요.`,
    flags: EPHEMERAL,
  });
  const started = Date.now();
  while (Date.now() - started < 10 * 60_000) {
    await new Promise((r) => setTimeout(r, 5000));
    const left = ctx.db
      .select({ id: syncStates.memberId })
      .from(syncStates)
      .where(isNotNull(syncStates.requestedAt))
      .all().length;
    await i.editReply(`전체 확인 진행: ${targets.length - left} / ${targets.length}`).catch(() => undefined);
    if (left === 0) break;
  }
};

// ---------------------------------------------------------------------------
// 내보내기 (CSV: 핸들, 주차별 금액, 합계 — 납부 여부 열은 없음)

function csvCell(s: string): string {
  return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

export function buildFinesCsv(
  rows: Array<{ handle: string; weekStart: Day; amount: number }>,
  weeks: Day[],
): string {
  const handles = [...new Set(rows.map((r) => r.handle))].sort((a, b) => a.localeCompare(b));
  const amount = new Map(rows.map((r) => [`${r.handle}|${r.weekStart}`, r.amount]));
  const header = ['핸들', ...weeks.map((w) => `${w}~${addDays(w, 6)}`), '합계'];
  const lines = [header.map(csvCell).join(',')];
  for (const h of handles) {
    let total = 0;
    const cells = weeks.map((w) => {
      const a = amount.get(`${h}|${w}`);
      if (a === undefined) return '';
      total += a;
      return String(a);
    });
    lines.push([csvCell(h), ...cells, String(total)].join(','));
  }
  return '\uFEFF' + lines.join('\r\n') + '\r\n';
}

const exportCmd: Handler = async (deps, i) => {
  const now = deps.ctx.clock.now();
  const startRaw = parseDay(i.options.getString('시작일'), now);
  const endRaw = parseDay(i.options.getString('종료일'), now);
  if (startRaw === 'invalid' || endRaw === 'invalid') return void (await reply(i)(DATE_FORMAT_ERROR));
  let from: Day;
  let to: Day;
  if (startRaw && endRaw) {
    from = startRaw;
    to = endRaw;
  } else {
    const season = targetSeason(deps, i.options.getInteger('시즌'));
    if (!season)
      return void (await reply(i)('시즌을 찾을 수 없어요. 시즌 번호나 시작일·종료일을 정해 주세요.'));
    from = season.startDay;
    to = season.endDay;
  }
  if (from > to) return void (await reply(i)('시작일이 종료일보다 늦어요.'));
  const weeks: Day[] = [];
  for (let w = weekStartOf(from); w <= to && diffDays(w, from) < 400; w = addDays(w, 7)) weeks.push(w);
  const rows = billsBetween(deps.ctx.db, from, to).map(({ bill, member }) => ({
    handle: member.handle,
    weekStart: bill.weekStart,
    amount: bill.amount,
  }));
  const csv = buildFinesCsv(rows, weeks);
  await i.reply({
    content: `${formatDayDots(from)} ~ ${formatDayDots(to)} 주차별 벌금 (정산된 주만, ${new Set(rows.map((r) => r.handle)).size}명)`,
    files: [new AttachmentBuilder(Buffer.from(csv, 'utf8'), { name: `baekjo-fines-${from}-${to}.csv` })],
    flags: EPHEMERAL,
  });
};

const HANDLERS: Record<string, Handler> = {
  '시즌.생성': seasonCreate,
  '시즌.수정': seasonUpdate,
  '시즌.조회': seasonList,
  '면제.등록': exemptionCreate,
  '면제.목록': exemptionList,
  '면제.취소': exemptionCancel,
  보정: overrideCmd,
  '회원.핸들변경': memberHandle,
  '회원.퇴출': kickHandler(false),
  '회원.영구퇴출': kickHandler(true),
  '회원.복귀': memberRestore,
  '회원.목록': memberList,
  동기화: syncCmd,
  내보내기: exportCmd,
};
