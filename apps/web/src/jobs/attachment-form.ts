import { ATTACHMENT_LIMITS, type AttachmentFile, type AttachmentRefusal, formatBytes, inspectAttachments, type JobId } from "@factory/core";

export const ATTACHMENTS_FIELD = "attachments";

/** What the file picker offers. The server decides from the bytes, so this only saves a person a refused submit. */
export const ATTACHMENT_ACCEPT = "image/png,image/jpeg,image/gif,image/webp,application/pdf,text/*,.md,.txt,.csv,.json,.log,.yaml,.yml,.xml,.html,.css,.js,.ts,.tsx,.jsx,.py,.go,.rs,.rb,.java,.sql,.sh,.diff,.patch";

const SUPPORTED = "PNG, JPEG, GIF and WebP images, PDFs and plain text files";

export function attachmentRefusal(refusal: AttachmentRefusal): string {
  switch (refusal.reason) {
    case "too_many":
      return `Attach ${ATTACHMENT_LIMITS.count} files or fewer.`;
    case "over_total":
      return `Keep the attached files to ${formatBytes(ATTACHMENT_LIMITS.totalBytes)} in total.`;
    case "empty":
      return `${refusal.file} is empty.`;
    case "too_large":
      return `${refusal.file} is larger than ${formatBytes(ATTACHMENT_LIMITS.fileBytes)}.`;
    case "unsupported":
      return `${refusal.file} is not a file an agent can read. Attach ${SUPPORTED}.`;
  }
}

/** The refusal the sizes alone decide, so nothing too large is read into memory or sent. */
export function sizeRefusal(files: readonly { name: string; size: number }[]): AttachmentRefusal | null {
  if (files.length > ATTACHMENT_LIMITS.count) return { reason: "too_many" };
  const large = files.find((file) => file.size > ATTACHMENT_LIMITS.fileBytes);
  if (large) return { reason: "too_large", file: large.name };
  const empty = files.find((file) => file.size === 0);
  if (empty) return { reason: "empty", file: empty.name };
  return files.reduce((sum, file) => sum + file.size, 0) > ATTACHMENT_LIMITS.totalBytes ? { reason: "over_total" } : null;
}

export type ReadAttachments = { ok: true; files: AttachmentFile[] } | { ok: false; error: string };

/** A file input left empty posts one nameless, empty file, which is no attachment. */
export async function readAttachments(form: FormData): Promise<ReadAttachments> {
  const posted = form
    .getAll(ATTACHMENTS_FIELD)
    .filter((entry): entry is File => typeof entry !== "string" && !(entry.size === 0 && !entry.name))
    .map((file) => ({ name: file.name || "file", size: file.size, file }));
  const early = sizeRefusal(posted);
  if (early) return { ok: false, error: attachmentRefusal(early) };
  const inspected = inspectAttachments(await Promise.all(posted.map(async ({ name, file }) => ({ name, data: new Uint8Array(await file.arrayBuffer()) }))));
  return inspected.ok ? { ok: true, files: inspected.files } : { ok: false, error: attachmentRefusal(inspected) };
}

export const attachmentPath = (job: JobId | string, sha256: string) => `/api/jobs/${encodeURIComponent(job)}/attachments/${sha256}`;
