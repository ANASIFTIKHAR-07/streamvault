/** An account to own test videos. Inserted directly: hashing a password takes time. */
import { pgPool } from "../../src/clients.js";

export async function testUser(email = "owner@test.local"): Promise<string> {
  const { rows } = await pgPool.query(
    `INSERT INTO users (email, password_hash) VALUES ($1, 'none')
     ON CONFLICT (email) DO UPDATE SET email = excluded.email RETURNING id`,
    [email],
  );
  return rows[0].id;
}
