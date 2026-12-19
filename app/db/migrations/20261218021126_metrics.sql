-- void:allow-destructive
-- SQLite can't change a primary key in place, so measurements is rebuilt. Every row is copied:
-- existing counts become the instructions metric.
PRAGMA foreign_keys=OFF;--> statement-breakpoint
CREATE TABLE `__new_measurements` (
	`run_id` integer NOT NULL,
	`benchmark` text NOT NULL,
	`metric` text DEFAULT 'instructions' NOT NULL,
	`value` integer NOT NULL,
	PRIMARY KEY(`run_id`, `benchmark`, `metric`),
	FOREIGN KEY (`run_id`) REFERENCES `runs`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
INSERT INTO `__new_measurements`("run_id", "benchmark", "metric", "value") SELECT "run_id", "benchmark", 'instructions', "instructions" FROM `measurements`;--> statement-breakpoint
DROP TABLE `measurements`;--> statement-breakpoint
ALTER TABLE `__new_measurements` RENAME TO `measurements`;--> statement-breakpoint
PRAGMA foreign_keys=ON;--> statement-breakpoint
CREATE INDEX `measurements_benchmark` ON `measurements` (`benchmark`,`metric`,`run_id`);