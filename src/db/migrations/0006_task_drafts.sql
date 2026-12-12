PRAGMA foreign_keys=OFF;--> statement-breakpoint
CREATE TABLE `__new_routine` (
	`id` text PRIMARY KEY NOT NULL,
	`user_id` text NOT NULL,
	`name` text NOT NULL,
	`trigger` text NOT NULL,
	`sports` text,
	`wait_for_whoop` integer DEFAULT true NOT NULL,
	`paused` integer DEFAULT false NOT NULL,
	`url` text,
	`token` text,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	FOREIGN KEY (`user_id`) REFERENCES `user`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
INSERT INTO `__new_routine`("id", "user_id", "name", "trigger", "sports", "wait_for_whoop", "paused", "url", "token", "created_at", "updated_at") SELECT "id", "user_id", "name", "trigger", "sports", "wait_for_whoop", "paused", "url", "token", "created_at", "updated_at" FROM `routine`;--> statement-breakpoint
DROP TABLE `routine`;--> statement-breakpoint
ALTER TABLE `__new_routine` RENAME TO `routine`;--> statement-breakpoint
PRAGMA foreign_keys=ON;--> statement-breakpoint
CREATE INDEX `routine_user_id_idx` ON `routine` (`user_id`);