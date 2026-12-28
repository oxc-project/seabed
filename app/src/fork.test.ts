import { deflateRawSync } from "node:zlib";
import { describe, expect, it } from "vite-plus/test";
import { collectForkRun, MAX_FORK_PAYLOADS, parseArtifact, type ForkSource } from "./fork";
import { MAX_BENCHMARKS_PER_UPLOAD } from "./constants";
import type { Artifact, PullRequest, WorkflowRun } from "./github";

const REPO = "oxc-project/oxc";
const HEAD = "a".repeat(40);
const MERGE = "b".repeat(40);
const BASE = "c".repeat(40);

/** A ZIP archive of stored (or deflated) files, as actions/upload-artifact produces. */
function zip(files: Record<string, string>): Uint8Array {
  const encoder = new TextEncoder();
  const u16 = (v: number) => [v & 0xff, (v >> 8) & 0xff];
  const u32 = (v: number) => [v & 0xff, (v >> 8) & 0xff, (v >> 16) & 0xff, (v >>> 24) & 0xff];
  const locals: number[] = [];
  const central: number[] = [];
  for (const [fileName, content] of Object.entries(files)) {
    const name = encoder.encode(fileName);
    const raw = encoder.encode(content);
    const data = new Uint8Array(deflateRawSync(raw));
    const offset = locals.length;
    locals.push(...u32(0x04034b50), ...u16(20), ...u16(0), ...u16(8), ...u32(0), ...u32(0));
    locals.push(...u32(data.length), ...u32(raw.length), ...u16(name.length), ...u16(0), ...name, ...data);
    central.push(...u32(0x02014b50), ...u16(20), ...u16(20), ...u16(0), ...u16(8), ...u32(0), ...u32(0));
    central.push(...u32(data.length), ...u32(raw.length), ...u16(name.length), ...u16(0), ...u16(0));
    central.push(...u16(0), ...u16(0), ...u32(0), ...u32(offset), ...name);
  }
  const count = Object.keys(files).length;
  const eocd = [...u32(0x06054b50), ...u16(0), ...u16(0), ...u16(count), ...u16(count)];
  return Uint8Array.from([...locals, ...central, ...eocd, ...u32(central.length), ...u32(locals.length), ...u16(0)]);
}

function payload(overrides: Record<string, unknown> = {}): string {
  return JSON.stringify({
    arch: "amd64",
    metric: "instructions",
    sha: MERGE,
    pr_number: 42,
    head_sha: "d".repeat(40),
    base_sha: BASE,
    benchmarks: { "parser[checker.ts]": 1000 },
    ...overrides,
  });
}

interface Fixture {
  run: WorkflowRun;
  pull: PullRequest;
  parents: string[];
  artifacts: Artifact[];
  archives: Record<number, Uint8Array>;
}

function fixture(): Fixture {
  return {
    run: {
      id: 7,
      status: "completed",
      event: "pull_request",
      head_sha: HEAD,
      head_branch: "fix-parser",
      run_attempt: 2,
      repository: { full_name: REPO },
      head_repository: { full_name: "contributor/oxc" },
    },
    pull: {
      number: 42,
      state: "open",
      head: { sha: HEAD, ref: "fix-parser", repo: { full_name: "contributor/oxc" } },
      base: { repo: { full_name: REPO } },
    },
    parents: [BASE, HEAD],
    artifacts: [
      { id: 2, name: "seabed-fork-benchmark-2", size_in_bytes: 300, expired: false, workflow_run: { id: 7 } },
      { id: 1, name: "seabed-fork-benchmark-1", size_in_bytes: 300, expired: false, workflow_run: { id: 7 } },
      { id: 3, name: "coverage", size_in_bytes: 300, expired: false, workflow_run: { id: 7 } },
    ],
    archives: {
      1: zip({ "instructions-amd64.json": payload() }),
      2: zip({ "cycles-amd64.json": payload({ metric: "cycles", benchmarks: { "parser[checker.ts]": 3000 } }) }),
    },
  };
}

function source(f: Fixture): ForkSource & { downloads: number[] } {
  const downloads: number[] = [];
  return {
    downloads,
    workflowRun: async () => f.run,
    pullRequest: async () => f.pull,
    runArtifacts: async () => f.artifacts,
    downloadArtifact: async (_repository, id) => {
      downloads.push(id);
      return f.archives[id];
    },
    commit: async () => ({ tree: "e".repeat(40), parents: f.parents }),
  };
}

