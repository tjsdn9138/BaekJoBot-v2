// 명령어 응답이 v1 백조봇과 같은 생김새인지 (운영진이 보여 준 스크린샷 기준)
import { describe, expect, it } from 'vitest';
import type { DayView } from '../../src/app/results.js';
import {
  listPages,
  renderMyFine,
  renderRecord,
  renderRemind,
  renderStreak,
  renderTierLimit,
  seasonFinePages,
  weekFinePages,
} from '../../src/bot/render.js';
import { Pagers } from '../../src/bot/ui.js';
import { TIER_RULES } from '../../src/config/study-rules.js';
import type { Outcome } from '../../src/domain/rules.js';
import { addDays, type Day } from '../../src/domain/time.js';
import type { Member } from '../../src/infra/db/schema.js';
import { kst } from '../helpers.js';

const LIME = 0xadff2f;
const RED = 0xff0000;
const NOW = kst(2026, 4, 8, 23, 31);

function member(handle: string): Member {
  return {
    id: 1,
    discordId: '1',
    handle,
    handleKey: handle,
    solvedacId: 1,
    status: 'ACTIVE',
    handleOk: true,
    joinedAt: NOW,
    baselineAt: NOW,
    leftAt: null,
    remindTime: null,
    appliedRoleGroup: null,
    roleFailCount: 0,
  };
}

function view(day: Day, outcome: Outcome, qualified = 0, total = 0, extra: Partial<DayView> = {}): DayView {
  return {
    memberId: 1,
    day,
    outcome,
    tier: 11,
    minLevel: 7,
    qualified,
    total,
    finalized: outcome !== 'PENDING' && outcome !== 'HOLD',
    exemptReason: null,
    override: null,
    solves: [],
    ...extra,
  };
}

describe('/스트릭', () => {
  it('성공: "sherry4359님이 2026. 4. 8.의 문제를 풀었습니다" (연두)', () => {
    const e = renderStreak({
      member: member('sherry4359'),
      day: '2026-04-08',
      view: view('2026-04-08', 'SUCCESS', 1, 1),
      nonDuty: '',
      requester: { name: 'jong0304', avatar: 'https://example.com/a.png' },
      now: NOW,
    });
    expect(e).toEqual({
      title: 'sherry4359님이 2026. 4. 8.의 문제를 풀었습니다',
      description: '푼 문제 수: 1, 조건에 맞는 문제 수: 1',
      color: LIME,
      footer: { text: 'jong0304님이 요청', icon_url: 'https://example.com/a.png' },
      timestamp: '2026-04-08T14:31:00.000Z',
    });
  });

  it('실패: "qkrwoqja4407님이 2026. 4. 6.의 문제를 풀지 않았습니다" (빨강)', () => {
    const e = renderStreak({
      member: member('qkrwoqja4407'),
      day: '2026-04-06',
      view: view('2026-04-06', 'FAIL', 0, 0),
      nonDuty: '',
      requester: { name: 'hanguksan_gaeguri', avatar: null },
      now: NOW,
    });
    expect(e.title).toBe('qkrwoqja4407님이 2026. 4. 6.의 문제를 풀지 않았습니다');
    expect(e.description).toBe('푼 문제 수: 0, 조건에 맞는 문제 수: 0');
    expect(e.color).toBe(RED);
    expect(e.footer).toEqual({ text: 'hanguksan_gaeguri님이 요청' });
  });

  it('진행 중·면제·보류·의무 아님', () => {
    const base = { member: member('h'), day: '2026-04-08', requester: { name: 'r', avatar: null }, now: NOW };
    expect(renderStreak({ ...base, view: view('2026-04-08', 'PENDING', 0, 2), nonDuty: '' }).title).toBe(
      'h님이 2026. 4. 8.의 문제를 아직 풀지 않았습니다',
    );
    const ex = renderStreak({
      ...base,
      view: view('2026-04-08', 'EXEMPT', 0, 0, { exemptReason: '시험기간' }),
      nonDuty: '',
    });
    expect(ex.title).toBe('h님은 2026. 4. 8.에 면제입니다');
    expect(ex.description).toBe('푼 문제 수: 0, 조건에 맞는 문제 수: 0\n면제 사유: 시험기간');
    expect(renderStreak({ ...base, view: view('2026-04-08', 'HOLD'), nonDuty: '' }).title).toBe(
      'h님의 2026. 4. 8. 결과를 확인하고 있습니다',
    );
    const nd = renderStreak({ ...base, view: null, nonDuty: '의무 시작일(2026. 4. 9.) 전이에요.' });
    expect(nd.title).toBe('h님은 2026. 4. 8.에 스트릭 대상이 아닙니다');
    expect(nd.description).toBe('의무 시작일(2026. 4. 9.) 전이에요.');
  });
});

