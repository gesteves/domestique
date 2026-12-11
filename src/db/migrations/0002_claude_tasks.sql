CREATE TABLE `routine` (
	`id` text PRIMARY KEY NOT NULL,
	`user_id` text NOT NULL,
	`name` text NOT NULL,
	`trigger` text NOT NULL,
	`sports` text,
	`url` text NOT NULL,
	`token` text NOT NULL,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	FOREIGN KEY (`user_id`) REFERENCES `user`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `routine_user_id_idx` ON `routine` (`user_id`);--> statement-breakpoint
-- Each athlete's saved analysis routine becomes their first task. The token
-- is copied as is: it's encrypted with the same key.
INSERT INTO `routine` (`id`, `user_id`, `name`, `trigger`, `sports`, `url`, `token`, `created_at`, `updated_at`)
SELECT lower(hex(randomblob(16))), `user_id`, 'Workout analysis', 'activity_uploaded', '["Cycling","Running","Swimming"]',
	`analysis_routine_url`, `analysis_routine_token`,
	CAST((julianday('now') - 2440587.5) * 86400000 AS INTEGER), CAST((julianday('now') - 2440587.5) * 86400000 AS INTEGER)
FROM `user_settings`
WHERE `analysis_routine_url` IS NOT NULL AND `analysis_routine_token` IS NOT NULL;--> statement-breakpoint
ALTER TABLE `user_settings` DROP COLUMN `analysis_routine_url`;--> statement-breakpoint
ALTER TABLE `user_settings` DROP COLUMN `analysis_routine_token`;