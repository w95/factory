import { jobAttachment } from "@factory/db";
import { attachmentResponse } from "../../../../../../jobs/attachment-route";
import { principalFrom } from "../../../../../../principal";
import { db } from "../../../../../../services";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request: Request, { params }: { params: Promise<{ id: string; sha: string }> }): Promise<Response> {
  return attachmentResponse(request, await params, {
    principal: principalFrom,
    stored: (job, sha256) => jobAttachment(db().db, job, sha256),
  });
}
