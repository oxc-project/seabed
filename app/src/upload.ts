import { z } from "zod";
import { ARCHES, MAX_BENCHMARK_NAME_LENGTH, MAX_BENCHMARKS_PER_UPLOAD, METRICS } from "./constants";

export const shaSchema = z.string().regex(/^[0-9a-f]{40}$/, "Expected a full 40-character commit SHA");

/** A repository as `owner/name`. */
export const repositorySchema = z.string().regex(/^[\w.-]+\/[\w.-]+$/);

/** Counts can be zero, such as the allocations of a routine that allocates nothing. */
const countSchema = z.number().int().nonnegative().refine(Number.isSafeInteger, "Counts must be safe integers");

/**
 * A benchmark's name. Names appear in pull request comments, so control and invisible formatting
 * characters, such as newlines or bidirectional overrides, are refused.
 */
const benchmarkNameSchema = z
  .string()
  .min(1)
  .max(MAX_BENCHMARK_NAME_LENGTH)
  .regex(/^[^\p{Cc}\p{Cf}\p{Zl}\p{Zp}]+$/u, "Benchmark names can't contain control or formatting characters");

export const benchmarksSchema = z
  .record(benchmarkNameSchema, countSchema)
  .refine((benchmarks) => Object.keys(benchmarks).length > 0, "Upload at least one benchmark")
  .refine(
    (benchmarks) => Object.keys(benchmarks).length <= MAX_BENCHMARKS_PER_UPLOAD,
    `Upload at most ${MAX_BENCHMARKS_PER_UPLOAD} benchmarks at once`,
  );

export const uploadBodySchema = z.object({
  arch: z.enum(ARCHES),
  /** What the counts measure, such as file sizes in bytes. Uploads from before metrics existed are instructions. */
  metric: z.enum(METRICS).default("instructions"),
  /** The pull request's head commit, from the event payload. */
  head_sha: shaSchema.optional(),
  /**
   * The pull request's base commit, or the previous tip for a push. Seabed asks GitHub for the
   * measured commit's first parent instead, and uses this only when it can't.
   */
  base_sha: shaSchema.optional(),
  benchmarks: benchmarksSchema,
});

export type UploadBody = z.infer<typeof uploadBodySchema>;

/** Development uploads also supply the claims and ancestry GitHub would provide. */
export const devUploadBodySchema = uploadBodySchema.extend({
  repository: repositorySchema,
  sha: shaSchema,
  ref: z.string().min(1),
  event: z.string().min(1).default("push"),
  ancestors: z.array(shaSchema).max(100).optional(),
  /** The measured commit's tree and the base commit's tree, as GitHub would report them. */
  tree: shaSchema.optional(),
  base_tree: shaSchema.optional(),
  /** The uploading workflow run. With it, Seabed waits for the run to finish before reporting. */
  run_id: z.string().regex(/^\d+$/).optional(),
  /** False to store the run as a fork's, which reports but is never a baseline. */
  trusted: z.boolean().optional(),
});
