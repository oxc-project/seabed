export const ARCHES = ["amd64", "arm64"] as const;
export type Arch = (typeof ARCHES)[number];

/**
 * What a count measures: instructions from seabed-inscount, estimated cycles from seabed-valgrind,
 * or, from seabed-memory, the peak bytes of live heap (memory) and the number of heap allocations.
 */
export const METRICS = ["instructions", "cycles", "memory", "allocations"] as const;
export type Metric = (typeof METRICS)[number];

/** Runs from pushes to this ref form each benchmark's history. */
export const DEFAULT_BRANCH_REF = "refs/heads/main";

/** How many base-branch commits to search for a baseline. */
export const MAX_ANCESTORS = 100;

export const MAX_BENCHMARKS_PER_UPLOAD = 2000;
export const MAX_BENCHMARK_NAME_LENGTH = 200;
