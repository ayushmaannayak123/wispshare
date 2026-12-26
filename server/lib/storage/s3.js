import {
  S3Client,
  PutObjectCommand,
  GetObjectCommand,
  HeadObjectCommand,
  DeleteObjectCommand,
  ListObjectsV2Command,
  DeleteObjectsCommand,
} from "@aws-sdk/client-s3";
import { getSignedUrl } from "@aws-sdk/s3-request-presigner";

// S3-compatible object storage (Backblaze B2, MinIO, AWS S3, Cloudflare R2...).
// Browsers upload and download directly with short-lived signed URLs, so large
// files never pass through the Render server.

const UPLOAD_URL_TTL_S = 60 * 60;
const DOWNLOAD_URL_TTL_S = 5 * 60;

function contentDisposition(filename) {
  const fallback = filename.replace(/[^\x20-\x7e]/g, "_").replace(/["\\]/g, "_");
  return `attachment; filename="${fallback}"; filename*=UTF-8''${encodeURIComponent(filename)}`;
}

function makeClient(opts, endpoint) {
  return new S3Client({
    region: opts.region,
    endpoint,
    forcePathStyle: opts.forcePathStyle,
    credentials: { accessKeyId: opts.accessKeyId, secretAccessKey: opts.secretAccessKey },
    // Newer SDK versions add checksum headers to presigned URLs by default,
    // which browsers can't send and some providers reject. Only checksum when required.
    requestChecksumCalculation: "WHEN_REQUIRED",
    responseChecksumValidation: "WHEN_REQUIRED",
  });
}

export function createS3Storage(opts) {
  const client = makeClient(opts, opts.endpoint);
  // URLs handed to browsers are signed for the public address.
  const signer = opts.publicEndpoint && opts.publicEndpoint !== opts.endpoint ? makeClient(opts, opts.publicEndpoint) : client;
  const Bucket = opts.bucket;

  return {
    kind: "s3",

    async createUpload({ key, size }) {
      const url = await getSignedUrl(
        signer,
        new PutObjectCommand({ Bucket, Key: key, ContentLength: size, ContentType: "application/octet-stream" }),
        { expiresIn: UPLOAD_URL_TTL_S, signableHeaders: new Set(["content-type", "content-length"]) }
      );
      return { url, method: "PUT", headers: { "Content-Type": "application/octet-stream" } };
    },

    // Returns the stored size in bytes, or null if the object doesn't exist.
    async stat(key) {
      try {
        const head = await client.send(new HeadObjectCommand({ Bucket, Key: key }));
        return head.ContentLength ?? null;
      } catch (err) {
        if (err.$metadata?.httpStatusCode === 404 || err.name === "NotFound") return null;
        throw err;
      }
    },

    // Signed GET URL; the route redirects the browser to it.
    async downloadUrl(key, filename) {
      const command = new GetObjectCommand({
        Bucket,
        Key: key,
        ...(filename ? { ResponseContentDisposition: contentDisposition(filename) } : {}),
      });
      return getSignedUrl(signer, command, { expiresIn: DOWNLOAD_URL_TTL_S });
    },

    async remove(key) {
      await client.send(new DeleteObjectCommand({ Bucket, Key: key }));
    },

    async removePrefix(prefix) {
      let token;
      do {
        const page = await client.send(
          new ListObjectsV2Command({ Bucket, Prefix: prefix, ContinuationToken: token })
        );
        const objects = (page.Contents || []).map((o) => ({ Key: o.Key }));
        if (objects.length) {
          await client.send(new DeleteObjectsCommand({ Bucket, Delete: { Objects: objects, Quiet: true } }));
        }
        token = page.IsTruncated ? page.NextContinuationToken : undefined;
      } while (token);
    },
  };
}
