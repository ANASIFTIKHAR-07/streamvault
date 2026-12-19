/**
 * password.ts: storing passwords so that a stolen database doesn't reveal them.
 *
 * scrypt is slow and needs 32 MB of memory ON PURPOSE. For us that's 0.1 seconds per
 * login; for a thief who wants to try billions of passwords it's hopeless.
 * The random SALT makes equal passwords look different, so each must be cracked alone.
 */
import { randomBytes, scrypt, timingSafeEqual, type ScryptOptions } from "node:crypto";

const HASH_BYTES = 32;
// The OWASP recommendation for 32 MB: N = 2^15, r = 8, p = 3
const COST = { log2N: 15, r: 8, p: 3 };

type Cost = typeof COST;
function derive(password: string, salt: Buffer, { log2N, r, p }: Cost): Promise<Buffer> {
  const options: ScryptOptions = { N: 2 ** log2N, r, p, maxmem: 64 * 1024 ** 2 };
  // The same letter can be typed as one or two characters (é); treat them as equal.
  const text = password.normalize("NFKC");
  return new Promise((resolve, reject) =>
    scrypt(text, salt, HASH_BYTES, options, (err, key) => (err ? reject(err) : resolve(key))),
  );
}

/** The cost is stored too, so we can raise it later without breaking old passwords. */
export async function hashPassword(password: string): Promise<string> {
  const salt = randomBytes(16);
  const hash = await derive(password, salt, COST);
  const { log2N, r, p } = COST;
  return ["scrypt", log2N, r, p, salt.toString("base64"), hash.toString("base64")].join("$");
}

export async function verifyPassword(password: string, stored: string): Promise<boolean> {
  const [kind, log2N, r, p, salt, hash] = stored.split("$");
  if (kind !== "scrypt" || !salt || !hash) return false;
  const expected = Buffer.from(hash, "base64");
  const cost = { log2N: Number(log2N), r: Number(r), p: Number(p) };
  return timingSafeEqual(await derive(password, Buffer.from(salt, "base64"), cost), expected);
}