describe("collectForkRun", () => {
  it("returns each payload as an upload for the verified pull request and merge commit", async () => {
    const f = fixture();
    const github = source(f);
    const check = await collectForkRun(github, REPO, "7");
    expect(check.kind).toBe("accept");
    if (check.kind !== "accept") return;
    // Only Seabed's artifacts, oldest first.
    expect(github.downloads).toEqual([1, 2]);
    expect(check.uploads.map(({ body }) => body.metric)).toEqual(["instructions", "cycles"]);
    expect(check.uploads[0]).toEqual({
      identity: {
        repository: REPO,
        owner: "oxc-project",
        sha: MERGE,
        ref: "refs/pull/42/merge",
        event: "pull_request",
        runId: "7",
        runAttempt: 2,
        prNumber: 42,
      },
      // The head comes from GitHub's run, not the artifact.
      body: {
        arch: "amd64",
        metric: "instructions",
        base_sha: BASE,
        head_sha: HEAD,
        benchmarks: { "parser[checker.ts]": 1000 },
      },
    });
  });

  it("waits while the run is still going", async () => {
    const f = fixture();
    f.run.status = "in_progress";
    expect(await collectForkRun(source(f), REPO, "7")).toEqual({ kind: "wait" });
  });

  it("accepts the repository's name in any case", async () => {
    expect((await collectForkRun(source(fixture()), "OXC-Project/OXC", "7")).kind).toBe("accept");
  });

  const rejections: [string, (f: Fixture) => void, RegExp][] = [
    ["a run of another repository", (f) => (f.run.repository.full_name = "someone/else"), /belongs to someone\/else/],
    ["a run for another event", (f) => (f.run.event = "push"), /ran for push/],
    ["a run from the repository itself", (f) => (f.run.head_repository = { full_name: REPO }), /isn't from a fork/],
    ["a run whose head repository is gone", (f) => (f.run.head_repository = null), /no head repository/],
    ["a run without Seabed artifacts", (f) => (f.artifacts = f.artifacts.slice(2)), /no seabed-fork-\* artifacts/],
    [
      "artifacts of another run",
      (f) => (f.artifacts = f.artifacts.map((a) => ({ ...a, workflow_run: { id: 8 } }))),
      /no seabed-fork-\* artifacts/,
    ],
    ["expired artifacts", (f) => (f.artifacts = f.artifacts.map((a) => ({ ...a, expired: true }))), /no seabed-fork/],
    ["an oversized artifact", (f) => (f.artifacts[0].size_in_bytes = 2 ** 30), /too large/],
    [
      "a malformed payload",
      (f) => (f.archives[1] = zip({ "x.json": '{"benchmarks":{}}' })),
      /isn't a Seabed fork upload/,
    ],
    ["invalid JSON", (f) => (f.archives[1] = zip({ "x.json": "{" })), /isn't valid JSON/],
    ["an archive that isn't a ZIP", (f) => (f.archives[1] = new TextEncoder().encode(payload())), /Not a ZIP/],
    [
      "payloads naming different pull requests",
      (f) => (f.archives[2] = zip({ "c.json": payload({ pr_number: 43 }) })),
      /different commits or pull requests/,
    ],
    [
      "payloads naming different commits",
      (f) => (f.archives[2] = zip({ "c.json": payload({ sha: "f".repeat(40) }) })),
      /different commits or pull requests/,
    ],
    ["a pull request into another repository", (f) => (f.pull.base.repo.full_name = "other/oxc"), /doesn't target/],
    ["a pull request from another fork", (f) => (f.pull.head.repo = { full_name: "mallory/oxc" }), /didn't run for/],
    ["a pull request from another branch", (f) => (f.pull.head.ref = "main"), /didn't run for/],
    ["a commit that isn't a merge", (f) => (f.parents = [HEAD]), /isn't a merge/],
    ["a merge of another head", (f) => (f.parents = [BASE, "f".repeat(40)]), /isn't a merge/],
    // A merge commit on main whose second parent the fork reused as its head still passes here;
    // acceptUpload refuses it because main's commit has trusted results.
  ];

  for (const [name, mutate, reason] of rejections) {
    it(`rejects ${name}`, async () => {
      const f = fixture();
      mutate(f);
      const check = await collectForkRun(source(f), REPO, "7");
      expect(check.kind).toBe("reject");
      if (check.kind === "reject") expect(check.reason).toMatch(reason);
    });
  }
});

describe("collectForkRun limits", () => {
  it("rejects an announcement for another attempt of the run", async () => {
    const check = await collectForkRun(source(fixture()), REPO, "7", 1);
    expect(check.kind).toBe("reject");
    if (check.kind === "reject") expect(check.reason).toMatch(/attempt 2, not 1/);
  });

  it("checks the attempt before waiting for the run", async () => {
    const f = fixture();
    f.run.status = "in_progress";
    expect((await collectForkRun(source(f), REPO, "7", 1)).kind).toBe("reject");
  });

  it("merges files for the same architecture and metric, later files winning", async () => {
    const f = fixture();
    f.archives[2] = zip({
      "instructions-amd64.json": payload({ benchmarks: { "parser[checker.ts]": 1100, "lexer[checker.ts]": 50 } }),
    });
    const check = await collectForkRun(source(f), REPO, "7");
    expect(check.kind).toBe("accept");
    if (check.kind !== "accept") return;
    expect(check.uploads).toHaveLength(1);
    expect(check.uploads[0].body.benchmarks).toEqual({ "parser[checker.ts]": 1100, "lexer[checker.ts]": 50 });
  });

  it("rejects runs with too many result files", async () => {
    const f = fixture();
    const files: Record<string, string> = {};
    for (let i = 0; i <= MAX_FORK_PAYLOADS; i++) files[`instructions-${i}.json`] = payload();
    f.archives[1] = zip(files);
    const check = await collectForkRun(source(f), REPO, "7");
    expect(check.kind).toBe("reject");
    if (check.kind === "reject") expect(check.reason).toMatch(/more than 100 result files/);
  });

  it("rejects runs whose merged results exceed an upload's benchmark limit", async () => {
    const f = fixture();
    const half = (offset: number) =>
      Object.fromEntries(
        Array.from({ length: MAX_BENCHMARKS_PER_UPLOAD / 2 + 1 }, (_, i) => [`bench-${offset + i}`, 1]),
      );
    f.archives[1] = zip({ "a.json": payload({ benchmarks: half(0) }) });
    f.archives[2] = zip({ "b.json": payload({ benchmarks: half(MAX_BENCHMARKS_PER_UPLOAD) }) });
    const check = await collectForkRun(source(f), REPO, "7");
    expect(check.kind).toBe("reject");
    if (check.kind === "reject") expect(check.reason).toMatch(/amd64\/instructions benchmarks/);
  });
});

describe("parseArtifact", () => {
  it("ignores files that aren't JSON", async () => {
    const parsed = await parseArtifact(zip({ "notes.txt": "hello", "a.json": payload() }));
    expect(Array.isArray(parsed) && parsed.length).toBe(1);
  });
});
