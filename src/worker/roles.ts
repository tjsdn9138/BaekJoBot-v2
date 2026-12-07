// 티어 역할 동기화 (기획서 A-04). 티어 그룹이 바뀐 회원만 역할을 바꾼다.

import { eq } from 'drizzle-orm';
import { tierRoleGroup, TIER_ROLE_GROUPS } from '../domain/tier.js';
import { members, profiles } from '../infra/db/schema.js';
import { toSendError, type DiscordGateway } from '../infra/discord/gateway.js';
import type { AppContext } from '../app/context.js';
import { alertAdmins } from '../app/outbox.js';

const MAX_PER_RUN = 20;
const ALERT_AFTER = 3;

export async function runRoles(ctx: AppContext, gateway: DiscordGateway): Promise<void> {
  if (ctx.config.discord.tierRoleIds.length === 0) return;
  const rows = ctx.db
    .select({ member: members, tier: profiles.tier })
    .from(members)
    .leftJoin(profiles, eq(profiles.memberId, members.id))
    .all();
  let done = 0;
  for (const { member, tier } of rows) {
    if (done >= MAX_PER_RUN) break;
    // 활동 회원은 티어에 맞는 역할, 그 밖의 회원은 티어 역할 없음
    const desired = member.status === 'ACTIVE' ? tierRoleGroup(tier ?? 0) : null;
    if (desired === member.appliedRoleGroup) continue;
    if (member.status !== 'ACTIVE' && member.appliedRoleGroup === null) continue;
    done++;
    try {
      await gateway.setTierRole(member.discordId, desired);
      ctx.db
        .update(members)
        .set({ appliedRoleGroup: desired, roleFailCount: 0 })
        .where(eq(members.id, member.id))
        .run();
    } catch (e) {
      const err = toSendError(e);
      // 서버에 없는 회원이면 더 시도하지 않는다
      if (err.code === 10007) {
        ctx.db.update(members).set({ appliedRoleGroup: desired }).where(eq(members.id, member.id)).run();
        continue;
      }
      const failCount = member.roleFailCount + 1;
      ctx.db.update(members).set({ roleFailCount: failCount }).where(eq(members.id, member.id)).run();
      if (failCount === ALERT_AFTER) {
        const name = desired === null ? '없음' : TIER_ROLE_GROUPS[desired];
        alertAdmins(
          ctx,
          `role-fail:${member.id}:${desired}`,
          `티어 역할 변경 실패: ${member.handle} → ${name} (${err.message}). 봇 역할이 티어 역할보다 위에 있는지 확인해 주세요.`,
        );
      }
    }
  }
}
