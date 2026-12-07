// 명령어 응답 임베드 (v1 백조봇과 같은 생김새, 운영진 요청 2026-12-03)
// - 막대 색: 성공·일반 연두(#ADFF2F), 실패 빨강(#FF0000), /정보 흰색
// - 날짜: 2026. 4. 8.  금액: 16,000원
// - 꼬리말: 요청한 사람의 프로필 사진 + "○○님이 요청" + 시각 (○○은 디스코드 사용자명)
// - 명단형: 굵은 요약 한 줄 + 한 줄에 하나씩 (이모지로 시작)

import type { Embed } from '../domain/chunker.js';
import { formatWon } from '../domain/fine.js';
import { COLORS, escapeMd } from '../domain/format.js';
import { OUTCOME_LABEL, type TierRule } from '../domain/rules.js';
import { levelNameEn, tierNameEn } from '../domain/tier.js';
import { addDays, formatDayDots, formatKstDateDots, toIso, type Day, type Instant } from '../domain/time.js';
import type { DutyPeriod, Exemption, Member, Season } from '../infra/db/schema.js';
import type { DayView } from '../app/results.js';

export interface Requester {
  /** 디스코드 사용자명 */
  name: string;
  avatar: string | null;
}

/** "○○님이 요청" 꼬리말과 시각 */
export function requestedBy(r: Requester, now: Instant): Pick<Embed, 'footer' | 'timestamp'> {
  return {
    footer: { text: `${r.name}님이 요청`, ...(r.avatar ? { icon_url: r.avatar } : {}) },
    timestamp: toIso(now),
  };
}

function withIcon(icon: string, text: string): string {
  return icon ? `${icon} ${text}` : text;
}

function period(weekStart: Day): string {
  return `${formatDayDots(weekStart)} ~ ${formatDayDots(addDays(weekStart, 6))}`;
}

/** 의무일이 아닌 이유 */
export function nonDutyReason(
  day: Day,
  season: Season | null,
  periods: readonly DutyPeriod[],
  member: Member,
): string {
  if (!season) return '시즌 기간이 아니에요.';
  const firstStart = periods.map((p) => p.startDay).sort()[0];
  if (firstStart && day < firstStart) return `의무 시작일(${formatDayDots(firstStart)}) 전이에요.`;
  if (member.status !== 'ACTIVE') return '탈퇴·퇴출 이후라 의무일이 아니에요.';
  return '의무일이 아니에요.';
}

// ---------------------------------------------------------------------------
// /스트릭: "sherry4359님이 2026. 4. 8.의 문제를 풀었습니다" / "푼 문제 수: 1, 조건에 맞는 문제 수: 1"

export interface StreakData {
  member: Member;
  day: Day;
  view: DayView | null;
  nonDuty: string;
  requester: Requester;
  now: Instant;
  /** 즉시 확인 실패·쿨타임 등 덧붙일 말 */
  note?: string;
}

export function renderStreak(d: StreakData): Embed {
  const h = d.member.handle;
  const date = formatDayDots(d.day);
  const v = d.view;
  let title: string;
  let color: number;
  const lines: string[] = [];
  if (!v) {
    title = `${h}님은 ${date}에 스트릭 대상이 아닙니다`;
    color = COLORS.admin;
    lines.push(d.nonDuty);
  } else {
    switch (v.outcome) {
      case 'SUCCESS':
        title = `${h}님이 ${date}의 문제를 풀었습니다`;
        color = COLORS.notice;
        break;
      case 'FAIL':
        title = `${h}님이 ${date}의 문제를 풀지 않았습니다`;
        color = COLORS.fail;
        break;
      case 'PENDING':
        title = `${h}님이 ${date}의 문제를 아직 풀지 않았습니다`;
        color = COLORS.fail;
        break;
      case 'EXEMPT':
        title = `${h}님은 ${date}에 면제입니다`;
        color = COLORS.notice;
        break;
      case 'HOLD':
        title = `${h}님의 ${date} 결과를 확인하고 있습니다`;
        color = COLORS.admin;
        break;
    }
    lines.push(`푼 문제 수: ${v.total}, 조건에 맞는 문제 수: ${v.qualified}`);
    if (v.override) {
      lines.push(
        `관리자 보정: ${OUTCOME_LABEL[v.override.outcome]}${v.override.reason ? ` (${v.override.reason})` : ''}`,
      );
    } else if (v.outcome === 'EXEMPT' && v.exemptReason) {
      lines.push(`면제 사유: ${v.exemptReason}`);
    }
  }
  if (d.note) lines.push(d.note);
  return { title, description: lines.join('\n'), color, ...requestedBy(d.requester, d.now) };
}

