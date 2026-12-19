/** UNIT tests: segments are really locked, and the right key really opens them. */
import { createDecipheriv, randomBytes } from "node:crypto";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { encryptHls, keysNeeded } from "../src/encrypt.js";

it("12 segments: two keys, 12 different IVs, and only the right key opens a segment", async () => {
  const dir = mkdtempSync(join(tmpdir(), "enc-"));
  const names = Array.from({ length: 12 }, (_, i) => `seg_${i}.ts`);
  const plain = randomBytes(5_000);
  for (const name of names) writeFileSync(join(dir, name), plain);
  writeFileSync(join(dir, "index.m3u8"), "#EXTM3U\n" + names.map((n) => `#EXTINF:6.0,\n${n}\n`).join(""));
  expect(keysNeeded(12)).toBe(2);
  const keys = [randomBytes(16), randomBytes(16)];
  await encryptHls(dir, names, keys);

  const text = readFileSync(join(dir, "index.m3u8"), "utf8");
  const tags = [...text.matchAll(/URI="\.\.\/keys\/(\d)",IV=0x(\w{32})\n#EXTINF:6\.0,\n(\S+)/g)];
  expect(tags.map((t) => t[1]).join("")).toBe("000000000011");
  expect(new Set(tags.map((t) => t[2])).size).toBe(12);

  const open = (i: number, key: Buffer) => {
    const d = createDecipheriv("aes-128-cbc", key, Buffer.from(tags[i]![2]!, "hex"));
    return Buffer.concat([d.update(readFileSync(join(dir, tags[i]![3]!))), d.final()]);
  };
  expect(open(0, keys[0]!).equals(plain)).toBe(true);
  expect(open(11, keys[1]!).equals(plain)).toBe(true);
  expect(readFileSync(join(dir, names[0]!)).includes(plain.subarray(0, 32))).toBe(false);
  let wrong: Buffer | undefined;
  try {
    wrong = open(11, keys[0]!);
  } catch {} // usually the padding is wrong too
  expect(wrong?.equals(plain) ?? false).toBe(false);
});
