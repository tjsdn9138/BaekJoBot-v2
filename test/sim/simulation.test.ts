// 시뮬레이션 (기획서 T5 완료 조건을 운영진 결정에 맞게 조정: 가상 회원 100명 × 14일, API 오류 10% 주입)
// 확인: 누락·중복 공지 0, 귀속·판정 기대값 일치, 디스코드 제한 위반 0, 호출량이 속도 제한 안,
// 벌금이 기대값과 일치.

import { describe, expect, it } from 'vitest';
import { createExemption } from '../../src/app/exemptions.js';
import { billFor } from '../../src/app/fines.js';
import { markLeft, memberByDiscordId } from '../../src/app/members.js';
import { getRow } from '../../src/app/results.js';
import { validateMessage } from '../../src/domain/chunker.js';
import { fineAmount } from '../../src/domain/fine.js';
import { TIER_RULES } from '../../src/config/study-rules.js';
import { minLevelFor } from '../../src/domain/rules.js';
import {
  addDays,
  daysBetween,
  dayStart,
  HOUR_MS,
  MINUTE_MS,
  studyDayOf,
  weekDays,
  type Day,
  type Instant,
} from '../../src/domain/time.js';
import { outbox } from '../../src/infra/db/schema.js';
import { Worker } from '../../src/worker/loop.js';
import { FakeGateway, FakeSolvedAc, kst, makeCtx, makeSeason, NOTICE_CHANNEL, register } from '../helpers.js';

const MEMBERS = 100;
const START = kst(2026, 4, 5, 10); // 일요일 등록 → 4/6(월)부터 의무
const FIRST_DAY = '2026-04-06';
const LAST_DAY = '2026-04-19';
const END = kst(2026, 4, 20, 8, 30);
const EXAM: [Day, Day] = ['2026-04-15', '2026-04-16'];
const LEAVERS = new Set([7, 42, 77]);
const LEAVE_AT = kst(2026, 4, 10, 12); // 4/10까지 의무

function rng(seed: number): () => number {
  let s = seed;
  return () => {
    s = (s * 1103515245 + 12345) % 2147483648;
    return s / 2147483648;
  };
}

interface SimSolve {
  at: Instant;
  level: number;
  oj: string;
}

