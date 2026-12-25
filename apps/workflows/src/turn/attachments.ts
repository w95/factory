import { type AttachmentMeta, type JobId, type SandboxId } from "@factory/core";
import { jobAttachment, jobAttachmentList } from "@factory/db";
import { FACTORY_ROOT } from "@factory/driver/host";
import type { TurnDeps } from "./deps";

const q = (arg: string) => `'${arg.replaceAll("'", `'\\''`)}'`;

/** Under the factory root, which only root writes: the agent reads the files and cannot change them. */
export const attachmentsDir = (deps: Pick<TurnDeps, "driver">) => `${deps.driver.root ?? FACTORY_ROOT}/attachments`;

export interface PlacedAttachments {
  dir: string;
  files: AttachmentMeta[];
}

/** Uploads the job's files the sandbox lacks, so a turn in a fresh sandbox finds them and a retried step uploads nothing twice. */
export async function placeAttachments(deps: Pick<TurnDeps, "db" | "sandboxes" | "driver">, job: JobId, sandboxId: SandboxId): Promise<PlacedAttachments> {
  const dir = attachmentsDir(deps);
  const files = await jobAttachmentList(deps.db, job);
  if (files.length === 0) return { dir, files };
  const pathOf = (file: AttachmentMeta) => `${dir}/${file.name}`;
  const present = await deps.sandboxes.execOrThrow(sandboxId, [`install -d -m 0755 ${q(dir)}`, ...files.map((file) => `if [ -f ${q(pathOf(file))} ]; then echo ${q(file.name)}; fi`)].join("\n"));
  const placed = new Set(present.split("\n"));
  for (const file of files) {
    if (placed.has(file.name)) continue;
    const stored = await jobAttachment(deps.db, job, file.sha256);
    if (!stored) throw new Error(`job ${job} names the attachment ${file.name}, and its bytes are not stored`);
    const draft = `${pathOf(file)}.part`;
    await deps.sandboxes.writeFile(sandboxId, draft, stored.data);
    await deps.sandboxes.execOrThrow(sandboxId, `chmod 0644 ${q(draft)} && mv -f ${q(draft)} ${q(pathOf(file))}`);
  }
  return { dir, files };
}
