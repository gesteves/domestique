CREATE TABLE `stride_connection` (
	`user_id` text PRIMARY KEY NOT NULL,
	`stride_athlete_id` text NOT NULL,
	`connected_at` integer NOT NULL,
	FOREIGN KEY (`user_id`) REFERENCES `user`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `stride_connection_stride_athlete_id_unique` ON `stride_connection` (`stride_athlete_id`);