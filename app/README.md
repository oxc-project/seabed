# Seabed app

The Seabed web app stores benchmark metrics (instructions, cycles, file sizes, peak memory and
allocations) uploaded by the [upload action](../actions/upload),
compares each pull request with its base, and reports the result on the pull request. It's a
[Void](https://void.cloud) app on Cloudflare Workers with a D1 database, deployed to
<https://oxc-seabed.void.app>.

## How it works

1. A workflow uploads a run: the counts for one commit on one architecture. The upload carries a
   GitHub Actions OIDC token. Seabed verifies it and takes the repository, commit, and ref only
   from its signed claims. `SEABED_ALLOWED_OWNERS` lists the owners that may upload.
2. Seabed stores up to 100 commits of the base branch's history with the run, starting at the
   measured commit's first parent: the commit GitHub merged the pull request into. That's the base
   branch's tip, which can be newer than the event's base commit, or for a stacked pull request, the
   head of the pull request below it.
3. Each benchmark's baseline is its count at the nearest of those commits that has one. Commits
   that skipped benchmarks, and jobs that measured only some benchmarks, don't break the comparison.
   The base commit also matches runs that measured the same tree under another commit. A stacked
   pull request's base is never measured itself, but once the stack is rebased, the merge commit of
   the pull request below has the same tree, so each pull request compares with the one below it.
   A run on the default branch (a push or a `workflow_dispatch`) whose benchmark has no baseline
   among those commits compares it with the latest earlier run on the default branch that measured
   it. That's how results uploaded only now and then, such as file sizes from each release, compare
   with the previous release. Pull requests never fall back: their baseline is their base.
4. A change beyond 1% (`THRESHOLD` in `src/compare.ts`) counts as a regression or improvement.
   Estimated cycles shift with memory layout, so when a benchmark's instructions move by less than
   0.1% (`FLAT_INSTRUCTIONS`) since the same baseline, its cycles only count beyond 5%
   (`CYCLES_NOISE`). Reports say how many moved. Benchmarks without a baseline are new. Benchmarks
   in the baseline that this run didn't upload are listed as not measured.
5. Each upload refreshes the run's summary right away. The report waits until the workflow run that
   uploaded it finishes: a queue consumer (`queues/report.ts`) checks the run's status every 30
   seconds. Then it updates one comment on the pull request and sets a `seabed/<arch>` status on
   its head commit. A pull request whose base is still being measured waits for that run too. When a
   baseline arrives after a pull request's run, the pull request's report refreshes. Rebases and
   reruns edit that same comment: if Seabed loses its ID or can't edit it, it adopts the newest
   comment that starts with `<!-- seabed-report -->` before posting a new one.
6. Every hour, `crons/outdated.ts` looks at the pull requests measured in the last two weeks. When
   an open one has a newer commit without results, such as one whose workflow waits for approval,
   its comment says so until the next report.

Pages and the read API need a GitHub sign-in (`auth.ts`, `middleware/01.access.ts`). Only members
of an organization in `SEABED_ALLOWED_OWNERS` can sign in: Seabed asks GitHub, as the app, whether
the user belongs to one of them. A member who leaves keeps access until their session ends, at most
a day later. Uploads keep their OIDC authentication and don't need a sign-in.

### Pull requests from forks

GitHub gives a fork's `pull_request` workflow no OIDC token, so its job can't upload. The actions
save its counts as artifacts named `seabed-fork-*` instead and announce the run with
`POST /api/v1/fork-runs`. The announcement only names a run, so Seabed reads everything else from
GitHub with its app once the run finishes (`src/fork.ts`, `queues/fork.ts`):

1. The run belongs to the repository, ran for `pull_request`, and came from another repository.
2. The pull request the artifacts name has the run's head repository and branch.
3. The commit they name is a merge whose second parent is the run's head commit, as GitHub's
   `refs/pull/<n>/merge` commit is.
4. The artifacts' JSON files are upload bodies; ZIP and JSON sizes are capped.

The fork's code produced the counts, so its runs are stored with `trusted` false. They compare
with the base like any pull request and report on their own pull request, with a note, but:

- they're never a baseline, neither by commit nor by tree, so a fork can't forge another pull
  request's base;
- they're refused for a commit that has trusted results, and trusted results for a commit replace a
  fork's;
- they set no `seabed/<arch>` status, which a required check could rely on.

A forged announcement costs a few API calls and stores nothing. Each repository can have at most
100 announced runs waiting.

Uploads for the same commit and architecture merge, so sharded jobs need no coordination. Because
the report waits for the workflow run, a workflow whose jobs each upload part of a run updates the
pull request once, with whatever those jobs uploaded. If Seabed can't read the workflow run, or it
runs past GitHub's 6-hour job limit, Seabed reports without waiting.

## Develop

Use Node.js 26 and pnpm.

```sh
pnpm install
pnpm dev
```

`vp dev` applies migrations to a local D1 database. Without GitHub App credentials, Seabed skips
pull request reporting, doesn't wait for workflow runs, and uses only the base commit as the
baseline. Without `AUTH_GITHUB_CLIENT_ID` in `.env`, the dev server also skips sign-in. To try
sign-in locally, add the app's OAuth credentials to `.env` and the callback URL
`http://localhost:5173/api/auth/callback/github` to the app.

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
listing base-branch commits newest first. Add `"tree"` and `"base_tree"` to match a stacked pull
request's base by tree, as GitHub's commit data does. Add `"trusted": false` to store the run as a
fork's. Add a `"run_id"` to wait for that workflow run before
reporting, as uploads from GitHub Actions do; `GITHUB_API_URL` can point at a local stand-in that
answers `GET /repos/<owner>/<repo>/actions/runs/<run_id>`. The route is excluded from production
builds.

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
  "metric": "instructions",
  "benchmarks": { "parser[checker.ts]": 123456789 }
}
```

`metric` is `instructions` (the default); `cycles`, for estimated cycles from `seabed-valgrind`;
`size`, for the sizes of built files in bytes from the [size action](../actions/size); or `peak`
and `allocations`, for how many bytes the live heap grew at most during the routine and the number
of heap allocations, from `seabed-memory` (both in `tools/valgrind`). `memory` is what
`seabed-memory` uploaded before `peak`: the peak of the whole live heap, setup included. A run keeps each metric separately and compares it only against the same
metric, so a commit's metrics can come from separate uploads. A count can be zero, such as a routine
that allocates nothing: zero to zero is unchanged, zero to more is a regression shown as `+∞`, and
neither enters the geometric mean.

`POST /api/v1/fork-runs`, unauthenticated, announces a fork's workflow run, which Seabed reads from
GitHub once it finishes. It answers 202 when it schedules the run, 200 when the run was already
announced, 400 for a malformed body, 403 for owners outside `SEABED_ALLOWED_OWNERS`, 429 when too
many are waiting or a repository announced too many runs in the past hour, and 503 when Seabed has
no GitHub App to read runs with. Settled announcements are pruned after a week. A run's artifacts
may hold at most 100 result files; files for the same architecture and metric are merged, later
files winning, and the merged set is capped like an upload:

```json
{ "repository": "oxc-project/oxc", "run_id": "123", "run_attempt": 1 }
```

Each `seabed-fork-*` artifact holds JSON files shaped like an upload body, plus the merge commit
and pull request that Seabed checks: `{"arch", "metric", "benchmarks", "sha", "pr_number"}`.

Seabed takes the base from the measured commit's first parent and uses `base_sha` only when it
can't ask GitHub. It responds with `url`, `metric`, and the uploaded metric's `summary` and
`markdown`. `GET /api/v1/repos/<owner>/<repo>/runs/<sha>?arch=amd64&metric=cycles` returns a
run's full comparison as JSON: `metrics` summarizes each measured metric, and `summary` and `rows`
describe `metric`, the first measured metric unless `?metric=` picks one. Each row's baseline count
is `base.value`.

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

2. Seabed reports through its own GitHub App, [oxc-seabed](https://github.com/apps/oxc-seabed)
   (ID 6321592), owned by oxc-project. [`github-app.json`](github-app.json) is its manifest:
   these repository permissions, no webhook, and the sign-in callback URL.
   - Pull requests: read and write
   - Contents: read
   - Metadata: read
   - Commit statuses: read and write, for the `seabed/<arch>` statuses. Without it, Seabed only
     comments.
   - Actions: read, to wait for workflow runs and to read runs and artifacts from forks. Without it,
     Seabed reports without waiting and ignores forks.

   And this organization permission:
   - Members: read, to check that whoever signs in belongs to the organization. Without it,
     nobody can sign in.

   The app is public so any organization in `SEABED_ALLOWED_OWNERS` can install it; installing it
   elsewhere gives nobody access, since uploads and sign-in check that list. To recreate it, post
   the manifest through GitHub's
   [manifest flow](https://docs.github.com/en/apps/sharing-github-apps/registering-a-github-app-from-a-manifest)
   and exchange the code for its ID, private key and OAuth credentials.

   Each installation token Seabed creates is limited to one repository and these permissions. Store
   the app ID and private key:

   ```sh
   pnpm void secret put GITHUB_APP_ID=6321592 --project oxc-seabed
   pnpm void secret put GITHUB_APP_PRIVATE_KEY --project oxc-seabed < path/to/private-key.pem
   ```

3. Sign-in uses the same app's OAuth credentials:

   ```sh
   pnpm void secret put AUTH_GITHUB_CLIENT_ID=<the app's client ID> --project oxc-seabed
   pnpm void secret put AUTH_GITHUB_CLIENT_SECRET --project oxc-seabed   # paste it when asked
   ```

   Without them, nobody can sign in, but uploads keep working.

   To serve another organization, install the app there with access to the benchmarked
   repositories and add the organization to `SEABED_ALLOWED_OWNERS`:

   ```sh
   pnpm void secret put SEABED_ALLOWED_OWNERS=oxc-project,rolldown --project oxc-seabed
   ```

4. Set the `SEABED_URL` repository variable to `https://oxc-seabed.void.app` so the inscount
   workflow uploads its smoke-test counts.
