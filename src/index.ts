// 진입점: 한 프로세스에서 디스코드 모듈과 작업 루프를 함께 시작한다 (기획서 4.2절).

import { existsSync } from 'node:fs';
import { Events } from 'discord.js';
import { parseConfig } from './config/env.js';
import { HOUR_MS, studyDayOf } from './domain/time.js';
import { systemClock, type AppContext } from './app/context.js';
import { alertAdmins } from './app/outbox.js';
import { attachHandlers, createDiscordClient, reconcileMembers, registerCommands } from './bot/client.js';
import type { BotDeps } from './bot/deps.js';
import { Confirmations, Cooldowns, Pagers } from './bot/ui.js';
import { openDatabase } from './infra/db/client.js';
import { DiscordJsGateway } from './infra/discord/gateway.js';
import { ensureTierEmojis, TierEmojis } from './infra/discord/tier-emojis.js';
import { createLogger } from './infra/logger.js';
import { SolvedAcClient } from './infra/solvedac/client.js';
import { RateLimiter } from './infra/solvedac/rate-limiter.js';
import { Worker } from './worker/loop.js';

if (existsSync('.env')) process.loadEnvFile('.env');

let config;
try {
  config = parseConfig(process.env);
} catch (e) {
  console.error((e as Error).message);
  process.exit(1);
}

const log = createLogger(config.logLevel);
const db = openDatabase(config.storage.databasePath);
const ctx: AppContext = { db, config, log, clock: systemClock };

const day = (): string => studyDayOf(ctx.clock.now());
const solved = new SolvedAcClient(config.solvedac, new RateLimiter(config.solvedac.ratePerSec, 10), log, {
  onRateLimited: (ms) =>
    alertAdmins(
      ctx,
      `429:${Math.floor(ctx.clock.now() / HOUR_MS)}`,
      `solved.ac 호출 제한(429) 발생: ${Math.ceil(ms / 60_000)}분간 호출 중지`,
    ),
  onAuthError: (msg) =>
    alertAdmins(
      ctx,
      `solvedac-auth:${day()}`,
      `solved.ac 인증 오류: ${msg} — SOLVEDAC_CLIENT_ID / SOLVEDAC_CLIENT_SECRET을 확인해 주세요.`,
    ),
  onContractError: (path, msg) =>
    alertAdmins(
      ctx,
      `contract:${path.replace(/\/users\/[^/?]+/, '/users/*').split('?')[0]}:${day()}`,
      `solved.ac 응답 형식이 예상과 달라요 (${path.split('?')[0]}): ${msg.slice(0, 500)}`,
    ),
});

const deps: BotDeps = {
  ctx,
  solved,
  cooldowns: new Cooldowns(),
  pagers: new Pagers(),
  confirms: new Confirmations(),
  tierEmojis: new TierEmojis(),
};
const client = createDiscordClient();
attachHandlers(client, deps);
const worker = new Worker({ ctx, solved, gateway: new DiscordJsGateway(client, config.discord) });

client.once(Events.ClientReady, async (c) => {
  log.info({ user: c.user.tag }, '디스코드 연결됨');
  try {
    await registerCommands(config.discord);
    log.info('명령어 등록 완료');
  } catch (e) {
    log.error({ err: e }, '명령어 등록 실패');
  }
  try {
    await ensureTierEmojis(c, deps.tierEmojis, log);
  } catch (e) {
    log.error({ err: e }, '티어 이모지 준비 실패 (아이콘 없이 표시)');
  }
  try {
    const left = await reconcileMembers(ctx, c);
    if (left > 0) log.info({ left }, '봇이 꺼져 있는 동안 나간 회원 반영');
  } catch (e) {
    log.error({ err: e }, '서버 회원 대조 실패 (GuildMembers 권한을 확인해 주세요)');
  }
  worker.start();
  log.info('작업 루프 시작');
});

let shuttingDown = false;
async function shutdown(signal: string): Promise<void> {
  if (shuttingDown) return;
  shuttingDown = true;
  log.info({ signal }, '종료 중');
  await worker.stop();
  await client.destroy();
  db.$client.close();
  process.exit(0);
}
process.on('SIGINT', () => void shutdown('SIGINT'));
process.on('SIGTERM', () => void shutdown('SIGTERM'));
process.on('unhandledRejection', (e) => log.error({ err: e }, 'unhandledRejection'));

try {
  await client.login(config.discord.token);
} catch (e) {
  log.fatal({ err: (e as Error).message }, '디스코드 로그인 실패 — DISCORD_TOKEN을 확인해 주세요');
  db.$client.close();
  process.exit(1);
}
