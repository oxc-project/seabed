import { describe, expect, it } from "vite-plus/test";
import { formatValue } from "./format";

describe("formatValue", () => {
  it("shows sizes and memory in decimal byte units", () => {
    expect(formatValue("memory", 512)).toBe("512 B");
    expect(formatValue("memory", 204_017_659)).toBe("204.0 MB");
    expect(formatValue("size", 19_030_456)).toBe("19.0 MB");
    expect(formatValue("size", 1_460_000_000)).toBe("1.5 GB");
    expect(formatValue("memory", 2681)).toBe("2.7 kB");
  });

  it("shows other counts compactly", () => {
    expect(formatValue("allocations", 7)).toBe("7");
    expect(formatValue("allocations", 321_238)).toBe("321.2K");
    expect(formatValue("instructions", 1_234_567_890)).toBe("1.2B");
    expect(formatValue("cycles", 0)).toBe("0");
  });
});
