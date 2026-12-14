ALTER TABLE `runs` ADD `tree` text;--> statement-breakpoint
ALTER TABLE `runs` ADD `base_tree` text;--> statement-breakpoint
CREATE INDEX `runs_tree` ON `runs` (`repository`,`tree`);--> statement-breakpoint
CREATE INDEX `runs_base_tree` ON `runs` (`repository`,`base_tree`);