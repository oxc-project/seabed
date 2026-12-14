# Seabed app

The Seabed web app stores instruction counts uploaded by the [upload action](../actions/upload),
compares each pull request with its base, and reports the result on the pull request. It's a
[Void](https://void.cloud) app on Cloudflare Workers with a D1 database, deployed to
<https://oxc-seabed.void.app>.

## How it works

1. A workflow uploads a run: the counts for one commit on one architecture. The upload carries a
   GitHub Actions OIDC token. Seabed verifies it and takes the repository, commit, and ref only
   from its signed claims. `SEABED_ALLOWED_OWNERS` lists the owners that may upload.
2. Seabed stores up to 100 commits of the base branch's history with the run, starting at the pull
   request's base commit (or the previous tip, for a push).
3. Each benchmark's baseline is its count at the nearest of those commits that has one. Commits
   that skipped benchmarks, and jobs that measured only some benchmarks, don't break the comparison.
4. A change beyond 1% (`THRESHOLD` in `src/compare.ts`) counts as a regression or improvement.
   Benchmarks without a baseline are new. Benchmarks in the baseline that this run didn't upload are
   listed as not measured.
5. A queue consumer (`queues/report.ts`) refreshes the run's summary, then updates one comment on
   the pull request and sets a `seabed/<arch>` status on its head commit. When a baseline arrives
   after a pull request's run, the pull request's report refreshes too.

Uploads for the same commit and architecture merge, so sharded jobs need no coordination. Each
upload reports the run again, unless it sets `publish: false`; then the run is reported once, when
a final job calls `POST /api/v1/publish`.

## Develop

Use Node.js 26 and pnpm.

```sh
pnpm install
pnpm dev
```

`vp dev` applies migrations to a local D1 database. Without GitHub App credentials, Seabed skips
pull request reporting and uses only the base commit as the baseline.

In development, `POST /api/v1/dev-uploads` accepts the claims that an OIDC token would carry,
plus the base-branch history:

```sh
curl -X POST http://localhost:5173/api/v1/dev-uploads -H 'Content-Type: application/json' -d '{
  "repository": "oxc-project/oxc",
  "sha": "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
  "ref": "refs/heads/main",
  "event": "push",
  "arch": "amd64",
  "benchmarks": { "parser[checker.ts]": 1000000 }
}'
```

Upload a pull request run with `"ref": "refs/pull/1/merge"`, a `base_sha`, and `"ancestors"`
listing base-branch commits newest first. The route is excluded from production builds.

```sh
pnpm test       # unit tests
pnpm lint
pnpm typecheck
pnpm fmt
```

After changing `db/schema.ts`, run `pnpm void db generate` and commit the migration.

## API

`POST /api/v1/uploads`, authenticated with `Authorization: Bearer <GitHub Actions OIDC token>`
issued with audience `seabed`:

```json
{
  "arch": "amd64",
  "head_sha": "<pull request head, optional>",
  "base_sha": "<pull request base or previous tip, optional>",
  "benchmarks": { "parser[checker.ts]": 123456789 },
  "publish": true
}
```

It responds with `url`, `summary`, and `markdown`. With `"publish": false`, Seabed stores the counts
without commenting or setting statuses.

`POST /api/v1/publish`, with the same token, reports every run uploaded for the token's commit and
responds with `runs`, each with its `arch` and `url`. It responds with 404 when nothing was uploaded
for the commit.
`GET /api/v1/repos/<owner>/<repo>/runs/<sha>?arch=amd64`
returns a run's full comparison as JSON.

## Deploy

Pushes to `main` that change `app/` deploy through `.github/workflows/app.yml`, which authenticates
to the Void platform with GitHub Actions OIDC.

One-time setup:

1. Create the project and authorize this repository to deploy it:

   ```sh
   pnpm void connect https://api.void.cloud
   pnpm void deploy --platform void --project oxc-seabed
   pnpm void github join   # links your Void account to the org's void-deploy installation
   pnpm void github connect oxc-seabed --repo oxc-project/seabed --branch main \
     --executor github_actions --workflow .github/workflows/app.yml
   ```

2. Seabed reports through a GitHub App; oxc-project uses its existing oxc-guard app (ID 3400036).
   The app needs these repository permissions:
   - Pull requests: read and write
   - Contents: read
   - Metadata: read
   - Commit statuses: read and write, for the `seabed/<arch>` statuses. Without it, Seabed only
     comments.

   Each installation token Seabed creates is limited to one repository and these permissions. The
   private key still carries all of the app's access, so generate one just for Seabed on the app's
   settings page, where it can be revoked on its own, and store it with the app ID:

   ```sh
   pnpm void secret put GITHUB_APP_ID=3400036
   pnpm void secret put GITHUB_APP_PRIVATE_KEY < path/to/downloaded-key.pem
   ```

3. Set the `SEABED_URL` repository variable to `https://oxc-seabed.void.app` so the inscount
   workflow uploads its smoke-test counts.
