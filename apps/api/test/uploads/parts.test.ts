/** UNIT tests: the part arithmetic, no storage or database. */
import { describe, expect, it } from "vitest";
import { checkParts, countParts, expectedPartSize } from "../../src/modules/uploads/parts.js";

const part = (partNumber: number, sizeBytes: number) => ({ partNumber, sizeBytes, etag: "x" });

describe("splitting a file", () => {
  it("25 bytes in parts of 10 → 10, 10, 5", () => {
    expect(countParts(25, 10)).toBe(3);
    expect([1, 2, 3].map((n) => expectedPartSize(25, 10, n))).toEqual([10, 10, 5]);
  });

  it("an exact multiple has a full last part, not an extra empty one", () => {
    expect(countParts(20, 10)).toBe(2);
    expect(expectedPartSize(20, 10, 2)).toBe(10);
  });

  it("a file smaller than one part is a single part", () => {
    expect(countParts(3, 10)).toBe(1);
    expect(expectedPartSize(3, 10, 1)).toBe(3);
  });

  it("8 GB in 10 MB parts adds up to exactly 8 GB", () => {
    const file = 8 * 1024 ** 3;
    const size = 10 * 1024 ** 2;
    const total = countParts(file, size);
    let sum = 0;
    for (let n = 1; n <= total; n++) sum += expectedPartSize(file, size, n);
    expect([total, sum]).toEqual([820, file]);
  });
});

describe("checkParts", () => {
  it("accepts exactly the right parts", () => {
    const stored = [part(1, 10), part(2, 10), part(3, 5)];
    expect(checkParts(stored, 25, 10)).toEqual({ missing: [], wrongSize: [] });
  });

  it("reports missing parts", () => {
    expect(checkParts([part(2, 10)], 25, 10)).toEqual({ missing: [1, 3], wrongSize: [] });
  });

  it("reports parts that are too big, too small or extra", () => {
    const stored = [part(1, 11), part(2, 9), part(3, 5), part(4, 1)];
    expect(checkParts(stored, 25, 10)).toEqual({ missing: [], wrongSize: [1, 2, 4] });
  });
});
