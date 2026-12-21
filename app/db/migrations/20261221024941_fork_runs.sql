CREATE TABLE `fork_runs` (
	`repository` text NOT NULL,
	`run_id` text NOT NULL,
	`run_attempt` integer NOT NULL,
	`state` text NOT NULL,
	`reason` text,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	PRIMARY KEY(`repository`, `run_id`, `run_attempt`)
);
--> statement-breakpoint
CREATE INDEX `fork_runs_pending` ON `fork_runs` (`repository`,`state`);--> statement-breakpoint
ALTER TABLE `runs` ADD `trusted` integer DEFAULT true NOT NULL;