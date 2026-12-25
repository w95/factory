import { z } from "zod";

const MIB = 1024 * 1024;

/** `totalBytes` stays under the dashboard's server action body limit in `apps/web/next.config.ts`. */
export const ATTACHMENT_LIMITS = { count: 5, fileBytes: 4 * MIB, totalBytes: 8 * MIB, nameMax: 100 } as const;

export const ATTACHMENT_MEDIA_TYPES = ["image/png", "image/jpeg", "image/gif", "image/webp", "application/pdf", "text/plain"] as const;
export type AttachmentMediaType = (typeof ATTACHMENT_MEDIA_TYPES)[number];

export const isImageAttachment = (mediaType: AttachmentMediaType) => mediaType.startsWith("image/");

/** A file name that is safe in a shell path, a URL and a `Content-Disposition` header. */
export const AttachmentName = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/, "name the file with letters, digits, dots, dashes and underscores");

export const AttachmentMeta = z.strictObject({
  name: AttachmentName,
  media_type: z.enum(ATTACHMENT_MEDIA_TYPES),
  bytes: z.number().int().min(1).max(ATTACHMENT_LIMITS.fileBytes),
  sha256: z.string().regex(/^[0-9a-f]{64}$/),
});
export type AttachmentMeta = z.infer<typeof AttachmentMeta>;

export const AttachmentMetas = z
  .array(AttachmentMeta)
  .max(ATTACHMENT_LIMITS.count)
  .refine((files) => new Set(files.map((file) => file.name)).size === files.length, "name each file once");

export interface AttachmentFile {
  name: string;
  mediaType: AttachmentMediaType;
  data: Uint8Array;
}

/** The extensions a harness's file reader trusts for each binary type, the first one being the one added to a name that lacks it. */
const BINARY_EXTENSIONS: { readonly [K in Exclude<AttachmentMediaType, "text/plain">]: readonly string[] } = {
  "image/png": ["png"],
  "image/jpeg": ["jpg", "jpeg"],
  "image/gif": ["gif"],
  "image/webp": ["webp"],
  "application/pdf": ["pdf"],
};
const BINARY_EXTENSION_SET = new Set(Object.values(BINARY_EXTENSIONS).flat());

const startsWith = (bytes: Uint8Array, magic: readonly number[], at = 0) => bytes.length >= at + magic.length && magic.every((byte, i) => bytes[at + i] === byte);
const ascii = (text: string) => [...text].map((char) => char.charCodeAt(0));

const PNG = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
const JPEG = [0xff, 0xd8, 0xff];
const GIF87 = ascii("GIF87a");
const GIF89 = ascii("GIF89a");
const RIFF = ascii("RIFF");
const WEBP = ascii("WEBP");
const PDF = ascii("%PDF-");

const TAB = 0x09;
const LF = 0x0a;
const CR = 0x0d;

/** Well-formed UTF-8 with no control character but tab and line ends, so a binary file never passes as a document. */
function isPlainText(bytes: Uint8Array): boolean {
  let i = 0;
  while (i < bytes.length) {
    const b = bytes[i]!;
    if (b < 0x80) {
      if ((b < 0x20 && b !== TAB && b !== LF && b !== CR) || b === 0x7f) return false;
      i += 1;
      continue;
    }
    const length = b >= 0xc2 && b <= 0xdf ? 2 : b >= 0xe0 && b <= 0xef ? 3 : b >= 0xf0 && b <= 0xf4 ? 4 : 0;
    if (length === 0 || i + length > bytes.length) return false;
    const second = bytes[i + 1]!;
    const low = b === 0xe0 ? 0xa0 : b === 0xf0 ? 0x90 : 0x80;
    const high = b === 0xed ? 0x9f : b === 0xf4 ? 0x8f : 0xbf;
    if (second < low || second > high) return false;
    for (let k = 2; k < length; k++) if ((bytes[i + k]! & 0xc0) !== 0x80) return false;
    i += length;
  }
  return true;
}

/** The type the bytes themselves show. The browser's declared type and the file's extension are never trusted. */
export function sniffAttachment(bytes: Uint8Array): AttachmentMediaType | null {
  if (startsWith(bytes, PNG)) return "image/png";
  if (startsWith(bytes, JPEG)) return "image/jpeg";
  if (startsWith(bytes, GIF87) || startsWith(bytes, GIF89)) return "image/gif";
  if (startsWith(bytes, RIFF) && startsWith(bytes, WEBP, 8)) return "image/webp";
  if (startsWith(bytes, PDF)) return "application/pdf";
  return isPlainText(bytes) ? "text/plain" : null;
}

