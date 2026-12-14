export const ARCHES = ["amd64", "arm64"] as const;
export type Arch = (typeof ARCHES)[number];

/** Runs from pushes to this ref form each benchmark's history. */
export const DEFAULT_BRANCH_REF = "refs/heads/main";

/** How many base-branch commits to search for a baseline. */
export const MAX_ANCESTORS = 100;

export const MAX_BENCHMARKS_PER_UPLOAD = 2000;
export const MAX_BENCHMARK_NAME_LENGTH = 200;
