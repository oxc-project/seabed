import { defineMiddleware } from "void";
import { getUser } from "void/auth";
import { env } from "void/env";
import { isPublicPath } from "../src/access";

/** Every page and API route needs a signed-in member, except uploads, fork announcements, Void's endpoints and the sign-in flow. */
export default defineMiddleware(async (c, next) => {
  if (isPublicPath(c.req.path) || getUser()) return next();
  // Local development without OAuth credentials skips sign-in. Production builds never do.
  if (import.meta.env.DEV && !env.AUTH_GITHUB_CLIENT_ID) return next();
  if (c.req.path.startsWith("/api/")) return c.json({ error: "Sign in with GitHub to use Seabed." }, 401);
  const url = new URL(c.req.url);
  return c.redirect(`/login?next=${encodeURIComponent(url.pathname + url.search)}`);
});
