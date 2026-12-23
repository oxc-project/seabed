import { defineAuth } from "void/auth";

const DAY_SECONDS = 24 * 60 * 60;

// Better Auth isn't a direct dependency, so derive its GitHub profile type from `defineAuth`.
type AuthOptions = Exclude<Parameters<typeof defineAuth>[0], (...args: never[]) => unknown>;
type GithubOptions = Exclude<
  NonNullable<NonNullable<AuthOptions["socialProviders"]>["github"]>,
  (...args: never[]) => unknown
>;
type GithubProfile = NonNullable<Awaited<ReturnType<NonNullable<GithubOptions["getUserInfo"]>>>>["data"];

export default defineAuth(({ defaults, env }) => ({
  ...defaults,
  // GitHub is the only way in. It's configured here rather than in `void.config.ts`, which
  // would refuse to start without its credentials and take uploads down with it.
  emailAndPassword: { enabled: false },
  socialProviders: {
    github: {
      // The oxc-seabed GitHub App's OAuth credentials.
      clientId: String(env.AUTH_GITHUB_CLIENT_ID ?? ""),
      clientSecret: String(env.AUTH_GITHUB_CLIENT_SECRET ?? ""),
      // Without them, nobody can sign in, but uploads keep working.
      enabled: Boolean(env.AUTH_GITHUB_CLIENT_ID && env.AUTH_GITHUB_CLIENT_SECRET),
      // Only members of the allowed organizations get an account and a session.
      async getUserInfo(token) {
        const [{ memberOrgs, memberProfile }, { gitHubApp }, { env: appEnv }] = await Promise.all([
          import("./src/access"),
          import("./src/publish"),
          import("void/env"),
        ]);
        const app = gitHubApp();
        if (!app || !token.accessToken) return null;
        return memberProfile<GithubProfile>(token.accessToken, memberOrgs(appEnv.SEABED_ALLOWED_OWNERS), (org, login) =>
          app.isOrgMember(org, login),
        );
      },
    },
  },
  session: {
    ...defaults.session,
    // Sessions end after a day without being extended, so leaving the organization takes
    // effect at the next sign-in.
    expiresIn: DAY_SECONDS,
    updateAge: DAY_SECONDS,
  },
}));
