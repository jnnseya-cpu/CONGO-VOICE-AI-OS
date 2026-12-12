/**
 * Resumable chunked upload — POST init → PUT chunks → POST complete.
 *
 * A 3G connection in Équateur drops halfway through a 5 MB video; the client resumes with
 * the same upload id and only re-sends the missing ranges. The checksum is verified before
 * the file row is created, so a truncated upload can never become evidence.
 *
 *   POST /api/v1/media/uploads            { action: "init", … }        → { upload_id }
 *   PUT  /api/v1/media/uploads            Upload-Id + Content-Range    → { received }
 *   POST /api/v1/media/uploads            { action: "complete", … }    → { file_id }
 */
import { createHash, randomUUID } from "node:crypto";
import { z } from "zod";
import { handle } from "@server/core/api";
import { env } from "@server/core/env";
import { schema } from "@server/db/client";
import { isAllowedMime, kindFromMime, storage, storeUpload } from "@server/core/storage";
import { ChannelError } from "@server/channels/errors";
import { channelGuard, parseJson, requestId } from "@server/channels/http";

const CHUNK_PREFIX = "resumable";
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * How many unfinished uploads one account may hold, and how many pieces each
 * may be cut into.
 *
 * Neither had a limit. `init` wrote a manifest per call and `PUT` ran with no
 * rate limit at all, so any account — including the anonymous session a citizen
 * gets without registering — could open unbounded uploads and push 25 MB into
 * each, for ever, and nothing ever deleted them: the 24-hour expiry was
 * reported to the client and never enforced anywhere. On local storage that
 * fills the same volume the database sits on.
 *
 * The chunk ceiling matters separately: a manifest holds one entry per range,
 * and a caller sending one-byte chunks grows that JSON without bound.
 */
const MAX_OPEN_UPLOADS_PER_USER = 10;
const MAX_CHUNKS_PER_UPLOAD = 2048;
const UPLOAD_TTL_MS = 24 * 60 * 60 * 1000;
export const RECOMMENDED_CHUNK_BYTES = 256 * 1024;

interface Manifest {
  uploadId: string;
  userId: string;
  mimeType: string;
  sizeBytes: number;
  sha256: string | null;
  fileName: string | null;
  chunks: Array<{ start: number; end: number }>;
  createdAt: string;
}

const InitBody = z.object({
  action: z.literal("init"),
  mimeType: z.string().min(3).max(120),
  sizeBytes: z.number().int().positive(),
  sha256: z.string().length(64).optional(),
  fileName: z.string().max(200).optional(),
});

const CompleteBody = z.object({
  action: z.literal("complete"),
  /*
   * A uuid, because that is what `init` returns.
   *
   * This was `z.string().min(8).max(64)`, which accepted any characters at all
   * and was interpolated straight into a storage key — so a caller chose where
   * the server read and wrote. Requiring the shape the server itself issues
   * costs nothing and removes the caller's influence over the path entirely.
   */
  upload_id: z.string().uuid(),
  sha256: z.string().length(64).optional(),
  interactionId: z.string().uuid().optional(),
});

const Body = z.discriminatedUnion("action", [InitBody, CompleteBody]);

/*
 * The owner is part of the key, not just a field inside the manifest.
 *
 * Before, every upload lived at `resumable/<uploadId>/…` and ownership was a
 * comparison after the read — which works only for as long as nobody forgets
 * it. Putting the account in the path makes it structural: a caller cannot
 * address another account's upload at all, whatever they put in the header, and
 * counting what one account is holding becomes a prefix listing.
 */
const userPrefix = (userId: string) => `${CHUNK_PREFIX}/${userId}`;
const manifestKey = (userId: string, uploadId: string) => `${userPrefix(userId)}/${uploadId}/manifest.json`;
const chunkKey = (userId: string, uploadId: string, start: number) =>
  `${userPrefix(userId)}/${uploadId}/${String(start).padStart(12, "0")}.part`;

async function readManifest(userId: string, uploadId: string): Promise<Manifest | null> {
  try {
    const buf = await storage().get(manifestKey(userId, uploadId));
    return JSON.parse(buf.toString("utf8")) as Manifest;
  } catch {
    return null;
  }
}

