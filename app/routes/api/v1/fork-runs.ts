import { defineHandler } from "void";
import { forkAnnouncementSchema } from "../../../src/fork";
import { announceForkRun } from "../../../src/fork-runs";

/**
 * Announces a workflow run of a pull request from a fork, which has no OIDC token to upload with.
 * Needs no authentication: Seabed reads the run, its pull request and its artifacts from GitHub
 * once the run finishes, and trusts nothing in the request beyond which run to read.
 */
export const POST = defineHandler.withValidator({ body: forkAnnouncementSchema })(async (c, { body }) => {
  const { status, message } = await announceForkRun(body);
  return c.json({ message }, status);
});
