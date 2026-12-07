// 디스코드 모듈: 명령어·버튼·모달 처리, 탈퇴 감지 (기획서 4.2절)
// 요청 권한은 Guilds, GuildMembers(탈퇴 감지)만 쓴다.

import {
  Client,
  Events,
  GatewayIntentBits,
  Partials,
  REST,
  Routes,
  type Interaction,
  type RepliableInteraction,
} from 'discord.js';
import type { Config } from '../config/env.js';
import { errorReply } from '../domain/format.js';
import type { AppContext } from '../app/context.js';
import { markLeft, memberByDiscordId } from '../app/members.js';
import { alertAdmins } from '../app/outbox.js';
import { members } from '../infra/db/schema.js';
import { eq } from 'drizzle-orm';
import { cmdAdmin } from './admin-commands.js';
import { allCommandsJson } from './commands.js';
import type { BotDeps } from './deps.js';
import {
  cmdFine,
  cmdInfo,
  cmdRegister,
  cmdRemind,
  cmdTierLimit,
  cmdStreak,
  cmdRecord,
  isRegisterModal,
  submitRegister,
} from './member-commands.js';
import { autocompleteDate, EPHEMERAL, errorCode } from './ui.js';

const COMMANDS: Record<
  string,
  (deps: BotDeps, i: import('discord.js').ChatInputCommandInteraction) => Promise<void>
> = {
  등록: cmdRegister,
  정보: cmdInfo,
  스트릭: cmdStreak,
  기록: cmdRecord,
  벌금: cmdFine,
  알림설정: cmdRemind,
  풀이제한: cmdTierLimit,
  관리: cmdAdmin,
};

export function createDiscordClient(): Client {
  return new Client({
    intents: [GatewayIntentBits.Guilds, GatewayIntentBits.GuildMembers],
    // 캐시에 없는 회원이 나가도 탈퇴 이벤트를 받는다
    partials: [Partials.GuildMember, Partials.User],
  });
}

export function attachHandlers(client: Client, deps: BotDeps): void {
  const { ctx } = deps;
  client.on(Events.InteractionCreate, (i) => void route(deps, i));

  client.on(Events.GuildMemberRemove, (m) => {
    if (m.guild.id !== ctx.config.discord.guildId) return;
    const member = memberByDiscordId(ctx.db, m.id);
    if (member) markLeft(ctx, member, ctx.clock.now());
  });

  client.on(Events.GuildMemberAdd, (m) => {
    if (m.guild.id !== ctx.config.discord.guildId) return;
    const member = memberByDiscordId(ctx.db, m.id);
    if (member && member.status !== 'ACTIVE') {
      alertAdmins(
        ctx,
        `rejoin:${member.id}:${ctx.clock.now()}`,
        `서버 재입장: ${member.handle} (현재 ${member.status}) → 필요하면 /관리 회원 복귀`,
      );
    }
  });
}

async function replyError(i: RepliableInteraction, text: string): Promise<void> {
  try {
    if (i.deferred || i.replied) await i.followUp({ content: text, flags: EPHEMERAL });
    else await i.reply({ content: text, flags: EPHEMERAL });
  } catch {
    // 응답 시간이 지난 경우 등은 무시
  }
}

async function route(deps: BotDeps, i: Interaction): Promise<void> {
  const { ctx } = deps;
  const now = ctx.clock.now();
  try {
    if (i.isAutocomplete()) {
      await autocompleteDate(i, now);
      return;
    }
    if (i.isChatInputCommand()) {
      if (i.guildId !== ctx.config.discord.guildId) {
        await i.reply({ content: '스터디 서버에서만 사용할 수 있어요.', flags: EPHEMERAL });
        return;
      }
      const handler = COMMANDS[i.commandName];
      if (handler) await handler(deps, i);
      return;
    }
    if (i.isButton()) {
      if (i.customId.startsWith('page:')) await deps.pagers.handle(i, now);
      else if (i.customId.startsWith('confirm:')) await deps.confirms.handle(i, now);
      return;
    }
    if (i.isModalSubmit()) {
      if (isRegisterModal(i.customId)) await submitRegister(deps, i);
    }
  } catch (e) {
    const code = errorCode();
    const name = i.isChatInputCommand() ? `/${i.commandName}` : 'customId' in i ? String(i.customId) : i.type;
    ctx.log.error({ err: e, code, name }, '명령어 처리 오류');
    alertAdmins(ctx, `error:${code}`, `명령어 오류 ${code} (${name}): ${(e as Error)?.message ?? String(e)}`);
    if (i.isRepliable()) await replyError(i, errorReply(code));
  }
}

/** 운영 서버에 명령어 등록 (서버 단위라 즉시 반영) */
export async function registerCommands(cfg: Config['discord']): Promise<void> {
  const rest = new REST().setToken(cfg.token);
  await rest.put(Routes.applicationGuildCommands(cfg.appId, cfg.guildId), { body: allCommandsJson() });
}

/** 봇이 꺼져 있는 동안 서버를 나간 회원을 찾아 반영한다 (A-10) */
export async function reconcileMembers(ctx: AppContext, client: Client): Promise<number> {
  const guild = await client.guilds.fetch(ctx.config.discord.guildId);
  const present = await guild.members.fetch();
  let left = 0;
  for (const m of ctx.db.select().from(members).where(eq(members.status, 'ACTIVE')).all()) {
    if (!present.has(m.discordId)) {
      markLeft(ctx, m, ctx.clock.now(), ' (봇 시작 시 확인)');
      left++;
    }
  }
  return left;
}
