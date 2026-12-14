CREATE TABLE `measurements` (
	`run_id` integer NOT NULL,
	`benchmark` text NOT NULL,
	`instructions` integer NOT NULL,
	PRIMARY KEY(`run_id`, `benchmark`),
	FOREIGN KEY (`run_id`) REFERENCES `runs`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `measurements_benchmark` ON `measurements` (`benchmark`,`run_id`);--> statement-breakpoint
CREATE TABLE `pr_comments` (
	`repository` text NOT NULL,
	`pr_number` integer NOT NULL,
	`comment_id` integer,
	`claimed_at` integer NOT NULL,
	PRIMARY KEY(`repository`, `pr_number`)
);
--> statement-breakpoint
CREATE TABLE `runs` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`repository` text NOT NULL,
	`sha` text NOT NULL,
	`arch` text NOT NULL,
	`event` text NOT NULL,
	`ref` text NOT NULL,
	`pr_number` integer,
	`head_sha` text,
	`base_sha` text,
	`ancestors` text NOT NULL,
	`github_run_id` text NOT NULL,
	`github_run_attempt` integer NOT NULL,
	`summary` text,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `runs_commit` ON `runs` (`repository`,`sha`,`arch`);--> statement-breakpoint
CREATE INDEX `runs_pull` ON `runs` (`repository`,`pr_number`);--> statement-breakpoint
CREATE INDEX `runs_base` ON `runs` (`repository`,`base_sha`);--> statement-breakpoint
CREATE INDEX `runs_history` ON `runs` (`repository`,`arch`,`event`,`ref`,`created_at`);