const EXTENSION_MAX = 16;

/** A name's stem and its dotted extension. A longer tail after the last dot is part of the stem, so a cut never eats the stem whole. */
function stemAndExtension(name: string): [string, string] {
  const dot = name.lastIndexOf(".");
  const extension = dot > 0 ? name.slice(dot) : "";
  return extension.length > 1 && extension.length <= EXTENSION_MAX + 1 ? [name.slice(0, dot), extension] : [name, ""];
}

const withinNameMax = (stem: string, suffix: string) => `${stem.slice(0, ATTACHMENT_LIMITS.nameMax - suffix.length)}${suffix}`;

/** A browser's file name as an `AttachmentName` whose extension matches what the bytes are. */
export function attachmentName(raw: string, mediaType: AttachmentMediaType): string {
  const base = raw.slice(Math.max(raw.lastIndexOf("/"), raw.lastIndexOf("\\")) + 1);
  const safe = base.replace(/[^A-Za-z0-9._-]+/g, "-").replace(/^[^A-Za-z0-9]+/, "") || "file";
  const [stem, dotted] = stemAndExtension(safe);
  const extension = dotted.slice(1).toLowerCase();
  const wanted = mediaType === "text/plain" ? (BINARY_EXTENSION_SET.has(extension) ? "txt" : null) : BINARY_EXTENSIONS[mediaType].includes(extension) ? null : BINARY_EXTENSIONS[mediaType][0]!;
  return wanted ? withinNameMax(safe, `.${wanted}`) : withinNameMax(stem, dotted);
}

function uniqueName(name: string, taken: ReadonlySet<string>): string {
  if (!taken.has(name)) return name;
  const [stem, extension] = stemAndExtension(name);
  for (let n = 2; ; n++) {
    const candidate = withinNameMax(stem, `-${n}${extension}`);
    if (!taken.has(candidate)) return candidate;
  }
}

export type AttachmentRefusal = { reason: "too_many" } | { reason: "over_total" } | { reason: "empty" | "too_large" | "unsupported"; file: string };

export type InspectedAttachments = { ok: true; files: AttachmentFile[] } | ({ ok: false } & AttachmentRefusal);

/** The one gate a person's files pass before they are stored: the count, the sizes, and a type read from the bytes. */
export function inspectAttachments(files: readonly { name: string; data: Uint8Array }[]): InspectedAttachments {
  if (files.length > ATTACHMENT_LIMITS.count) return { ok: false, reason: "too_many" };
  const taken = new Set<string>();
  const kept: AttachmentFile[] = [];
  let total = 0;
  for (const file of files) {
    if (file.data.length === 0) return { ok: false, reason: "empty", file: file.name };
    if (file.data.length > ATTACHMENT_LIMITS.fileBytes) return { ok: false, reason: "too_large", file: file.name };
    total += file.data.length;
    if (total > ATTACHMENT_LIMITS.totalBytes) return { ok: false, reason: "over_total" };
    const mediaType = sniffAttachment(file.data);
    if (!mediaType) return { ok: false, reason: "unsupported", file: file.name };
    const name = uniqueName(attachmentName(file.name, mediaType), taken);
    taken.add(name);
    kept.push({ name, mediaType, data: file.data });
  }
  return { ok: true, files: kept };
}

export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < MIB) return `${Math.round(bytes / 1024)} KB`;
  return `${(bytes / MIB).toFixed(1)} MB`;
}

/** `prompt` followed by the note, within `max` characters. A long task gives up its tail, so the file list always arrives whole. */
export function withAttachmentsNote(prompt: string, note: string, max: number): string {
  const room = max - note.length - 2;
  return `${prompt.length <= room ? prompt : `${prompt.slice(0, room - 1).replace(/[\uD800-\uDBFF]$/, "")}…`}\n\n${note}`;
}

/** The paragraph a start turn's prompt ends with. `dir` is where the workflow placed the files in the sandbox. */
export function attachmentsNote(dir: string, files: readonly AttachmentMeta[]): string {
  return [
    "The person who filed the task attached these files. They are part of the task, so read each one before you plan:",
    ...files.map((file) => `- ${dir}/${file.name} (${file.media_type}, ${formatBytes(file.bytes)})`),
    "They sit outside the checkout and are read-only. Copy one into the repository only when the task asks for it.",
  ].join("\n");
}
