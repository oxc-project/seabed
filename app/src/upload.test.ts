import { describe, expect, it } from "vite-plus/test";
import { benchmarksSchema, uploadBodySchema } from "./upload";

const SHA = "d".repeat(40);

describe("uploadBodySchema", () => {
  it("accepts a valid upload", () => {
    const body = { arch: "amd64", head_sha: SHA, base_sha: SHA, benchmarks: { "parser[checker.ts]": 123_456_789 } };
    expect(uploadBodySchema.parse(body)).toEqual({ ...body, metric: "instructions" });
  });

  it("accepts estimated cycles and file sizes, and rejects unknown metrics", () => {
    const body = { arch: "amd64", benchmarks: { parser: 1 } };
    expect(uploadBodySchema.parse({ ...body, metric: "cycles" }).metric).toBe("cycles");
    expect(uploadBodySchema.parse({ ...body, metric: "size" }).metric).toBe("size");
    expect(uploadBodySchema.safeParse({ ...body, metric: "seconds" }).success).toBe(false);
  });

  it("accepts a count of zero, as from a routine that allocates nothing", () => {
    const body = { arch: "amd64", metric: "allocations", benchmarks: { parser: 0 } };
    expect(uploadBodySchema.parse(body).benchmarks).toEqual({ parser: 0 });
  });

  it.each([
    ["an unknown architecture", { arch: "riscv64", benchmarks: { a: 1 } }],
    ["no benchmarks", { arch: "amd64", benchmarks: {} }],
    ["a negative count", { arch: "amd64", benchmarks: { a: -1 } }],
    ["a fractional count", { arch: "amd64", benchmarks: { a: 1.5 } }],
    ["an unsafe integer", { arch: "amd64", benchmarks: { a: 2 ** 53 } }],
    ["a count sent as a string", { arch: "amd64", benchmarks: { a: "1" } }],
    ["an empty name", { arch: "amd64", benchmarks: { "": 1 } }],
    ["a name over 200 characters", { arch: "amd64", benchmarks: { ["x".repeat(201)]: 1 } }],
    ["an abbreviated SHA", { arch: "amd64", base_sha: "abc1234", benchmarks: { a: 1 } }],
  ])("rejects %s", (_label, body) => {
    expect(uploadBodySchema.safeParse(body).success).toBe(false);
  });

  it("caps the number of benchmarks", () => {
    const benchmarks = Object.fromEntries(Array.from({ length: 2001 }, (_, index) => [`b${index}`, 1]));
    expect(uploadBodySchema.safeParse({ arch: "arm64", benchmarks }).success).toBe(false);
  });
});

describe("benchmark names", () => {
  it.each(["parser[checker.ts]", "lexer/unicode ✓", "a`b|c"])("accepts %j", (name) => {
    expect(benchmarksSchema.safeParse({ [name]: 1 }).success).toBe(true);
  });

  it.each(["", "a\nb", "a\rb", "a\u0000b", "a\u202eb", "a\u2028b", "a\u200bb"])("rejects %j", (name) => {
    expect(benchmarksSchema.safeParse({ [name]: 1 }).success).toBe(false);
  });
});
