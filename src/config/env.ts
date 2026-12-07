// 환경변수 스키마 (기획서 4.8절). 시작할 때 검증하고 실패하면 즉시 종료한다.
// 시즌마다 바뀌는 값(벌금액, 제한 표, 기간, 납부 계좌)은 DB 시즌 설정으로 관리한다.

import { z } from 'zod';
import { DAY_MS, MINUTE_MS } from '../domain/time.js';

const snowflake = z.string().regex(/^\d{5,25}$/, '디스코드 ID(숫자)여야 해요');
const csv = (s: string): string[] =>
  s
    .split(',')
    .map((x) => x.trim())
    .filter((x) => x.length > 0);
const emptyToUndefined = (v: unknown): unknown => (typeof v === 'string' && v.trim() === '' ? undefined : v);

const EnvSchema = z.object({
  DISCORD_TOKEN: z.string().min(1),
  DISCORD_APP_ID: snowflake,
  GUILD_ID: snowflake,
  NOTICE_CHANNEL_ID: snowflake,
  ADMIN_CHANNEL_ID: snowflake,
  ADMIN_ROLE_ID: snowflake,
  TIER_ROLE_IDS: z
    .string()
    .default('')
    .transform(csv)
    .refine(
      (a) => a.length === 0 || a.length === 7,
      '브론즈~마스터 7개 역할 ID를 쉼표로 구분해 주세요 (비우면 역할 기능 끔)',
    )
    .refine((a) => a.every((x) => /^\d{5,25}$/.test(x)), '역할 ID는 숫자여야 해요'),
  SOLVEDAC_CLIENT_ID: z.string().min(1),
  SOLVEDAC_CLIENT_SECRET: z.string().min(1),
  SOLVEDAC_BASE_URL: z.url().default('https://solved.ac'),
  SOLVEDAC_RATE_PER_SEC: z.coerce.number().positive().max(2).default(1),
  COUNTED_JUDGES: z.string().default('boj').transform(csv),
  DATABASE_PATH: z.string().min(1).default('./data/baekjo.db'),
  BACKUP_DIR: z.string().min(1).default('./data/backups'),
  BACKUP_KEEP_DAYS: z.coerce.number().int().min(1).default(30),
  HEARTBEAT_URL: z.preprocess(emptyToUndefined, z.url().optional()),
  LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace']).default('info'),
  FINALIZE_GRACE_MIN: z.coerce.number().int().min(0).max(50).default(10),
  HOLD_AFTER_MIN: z.coerce.number().int().min(15).max(600).default(60),
});

export interface Config {
  discord: {
    token: string;
    appId: string;
    guildId: string;
    noticeChannelId: string;
    adminChannelId: string;
    adminRoleId: string;
    /** 브론즈 ~ 마스터 7개. 비어 있으면 티어 역할 기능을 쓰지 않는다 */
    tierRoleIds: string[];
  };
  solvedac: {
    clientId: string;
    clientSecret: string;
    baseUrl: string;
    ratePerSec: number;
    /** 인정하는 저지 ID 목록 (기본 boj). 비어 있으면 모든 저지 */
    countedJudges: string[];
  };
  storage: {
    databasePath: string;
    backupDir: string;
    backupKeepDays: number;
  };
  heartbeatUrl: string | null;
  logLevel: string;
  rules: {
    /** 06:00 이후 이 시간이 지나야 전날 확정을 위한 확인을 인정 (피드 반영 지연 대비) */
    finalizeGraceMs: number;
    /** 06:00 이후 이 시간까지 확인 못 한 회원은 보류 */
    holdAfterMs: number;
    /** 보류가 이 시간을 넘으면 관리자에게 결정 요청 */
    holdEscalateMs: number;
  };
  sync: {
    /** 오늘 아직 미인정 회원 확인 간격 */
    pendingIntervalMs: number;
    /** 05:00~05:59 미인정 회원 확인 간격 */
    deadlineIntervalMs: number;
    /** 오늘 이미 인정된 회원 확인 간격 */
    doneIntervalMs: number;
    /** 핸들을 찾을 수 없는 회원 재확인 간격 */
    missingIntervalMs: number;
    /** 본인 /스트릭 즉시 확인 쿨타임 */
    selfCheckCooldownMs: number;
  };
}

export function parseConfig(env: Record<string, string | undefined>): Config {
  const r = EnvSchema.safeParse(env);
  if (!r.success) {
    const lines = r.error.issues.map((i) => `  - ${i.path.join('.')}: ${i.message}`);
    throw new Error(`환경변수 설정 오류:\n${lines.join('\n')}`);
  }
  const e = r.data;
  return {
    discord: {
      token: e.DISCORD_TOKEN,
      appId: e.DISCORD_APP_ID,
      guildId: e.GUILD_ID,
      noticeChannelId: e.NOTICE_CHANNEL_ID,
      adminChannelId: e.ADMIN_CHANNEL_ID,
      adminRoleId: e.ADMIN_ROLE_ID,
      tierRoleIds: e.TIER_ROLE_IDS,
    },
    solvedac: {
      clientId: e.SOLVEDAC_CLIENT_ID,
      clientSecret: e.SOLVEDAC_CLIENT_SECRET,
      baseUrl: e.SOLVEDAC_BASE_URL.replace(/\/+$/, ''),
      ratePerSec: e.SOLVEDAC_RATE_PER_SEC,
      countedJudges: e.COUNTED_JUDGES,
    },
    storage: {
      databasePath: e.DATABASE_PATH,
      backupDir: e.BACKUP_DIR,
      backupKeepDays: e.BACKUP_KEEP_DAYS,
    },
    heartbeatUrl: e.HEARTBEAT_URL ?? null,
    logLevel: e.LOG_LEVEL,
    rules: {
      finalizeGraceMs: e.FINALIZE_GRACE_MIN * MINUTE_MS,
      holdAfterMs: e.HOLD_AFTER_MIN * MINUTE_MS,
      holdEscalateMs: DAY_MS,
    },
    sync: {
      pendingIntervalMs: 20 * MINUTE_MS,
      deadlineIntervalMs: 10 * MINUTE_MS,
      doneIntervalMs: 120 * MINUTE_MS,
      missingIntervalMs: 360 * MINUTE_MS,
      selfCheckCooldownMs: 5 * MINUTE_MS,
    },
  };
}
