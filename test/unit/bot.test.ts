// 명령어 정의가 디스코드 제한을 지키는지, CSV 입출력이 맞는지
import { describe, expect, it } from 'vitest';
import { buildFinesCsv } from '../../src/bot/admin-commands.js';
import { allCommandsJson } from '../../src/bot/commands.js';

const NAME_RE = /^[-_\p{L}\p{N}]{1,32}$/u;

function walk(o: unknown, visit: (name: string, desc: string | undefined) => void): void {
  if (!o || typeof o !== 'object') return;
  const rec = o as Record<string, unknown>;
  if (typeof rec.name === 'string')
    visit(rec.name, typeof rec.description === 'string' ? rec.description : undefined);
  for (const key of ['options', 'choices']) {
    const v = rec[key];
    if (Array.isArray(v)) for (const x of v) walk(x, visit);
  }
}

describe('명령어 정의', () => {
  const cmds = allCommandsJson();
  it('회원 명령어 7개 + /관리', () => {
    expect(cmds.map((c) => c.name)).toEqual([
      '등록',
      '정보',
      '스트릭',
      '기록',
      '벌금',
      '알림설정',
      '풀이제한',
      '관리',
    ]);
  });
  it('이름·설명 길이와 명령어당 8,000자 제한', () => {
    for (const c of cmds) {
      let total = 0;
      walk(c, (name, desc) => {
        total += name.length + (desc?.length ?? 0);
        if (desc !== undefined) {
          expect(name).toMatch(NAME_RE);
          expect(name).toBe(name.toLowerCase());
          expect(desc.length).toBeGreaterThan(0);
          expect(desc.length).toBeLessThanOrEqual(100);
        }
      });
      expect(total).toBeLessThanOrEqual(8000);
    }
  });
  it('관리자 명령어는 기본 권한으로 숨긴다', () => {
    const admin = cmds.find((c) => c.name === '관리');
    expect(admin?.default_member_permissions).toBeTruthy();
    expect(cmds.filter((c) => c.name !== '관리').every((c) => !c.default_member_permissions)).toBe(true);
  });
});

describe('CSV', () => {
  it('벌금 내보내기: 핸들, 주차별 금액, 합계 (엑셀용 BOM)', () => {
    const csv = buildFinesCsv(
      [
        { handle: 'b_user', weekStart: '2026-04-06', amount: 2000 },
        { handle: 'a_user', weekStart: '2026-04-06', amount: 0 },
        { handle: 'a_user', weekStart: '2026-04-13', amount: 16000 },
      ],
      ['2026-04-06', '2026-04-13'],
    );
    expect(csv.charCodeAt(0)).toBe(0xfeff);
    expect(csv.slice(1).split('\r\n')).toEqual([
      '핸들,2026-04-06~2026-04-12,2026-04-13~2026-04-19,합계',
      'a_user,0,16000,16000',
      'b_user,2000,,2000',
      '',
    ]);
  });
});
