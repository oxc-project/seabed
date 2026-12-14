import { defineHandler } from "void";
import { env } from "void/env";
import { acceptUpload } from "../../../src/accept";
import { UploadAuthError, bearerToken, parseOwners, verifyUploadToken } from "../../../src/oidc";
import { uploadBodySchema } from "../../../src/upload";

export const POST = defineHandler.withValidator({ body: uploadBodySchema })(async (c, { body }) => {
  const token = bearerToken(c.req.header("Authorization"));
  if (token === null) {
    return c.json({ error: "Send a GitHub Actions OIDC token with audience `seabed` as a bearer token" }, 401);
  }
  try {
    const identity = await verifyUploadToken(token, { allowedOwners: parseOwners(env.SEABED_ALLOWED_OWNERS) });
    return c.json(await acceptUpload({ identity, body, origin: new URL(c.req.url).origin }));
  } catch (error) {
    if (error instanceof UploadAuthError) return c.json({ error: error.message }, error.status);
    throw error;
  }
});
