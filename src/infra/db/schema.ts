// 데이터 스키마 (기획서 4.5절·부록 C를 SQLite·운영진 결정에 맞게 조정, docs/spec/data-model.md)
// - 시각은 UTC epoch 밀리초(integer), 스터디 날짜는 'YYYY-MM-DD' 문자열(text)
// - 마이그레이션은 drizzle-kit generate로 만들고 drizzle/에 커밋한다

import { index, integer, primaryKey, sqliteTable, text, uniqueIndex } from 'drizzle-orm/sqlite-core';
import type { MessagePayload } from '../../domain/chunker.js';

export const MEMBER_STATUSES = ['ACTIVE', 'LEFT', 'KICKED', 'BANNED'] as const;
export type MemberStatus = (typeof MEMBER_STATUSES)[number];

export const OUTCOMES = ['PENDING', 'SUCCESS', 'FAIL', 'EXEMPT', 'HOLD'] as const;
export const FINAL_OUTCOMES = ['SUCCESS', 'FAIL', 'EXEMPT'] as const;

export const members = sqliteTable('members', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  discordId: text('discord_id').notNull().unique(),
  handle: text('handle').notNull(),
  /** 소문자 핸들 (중복 확인용) */
  handleKey: text('handle_key').notNull().unique(),
  /** solved.ac 계정 ID (핸들이 바뀌어도 그대로) */
  solvedacId: integer('solvedac_id'),
  status: text('status', { enum: MEMBER_STATUSES }).notNull().default('ACTIVE'),
  /** solved.ac에서 핸들을 찾을 수 없으면 false ("핸들 확인 필요") */
  handleOk: integer('handle_ok', { mode: 'boolean' }).notNull().default(true),
  joinedAt: integer('joined_at').notNull(),
  /** 이 시각 이전의 풀이는 기준선으로 보고 어떤 날짜에도 귀속하지 않는다 */
  baselineAt: integer('baseline_at').notNull(),
  leftAt: integer('left_at'),
  /** 리마인드 DM 시각 'HH:mm' (한국 시간). null이면 끔 */
  remindTime: text('remind_time'),
  /** 지금 적용된 티어 역할 그룹 (브론즈 0 ~ 마스터 6, 없음 null) */
  appliedRoleGroup: integer('applied_role_group'),
  roleFailCount: integer('role_fail_count').notNull().default(0),
});

/** 의무 기간. 의무일 = 어떤 기간에 포함되고 시즌 기간 안인 날 */
export const dutyPeriods = sqliteTable(
  'duty_periods',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    memberId: integer('member_id').notNull(),
    startDay: text('start_day').notNull(),
    /** 포함. null이면 진행 중 */
    endDay: text('end_day'),
  },
  (t) => [index('duty_periods_member_idx').on(t.memberId)],
);

/** solved.ac 정보 캐시 */
export const profiles = sqliteTable('profiles', {
  memberId: integer('member_id').primaryKey(),
  tier: integer('tier').notNull(),
  rating: integer('rating').notNull(),
  solvedCount: integer('solved_count').notNull(),
  syncedAt: integer('synced_at').notNull(),
  /** solved.ac 프로필 사진 (/정보 썸네일) */
  profileImageUrl: text('profile_image_url'),
  /** 연동된 백준 계정 핸들 (solved.ac 핸들과 다를 수 있음) */
  bojHandle: text('boj_handle'),
});

/** 티어 관측 기록 (풀이 시점 티어 판정용) */
export const tierObservations = sqliteTable(
  'tier_observations',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    memberId: integer('member_id').notNull(),
    at: integer('at').notNull(),
    tier: integer('tier').notNull(),
    source: text('source', { enum: ['PROFILE', 'FEED'] }).notNull(),
  },
  (t) => [index('tier_obs_member_at_idx').on(t.memberId, t.at)],
);