async function writeManifest(manifest: Manifest): Promise<void> {
  await storage().put(
    manifestKey(manifest.userId, manifest.uploadId),
    Buffer.from(JSON.stringify(manifest), "utf8"),
    "application/json",
  );
}

/** How many unfinished uploads this account is already holding. */
async function openUploadCount(userId: string): Promise<number> {
  try {
    const keys = await storage().list(`${userPrefix(userId)}/`);
    return keys.filter((k) => k.endsWith("/manifest.json")).length;
  } catch {
    // An unreadable listing must not stop a citizen from sending a photograph.
    return 0;
  }
}

export const POST = handle({ permission: "interaction:create" }, async ({ req, db, user }) => {
  const id = requestId(req);
  const language = user.language ?? "fr";
  return channelGuard(language, id, async () => {
    const body = await parseJson(req, Body, language, id);

    if (body.action === "init") {
      const mimeType = body.mimeType.split(";")[0];
      if (!isAllowedMime(mimeType)) {
        throw new ChannelError("POLICY_BLOCKED", { language, requestId: id, fields: ["mimeType"] });
      }
      if (body.sizeBytes > env.storage.maxUploadBytes) {
        throw new ChannelError("MEDIA_QUALITY_LOW", { language, requestId: id, fields: ["sizeBytes"] });
      }
      if ((await openUploadCount(user.userId)) >= MAX_OPEN_UPLOADS_PER_USER) {
        throw new ChannelError("STATE_CONFLICT", {
          language,
          requestId: id,
          fields: ["action"],
          detail: `too many unfinished uploads (maximum ${MAX_OPEN_UPLOADS_PER_USER}); complete or abandon one first`,
        });
      }
      const manifest: Manifest = {
        uploadId: randomUUID(),
        userId: user.userId,
        mimeType,
        sizeBytes: body.sizeBytes,
        sha256: body.sha256 ?? null,
        fileName: body.fileName ?? null,
        chunks: [],
        createdAt: new Date().toISOString(),
      };
      await writeManifest(manifest);
      return {
        upload_id: manifest.uploadId,
        chunk_size: RECOMMENDED_CHUNK_BYTES,
        size_bytes: manifest.sizeBytes,
        expires_at: new Date(Date.now() + UPLOAD_TTL_MS).toISOString(),
        received_ranges: [],
        request_id: id,
      };
    }

    // action === "complete"
    const manifest = await readManifest(user.userId, body.upload_id);
    if (!manifest || manifest.userId !== user.userId) {
      throw new ChannelError("NOT_FOUND", { language, requestId: id, fields: ["upload_id"] });
    }
    const ordered = [...manifest.chunks].sort((a, b) => a.start - b.start);
    let cursor = 0;
    for (const chunk of ordered) {
      if (chunk.start !== cursor) {
        throw new ChannelError("STATE_CONFLICT", {
          language,
          requestId: id,
          fields: ["chunks"],
          detail: `missing bytes ${cursor}-${chunk.start - 1}`,
          extra: { missing_from: cursor, missing_to: chunk.start - 1 },
        });
      }
      cursor = chunk.end + 1;
    }
    if (cursor !== manifest.sizeBytes) {
      throw new ChannelError("STATE_CONFLICT", {
        language,
        requestId: id,
        fields: ["sizeBytes"],
        detail: "upload incomplete",
        extra: { received_bytes: cursor, expected_bytes: manifest.sizeBytes },
      });
    }

    const parts: Buffer[] = [];
    for (const chunk of ordered) parts.push(await storage().get(chunkKey(user.userId, manifest.uploadId, chunk.start)));
    const data = Buffer.concat(parts);
    const digest = createHash("sha256").update(data).digest("hex");
    const expected = body.sha256 ?? manifest.sha256;
    if (expected && expected !== digest) {
      throw new ChannelError("MEDIA_QUALITY_LOW", {
        language,
        requestId: id,
        fields: ["sha256"],
        detail: "checksum mismatch",
      });
    }

    const stored = await storeUpload(data, manifest.mimeType, "evidence");
    const [file] = await db
      .insert(schema.files)
      .values({
        userId: user.userId,
        interactionId: body.interactionId ?? null,
        kind: kindFromMime(manifest.mimeType),
        storageKey: stored.key,
        mimeType: manifest.mimeType,
        sizeBytes: stored.sizeBytes,
        sha256: stored.sha256,
      })
      .returning();

    // Housekeeping: the chunks are no longer needed.
    for (const chunk of ordered) await storage().delete(chunkKey(user.userId, manifest.uploadId, chunk.start));
    await storage().delete(manifestKey(user.userId, manifest.uploadId));

    return {
      file_id: file.id,
      sha256: stored.sha256,
      size_bytes: stored.sizeBytes,
      mime_type: manifest.mimeType,
      url: `/api/v1/files/${file.id}`,
      request_id: id,
    };
  });
});

