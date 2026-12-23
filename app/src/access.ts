/**
 * Seabed's pages need a GitHub sign-in from a member of an allowed organization. Uploads keep
 * their own OIDC authentication, fork announcements are verified against GitHub, Void's internal
 * endpoints keep Void's token check, and the sign-in flow itself stays reachable.
 */

/** Paths that skip the sign-in check. */
export function isPublicPath(path: string): boolean {
  return (
    path === "/login" ||
    path === "/favicon.svg" ||
    // The built JavaScript and CSS, which the sign-in page itself needs.
    path.startsWith("/assets/") ||
    path.startsWith("/api/auth/") ||
    // Uploads authenticate with GitHub Actions OIDC tokens.
    path === "/api/v1/uploads" ||
    path === "/api/v1/dev-uploads" ||
    // Forks announce runs without credentials; Seabed reads the run from GitHub before trusting anything.
    path === "/api/v1/fork-runs" ||
    // Void's own endpoints, such as queue delivery, check Void's internal token instead.
    path === "/__void" ||
    path.startsWith("/__void/")
  );
}

/** Where to go after signing in: a path on this site, never another origin. */
export function safeNext(next: string | null | undefined): string {
  if (!next || !next.startsWith("/") || next.startsWith("//") || next.startsWith("/\\")) return "/";
  // URL parsers drop tabs and newlines, so "/\t/evil.example" would become "//evil.example".
  if ([...next].some((char) => char < " " || char === "\u007f")) return "/";
  // Whatever else browsers normalize, the result must stay on this site.
  const base = "https://seabed.invalid";
  const resolved = new URL(next, base);
  if (resolved.origin !== base) return "/";
  return resolved.pathname + resolved.search + resolved.hash;
}

/** The organizations whose members may sign in, from a comma-separated list. */
export function memberOrgs(value: string): string[] {
  return value
    .split(",")
    .map((org) => org.trim())
    .filter(Boolean);
}

export interface GitHubProfile {
  id: number | string;
  login: string;
  name: string | null;
  email: string | null;
  avatar_url: string;
}

/**
 * Looks up the signing-in user and returns their profile when they belong to one of `orgs`, or
 * null, which makes Better Auth end the sign-in with `?error=unable_to_get_user_info`.
 */
export async function memberProfile<P extends GitHubProfile = GitHubProfile>(
  accessToken: string,
  orgs: string[],
  isMember: (org: string, login: string) => Promise<boolean>,
  fetchImpl: typeof fetch = (input, init) => fetch(input, init),
): Promise<{
  user: { name: string; email: string; image: string; emailVerified: boolean };
  data: P;
} | null> {
  const response = await fetchImpl("https://api.github.com/user", {
    headers: {
      Accept: "application/vnd.github+json",
      Authorization: `Bearer ${accessToken}`,
      "User-Agent": "seabed",
    },
  });
  if (!response.ok) return null;
  const profile = (await response.json()) as P;

  let member = false;
  for (const org of orgs) {
    try {
      if (await isMember(org, profile.login)) {
        member = true;
        break;
      }
    } catch (error) {
      // Fail closed, for example when the app lacks the "Members: read" permission.
      console.error(`Couldn't check ${profile.login}'s membership in ${org}:`, error);
    }
  }
  if (!member) return null;

  return {
    user: {
      name: profile.name || profile.login,
      // A GitHub App can't read private emails, and Better Auth needs one per user.
      email: profile.email ?? `${profile.id}+${profile.login}@users.noreply.github.com`,
      image: profile.avatar_url,
      emailVerified: false,
    },
    data: profile,
  };
}
