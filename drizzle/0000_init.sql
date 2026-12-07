CREATE TABLE `api_usage` (
	`hour_start` integer PRIMARY KEY NOT NULL,
	`calls` integer DEFAULT 0 NOT NULL,
	`errors` integer DEFAULT 0 NOT NULL,
	`rate_limited` integer DEFAULT 0 NOT NULL
);
--> statement-breakpoint
CREATE TABLE `audit_log` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`actor_id` text NOT NULL,
	`action` text NOT NULL,
	`target` text NOT NULL,
	`before` text,
	`after` text,
	`created_at` integer NOT NULL
);
--> statement-breakpoint
CREATE TABLE `daily_results` (
	`member_id` integer NOT NULL,
	`day` text NOT NULL,
	`tier` integer,
	`min_level` integer NOT NULL,
	`outcome` text NOT NULL,
	`qualified` integer DEFAULT 0 NOT NULL,
	`total` integer DEFAULT 0 NOT NULL,
	`finalized` integer DEFAULT false NOT NULL,
	`finalized_at` integer,
	`hold_since` integer,
	`hold_alerted_at` integer,
	`override_outcome` text,
	`override_reason` text,
	`overridden_by` text,
	`overridden_at` integer,
	`exempt_reason` text,
	PRIMARY KEY(`member_id`, `day`)
);
--> statement-breakpoint
CREATE INDEX `daily_results_day_idx` ON `daily_results` (`day`,`outcome`);--> statement-breakpoint
CREATE TABLE `duty_periods` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`member_id` integer NOT NULL,
	`start_day` text NOT NULL,
	`end_day` text
);
--> statement-breakpoint
CREATE INDEX `duty_periods_member_idx` ON `duty_periods` (`member_id`);--> statement-breakpoint
CREATE TABLE `exemptions` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`member_id` integer,
	`start_day` text NOT NULL,
	`end_day` text NOT NULL,
	`kind` text NOT NULL,
	`override_level` integer,
	`reason` text NOT NULL,
	`status` text NOT NULL,
	`requested_by` text NOT NULL,
	`decided_by` text,
	`decided_at` integer,
	`decision_note` text,
	`created_at` integer NOT NULL
);
--> statement-breakpoint
CREATE INDEX `exemptions_range_idx` ON `exemptions` (`start_day`,`end_day`);--> statement-breakpoint
CREATE TABLE `kv` (
	`key` text PRIMARY KEY NOT NULL,
	`value` text NOT NULL,
	`updated_at` integer NOT NULL
);
--> statement-breakpoint
CREATE TABLE `members` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`discord_id` text NOT NULL,
	`handle` text NOT NULL,
	`handle_key` text NOT NULL,
	`solvedac_id` integer,
	`status` text DEFAULT 'ACTIVE' NOT NULL,
	`handle_ok` integer DEFAULT true NOT NULL,
	`joined_at` integer NOT NULL,
	`baseline_at` integer NOT NULL,
	`left_at` integer,
	`remind_time` text,
	`applied_role_group` integer,
	`role_fail_count` integer DEFAULT 0 NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `members_discord_id_unique` ON `members` (`discord_id`);--> statement-breakpoint
CREATE UNIQUE INDEX `members_handle_key_unique` ON `members` (`handle_key`);--> statement-breakpoint
CREATE TABLE `outbox` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`dedupe_key` text NOT NULL,
	`target` text NOT NULL,
	`payload` text NOT NULL,
	`status` text DEFAULT 'PENDING' NOT NULL,
	`attempts` integer DEFAULT 0 NOT NULL,
	`next_attempt_at` integer NOT NULL,
	`last_error` text,
	`created_at` integer NOT NULL,
	`sent_at` integer
);
--> statement-breakpoint
CREATE UNIQUE INDEX `outbox_dedupe_key_unique` ON `outbox` (`dedupe_key`);--> statement-breakpoint
CREATE INDEX `outbox_pending_idx` ON `outbox` (`status`,`next_attempt_at`);--> statement-breakpoint
CREATE TABLE `problems` (
	`key` text PRIMARY KEY NOT NULL,
	`problem_id` integer NOT NULL,
	`sub_id` text DEFAULT '' NOT NULL,
	`boj_id` integer,
	`title` text NOT NULL,
	`level` integer NOT NULL,
	`gives_no_rating` integer DEFAULT false NOT NULL,
	`updated_at` integer NOT NULL
);
--> statement-breakpoint
CREATE TABLE `profiles` (
	`member_id` integer PRIMARY KEY NOT NULL,
	`tier` integer NOT NULL,
	`rating` integer NOT NULL,
	`solved_count` integer NOT NULL,
	`synced_at` integer NOT NULL
);
--> statement-breakpoint
CREATE TABLE `seasons` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`name` text NOT NULL,
	`start_day` text NOT NULL,
	`end_day` text NOT NULL,
	`grace_end_day` text,
	`base_fine` integer DEFAULT 1000 NOT NULL,
	`max_exp` integer DEFAULT 4 NOT NULL,
	`account` text,
	`created_at` integer NOT NULL
);
--> statement-breakpoint
CREATE TABLE `solves` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`member_id` integer NOT NULL,
	`problem_key` text NOT NULL,
	`occurred_at` integer NOT NULL,
	`day` text NOT NULL,
	`level` integer NOT NULL,
	`tier` integer,
	`counted` integer NOT NULL,
	`event_id` integer,
	`discovered_at` integer NOT NULL,
	`revoked_at` integer
);
--> statement-breakpoint
CREATE UNIQUE INDEX `solves_member_problem_uq` ON `solves` (`member_id`,`problem_key`);--> statement-breakpoint
CREATE INDEX `solves_member_day_idx` ON `solves` (`member_id`,`day`);--> statement-breakpoint
CREATE TABLE `sync_states` (
	`member_id` integer PRIMARY KEY NOT NULL,
	`last_checked_at` integer,
	`next_check_at` integer NOT NULL,
	`requested_at` integer,
	`fail_count` integer DEFAULT 0 NOT NULL,
	`last_error` text,
	`last_error_at` integer
);
--> statement-breakpoint
CREATE INDEX `sync_states_next_idx` ON `sync_states` (`next_check_at`);--> statement-breakpoint
CREATE TABLE `tier_observations` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`member_id` integer NOT NULL,
	`at` integer NOT NULL,
	`tier` integer NOT NULL,
	`source` text NOT NULL
);
--> statement-breakpoint
CREATE INDEX `tier_obs_member_at_idx` ON `tier_observations` (`member_id`,`at`);--> statement-breakpoint
CREATE TABLE `tier_rules` (
	`season_id` integer NOT NULL,
	`tier` integer NOT NULL,
	`min_level` integer NOT NULL,
	`rec_min` integer,
	`rec_max` integer,
	PRIMARY KEY(`season_id`, `tier`)
);
--> statement-breakpoint
CREATE TABLE `weekly_bills` (
	`member_id` integer NOT NULL,
	`week_start` text NOT NULL,
	`duty_days` integer NOT NULL,
	`fail_days` integer NOT NULL,
	`amount` integer NOT NULL,
	`settled_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	PRIMARY KEY(`member_id`, `week_start`)
);
