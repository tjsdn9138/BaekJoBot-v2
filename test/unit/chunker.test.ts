// 4.4절 메시지 분할: 인원이 많아도 디스코드 제한을 넘지 않고, 항목이 잘리지 않으며, 빈 필드가 없다.
// 일일·주간 공지는 v1 백조봇 공지와 같은 생김새여야 한다 (운영진 요청, 스크린샷 기준).
import { describe, expect, it } from 'vitest';
import {
  buildListMessages,
  buildNoticeMessages,
  chunkItems,
  validateMessage,
} from '../../src/domain/chunker.js';
import { dailyNotice, escapeMd, weeklyNotice, type DailyEntry } from '../../src/domain/format.js';

const handles = (n: number, prefix = 'handle_'): string[] =>
  Array.from({ length: n }, (_, i) => `${prefix}${String(i).padStart(3, '0')}_${'x'.repeat(i % 20)}`);

describe('분할기', () => {
  it('항목을 쪼개지 않고 1024자 이하로 묶는다', () => {
    const items = handles(300);
    const chunks = chunkItems(items, 1024, ', ');
    expect(chunks.every((c) => c.length <= 1024)).toBe(true);
    expect(chunks.join(', ').split(', ')).toEqual(items);
  });

  it('필드형 공지(운영 리포트)도 빈 필드 없이 제한을 지킨다', () => {
    const messages = buildNoticeMessages({
      title: '리포트',
      sections: [
        { name: '빈 목록', items: [] },
        { name: '긴 목록', items: handles(300) },
      ],
    });
    for (const m of messages) expect(validateMessage(m)).toEqual([]);
  });
});

describe('일일 공지 (v1 생김새)', () => {
  it('스크린샷과 같은 구성: 제목, 굵은 요약, 등록 순서 명단, 꼬리말', () => {
    const entries: DailyEntry[] = [
      { handle: 'tjsdn9138', outcome: 'SUCCESS', qualified: 3, total: 3 },
      { handle: 'mickey7777', outcome: 'SUCCESS', qualified: 2, total: 2 },
      { handle: 'lilu060813', outcome: 'FAIL', qualified: 0, total: 0 },
      { handle: 'gardenstoney', outcome: 'SUCCESS', qualified: 42, total: 74 },
    ];
    const [m, ...rest] = buildListMessages(
      dailyNotice({ day: '2026-03-24', entries, timestamp: '2026-03-24T21:02:00.000Z' }),
    );
    expect(rest).toHaveLength(0);
    expect(m?.embeds?.[0]).toEqual({
      title: '2026. 3. 24. 스트릭 목록',
      description: [
        '**성공: 3명, 실패: 1명**',
        '✅ tjsdn9138 [3문제/3문제]',
        '✅ mickey7777 [2문제/2문제]',
        '❌ lilu060813 [0문제/0문제]',
        '✅ gardenstoney [42문제/74문제]',
      ].join('\n'),
      color: 0xadff2f,
      footer: { text: '스트릭 알림' },
      timestamp: '2026-03-24T21:02:00.000Z',
    });
  });

  it('면제·보류가 있을 때만 요약에 붙는다', () => {
    const spec = dailyNotice({
      day: '2026-04-16',
      entries: [
        { handle: 'a', outcome: 'EXEMPT', qualified: 0, total: 0, reason: '시험기간' },
        { handle: 'b', outcome: 'HOLD', qualified: 0, total: 0 },
        { handle: 'c', outcome: 'FAIL', qualified: 0, total: 2 },
      ],
    });
    expect(spec.summary).toBe('성공: 0명, 실패: 1명, 면제: 1명, 보류: 1명');
    expect(spec.lines).toEqual(['➖ a [면제: 시험기간]', '⏳ b [확인 중]', '❌ c [0문제/2문제]']);
  });

  it('300명이어도 메시지마다 제한을 지키고 모든 회원이 한 번씩 나온다', () => {
    const all = handles(300);
    const messages = buildListMessages(
      dailyNotice({
        day: '2026-04-19',
        entries: all.map((h, i) => ({
          handle: h,
          outcome: i % 3 === 0 ? 'FAIL' : 'SUCCESS',
          qualified: i % 3 === 0 ? 0 : 1,
          total: 2,
        })),
        timestamp: '2026-04-19T21:10:00.000Z',
      }),
    );
    expect(messages.length).toBeGreaterThan(1);
    for (const m of messages) expect(validateMessage(m)).toEqual([]);
    expect(messages[1]?.embeds?.[0]?.title).toBe('2026. 4. 19. 스트릭 목록 (계속)');
    // 꼬리말·시각은 마지막 메시지에만
    expect(messages[0]?.embeds?.[0]?.footer).toBeUndefined();
    expect(messages.at(-1)?.embeds?.[0]?.footer?.text).toBe('스트릭 알림');
    const text = messages.map((m) => m.embeds?.[0]?.description ?? '').join('\n');
    // 핸들의 _는 서식으로 바뀌지 않게 \_ 로 들어간다
    for (const h of all)
      expect(text.split('\n').filter((l) => l.includes(` ${escapeMd(h)} [`))).toHaveLength(1);
  });

  it('회원이 없으면 요약만', () => {
    const [m] = buildListMessages(dailyNotice({ day: '2026-04-19', entries: [] }));
    expect(m?.embeds?.[0]?.description).toBe('**성공: 0명, 실패: 0명**');
    expect(validateMessage(m ?? {})).toEqual([]);
  });
});

describe('주간 정산 공지 (v1 생김새)', () => {
  it('인원·합계(천 단위 쉼표), 벌금 있으면 ❌, 0원은 ✅, 등록 순서 그대로', () => {
    const spec = weeklyNotice({
      weekStart: '2026-04-20',
      bills: [
        { handle: 'tjsdn9138', amount: 16000, failDays: 4 },
        { handle: 'mickey7777', amount: 0, failDays: 0 },
        { handle: 'ianpp', amount: 4000, failDays: 2 },
      ],
      account: null,
      timestamp: '2026-04-26T21:05:00.000Z',
    });
    const [m] = buildListMessages(spec);
    expect(m?.embeds?.[0]).toEqual({
      title: '2026. 4. 20. ~ 2026. 4. 26. 주간 정산',
      description: [
        '**인원: 3명, 합계: 20,000원**',
        '❌ tjsdn9138 [16,000원]',
        '✅ mickey7777 [0원]',
        '❌ ianpp [4,000원]',
      ].join('\n'),
      color: 0xadff2f,
      footer: { text: '주간 정산' },
      timestamp: '2026-04-26T21:05:00.000Z',
    });
  });

  it('납부 계좌가 있으면 명단 아래에 표시', () => {
    const [m] = buildListMessages(
      weeklyNotice({
        weekStart: '2026-04-20',
        bills: [{ handle: 'a', amount: 2000, failDays: 1 }],
        account: '은행 123-456',
      }),
    );
    expect(m?.embeds?.[0]?.description).toBe(
      '**인원: 1명, 합계: 2,000원**\n❌ a [2,000원]\n\n납부 계좌: 은행 123-456',
    );
  });
});