// ---------------------------------------------------------------------------
// /기록: "hyeonggeon님의 스트릭 기록" / "성공: 1일, 실패: 0일, 벌금: 0원 (진행중)" / "✅2026. 4. 6.[1문제/1문제]"

export interface RecordData {
  member: Member;
  days: ReadonlyArray<{ day: Day; view: DayView | null }>;
  fine: { amount: number; settled: boolean };
  requester: Requester;
  now: Instant;
}

function recordLine(day: Day, v: DayView | null): string {
  const date = formatDayDots(day);
  if (!v) return `➖${date}[의무 없음]`;
  switch (v.outcome) {
    case 'SUCCESS':
      return `✅${date}[${v.qualified}문제/${v.total}문제]`;
    case 'FAIL':
      return `❌${date}[${v.qualified}문제/${v.total}문제]`;
    case 'EXEMPT':
      return `➖${date}[면제]`;
    case 'HOLD':
      return `⏳${date}[확인 중]`;
    case 'PENDING':
      return `❔${date}[?문제/?문제]`;
  }
}

export function renderRecord(d: RecordData): Embed {
  const count = (o: string): number => d.days.filter((x) => x.view?.outcome === o).length;
  const parts = [`성공: ${count('SUCCESS')}일`, `실패: ${count('FAIL')}일`];
  if (count('EXEMPT') > 0) parts.push(`면제: ${count('EXEMPT')}일`);
  parts.push(`벌금: ${formatWon(d.fine.amount)}${d.fine.settled ? '' : ' (진행중)'}`);
  return {
    title: `${d.member.handle}님의 스트릭 기록`,
    description: [`**${parts.join(', ')}**`, ...d.days.map((x) => recordLine(x.day, x.view))].join('\n'),
    color: COLORS.notice,
    ...requestedBy(d.requester, d.now),
  };
}

// ---------------------------------------------------------------------------
// /풀이제한 (나만 보기): 지금 내 최소 난이도

export interface TierLimitData {
  member: Member;
  tier: number | null;
  /** 오늘 적용되는 최소 난이도 (완화 포함) */
  minLevel: number;
  /** 완화가 없을 때의 최소 난이도 (완화 중이 아니면 minLevel과 같음) */
  baseMinLevel: number;
  rule: TierRule | null;
  requester: Requester;
  now: Instant;
  icon: (tierOrLevel: number) => string;
}

export function renderTierLimit(d: TierLimitData): Embed {
  const lines = [`**최소 난이도: ${withIcon(d.icon(d.minLevel), levelNameEn(d.minLevel))} 이상**`];
  lines.push(`현재 티어: ${withIcon(d.icon(d.tier ?? 0), tierNameEn(d.tier))}`);
  if (d.rule?.recMin != null && d.rule.recMax != null) {
    lines.push(
      `권장 난이도: ${withIcon(d.icon(d.rule.recMin), levelNameEn(d.rule.recMin))} ~ ${withIcon(d.icon(d.rule.recMax), levelNameEn(d.rule.recMax))}`,
    );
  }
  if (d.minLevel < d.baseMinLevel) {
    lines.push(`난이도 완화 적용 중 (원래 ${levelNameEn(d.baseMinLevel)} 이상)`);
  }
  lines.push('티어가 바뀌면 그 뒤에 푼 문제부터 새 기준이 적용돼요.');
  return {
    title: `${d.member.handle}님의 풀이 제한`,
    description: lines.join('\n'),
    color: COLORS.notice,
    ...requestedBy(d.requester, d.now),
  };
}

// ---------------------------------------------------------------------------
// /등록 (나만 보기)

export interface RegisteredData {
  member: Member;
  tier: number | null;
  minLevel: number;
  firstDutyDay: Day;
  hasSeason: boolean;
  requester: Requester;
  now: Instant;
  icon: (tierOrLevel: number) => string;
}

export function renderRegistered(d: RegisteredData): Embed {
  return {
    title: `${d.member.handle}님이 백조 스터디에 등록되었습니다`,
    description: [
      `**의무 시작일: ${formatDayDots(d.firstDutyDay)}**`,
      `티어: ${withIcon(d.icon(d.tier ?? 0), tierNameEn(d.tier))}`,
      `최소 난이도: ${withIcon(d.icon(d.minLevel), levelNameEn(d.minLevel))} 이상`,
      '매일 06:00 ~ 다음 날 05:59 사이에 최소 난이도 이상 백준 문제를 1개 이상 풀어 주세요.',
      ...(d.hasSeason ? [] : ['아직 진행 중인 시즌이 없어서, 시즌이 시작되면 판정이 시작돼요.']),
      '리마인드 DM을 받으려면 /알림설정 으로 시각을 정해 주세요.',
    ].join('\n'),
    color: COLORS.notice,
    ...requestedBy(d.requester, d.now),
  };
}

