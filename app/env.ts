import { defineEnv, string, url } from "void/env";

export default defineEnv({
  /** The GitHub App that comments on pull requests. Reporting is skipped when unset. */
  GITHUB_APP_ID: string().optional(),
  /** The app's RSA private key as GitHub issues it (PEM), optionally base64-encoded. */
  GITHUB_APP_PRIVATE_KEY: string().optional(),
  /** The app's OAuth client ID and secret, for signing in. Nobody can sign in when unset. */
  AUTH_GITHUB_CLIENT_ID: string().optional(),
  AUTH_GITHUB_CLIENT_SECRET: string().optional(),
  /** GitHub's REST API, for GitHub Enterprise or a local stand-in. */
  GITHUB_API_URL: url().default("https://api.github.com"),
  /** Comma-separated GitHub owners whose workflows may upload. */
  SEABED_ALLOWED_OWNERS: string().default("oxc-project"),
  /** Used for links built outside a request, such as in PR comments. */
  SEABED_PUBLIC_URL: url().default("https://oxc-seabed.void.app"),
});
