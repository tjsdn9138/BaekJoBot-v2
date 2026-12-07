// solved.ac 티어 아이콘을 디스코드 앱 이모지(봇 전용, 서버 이모지 칸을 쓰지 않음)로 올려 쓴다.
// 아이콘 파일: assets/tier/t00.png(언레이티드) ~ t31.png(마스터). 문제 난이도 1~30도 같은 아이콘을 쓴다.
// 봇이 켜질 때 없는 것만 올리고, 이미 있으면 그대로 쓴다.

import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Client } from 'discord.js';
import type { Logger } from '../logger.js';

/** 저장소 루트의 assets/tier (src/infra/discord, dist/infra/discord 어디서 실행해도 세 단계 위) */
export const TIER_ASSETS_DIR = join(import.meta.dirname, '..', '..', '..', 'assets', 'tier');

const pad = (n: number): string => String(n).padStart(2, '0');
export const tierEmojiName = (tier: number): string => `tier_${pad(tier)}`;

/** 티어(0~31) → 이모지 문자열(<:tier_11:123...>). 아직 없으면 빈 문자열 */
export class TierEmojis {
  private readonly map = new Map<number, string>();

  get(tier: number | null): string {
    const t = tier === null ? 0 : Math.max(0, Math.min(31, tier));
    return this.map.get(t) ?? '';
  }

  set(tier: number, emoji: string): void {
    this.map.set(tier, emoji);
  }

  get size(): number {
    return this.map.size;
  }
}

export async function ensureTierEmojis(
  client: Client,
  store: TierEmojis,
  log: Logger,
  dir = TIER_ASSETS_DIR,
): Promise<void> {
  const app = client.application;
  if (!app) return;
  const existing = await app.emojis.fetch();
  let created = 0;
  for (let tier = 0; tier <= 31; tier++) {
    const name = tierEmojiName(tier);
    let emoji = existing.find((e) => e.name === name);
    if (!emoji) {
      const file = join(dir, `t${pad(tier)}.png`);
      if (!existsSync(file)) continue;
      emoji = await app.emojis.create({ attachment: readFileSync(file), name });
      created++;
    }
    store.set(tier, emoji.toString());
  }
  log.info({ ready: store.size, created }, '티어 이모지 준비');
}
