// 디스코드로 실제 전송하는 곳. 작업 루프는 이 인터페이스로만 디스코드에 접근한다.

import { DiscordAPIError, type Client, type MessageCreateOptions, type MessageEditOptions } from 'discord.js';
import type { Config } from '../../config/env.js';
import type { MessagePayload } from '../../domain/chunker.js';

export interface DiscordGateway {
  /** target: 채널 ID 또는 dm:<디스코드 ID>. 보낸 메시지 ID를 돌려준다 */
  send(target: string, payload: MessagePayload): Promise<string | null>;
  /** 채널에 보낸 메시지를 고친다 */
  edit(channelId: string, messageId: string, payload: MessagePayload): Promise<void>;
  /** 티어 역할을 group(브론즈 0 ~ 마스터 6)으로 맞춘다. null이면 티어 역할 모두 제거 */
  setTierRole(discordId: string, group: number | null): Promise<void>;
}

export class DiscordSendError extends Error {
  constructor(
    message: string,
    /** 다시 보내도 실패할 오류 (DM 차단, 채널 없음, 권한 없음 등) */
    readonly permanent: boolean,
    readonly code: number | null,
    readonly dmBlocked = false,
  ) {
    super(message);
    this.name = 'DiscordSendError';
  }
}

const PERMANENT_CODES = new Set([
  10003, // Unknown Channel
  10007, // Unknown Member
  10008, // Unknown Message (지워진 메시지)
  10013, // Unknown User
  50001, // Missing Access
  50013, // Missing Permissions
  50035, // Invalid Form Body
]);
const DM_BLOCKED = 50007; // Cannot send messages to this user

export function toSendError(e: unknown): DiscordSendError {
  if (e instanceof DiscordSendError) return e;
  if (e instanceof DiscordAPIError) {
    const code = typeof e.code === 'number' ? e.code : null;
    if (code === DM_BLOCKED) return new DiscordSendError('DM을 받을 수 없는 사용자', true, code, true);
    return new DiscordSendError(
      `${e.message} (code ${String(e.code)})`,
      code !== null && PERMANENT_CODES.has(code),
      code,
    );
  }
  return new DiscordSendError((e as Error)?.message ?? String(e), false, null);
}

export class DiscordJsGateway implements DiscordGateway {
  constructor(
    private readonly client: Client,
    private readonly cfg: Config['discord'],
  ) {}

  /** 꼬리말이 있는 임베드에는 봇 프로필 사진을 꼬리말 아이콘으로 붙인다 (v1 공지와 같은 생김새) */
  private withFooterIcon(payload: MessagePayload): MessagePayload {
    const icon = this.client.user?.displayAvatarURL();
    if (!icon || !payload.embeds) return payload;
    return {
      ...payload,
      embeds: payload.embeds.map((e) =>
        e.footer && !e.footer.icon_url ? { ...e, footer: { ...e.footer, icon_url: icon } } : e,
      ),
    };
  }

  async send(target: string, payload: MessagePayload): Promise<string | null> {
    const options = this.withFooterIcon(payload) as unknown as MessageCreateOptions;
    try {
      if (target.startsWith('dm:')) {
        const user = await this.client.users.fetch(target.slice(3));
        return (await user.send(options)).id;
      }
      const channel = await this.client.channels.fetch(target);
      if (!channel || !channel.isSendable())
        throw new DiscordSendError('메시지를 보낼 수 없는 채널', true, null);
      return (await channel.send(options)).id;
    } catch (e) {
      throw toSendError(e);
    }
  }

  async edit(channelId: string, messageId: string, payload: MessagePayload): Promise<void> {
    const options = this.withFooterIcon(payload) as unknown as MessageEditOptions;
    try {
      const channel = await this.client.channels.fetch(channelId);
      if (!channel || !channel.isTextBased())
        throw new DiscordSendError('메시지를 고칠 수 없는 채널', true, null);
      await channel.messages.edit(messageId, options);
    } catch (e) {
      throw toSendError(e);
    }
  }

  async setTierRole(discordId: string, group: number | null): Promise<void> {
    const roleIds = this.cfg.tierRoleIds;
    if (roleIds.length === 0) return;
    try {
      const guild = await this.client.guilds.fetch(this.cfg.guildId);
      const member = await guild.members.fetch(discordId);
      const desired = group === null ? null : (roleIds[group] ?? null);
      const toRemove = roleIds.filter((r) => r !== desired && member.roles.cache.has(r));
      if (toRemove.length > 0) await member.roles.remove(toRemove, '티어 변경');
      if (desired && !member.roles.cache.has(desired)) await member.roles.add(desired, '티어 변경');
    } catch (e) {
      throw toSendError(e);
    }
  }
}