describe('/기록', () => {
  it('"hyeonggeon님의 스트릭 기록" / 굵은 요약 / ✅2026. 4. 6.[1문제/1문제], ❔2026. 4. 7.[?문제/?문제]', () => {
    const ws = '2026-04-06';
    const days = Array.from({ length: 7 }, (_, k) => {
      const day = addDays(ws, k);
      return { day, view: k === 0 ? view(day, 'SUCCESS', 1, 1) : view(day, 'PENDING') };
    });
    const e = renderRecord({
      member: member('hyeonggeon'),
      days,
      fine: { amount: 0, settled: false },
      requester: { name: 'hyeonggeon2486', avatar: null },
      now: kst(2026, 4, 7, 13),
    });
    expect(e.title).toBe('hyeonggeon님의 스트릭 기록');
    expect(e.color).toBe(LIME);
    expect(e.description).toBe(
      [
        '**성공: 1일, 실패: 0일, 벌금: 0원 (진행중)**',
        '✅2026. 4. 6.[1문제/1문제]',
        '❔2026. 4. 7.[?문제/?문제]',
        '❔2026. 4. 8.[?문제/?문제]',
        '❔2026. 4. 9.[?문제/?문제]',
        '❔2026. 4. 10.[?문제/?문제]',
        '❔2026. 4. 11.[?문제/?문제]',
        '❔2026. 4. 12.[?문제/?문제]',
      ].join('\n'),
    );
    expect(e.footer?.text).toBe('hyeonggeon2486님이 요청');
  });

  it('정산된 주는 (진행중) 없이, 실패·면제·의무 없음 표시', () => {
    const e = renderRecord({
      member: member('h'),
      days: [
        { day: '2026-04-13', view: view('2026-04-13', 'FAIL', 0, 2) },
        { day: '2026-04-14', view: view('2026-04-14', 'EXEMPT') },
        { day: '2026-04-15', view: null },
      ],
      fine: { amount: 2000, settled: true },
      requester: { name: 'r', avatar: null },
      now: NOW,
    });
    expect(e.description).toBe(
      [
        '**성공: 0일, 실패: 1일, 면제: 1일, 벌금: 2,000원**',
        '❌2026. 4. 13.[0문제/2문제]',
        '➖2026. 4. 14.[면제]',
        '➖2026. 4. 15.[의무 없음]',
      ].join('\n'),
    );
  });
});

describe('/풀이제한 (나만 보기)', () => {
  it('지금 내 최소 난이도와 현재 티어·권장 난이도', () => {
    const e = renderTierLimit({
      member: member('h'),
      tier: 11,
      minLevel: 7,
      baseMinLevel: 7,
      rule: TIER_RULES.find((r) => r.tier === 11) ?? null,
      requester: { name: 'r', avatar: null },
      now: NOW,
      icon: (t) => `<:t${t}:1>`,
    });
    expect(e.title).toBe('h님의 풀이 제한');
    expect(e.description?.split('\n')).toEqual([
      '**최소 난이도: <:t7:1> Silver IV 이상**',
      '현재 티어: <:t11:1> Gold V',
      '권장 난이도: <:t7:1> Silver IV ~ <:t12:1> Gold IV',
      '티어가 바뀌면 그 뒤에 푼 문제부터 새 기준이 적용돼요.',
    ]);
  });

  it('난이도 완화 중이면 알려 준다', () => {
    const e = renderTierLimit({
      member: member('h'),
      tier: 11,
      minLevel: 5,
      baseMinLevel: 7,
      rule: null,
      requester: { name: 'r', avatar: null },
      now: NOW,
      icon: () => '',
    });
    expect(e.description).toContain('**최소 난이도: Bronze I 이상**');
    expect(e.description).toContain('난이도 완화 적용 중 (원래 Silver IV 이상)');
  });
});

