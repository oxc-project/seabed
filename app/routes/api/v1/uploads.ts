import { defineHandler } from "void";
import { env } from "void/env";
import { acceptUpload } from "../../../src/accept";
import { UploadAuthError, authenticate, parseOwners } from "../../../src/oidc";
import { uploadBodySchema } from "../../../src/upload";

export const POST = defineHandler.withValidator({ body: uploadBodySchema })(async (c, { body }) => {
  try {
    const identity = await authenticate(c.req.header("Authorization"), parseOwners(env.SEABED_ALLOWED_OWNERS));
    return c.json(await acceptUpload({ identity, body, origin: new URL(c.req.url).origin }));
  } catch (error) {
    if (error instanceof UploadAuthError) return c.json({ error: error.message }, error.status);
    throw error;
  }
});
