// 기획서 3.5절 6~8, 11~16번 (시간 모듈) + 날짜 경계 기본 성질
import { describe, expect, it } from 'vitest';
import {
  addDays,
  dayEnd,
  dayStart,
  formatDay,
  formatKstDateTime,
  formatKstTime,
  parseDateInput,
  parseFutureDateInput,
  parseHHmm,
  parseIsoInstant,
  studyDayOf,
  timeInStudyDay,
  weekStartOf,
} from '../../src/domain/time.js';
import { kst } from '../helpers.js';

const TODAY = kst(2026, 11, 23, 12, 0); // 오늘은 2026-11-23으로 가정 (3.5절)

describe('스터디 날짜 경계 (06:00 KST)', () => {
  it('05:59:59.999는 전날, 06:00:00.000은 그날', () => {
    expect(studyDayOf(kst(2026, 4, 16, 5, 59, 59, 999))).toBe('2026-04-15');
    expect(studyDayOf(kst(2026, 4, 16, 6, 0, 0, 0))).toBe('2026-04-16');
  });
  it('dayStart/dayEnd는 06:00 KST', () => {
    expect(dayStart('2026-04-16')).toBe(kst(2026, 4, 16, 6));
    expect(dayEnd('2026-04-16')).toBe(kst(2026, 4, 17, 6));
  });
  it('월·연 경계를 넘는다', () => {
    expect(addDays('2026-12-31', 1)).toBe('2027-01-01');
    expect(addDays('2028-03-01', -1)).toBe('2028-02-29');
    expect(studyDayOf(kst(2027, 1, 1, 3))).toBe('2026-12-31');
  });
  it('표기: M/D(요일), HH:mm', () => {
    expect(formatDay('2026-04-19')).toBe('4/19(일)');
    expect(formatKstTime(kst(2026, 4, 20, 5, 59))).toBe('05:59');
    expect(formatKstDateTime(kst(2026, 4, 20, 5, 59))).toBe('4/20(월) 05:59');
  });
});

describe('주 계산 (6~8번)', () => {
  it('6. 4/20(월) 03:00에 /벌금 → 4/13 주', () => {
    expect(weekStartOf(studyDayOf(kst(2026, 4, 20, 3)))).toBe('2026-04-13');
  });
  it('7. 4/20(월) 06:00에 /벌금 → 4/20 주', () => {
    expect(weekStartOf(studyDayOf(kst(2026, 4, 20, 6)))).toBe('2026-04-20');
  });
  it('8. 4/19(일) 23:00에 /기록 → 4/13 주', () => {
    expect(weekStartOf(studyDayOf(kst(2026, 4, 19, 23)))).toBe('2026-04-13');
  });
});

describe('날짜 입력 (11~14번)', () => {
  it('11. 2026-04-16, 2026/04/16, 2026-4-16, 2026.04.16 → 모두 2026-04-16', () => {
    for (const s of ['2026-04-16', '2026/04/16', '2026-4-16', '2026.04.16']) {
      expect(parseDateInput(s, TODAY)).toEqual({ ok: true, day: '2026-04-16' });
    }
  });
  it('12. 4/16, 04-16 → 2026-04-16', () => {
    expect(parseDateInput('4/16', TODAY)).toEqual({ ok: true, day: '2026-04-16' });
    expect(parseDateInput('04-16', TODAY)).toEqual({ ok: true, day: '2026-04-16' });
  });
  it('13. 12/25 → 2025-12-25 (미래 날짜는 작년으로)', () => {
    expect(parseDateInput('12/25', TODAY)).toEqual({ ok: true, day: '2025-12-25' });
  });
  it('14. 20260416, 16일, 내일 → 오류', () => {
    for (const s of ['20260416', '16일', '내일', '2026-02-30', '2026-04/16', '']) {
      expect(parseDateInput(s, TODAY)).toEqual({ ok: false });
    }
  });
  it('오늘·어제는 스터디 날짜 기준 (새벽 03:00의 오늘은 전날)', () => {
    const dawn = kst(2026, 4, 16, 3);
    expect(parseDateInput('오늘', dawn)).toEqual({ ok: true, day: '2026-04-15' });
    expect(parseDateInput('어제', dawn)).toEqual({ ok: true, day: '2026-04-14' });
  });
  it('면제·시즌 입력은 연도를 생략하면 오늘 이후 가장 가까운 날', () => {
    expect(parseFutureDateInput('12/25', TODAY)).toEqual({ ok: true, day: '2026-12-25' });
    expect(parseFutureDateInput('1/5', TODAY)).toEqual({ ok: true, day: '2027-01-05' });
    expect(parseFutureDateInput('2026-04-16', TODAY)).toEqual({ ok: true, day: '2026-04-16' });
  });
});

describe('시각 입력·변환', () => {
  it('HH:mm', () => {
    expect(parseHHmm('22:00')).toEqual({ hh: 22, mm: 0 });
    expect(parseHHmm('7:05')).toEqual({ hh: 7, mm: 5 });
    expect(parseHHmm('24:00')).toBeNull();
    expect(parseHHmm('2200')).toBeNull();
  });
  it('스터디 날짜 안의 시각: 06:00 이전은 다음 날 새벽', () => {
    expect(timeInStudyDay('2026-04-16', '22:00')).toBe(kst(2026, 4, 16, 22));
    expect(timeInStudyDay('2026-04-16', '01:30')).toBe(kst(2026, 4, 17, 1, 30));
  });
  it('ISO 시각은 시간대 표기가 있어야 한다', () => {
    expect(parseIsoInstant('2026-04-16T05:59:59.999+09:00')).toBe(kst(2026, 4, 16, 5, 59, 59, 999));
    expect(parseIsoInstant('2026-04-15T20:59:59Z')).toBe(kst(2026, 4, 16, 5, 59, 59));
    expect(parseIsoInstant('2026-04-16T05:59:59')).toBeNull();
  });
});
