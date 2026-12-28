// One-time bucket setup: lets browsers upload to and download from your
// bucket directly (CORS). Works for Backblaze B2, MinIO, AWS S3 and others.
//
// Fill in S3_* and CLIENT_ORIGIN in server/.env, then run (any OS):
//   cd server
//   npm run setup:bucket
import "dotenv/config";
import { S3Client, PutBucketCorsCommand, GetBucketCorsCommand } from "@aws-sdk/client-s3";

const required = ["S3_BUCKET", "S3_ENDPOINT", "S3_ACCESS_KEY_ID", "S3_SECRET_ACCESS_KEY", "CLIENT_ORIGIN"];
const missing = required.filter((name) => !process.env[name]);
if (missing.length) {
  console.error(`Missing in server/.env: ${missing.join(", ")}`);
  process.exit(1);
}

const origins = process.env.CLIENT_ORIGIN.split(",").map((s) => s.trim()).filter(Boolean);
const client = new S3Client({
  region: process.env.S3_REGION || "auto",
  endpoint: process.env.S3_ENDPOINT,
  forcePathStyle: process.env.S3_FORCE_PATH_STYLE === "true",
  credentials: { accessKeyId: process.env.S3_ACCESS_KEY_ID, secretAccessKey: process.env.S3_SECRET_ACCESS_KEY },
});

const rules = [
  {
    AllowedOrigins: origins,
    AllowedMethods: ["GET", "PUT", "HEAD"],
    AllowedHeaders: ["content-type"],
    ExposeHeaders: ["ETag"],
    MaxAgeSeconds: 3600,
  },
];

try {
  await client.send(new PutBucketCorsCommand({ Bucket: process.env.S3_BUCKET, CORSConfiguration: { CORSRules: rules } }));
  const check = await client.send(new GetBucketCorsCommand({ Bucket: process.env.S3_BUCKET }));
  console.log(`CORS set on "${process.env.S3_BUCKET}" for: ${check.CORSRules.flatMap((r) => r.AllowedOrigins).join(", ")}`);
  console.log("Browsers on those sites can now upload and download files directly.");
} catch (err) {
  console.error(`Couldn't set CORS: ${err.name}: ${err.message}`);
  console.error("Check the bucket name, endpoint, region and that the key can access this bucket.");
  process.exit(1);
}
