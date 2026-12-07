DROP TABLE `api_usage`;--> statement-breakpoint
DROP TABLE `tier_rules`;--> statement-breakpoint
ALTER TABLE `outbox` ADD `message_id` text;--> statement-breakpoint
ALTER TABLE `outbox` ADD `edit_key` text;--> statement-breakpoint
ALTER TABLE `exemptions` DROP COLUMN `decision_note`;--> statement-breakpoint
ALTER TABLE `seasons` DROP COLUMN `base_fine`;--> statement-breakpoint
ALTER TABLE `seasons` DROP COLUMN `max_exp`;--> statement-breakpoint
ALTER TABLE `seasons` DROP COLUMN `account`;