describe('시뮬레이션: 100명 × 14일, solved.ac 오류 10%', () => {
  it('판정·공지·정산이 기대값과 일치하고 누락·중복이 없다', async () => {
    const { ctx, clock } = makeCtx(START);
    makeSeason(ctx, '2026-03-01', '2026-06-30');
    const solved = new FakeSolvedAc(clock);
    const gw = new FakeGateway();
    const worker = new Worker({ ctx, solved, gateway: gw });
    const rand = rng(20261203);

    // 회원과 풀이 이벤트 생성 -------------------------------------------------
    const handles: string[] = [];
    const tiers = new Map<string, Array<{ at: Instant; tier: number }>>();
    const solvesOf = new Map<string, SimSolve[]>();
    let pid = 1;
    for (let k = 0; k < MEMBERS; k++) {
      const handle = `sim_${k}`;
      const tier = k % 10 === 0 ? 0 : 1 + Math.floor(rand() * 31);
      handles.push(handle);
      tiers.set(handle, [{ at: 0, tier }]);
      await register(ctx, solved, String(10_000 + k), handle, tier);
      // 일부는 기간 중 승급 (피드 tier 이벤트 포함)
      if (k % 9 === 4 && tier > 0 && tier < 30) {
        const at = dayStart('2026-04-12') + Math.floor(rand() * 20) * HOUR_MS + 17 * 60_000;
        solved.setTier(handle, at, tier + 1);
        tiers.get(handle)?.push({ at, tier: tier + 1 });
      }
      const list: SimSolve[] = [];
      for (const day of daysBetween(FIRST_DAY, LAST_DAY)) {
        const n = Math.floor(rand() * 4) - (k % 4 === 0 ? 1 : 0); // 일부 회원은 자주 빼먹음
        for (let j = 0; j < n; j++) {
          // 시각: 하루 중 아무 때, 일부는 06시 경계 근처
          const r = rand();
          const offset =
            r < 0.15
              ? 24 * HOUR_MS - Math.floor(rand() * 10) * MINUTE_MS - 1000 // 05:50~05:59:59
              : r < 0.25
                ? Math.floor(rand() * 10) * MINUTE_MS // 06:00~06:09
                : Math.floor(rand() * 24 * 60) * MINUTE_MS;
          const at = dayStart(day) + offset + j * 7;
          const minL = minLevelFor(tier, TIER_RULES, 1);
          const level = Math.max(1, Math.min(30, minL + Math.floor(rand() * 5) - 2));
          const oj = rand() < 0.05 ? 'doj' : 'boj';
          list.push({ at, level, oj });
          // 피드 반영 지연 0~8분
          solved.solve(handle, at, { id: pid++, level, oj }, at + Math.floor(rand() * 9) * MINUTE_MS);
        }
      }
      solvesOf.set(handle, list);
    }
    expect(
      createExemption(ctx, 'admin', {
        memberId: null,
        startDay: EXAM[0],
        endDay: EXAM[1],
        kind: 'EXEMPT',
        reason: '시험기간',
        level: null,
      }).ok,
    ).toBe(true);
    solved.errorRate = 0.1;

    // 시간 흐름: 평소 20분, 05:30~07:30은 2분 간격 ------------------------------
    const callsAt: Array<{ t: Instant; calls: number }> = [];
    while (clock.now() < END) {
      const t = clock.now();
      const minuteOfStudyDay = (t - dayStart(studyDayOf(t))) / MINUTE_MS; // 0 = 06:00
      const nearBoundary = minuteOfStudyDay >= 23.5 * 60 || minuteOfStudyDay < 90;
      clock.advance(nearBoundary ? 2 * MINUTE_MS : 20 * MINUTE_MS);
      for (const k of LEAVERS) {
        if (clock.now() >= LEAVE_AT && clock.now() - LEAVE_AT < 20 * MINUTE_MS) {
          const m = memberByDiscordId(ctx.db, String(10_000 + k));
          if (m && m.status === 'ACTIVE') markLeft(ctx, m, LEAVE_AT);
        }
      }
      const before = solved.calls;
      await worker.tick(1);
      callsAt.push({ t: clock.now(), calls: solved.calls - before });
    }
    // 남은 보류가 있으면 오류 없이 마저 처리
    solved.errorRate = 0;
    for (let k = 0; k < 20; k++) {
      clock.advance(2 * MINUTE_MS);
      await worker.tick(1);
    }

    // 기대값 계산 (구현과 독립) --------------------------------------------------
    const tierAtTime = (handle: string, at: Instant): number => {
      let tier = 0;
      for (const h of tiers.get(handle) ?? []) if (h.at < at) tier = h.tier;
      return tier;
    };
    const expected = new Map<string, 'SUCCESS' | 'FAIL' | 'EXEMPT' | null>();
    for (const [k, handle] of handles.entries()) {
      for (const day of daysBetween(FIRST_DAY, LAST_DAY)) {
        let outcome: 'SUCCESS' | 'FAIL' | 'EXEMPT' | null;
        if (LEAVERS.has(k) && day > studyDayOf(LEAVE_AT)) outcome = null;
        else if (day >= EXAM[0] && day <= EXAM[1]) outcome = 'EXEMPT';
        else {
          const ok = (solvesOf.get(handle) ?? []).some(
            (s) =>
              s.oj === 'boj' &&
              studyDayOf(s.at) === day &&
              s.level >= minLevelFor(tierAtTime(handle, s.at), TIER_RULES, 1),
          );
          outcome = ok ? 'SUCCESS' : 'FAIL';
        }
        expected.set(`${k}|${day}`, outcome);
      }
    }

    // 1) 하루 결과가 모두 확정되고 기대값과 일치
    const mismatches: string[] = [];
    for (const [k] of handles.entries()) {
      const m = memberByDiscordId(ctx.db, String(10_000 + k));
      if (!m) throw new Error('member missing');
      for (const day of daysBetween(FIRST_DAY, LAST_DAY)) {
        const want = expected.get(`${k}|${day}`);
        const row = getRow(ctx.db, m.id, day);
        if (want === null) {
          if (row) mismatches.push(`${k} ${day}: 의무 제외인데 결과 있음`);
          continue;
        }
        if (!row?.finalized || row.outcome !== want)
          mismatches.push(`${k} ${day}: 기대 ${want}, 실제 ${row?.outcome ?? '-'}`);
      }
    }
    expect(mismatches).toEqual([]);

    // 2) 일일 공지 14개, 주간 정산 2개 — 각각 정확히 한 번
    const keys = ctx.db.select().from(outbox).all();
    for (const day of daysBetween(FIRST_DAY, LAST_DAY)) {
      expect(keys.filter((r) => r.dedupeKey === `daily:${day}#1`)).toHaveLength(1);
    }
    for (const ws of ['2026-04-06', '2026-04-13']) {
      expect(keys.filter((r) => r.dedupeKey === `weekly:${ws}#1`)).toHaveLength(1);
    }
    // 3) 모든 메시지가 전송되었고 디스코드 제한을 지킨다
    expect(keys.filter((r) => r.status !== 'SENT')).toEqual([]);
    for (const s of gw.sent) expect(validateMessage(s.payload)).toEqual([]);
    expect(gw.titles(NOTICE_CHANNEL).filter((t) => t === '2026. 4. 19. 스트릭 목록')).toHaveLength(1);

    // 4) 벌금이 기대값과 일치
    for (const [k] of handles.entries()) {
      const m = memberByDiscordId(ctx.db, String(10_000 + k));
      if (!m) continue;
      for (const ws of ['2026-04-06', '2026-04-13']) {
        const days = weekDays(ws).map((d) => expected.get(`${k}|${d}`));
        const duty = days.filter((o) => o !== null && o !== undefined).length;
        const fails = days.filter((o) => o === 'FAIL').length;
        const bill = billFor(ctx.db, m.id, ws);
        if (duty === 0) expect(bill).toBeNull();
        else expect(bill).toMatchObject({ failDays: fails, amount: fineAmount(fails, 1000, 4) });
      }
    }

    // 5) 호출량: 어떤 15분 구간도 초당 1회(900회) 예산을 넘지 않는다
    for (let i = 0; i < callsAt.length; i++) {
      const start = callsAt[i]?.t ?? 0;
      const sum = callsAt
        .filter((c) => c.t >= start && c.t < start + 15 * MINUTE_MS)
        .reduce((a, c) => a + c.calls, 0);
      expect(sum).toBeLessThanOrEqual(900);
    }
    const perMemberPerDay = solved.calls / MEMBERS / 15;
    expect(perMemberPerDay).toBeLessThan(200);
    expect(addDays(LAST_DAY, 1)).toBe('2026-04-20');
  }, 600_000);
});
