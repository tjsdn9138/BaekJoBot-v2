// /정보: v1과 같은 생김새 (자기소개 대신 현재 최소 난이도·누적 벌금), 티어 아이콘 이모지, 프로필 정보 저장
import { eq } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';
import { registerMember } from '../../src/app/members.js';
import { renderInfo } from '../../src/bot/render.js';
import { levelNameEn, tierNameEn } from '../../src/domain/tier.js';
import { formatKstDateDots } from '../../src/domain/time.js';
import { profiles, type Member } from '../../src/infra/db/schema.js';
import { ensureTierEmojis, TierEmojis, tierEmojiName } from '../../src/infra/discord/tier-emojis.js';
import { silentLogger } from '../../src/infra/logger.js';
import { FakeClock, FakeSolvedAc, kst, makeCtx } from '../helpers.js';

const member: Member = {
  id: 1,
  discordId: '1',
  handle: 'gw0nhj',
  handleKey: 'gw0nhj',
  solvedacId: 1,
  status: 'ACTIVE',
  handleOk: true,
  joinedAt: kst(2026, 3, 11, 20),
  baselineAt: kst(2026, 3, 11, 20),
  leftAt: null,
  remindTime: null,
  appliedRoleGroup: null,
  roleFailCount: 0,
};

describe('/정보 임베드', () => {
  it('v1 구성: 제목·프로필 링크·3칸 격자·등록 날짜·요청자 꼬리말', () => {
    const e = renderInfo({
      member,
      nickname: 'gw0nhj',
      bojHandle: 'gw0nhj',
      profileImageUrl: 'https://example.com/p.png',
      tier: 10,
      rating: 688,
      solvedCount: 71,
      minLevel: 6,
      seasonFine: 24000,
      requester: { name: 'gw0nhj', avatar: 'https://example.com/a.png' },
      now: kst(2026, 4, 21, 12, 49),
      icon: (t) => `<:tier_${String(t).padStart(2, '0')}:1>`,
    });
    expect(e.title).toBe('gw0nhj님의 정보');
    expect(e.description).toBe('https://solved.ac/profile/gw0nhj');
    expect(e.color).toBe(0xffffff);
    expect(e.thumbnail).toEqual({ url: 'https://example.com/p.png' });
    expect(e.fields?.map((f) => [f.name, f.value, f.inline ?? false])).toEqual([
      ['디스코드 닉네임', 'gw0nhj', true],
      ['BOJ 핸들', 'gw0nhj', true],
      ['​', '​', true],
      ['현재 최소 난이도', '<:tier_06:1> Silver V 이상', true],
      ['누적 벌금', '24,000원', true],
      ['​', '​', true],
      ['푼 문제 수', '71', true],
      ['티어', '<:tier_10:1> Silver I', true],
      ['레이팅', '688', true],
      ['등록 날짜', '2026. 3. 11.', false],
    ]);
    expect(e.footer).toEqual({ text: 'gw0nhj님이 요청', icon_url: 'https://example.com/a.png' });
    expect(e.timestamp).toBe('2026-04-21T03:49:00.000Z');
  });

  it('아이콘·프로필 사진이 없으면 이름만, 썸네일 없음', () => {
    const e = renderInfo({
      member: { ...member, status: 'LEFT' },
      nickname: '',
      bojHandle: null,
      profileImageUrl: null,
      tier: 0,
      rating: null,
      solvedCount: null,
      minLevel: 1,
      seasonFine: 0,
      requester: { name: 'admin', avatar: null },
      now: kst(2026, 4, 21, 12),
      icon: () => '',
    });
    expect(e.title).toBe('gw0nhj님의 정보 (탈퇴)');
    expect(e.thumbnail).toBeUndefined();
    const v = Object.fromEntries((e.fields ?? []).map((f) => [f.name, f.value]));
    expect(v['티어']).toBe('Unrated');
    expect(v['현재 최소 난이도']).toBe('Bronze V 이상');
    expect(v['BOJ 핸들']).toBe('gw0nhj');
    expect(v['누적 벌금']).toBe('0원');
  });

  it('영어 티어·난이도 표기와 날짜 표기', () => {
    expect(tierNameEn(10)).toBe('Silver I');
    expect(tierNameEn(31)).toBe('Master');
    expect(tierNameEn(null)).toBe('Unrated');
    expect(levelNameEn(1)).toBe('Bronze V');
    expect(levelNameEn(17)).toBe('Platinum IV');
    expect(levelNameEn(30)).toBe('Ruby I');
    expect(formatKstDateDots(kst(2026, 3, 11, 23, 59))).toBe('2026. 3. 11.');
  });
});

describe('티어 이모지', () => {
  it('없는 아이콘만 앱 이모지로 올리고 32개 모두 쓸 수 있게 한다', async () => {
    const created: string[] = [];
    const existing = new Map([['e5', { name: tierEmojiName(5), toString: () => '<:tier_05:500>' }]]);
    const client = {
      application: {
        emojis: {
          fetch: async () => ({
            find: (pred: (e: { name: string }) => boolean) => [...existing.values()].find(pred),
          }),
          create: async ({ name }: { name: string; attachment: Buffer }) => {
            created.push(name);
            return { name, toString: () => `<:${name}:1>` };
          },
        },
      },
    };
    const store = new TierEmojis();
    await ensureTierEmojis(client as never, store, silentLogger());
    expect(store.size).toBe(32);
    expect(created).toHaveLength(31);
    expect(created).not.toContain('tier_05');
    expect(store.get(5)).toBe('<:tier_05:500>');
    expect(store.get(31)).toBe('<:tier_31:1>');
    expect(store.get(null)).toBe('<:tier_00:1>');
  });
});

describe('프로필 정보 저장', () => {
  it('등록할 때 프로필 사진과 연동된 백준 핸들을 저장한다', async () => {
    const { ctx, clock } = makeCtx(kst(2026, 4, 16, 10));
    const solved = new FakeSolvedAc(clock as FakeClock);
    const user = solved.addUser('newhandle', 10);
    user.profileImageUrl = 'https://example.com/p.png';
    user.ojAccounts = [
      { ojId: 'doj', handle: 'dojname' },
      { ojId: 'boj', handle: 'oldbojname' },
    ];
    const r = await registerMember(ctx, solved, '1', 'newhandle');
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    const p = ctx.db.select().from(profiles).where(eq(profiles.memberId, r.member.id)).get();
    expect(p).toMatchObject({ profileImageUrl: 'https://example.com/p.png', bojHandle: 'oldbojname' });
  });
});
