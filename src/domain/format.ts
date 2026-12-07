// 메시지 템플릿 (기획서 부록 B). 회원은 백준 핸들로 표시하고 공지에서 멘션하지 않는다 (8장 9번).

import { formatWon } from './fine.js';
import { levelNameEn } from './tier.js';
import {
  addDays,
  dayEnd,
  formatDayDots,
  formatKstDateDots,
  formatKstTime,
  toIso,
  type Day,
  type Instant,
} from './time.js';
import type { Embed, ListNoticeSpec } from './chunker.js';

export const COLORS = {
  /** v1 백조봇 공지 색 (연두색) */
  notice: 0xadff2f,
  /** v1 /정보 색 (흰색) */
  profile: 0xffffff,
  /** v1 실패 색 (빨강) */
  fail: 0xff0000,
  /** 보류·의무 아님 등 중립 */
  admin: 0x95a5a6,
} as const;

/**
 * 디스코드 서식 문자를 글자 그대로 보이게 한다. 핸들의 _ 같은 문자가 기울임꼴 등으로
 * 바뀌지 않도록 설명·필드·일반 메시지에 넣는 핸들·사유에 쓴다 (제목·꼬리말은 서식이 없어 쓰지 않음).
 */
export function escapeMd(s: string): string {
  return s.replace(/[\\*_~`|>]/g, '\\$&');
}

// 일일·주간 공지는 v1 백조봇과 같은 생김새로 만든다 (운영진 요청, 2026-12-03):
// 연두색 막대, "2026. 3. 24. 스트릭 목록" 제목, 굵은 요약 한 줄, 등록 순서대로 한 줄에 한 명,
// 금액은 쉼표를 넣어 "16,000원", 꼬리말 "스트릭 알림"·"주간 정산"과 시각.

export type NoticeOutcome = 'SUCCESS' | 'FAIL' | 'EXEMPT' | 'HOLD';

export interface DailyEntry {
  handle: string;
  outcome: NoticeOutcome;
  qualified: number;
  total: number;
  /** 면제 사유 */
  reason?: string | null;
}

export interface DailyNoticeInput {
  day: Day;
  /** 등록 순서 */
  entries: readonly DailyEntry[];
  /** 공지 시각 (ISO) */
  timestamp?: string;
}

function dailyLine(e: DailyEntry): string {
  switch (e.outcome) {
    case 'SUCCESS':
      return `✅ ${escapeMd(e.handle)} [${e.qualified}문제/${e.total}문제]`;
    case 'FAIL':
      return `❌ ${escapeMd(e.handle)} [${e.qualified}문제/${e.total}문제]`;
    case 'EXEMPT':
      return `➖ ${escapeMd(e.handle)} [면제: ${escapeMd(e.reason ?? '면제')}]`;
    case 'HOLD':
      return `⏳ ${escapeMd(e.handle)} [확인 중]`;
  }
}

function count(entries: readonly DailyEntry[], o: NoticeOutcome): number {
  return entries.filter((e) => e.outcome === o).length;
}

/** 일일 공지: 2026. 3. 24. 스트릭 목록 / 성공: 8명, 실패: 8명 / ✅ handle [3문제/3문제] ... */
export function dailyNotice(i: DailyNoticeInput): ListNoticeSpec {
  const parts = [`성공: ${count(i.entries, 'SUCCESS')}명`, `실패: ${count(i.entries, 'FAIL')}명`];
  const exempt = count(i.entries, 'EXEMPT');
  const held = count(i.entries, 'HOLD');
  if (exempt > 0) parts.push(`면제: ${exempt}명`);
  if (held > 0) parts.push(`보류: ${held}명`);
  return {
    title: `${formatDayDots(i.day)} 스트릭 목록`,
    summary: parts.join(', '),
    lines: i.entries.map(dailyLine),
    ...(held > 0 ? { trailer: ['⏳ 보류는 solved.ac 확인이 끝나는 대로 반영해요.'] } : {}),
    color: COLORS.notice,
    footer: '스트릭 알림',
    ...(i.timestamp ? { timestamp: i.timestamp } : {}),
  };
}

export interface WeeklyNoticeInput {
  weekStart: Day;
  /** 그 주에 의무가 있던 회원 전체, 등록 순서 */
  bills: ReadonlyArray<{ handle: string; amount: number; failDays: number }>;
  account: string | null;
  timestamp?: string;
}

/**
 * 주간 정산 공지: 2026. 4. 20. ~ 2026. 4. 26. 주간 정산 / 인원: 34명, 합계: 544,000원 /
 * ❌ handle [16,000원], 벌금이 없으면 ✅ handle [0원]. 납부 기한·미납 관리는 운영진이 직접 한다.
 */
export function weeklyNotice(i: WeeklyNoticeInput): ListNoticeSpec {
  const total = i.bills.reduce((s, b) => s + b.amount, 0);
  return {
    title: `${formatDayDots(i.weekStart)} ~ ${formatDayDots(addDays(i.weekStart, 6))} 주간 정산`,
    summary: `인원: ${i.bills.length}명, 합계: ${formatWon(total)}`,
    lines: i.bills.map((b) => `${b.amount > 0 ? '❌' : '✅'} ${escapeMd(b.handle)} [${formatWon(b.amount)}]`),
    ...(i.account ? { trailer: [`납부 계좌: ${escapeMd(i.account)}`] } : {}),
    color: COLORS.notice,
    footer: '주간 정산',
    ...(i.timestamp ? { timestamp: i.timestamp } : {}),
  };
}

/** 스터디 날짜의 마감 시각: 2026. 11. 24. 05:59 */
export function formatDeadline(day: Day): string {
  const t = dayEnd(day) - 60_000;
  return `${formatKstDateDots(t)} ${formatKstTime(t)}`;
}

/** 리마인드 DM (v1 공지와 같은 카드 형식, 아직 못 풀었으니 빨강) */
export function remindDm(
  handle: string,
  day: Day,
  minLevel: number,
  lastCheckedAt: Instant | null,
  now: Instant,
): Embed {
  return {
    title: `${handle}님이 ${formatDayDots(day)}의 문제를 아직 풀지 않았습니다`,
    description: [
      `**마감: ${formatDeadline(day)}**`,
      `최소 난이도: ${levelNameEn(minLevel)} 이상`,
      `마지막 확인: ${lastCheckedAt === null ? '-' : formatKstTime(lastCheckedAt)}`,
      '방금 풀었다면 서버에서 /스트릭 으로 바로 확인할 수 있어요.',
    ].join('\n'),
    color: COLORS.fail,
    footer: { text: '백조 리마인드' },
    timestamp: toIso(now),
  };
}

/** solved.ac에서 핸들을 찾을 수 없을 때 본인에게 보내는 DM */
export function handleMissingDm(handle: string, now: Instant): Embed {
  return {
    title: `${handle}님의 solved.ac 핸들을 확인할 수 없습니다`,
    description: [
      'solved.ac 핸들을 바꾸셨다면 관리자에게 새 핸들을 알려 주세요.',
      '확인될 때까지 스트릭 판정이 보류될 수 있어요.',
    ].join('\n'),
    color: COLORS.fail,
    footer: { text: '백조 알림' },
    timestamp: toIso(now),
  };
}

export function errorReply(code: string): string {
  return `처리 중 문제가 생겼어요. 잠시 후 다시 시도해 주세요. (오류 번호: ${code})`;
}

export const DATE_FORMAT_ERROR = '날짜 형식을 알 수 없어요. 예: 2026-04-16, 4/16, 오늘, 어제';

export function adminAlert(text: string): string {
  return `[관리] ${text}`;
}
