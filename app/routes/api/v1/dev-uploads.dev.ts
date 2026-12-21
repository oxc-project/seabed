import { defineHandler } from "void";
import { acceptUpload } from "../../../src/accept";
import { pullRequestNumber } from "../../../src/oidc";
import { devUploadBodySchema } from "../../../src/upload";

/**
 * Development only: accepts the claims a GitHub OIDC token would carry, plus the ancestry
 * GitHub would return, so uploads can be tested without CI.
 */
export const POST = defineHandler.withValidator({ body: devUploadBodySchema })(async (c, { body }) => {
  const { repository, sha, ref, event, ancestors, run_id, tree, base_tree, trusted, ...upload } = body;
  const result = await acceptUpload({
    identity: {
      repository,
      owner: repository.split("/")[0],
      sha,
      ref,
      event,
      runId: run_id ?? "0",
      runAttempt: 1,
      prNumber: pullRequestNumber(ref),
    },
    body: upload,
    origin: new URL(c.req.url).origin,
    ancestors: ancestors ?? (upload.base_sha === undefined ? [] : [upload.base_sha]),
    trees: { tree: tree ?? null, baseTree: base_tree ?? null },
    trusted,
  });
  return c.json(result);
});
