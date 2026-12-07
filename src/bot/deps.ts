import { PermissionFlagsBits, type Interaction } from 'discord.js';
import type { AppContext } from '../app/context.js';
import type { TierEmojis } from '../infra/discord/tier-emojis.js';
import type { SolvedAcApi } from '../infra/solvedac/types.js';
import type { Confirmations, Cooldowns, Pagers } from './ui.js';

export interface BotDeps {
  ctx: AppContext;
  solved: SolvedAcApi;
  cooldowns: Cooldowns;
  pagers: Pagers;
  confirms: Confirmations;
  tierEmojis: TierEmojis;
}

/** 관리자 여부는 명령어를 실행할 때마다 확인한다 (v1 E6 재발 방지) */
export function isAdmin(i: Interaction, adminRoleId: string): boolean {
  if (!i.inGuild()) return false;
  if (i.memberPermissions?.has(PermissionFlagsBits.Administrator)) return true;
  const roles = i.member?.roles;
  if (!roles) return false;
  if (Array.isArray(roles)) return roles.includes(adminRoleId);
  return 'cache' in roles ? roles.cache.has(adminRoleId) : false;
}