export const problems = sqliteTable('problems', {
  /** solved.ac 문제 키: problemId + subId (예: "1000", "19917a") */
  key: text('key').primaryKey(),
  problemId: integer('problem_id').notNull(),
  subId: text('sub_id').notNull().default(''),
  /** 백준 문제 번호 (없으면 null) */
  bojId: integer('boj_id'),
  title: text('title').notNull(),
  level: integer('level').notNull(),
  givesNoRating: integer('gives_no_rating', { mode: 'boolean' }).notNull().default(false),
  updatedAt: integer('updated_at').notNull(),
});

/** 풀이 기록. (회원, 문제) 유니크 */
export const solves = sqliteTable(
  'solves',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    memberId: integer('member_id').notNull(),
    problemKey: text('problem_key').notNull(),
    /** solved.ac 활동 피드의 풀이 시각 */
    occurredAt: integer('occurred_at').notNull(),
    day: text('day').notNull(),
    /** 발견 당시 문제 난이도 */
    level: integer('level').notNull(),
    /** 풀이 시점 티어 (8장 1번) */
    tier: integer('tier'),
    /** 인정 대상 저지(백준)의 문제인지 */
    counted: integer('counted', { mode: 'boolean' }).notNull(),
    eventId: integer('event_id'),
    discoveredAt: integer('discovered_at').notNull(),
    /** '해결 취소'(재채점 등) 시각. null이면 유효 */
    revokedAt: integer('revoked_at'),
  },
  (t) => [
    uniqueIndex('solves_member_problem_uq').on(t.memberId, t.problemKey),
    index('solves_member_day_idx').on(t.memberId, t.day),
  ],
);

/** 하루 결과. 확정·보류·보정이 있는 날만 저장하고, 진행 중인 날은 조회 때 계산한다 */
export const dailyResults = sqliteTable(
  'daily_results',
  {
    memberId: integer('member_id').notNull(),
    day: text('day').notNull(),
    tier: integer('tier'),
    minLevel: integer('min_level').notNull(),
    outcome: text('outcome', { enum: OUTCOMES }).notNull(),
    qualified: integer('qualified').notNull().default(0),
    total: integer('total').notNull().default(0),
    finalized: integer('finalized', { mode: 'boolean' }).notNull().default(false),
    finalizedAt: integer('finalized_at'),
    holdSince: integer('hold_since'),
    holdAlertedAt: integer('hold_alerted_at'),
    overrideOutcome: text('override_outcome', { enum: FINAL_OUTCOMES }),
    overrideReason: text('override_reason'),
    overriddenBy: text('overridden_by'),
    overriddenAt: integer('overridden_at'),
    /** 면제 사유 (공지 표시용) */
    exemptReason: text('exempt_reason'),
  },
  (t) => [primaryKey({ columns: [t.memberId, t.day] }), index('daily_results_day_idx').on(t.day, t.outcome)],
);

export const seasons = sqliteTable('seasons', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  name: text('name').notNull(),
  startDay: text('start_day').notNull(),
  endDay: text('end_day').notNull(),
  /** 벌금 없는 기간의 마지막 날 (포함). null이면 없음 */
  graceEndDay: text('grace_end_day'),
  createdAt: integer('created_at').notNull(),
});

export const EXEMPTION_KINDS = ['EXEMPT', 'LOWER_LEVEL'] as const;
export type ExemptionKind = (typeof EXEMPTION_KINDS)[number];
/** 관리자가 등록하면 APPROVED(적용 중), 취소하면 CANCELED */
export const EXEMPTION_STATUSES = ['APPROVED', 'CANCELED'] as const;
export type ExemptionStatus = (typeof EXEMPTION_STATUSES)[number];

/** 전체 면제 기간(memberId null)과 개인 면제·난이도 완화 */
export const exemptions = sqliteTable(
  'exemptions',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    memberId: integer('member_id'),
    startDay: text('start_day').notNull(),
    endDay: text('end_day').notNull(),
    kind: text('kind', { enum: EXEMPTION_KINDS }).notNull(),
    overrideLevel: integer('override_level'),
    reason: text('reason').notNull(),
    status: text('status', { enum: EXEMPTION_STATUSES }).notNull(),
    // 칸 이름은 예전(회원 신청 기능이 있던 때) 그대로 두고 코드에서만 이름을 바꿨다 (마이그레이션 없이)
    createdBy: text('requested_by').notNull(),
    canceledBy: text('decided_by'),
    canceledAt: integer('decided_at'),
    createdAt: integer('created_at').notNull(),
  },
  (t) => [index('exemptions_range_idx').on(t.startDay, t.endDay)],
);