// ---------------------------------------------------------------------------
// /벌금

export interface MyFineData {
  member: Member;
  seasonName: string | null;
  seasonTotal: number;
  week: { weekStart: Day; amount: number; settled: boolean; isCurrent: boolean };
  /** 이번 시즌 정산된 주 (최근 순) */
  bills: ReadonlyArray<{ weekStart: Day; amount: number }>;
  requester: Requester;
  now: Instant;
}

/** /벌금 범위:나 — "○○님의 벌금" / "시즌 누적: 24,000원, 이번 주: 4,000원 (진행중)" / "❌2026. 4. 13. ~ 2026. 4. 19.[16,000원]" */
export function renderMyFine(d: MyFineData): Embed {
  const weekLabel = d.week.isCurrent ? '이번 주' : `${formatDayDots(d.week.weekStart)} 주`;
  const summary = [
    ...(d.seasonName ? [`시즌 누적: ${formatWon(d.seasonTotal)}`] : []),
    `${weekLabel}: ${formatWon(d.week.amount)}${d.week.settled ? '' : ' (진행중)'}`,
  ].join(', ');
  const lines = d.bills
    .slice(0, 15)
    .map((b) => `${b.amount > 0 ? '❌' : '✅'}${period(b.weekStart)}[${formatWon(b.amount)}]`);
  return {
    title: `${d.member.handle}님의 벌금`,
    description: [`**${summary}**`, ...lines].join('\n'),
    color: COLORS.notice,
    ...requestedBy(d.requester, d.now),
  };
}

/** 명단형 응답을 페이지로 나눈다 (페이지마다 제목·요약 반복) */
export function listPages(
  base: { title: string; summary: string; color?: number; requester: Requester; now: Instant },
  lines: readonly string[],
  perPage = 25,
): Embed[] {
  const chunks: string[][] = [];
  for (let k = 0; k < lines.length; k += perPage) chunks.push(lines.slice(k, k + perPage));
  if (chunks.length === 0) chunks.push([]);
  return chunks.map((chunk) => ({
    title: base.title,
    description: [`**${base.summary}**`, ...chunk].join('\n'),
    color: base.color ?? COLORS.notice,
    ...requestedBy(base.requester, base.now),
  }));
}

/** /벌금 범위:전체(주간) — 주간 정산 공지와 같은 생김새 */
export function weekFinePages(
  weekStart: Day,
  rows: ReadonlyArray<{ handle: string; amount: number }>,
  settled: boolean,
  requester: Requester,
  now: Instant,
): Embed[] {
  const total = rows.reduce((s, r) => s + r.amount, 0);
  return listPages(
    {
      title: `${period(weekStart)} 벌금 목록`,
      summary: `인원: ${rows.length}명, 합계: ${formatWon(total)}${settled ? '' : ' (진행중)'}`,
      requester,
      now,
    },
    rows.map((r) => `${r.amount > 0 ? '❌' : '✅'} ${escapeMd(r.handle)} [${formatWon(r.amount)}]`),
  );
}

/** /벌금 범위:전체(시즌 누적) — 많이 낸 순 */
export function seasonFinePages(
  seasonName: string,
  rows: ReadonlyArray<{ handle: string; total: number }>,
  requester: Requester,
  now: Instant,
): Embed[] {
  const sorted = [...rows].sort((a, b) => b.total - a.total || a.handle.localeCompare(b.handle));
  const total = sorted.reduce((s, r) => s + r.total, 0);
  return listPages(
    {
      title: `${seasonName} 누적 벌금`,
      summary: `인원: ${sorted.length}명, 합계: ${formatWon(total)}`,
      requester,
      now,
    },
    sorted.map((r) => `${r.total > 0 ? '❌' : '✅'} ${escapeMd(r.handle)} [${formatWon(r.total)}]`),
  );
}

// ---------------------------------------------------------------------------
// /알림설정 (나만 보기)

export function renderRemind(member: Member, hhmm: string | null, requester: Requester, now: Instant): Embed {
  const lines =
    hhmm === null
      ? ['**리마인드 DM: 꺼짐**', '다시 켜려면 /알림설정 시각:22:00 처럼 시각을 정해 주세요.']
      : [
          `**리마인드 DM: 매일 ${hhmm}**`,
          `${hhmm}까지 조건에 맞는 문제를 풀지 않았으면 DM을 보내 드려요.`,
          ...(Number(hhmm.slice(0, 2)) < 6
            ? [`06:00 전이라 다음 날 새벽 ${hhmm}에 보내요 (스터디 날짜 기준).`]
            : []),
          '서버 멤버의 DM을 막아 두면 받을 수 없어요.',
        ];
  return {
    title: `${member.handle}님의 알림 설정`,
    description: lines.join('\n'),
    color: COLORS.notice,
    ...requestedBy(requester, now),
  };
}

