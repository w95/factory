import type { AttachmentFile, AttachmentMeta, JobId } from "@factory/core";
import { createHash } from "node:crypto";
import { and, eq } from "drizzle-orm";
import type { Queryable, Tx } from "./pool";
import { jobAttachments, jobs } from "./schema";

const sha256Of = (data: Uint8Array) => createHash("sha256").update(data).digest("hex");

export const attachmentMetaOf = (file: AttachmentFile): AttachmentMeta => ({ name: file.name, media_type: file.mediaType, bytes: file.data.length, sha256: sha256Of(file.data) });

/** Runs in the claim's transaction, so a job never names a file whose bytes were not stored. */
export async function storeAttachments(tx: Tx, job: JobId, files: readonly AttachmentFile[]): Promise<void> {
  if (files.length === 0) return;
  await tx
    .insert(jobAttachments)
    .values(files.map((file) => ({ job, sha256: sha256Of(file.data), data: file.data })))
    .onConflictDoNothing();
}

export async function jobAttachmentList(db: Queryable, job: JobId): Promise<AttachmentMeta[]> {
  const [row] = await db.select({ attachments: jobs.attachments }).from(jobs).where(eq(jobs.id, job));
  return row?.attachments ?? [];
}

export interface StoredAttachment {
  meta: AttachmentMeta;
  data: Uint8Array;
}

/** A file the job's claim names, with bytes that still hash to the recorded sha256. Null for any other hash. */
export async function jobAttachment(db: Queryable, job: JobId, sha256: string): Promise<StoredAttachment | null> {
  const meta = (await jobAttachmentList(db, job)).find((file) => file.sha256 === sha256);
  if (!meta) return null;
  const [row] = await db
    .select({ data: jobAttachments.data })
    .from(jobAttachments)
    .where(and(eq(jobAttachments.job, job), eq(jobAttachments.sha256, sha256)));
  if (!row) return null;
  const data = new Uint8Array(row.data);
  return sha256Of(data) === sha256 ? { meta, data } : null;
}
