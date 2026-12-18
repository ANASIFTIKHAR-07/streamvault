/** presigner.ts: the S3 client that signs URLs for browsers. */
import { S3Client } from "@aws-sdk/client-s3";
import { config } from "./config.js";

/**
 * Used ONLY to create signed URLs for browsers (it never opens a connection).
 * The host name is part of the signature, so URLs must be signed for the address
 * the browser will really use; changing the host afterwards breaks them.
 */
export const s3Presigner = new S3Client({
  endpoint: config.s3.publicEndpoint,
  region: config.s3.region,
  credentials: {
    accessKeyId: config.s3.accessKeyId,
    secretAccessKey: config.s3.secretAccessKey,
  },
  forcePathStyle: true,
  // By default the SDK adds a checksum of the body. When signing there is no body
  // yet, so it would sign the checksum of NOTHING and real uploads could be rejected.
  requestChecksumCalculation: "WHEN_REQUIRED",
});