/** 주간 청구서. (회원, 주) 유니크. 납부 관리는 운영진이 봇 밖에서 한다 */
export const weeklyBills = sqliteTable(
  'weekly_bills',
  {
    memberId: integer('member_id').notNull(),
    weekStart: text('week_start').notNull(),
    dutyDays: integer('duty_days').notNull(),
    failDays: integer('fail_days').notNull(),
    amount: integer('amount').notNull(),
    settledAt: integer('settled_at').notNull(),
    updatedAt: integer('updated_at').notNull(),
  },
  (t) => [primaryKey({ columns: [t.memberId, t.weekStart] })],
);

export const syncStates = sqliteTable(
  'sync_states',
  {
    memberId: integer('member_id').primaryKey(),
    lastCheckedAt: integer('last_checked_at'),
    nextCheckAt: integer('next_check_at').notNull(),
    /** /스트릭 또는 관리자 요청 시각 (처리되면 null) */
    requestedAt: integer('requested_at'),
    failCount: integer('fail_count').notNull().default(0),
    lastError: text('last_error'),
    lastErrorAt: integer('last_error_at'),
  },
  (t) => [index('sync_states_next_idx').on(t.nextCheckAt)],
);

export const OUTBOX_STATUSES = ['PENDING', 'SENT', 'FAILED'] as const;

/** 전송 대기열. 같은 중복 방지 키는 한 번만 전송한다 */
export const outbox = sqliteTable(
  'outbox',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    dedupeKey: text('dedupe_key').notNull().unique(),
    /** 채널 ID 또는 dm:<디스코드 ID> */
    target: text('target').notNull(),
    payload: text('payload', { mode: 'json' }).$type<MessagePayload>().notNull(),
    status: text('status', { enum: OUTBOX_STATUSES }).notNull().default('PENDING'),
    attempts: integer('attempts').notNull().default(0),
    nextAttemptAt: integer('next_attempt_at').notNull(),
    lastError: text('last_error'),
    createdAt: integer('created_at').notNull(),
    sentAt: integer('sent_at'),
    /** 보낸 디스코드 메시지 ID (나중에 수정할 때 씀) */
    messageId: text('message_id'),
    /** 이 메시지를 새로 보내지 않고, 이 키로 보낸 메시지를 수정한다 */
    editKey: text('edit_key'),
  },
  (t) => [index('outbox_pending_idx').on(t.status, t.nextAttemptAt)],
);

/** 관리자 변경 이력 */
export const auditLog = sqliteTable('audit_log', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  actorId: text('actor_id').notNull(),
  action: text('action').notNull(),
  target: text('target').notNull(),
  before: text('before', { mode: 'json' }),
  after: text('after', { mode: 'json' }),
  createdAt: integer('created_at').notNull(),
});

/** 작업 상태 (커서, 마지막 실행 등) */
export const kv = sqliteTable('kv', {
  key: text('key').primaryKey(),
  value: text('value').notNull(),
  updatedAt: integer('updated_at').notNull(),
});

export type Member = typeof members.$inferSelect;
export type DutyPeriod = typeof dutyPeriods.$inferSelect;
export type Profile = typeof profiles.$inferSelect;
export type Problem = typeof problems.$inferSelect;
export type Solve = typeof solves.$inferSelect;
export type DailyResult = typeof dailyResults.$inferSelect;
export type Season = typeof seasons.$inferSelect;
export type Exemption = typeof exemptions.$inferSelect;
export type WeeklyBill = typeof weeklyBills.$inferSelect;
export type SyncState = typeof syncStates.$inferSelect;
export type OutboxRow = typeof outbox.$inferSelect;
