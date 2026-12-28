export const ARCHES = ["amd64", "arm64"] as const;
export type Arch = (typeof ARCHES)[number];

/**
 * What a count measures: instructions from seabed-inscount, estimated cycles from seabed-valgrind,
 * the size in bytes of any file, such as a release binary or archive, or, from seabed-memory, how
 * far the live heap grew during the routine (peak) and the number of heap allocations. Older
 * uploads measured the whole live heap instead, setup included (memory).
 */
export const METRICS = ["instructions", "cycles", "size", "peak", "memory", "allocations"] as const;
export type Metric = (typeof METRICS)[number];

/** Runs from pushes to this ref form each benchmark's history. */
export const DEFAULT_BRANCH_REF = "refs/heads/main";

/**
 * Events whose runs on `DEFAULT_BRANCH_REF` form that history: pushes, and workflows started by
 * hand, such as a release.
 */
export const DEFAULT_BRANCH_EVENTS = ["push", "workflow_dispatch"];

/** How many base-branch commits to search for a baseline. */
export const MAX_ANCESTORS = 100;

export const MAX_BENCHMARKS_PER_UPLOAD = 2000;
export const MAX_BENCHMARK_NAME_LENGTH = 200;