// ---------------------------------------------------------------------------
// 관리자 목록

const STATUS_ICON: Record<Member['status'], string> = {
  ACTIVE: '✅',
  LEFT: '➖',
  KICKED: '❌',
  BANNED: '⛔',
};

export function memberLine(m: Member, firstDuty: Day | null): string {
  const extra = [
    `<@${m.discordId}>`,
    firstDuty ? `${formatDayDots(firstDuty)}부터` : null,
    m.remindTime ? `알림 ${m.remindTime}` : null,
    m.handleOk ? null : '⚠️ 핸들 확인 필요',
  ].filter(Boolean);
  return `${STATUS_ICON[m.status]} ${escapeMd(m.handle)} [${extra.join(', ')}]`;
}

export function seasonLine(s: Season, today: Day): string {
  const current = s.startDay <= today && today <= s.endDay;
  const grace = s.graceEndDay ? `, 벌금 없는 기간 ~${formatDayDots(s.graceEndDay)}` : '';
  return `${current ? '✅' : '➖'} #${s.id} ${escapeMd(s.name)} [${formatDayDots(s.startDay)} ~ ${formatDayDots(s.endDay)}${grace}]`;
}

export function exemptionLine(e: Exemption, handle: string | null, levelName: (l: number) => string): string {
  const target = e.memberId === null ? '전체' : escapeMd(handle ?? `회원 #${e.memberId}`);
  const kind =
    e.kind === 'LOWER_LEVEL' && e.overrideLevel !== null
      ? `난이도 완화 ${levelName(e.overrideLevel)}`
      : '면제';
  return `${e.status === 'APPROVED' ? '✅' : '➖'} #${e.id} ${target} [${formatDayDots(e.startDay)} ~ ${formatDayDots(e.endDay)}, ${kind}, ${escapeMd(e.reason)}]`;
}

// ---------------------------------------------------------------------------
// /정보 (v1 /정보와 같은 생김새에서 자기소개를 빼고 현재 최소 난이도·누적 벌금을 넣음)

export interface InfoData {
  member: Member;
  /** 서버 닉네임 */
  nickname: string;
  bojHandle: string | null;
  profileImageUrl: string | null;
  tier: number | null;
  rating: number | null;
  solvedCount: number | null;
  minLevel: number;
  /** 이번 시즌 누적 벌금 (정산된 주 합계) */
  seasonFine: number;
  requester: Requester;
  now: Instant;
  /** 티어·난이도(0~31) → 아이콘 이모지 (없으면 빈 문자열) */
  icon: (tierOrLevel: number) => string;
}

const BLANK = { name: '​', value: '​', inline: true };
const STATUS_SUFFIX: Record<Member['status'], string> = {
  ACTIVE: '',
  LEFT: ' (탈퇴)',
  KICKED: ' (퇴출)',
  BANNED: ' (영구 퇴출)',
};

export function renderInfo(d: InfoData): Embed {
  const handle = d.member.handle;
  const e: Embed = {
    title: `${handle}님의 정보${STATUS_SUFFIX[d.member.status]}`,
    description: `https://solved.ac/profile/${encodeURIComponent(handle)}`,
    color: COLORS.profile,
    fields: [
      // 한 줄에 3칸 격자를 맞추려고 빈 칸을 넣는다
      { name: '디스코드 닉네임', value: escapeMd(d.nickname) || '-', inline: true },
      { name: 'BOJ 핸들', value: escapeMd(d.bojHandle ?? handle), inline: true },
      BLANK,
      {
        name: '현재 최소 난이도',
        value: `${withIcon(d.icon(d.minLevel), levelNameEn(d.minLevel))} 이상`,
        inline: true,
      },
      { name: '누적 벌금', value: formatWon(d.seasonFine), inline: true },
      BLANK,
      { name: '푼 문제 수', value: d.solvedCount === null ? '-' : String(d.solvedCount), inline: true },
      { name: '티어', value: withIcon(d.icon(d.tier ?? 0), tierNameEn(d.tier)), inline: true },
      { name: '레이팅', value: d.rating === null ? '-' : String(d.rating), inline: true },
      { name: '등록 날짜', value: formatKstDateDots(d.member.joinedAt) },
    ],
    ...requestedBy(d.requester, d.now),
  };
  if (d.profileImageUrl) e.thumbnail = { url: d.profileImageUrl };
  return e;
}