/** Uploads one chunk. `Content-Range: bytes start-end/total`. */
/*
 * Rate-limited, where it used to be `limit: "none"`.
 *
 * The exemption was there for a good reason — a 5 MB video over a dropping 3G
 * connection is a lot of small requests, and throttling it would break the
 * resume this endpoint exists for. But "none" also meant nothing bounded how
 * much an attacker could write. The "ai" class is the generous one (120 a
 * minute per address by default), which is far above what a real resume needs
 * and far below what filling a disk needs.
 */
export const PUT = handle({ permission: "interaction:create", limit: "ai" }, async ({ req, user }) => {
  const id = requestId(req);
  const language = user.language ?? "fr";
  return channelGuard(language, id, async () => {
    const uploadId = req.headers.get("upload-id") ?? new URL(req.url).searchParams.get("upload_id");
    const range = req.headers.get("content-range");
    if (!uploadId || !range) {
      throw new ChannelError("VALIDATION_FAILED", { language, requestId: id, fields: ["Upload-Id", "Content-Range"] });
    }
    // Same reason as upload_id above: this value becomes a storage key, and it
    // arrived in a header with no validation of any kind.
    if (!UUID.test(uploadId)) {
      throw new ChannelError("VALIDATION_FAILED", { language, requestId: id, fields: ["Upload-Id"] });
    }
    const match = /^bytes\s+(\d+)-(\d+)\/(\d+|\*)$/i.exec(range.trim());
    if (!match) throw new ChannelError("VALIDATION_FAILED", { language, requestId: id, fields: ["Content-Range"] });
    const start = Number(match[1]);
    const end = Number(match[2]);

    const manifest = await readManifest(user.userId, uploadId);
    if (!manifest || manifest.userId !== user.userId) {
      throw new ChannelError("NOT_FOUND", { language, requestId: id, fields: ["Upload-Id"] });
    }

    const data = Buffer.from(await req.arrayBuffer());
    if (data.length !== end - start + 1) {
      throw new ChannelError("VALIDATION_FAILED", { language, requestId: id, fields: ["Content-Range"], detail: "range does not match body length" });
    }
    if (end + 1 > manifest.sizeBytes || end + 1 > env.storage.maxUploadBytes) {
      throw new ChannelError("MEDIA_QUALITY_LOW", { language, requestId: id, fields: ["Content-Range"], detail: "chunk beyond declared size" });
    }

    if (manifest.chunks.length >= MAX_CHUNKS_PER_UPLOAD && !manifest.chunks.some((c) => c.start === start)) {
      throw new ChannelError("VALIDATION_FAILED", {
        language,
        requestId: id,
        fields: ["Content-Range"],
        detail: `too many chunks; use larger ranges (maximum ${MAX_CHUNKS_PER_UPLOAD})`,
      });
    }
    await storage().put(chunkKey(user.userId, uploadId, start), data, manifest.mimeType);
    const chunks = manifest.chunks.filter((c) => c.start !== start);
    chunks.push({ start, end });
    chunks.sort((a, b) => a.start - b.start);
    await writeManifest({ ...manifest, chunks });

    const received = chunks.reduce((n, c) => n + (c.end - c.start + 1), 0);
    return {
      upload_id: uploadId,
      received_bytes: received,
      size_bytes: manifest.sizeBytes,
      received_ranges: chunks.map((c) => `${c.start}-${c.end}`),
      complete: received === manifest.sizeBytes,
      request_id: id,
    };
  });
});
