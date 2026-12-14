import { defineHandler } from "void";
import { env } from "void/env";
import { publishCommit } from "../../../src/accept";
import { UploadAuthError, authenticate, parseOwners } from "../../../src/oidc";

/** Reports the runs uploaded for the token's commit with `publish: false`. */
export const POST = defineHandler(async (c) => {
  try {
    const identity = await authenticate(c.req.header("Authorization"), parseOwners(env.SEABED_ALLOWED_OWNERS));
    const result = await publishCommit({ identity, origin: new URL(c.req.url).origin });
    if (result === null) return c.json({ error: `Nothing was uploaded for ${identity.sha}` }, 404);
    return c.json(result);
  } catch (error) {
    if (error instanceof UploadAuthError) return c.json({ error: error.message }, error.status);
    throw error;
  }
});
