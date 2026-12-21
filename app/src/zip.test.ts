import { deflateRawSync } from "node:zlib";
import { describe, expect, it } from "vite-plus/test";
import { ZipError, readZip } from "./zip";

interface Entry {
  name: string;
  content: string;
  method?: 0 | 8;
  /** Overrides the declared uncompressed size. */
  size?: number;
}

/** Builds a ZIP archive the way `zip` and actions/upload-artifact lay one out. */
function zip(entries: Entry[]): Uint8Array {
  const encoder = new TextEncoder();
  const locals: number[] = [];
  const central: number[] = [];
  for (const entry of entries) {
    const name = encoder.encode(entry.name);
    const raw = encoder.encode(entry.content);
    const method = entry.method ?? 8;
    const data = method === 8 ? new Uint8Array(deflateRawSync(raw)) : raw;
    const size = entry.size ?? raw.length;
    const offset = locals.length;
    locals.push(...u32(0x04034b50), ...u16(20), ...u16(0), ...u16(method), ...u32(0), ...u32(0));
    locals.push(...u32(data.length), ...u32(size), ...u16(name.length), ...u16(0), ...name, ...data);
    central.push(...u32(0x02014b50), ...u16(20), ...u16(20), ...u16(0), ...u16(method), ...u32(0), ...u32(0));
    central.push(...u32(data.length), ...u32(size), ...u16(name.length), ...u16(0), ...u16(0));
    central.push(...u16(0), ...u16(0), ...u32(0), ...u32(offset), ...name);
  }
  const eocd = [
    ...u32(0x06054b50),
    ...u16(0),
    ...u16(0),
    ...u16(entries.length),
    ...u16(entries.length),
    ...u32(central.length),
    ...u32(locals.length),
    ...u16(0),
  ];
  return Uint8Array.from([...locals, ...central, ...eocd]);
}

function u16(value: number): number[] {
  return [value & 0xff, (value >> 8) & 0xff];
}

function u32(value: number): number[] {
  return [value & 0xff, (value >> 8) & 0xff, (value >> 16) & 0xff, (value >>> 24) & 0xff];
}

const text = (data: Uint8Array) => new TextDecoder().decode(data);

describe("readZip", () => {
  it("reads deflated and stored entries", async () => {
    const entries = await readZip(
      zip([
        { name: "instructions-amd64.json", content: '{"benchmarks":{"a":1}}' },
        { name: "cycles-amd64.json", content: '{"benchmarks":{"a":2}}', method: 0 },
        { name: "dir/", content: "", method: 0 },
      ]),
      1024,
    );
    expect(entries.map(({ name, data }) => [name, text(data)])).toEqual([
      ["instructions-amd64.json", '{"benchmarks":{"a":1}}'],
      ["cycles-amd64.json", '{"benchmarks":{"a":2}}'],
    ]);
  });

  it("rejects archives over the size limit before inflating", async () => {
    await expect(readZip(zip([{ name: "big.json", content: "x".repeat(100) }]), 99)).rejects.toThrow(ZipError);
  });

  it("rejects an entry that inflates past its declared size", async () => {
    const bomb = zip([{ name: "bomb.json", content: "x".repeat(10_000), size: 10 }]);
    await expect(readZip(bomb, 1024)).rejects.toThrow(/more than its declared/);
  });

  it("rejects data that isn't a ZIP archive", async () => {
    await expect(readZip(new TextEncoder().encode('{"benchmarks":{}}'), 1024)).rejects.toThrow(/Not a ZIP/);
  });

  it("rejects truncated archives", async () => {
    const archive = zip([{ name: "a.json", content: "{}" }]);
    await expect(readZip(archive.subarray(10), 1024)).rejects.toThrow(ZipError);
  });
});
