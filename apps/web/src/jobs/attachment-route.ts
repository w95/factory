import { isImageAttachment, JobId, type Principal } from "@factory/core";
import type { StoredAttachment } from "@factory/db";
import { SCREENSHOT_POLICY } from "../security";

export interface AttachmentRouteDeps {
  principal(headers: Headers): Promise<Principal | null>;
  stored(job: JobId, sha256: string): Promise<StoredAttachment | null>;
}

const refuse = (status: number, text: string) => new Response(text, { status, headers: { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-store" } });

const SHA256 = /^[0-9a-f]{64}$/;

/** An image shows in the tab. A PDF or a text file is downloaded, so the browser never renders a person's document on this origin. */
export async function attachmentResponse(request: Request, params: { id: string; sha: string }, deps: AttachmentRouteDeps): Promise<Response> {
  if (!(await deps.principal(request.headers))) return refuse(401, "Sign in to see this attachment.");
  const job = JobId.safeParse(decodeURIComponent(params.id));
  if (!job.success || !SHA256.test(params.sha)) return refuse(400, "Expected /api/jobs/<job>/attachments/<64-hex sha256>.");
  const stored = await deps.stored(job.data, params.sha);
  if (!stored) return refuse(404, "This job has no such attachment.");
  const etag = `"${params.sha}"`;
  const cached = { ETag: etag, "Cache-Control": "private, max-age=31536000, immutable" };
  if (request.headers.get("if-none-match") === etag) return new Response(null, { status: 304, headers: cached });
  const { meta, data } = stored;
  return new Response(new Uint8Array(data), {
    status: 200,
    headers: {
      ...cached,
      "Content-Type": meta.media_type === "text/plain" ? "text/plain; charset=utf-8" : meta.media_type,
      "Content-Length": String(data.length),
      "X-Content-Type-Options": "nosniff",
      "Content-Security-Policy": SCREENSHOT_POLICY,
      "Content-Disposition": `${isImageAttachment(meta.media_type) ? "inline" : "attachment"}; filename="${meta.name}"`,
    },
  });
}