describe('/벌금·/알림설정·목록', () => {
  const requester = { name: 'r', avatar: null };
  it('나: 시즌 누적과 이번 주, 주차별 내역', () => {
    const e = renderMyFine({
      member: member('h'),
      seasonName: '2026 봄',
      seasonTotal: 18000,
      week: { weekStart: '2026-04-20', amount: 4000, settled: false, isCurrent: true },
      bills: [
        { weekStart: '2026-04-13', amount: 16000 },
        { weekStart: '2026-04-06', amount: 0 },
      ],
      requester,
      now: NOW,
    });
    expect(e.title).toBe('h님의 벌금');
    expect(e.description).toBe(
      [
        '**시즌 누적: 18,000원, 이번 주: 4,000원 (진행중)**',
        '❌2026. 4. 13. ~ 2026. 4. 19.[16,000원]',
        '✅2026. 4. 6. ~ 2026. 4. 12.[0원]',
      ].join('\n'),
    );
  });

  it('전체(주간)는 주간 정산 공지와 같은 줄 형식, 시즌 누적은 많이 낸 순', () => {
    const [w] = weekFinePages(
      '2026-04-13',
      [
        { handle: 'a', amount: 16000 },
        { handle: 'b', amount: 0 },
      ],
      false,
      requester,
      NOW,
    );
    expect(w?.title).toBe('2026. 4. 13. ~ 2026. 4. 19. 벌금 목록');
    expect(w?.description).toBe('**인원: 2명, 합계: 16,000원 (진행중)**\n❌ a [16,000원]\n✅ b [0원]');
    const [s] = seasonFinePages(
      '2026 봄',
      [
        { handle: 'low', total: 2000 },
        { handle: 'high', total: 24000 },
      ],
      requester,
      NOW,
    );
    expect(s?.description).toBe('**인원: 2명, 합계: 26,000원**\n❌ high [24,000원]\n❌ low [2,000원]');
  });

  it('알림설정', () => {
    expect(renderRemind(member('h'), '22:00', requester, NOW).description?.split('\n')[0]).toBe(
      '**리마인드 DM: 매일 22:00**',
    );
    expect(renderRemind(member('h'), '01:30', requester, NOW).description).toContain(
      '06:00 전이라 다음 날 새벽 01:30에 보내요',
    );
    expect(renderRemind(member('h'), null, requester, NOW).description?.split('\n')[0]).toBe(
      '**리마인드 DM: 꺼짐**',
    );
  });

  it('여러 페이지면 꼬리말 "○○님이 요청" 뒤에 페이지 번호를 붙인다', () => {
    const pages = listPages(
      { title: '목록', summary: '인원: 30명', requester: { name: 'jong0304', avatar: 'x' }, now: NOW },
      Array.from({ length: 30 }, (_, k) => `✅ m${k}`),
    );
    expect(pages).toHaveLength(2);
    expect(pages[1]?.description?.startsWith('**인원: 30명**\n✅ m25')).toBe(true);
    const reply = new Pagers().create('u', pages, NOW);
    const first = (reply.embeds as Array<{ footer?: { text: string; icon_url?: string } }>)[0];
    expect(first?.footer).toEqual({ text: 'jong0304님이 요청 · 1/2 페이지', icon_url: 'x' });
  });
});
