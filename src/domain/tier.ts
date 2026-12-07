// solved.ac 난이도(level)·티어(tier) 표기
// level: 0 = Unrated, 1 = 브론즈 5 ... 30 = 루비 1
// tier : 0 = 언레이티드, 1 = 브론즈 5 ... 30 = 루비 1, 31 = 마스터

const GROUP_NAMES = ['브론즈', '실버', '골드', '플래티넘', '다이아몬드', '루비'] as const;
const GROUP_SHORT = ['브', '실', '골', '플', '다', '루'] as const;
const GROUP_EN = ['Bronze', 'Silver', 'Gold', 'Platinum', 'Diamond', 'Ruby'] as const;
const ROMAN = ['I', 'II', 'III', 'IV', 'V'] as const;

export const MAX_LEVEL = 30;
export const MASTER_TIER = 31;

/** 디스코드 티어 역할 순서 (TIER_ROLE_IDS와 같은 순서) */
export const TIER_ROLE_GROUPS = [
  '브론즈',
  '실버',
  '골드',
  '플래티넘',
  '다이아몬드',
  '루비',
  '마스터',
] as const;

function groupAndStep(level: number): { group: number; step: number } {
  const group = Math.floor((level - 1) / 5);
  const step = 5 - ((level - 1) % 5);
  return { group, step };
}

/** 문제 난이도 이름: 실버 4 */
export function levelName(level: number): string {
  if (level <= 0) return 'Unrated';
  if (level > MAX_LEVEL) return '마스터';
  const { group, step } = groupAndStep(level);
  return `${GROUP_NAMES[group]} ${step}`;
}

/** 짧은 난이도 이름: 실4 */
export function levelShort(level: number): string {
  if (level <= 0) return '-';
  if (level > MAX_LEVEL) return '마스터';
  const { group, step } = groupAndStep(level);
  return `${GROUP_SHORT[group]}${step}`;
}

/** 영어 난이도 이름 (solved.ac 표기): Silver IV */
export function levelNameEn(level: number): string {
  if (level <= 0) return 'Unrated';
  if (level > MAX_LEVEL) return 'Master';
  const { group, step } = groupAndStep(level);
  return `${GROUP_EN[group]} ${ROMAN[step - 1]}`;
}

/** 영어 티어 이름 (v1 /정보 표기): Silver I, Master, Unrated */
export function tierNameEn(tier: number | null): string {
  if (tier === null || tier <= 0) return 'Unrated';
  if (tier >= MASTER_TIER) return 'Master';
  return levelNameEn(tier);
}

/** 회원 티어 이름 */
export function tierName(tier: number | null): string {
  if (tier === null || tier <= 0) return '언레이티드';
  if (tier >= MASTER_TIER) return '마스터';
  return levelName(tier);
}

/** 티어 역할 그룹 번호 (브론즈 0 ~ 루비 5, 마스터 6). 언레이티드는 null */
export function tierRoleGroup(tier: number | null): number | null {
  if (tier === null || tier <= 0) return null;
  if (tier >= MASTER_TIER) return 6;
  return Math.floor((tier - 1) / 5);
}

const GROUP_ALIASES: ReadonlyArray<readonly string[]> = [
  ['b', '브', '브론즈', 'bronze'],
  ['s', '실', '실버', 'silver'],
  ['g', '골', '골드', 'gold'],
  ['p', '플', '플래', '플레', '플래티넘', '플레티넘', 'platinum'],
  ['d', '다', '다이아', '다이아몬드', 'diamond'],
  ['r', '루', '루비', 'ruby'],
];

/**
 * 난이도 입력 해석: "실버 4", "실4", "s4", "S4", "7"(숫자 레벨), "브론즈1" 등.
 * 해석할 수 없으면 null.
 */
export function parseLevelInput(input: string): number | null {
  const s = input.trim().toLowerCase().replace(/\s+/g, '');
  if (/^\d{1,2}$/.test(s)) {
    const n = Number(s);
    return n >= 1 && n <= MAX_LEVEL ? n : null;
  }
  const m = /^([a-z가-힣]+)([1-5])$/.exec(s);
  if (!m) return null;
  const word = m[1] ?? '';
  const step = Number(m[2]);
  const group = GROUP_ALIASES.findIndex((aliases) => aliases.includes(word));
  if (group < 0) return null;
  return group * 5 + (6 - step);
}
