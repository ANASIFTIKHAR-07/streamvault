/**
 * Runs ONCE before all tests: make sure the test database exists and is migrated,
 * and the test bucket exists.
 */
import { fileURLToPath } from "node:url";
import {
  AbortMultipartUploadCommand,
  CreateBucketCommand,
  DeleteObjectCommand,
  HeadBucketCommand,
  ListMultipartUploadsCommand,
  ListObjectsV2Command,
  S3Client,
} from "@aws-sdk/client-s3";
import pg from "pg";
import { drizzle } from "drizzle-orm/node-postgres";
import { migrate } from "drizzle-orm/node-postgres/migrator";

export default async function setup(): Promise<void> {
  const database = process.env.POSTGRES_DB ?? "";

  // Safety guard: tests TRUNCATE tables. Never let them run against a real database.
  if (!database.endsWith("_test")) {
    throw new Error(`Refusing to run tests against database "${database}" (must end with _test)`);
  }

  const connection = {
    host: process.env.POSTGRES_HOST,
    port: Number(process.env.POSTGRES_PORT),
    user: process.env.POSTGRES_USER,
    password: process.env.POSTGRES_PASSWORD,
  };

  // 1. Create the test database if it doesn't exist (connect to the built-in "postgres" db to do it)
  const admin = new pg.Client({ ...connection, database: "postgres" });
  await admin.connect();
  try {
    const exists = await admin.query("SELECT 1 FROM pg_database WHERE datname = $1", [database]);
    if (exists.rowCount === 0) {
      await admin.query(`CREATE DATABASE "${database}"`);
    }
  } finally {
    await admin.end();
  }

  // 2. Apply all migrations to it, exactly like production would
  const pool = new pg.Pool({ ...connection, database });
  try {
    await migrate(drizzle(pool), {
      migrationsFolder: fileURLToPath(new URL("../../drizzle", import.meta.url)),
    });
  } finally {
    await pool.end();
  }

  // 3. Create the test bucket, and empty it so old test files don't fill the disk
  const Bucket = process.env.S3_BUCKET ?? "";
  if (!Bucket.endsWith("-test")) {
    throw new Error(`Refusing to run tests against bucket "${Bucket}" (must end with -test)`);
  }
  const s3 = new S3Client({
    endpoint: process.env.S3_ENDPOINT,
    region: process.env.S3_REGION,
    forcePathStyle: true,
    credentials: {
      accessKeyId: process.env.S3_ACCESS_KEY ?? "",
      secretAccessKey: process.env.S3_SECRET_KEY ?? "",
    },
  });
  try {
    await s3.send(new HeadBucketCommand({ Bucket }));
    const objects = await s3.send(new ListObjectsV2Command({ Bucket }));
    for (const { Key } of objects.Contents ?? []) {
      await s3.send(new DeleteObjectCommand({ Bucket, Key }));
    }
    const unfinished = await s3.send(new ListMultipartUploadsCommand({ Bucket }));
    for (const { Key, UploadId } of unfinished.Uploads ?? []) {
      await s3.send(new AbortMultipartUploadCommand({ Bucket, Key, UploadId }));
    }
  } catch (err) {
    if (!(err instanceof Error && err.name === "NotFound")) throw err;
    await s3.send(new CreateBucketCommand({ Bucket }));
  } finally {
    s3.destroy();
  }
}
