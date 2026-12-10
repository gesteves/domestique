CREATE TABLE `user_settings` (
	`user_id` text PRIMARY KEY NOT NULL,
	`trainerroad_calendar_url` text,
	`analysis_routine_url` text,
	`analysis_routine_token` text,
	`updated_at` integer NOT NULL,
	FOREIGN KEY (`user_id`) REFERENCES `user`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE TABLE `whoop_connection` (
	`user_id` text PRIMARY KEY NOT NULL,
	`whoop_user_id` integer NOT NULL,
	`connected_at` integer NOT NULL,
	FOREIGN KEY (`user_id`) REFERENCES `user`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `whoop_connection_whoop_user_id_unique` ON `whoop_connection` (`whoop_user_id`);