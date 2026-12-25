import { expect, test } from "bun:test";
import { ATTACHMENT_LIMITS, type AttachmentMeta, AttachmentMetas, AttachmentName, attachmentName, attachmentsNote, formatBytes, inspectAttachments, sniffAttachment, withAttachmentsNote } from "./attachments";

const text = (value: string) => new TextEncoder().encode(value);
const bytes = (...values: number[]) => new Uint8Array(values);
const png = bytes(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0);
const jpeg = bytes(0xff, 0xd8, 0xff, 0xe0, 0, 0);
const pdf = text("%PDF-1.7\n");

test("the type comes from the bytes: images, PDFs and plain text pass, anything binary does not", () => {
  expect(sniffAttachment(png)).toBe("image/png");
  expect(sniffAttachment(jpeg)).toBe("image/jpeg");
  expect(sniffAttachment(text("GIF89a...."))).toBe("image/gif");
  expect(sniffAttachment(new Uint8Array([...text("RIFF"), 1, 2, 3, 4, ...text("WEBPVP8 ")]))).toBe("image/webp");
  expect(sniffAttachment(pdf)).toBe("application/pdf");
  expect(sniffAttachment(text("# Spec\n\tnaïve café ✓ 日本語 🎉\r\n"))).toBe("text/plain");
  expect(sniffAttachment(text("<svg onload=alert(1)>")), "markup is only ever text").toBe("text/plain");
  expect(sniffAttachment(bytes(0x50, 0x4b, 0x03, 0x04, 0x00, 0x00)), "a zip, such as a .docx").toBeNull();
  expect(sniffAttachment(bytes(0x61, 0x00, 0x62)), "a NUL").toBeNull();
  expect(sniffAttachment(bytes(0xc3)), "a cut multi-byte character").toBeNull();
  expect(sniffAttachment(bytes(0xc0, 0xaf)), "an overlong encoding").toBeNull();
  expect(sniffAttachment(bytes(0xed, 0xa0, 0x80)), "a surrogate").toBeNull();
  expect(sniffAttachment(bytes(0xff, 0xfe, 0x61, 0x00)), "UTF-16").toBeNull();
});

test("a name is made safe for a shell path and gets the extension its bytes call for", () => {
  expect(attachmentName("Screen Shot 2026-12-25 at 10.00.png", "image/png")).toBe("Screen-Shot-2026-12-25-at-10.00.png");
  expect(attachmentName("C:\\Users\\me\\mock.PNG", "image/png")).toBe("mock.PNG");
  expect(attachmentName("../../etc/passwd", "text/plain")).toBe("passwd");
  expect(attachmentName("photo.png", "image/jpeg"), "the bytes win over the extension").toBe("photo.png.jpg");
  expect(attachmentName("notes.pdf", "text/plain")).toBe("notes.pdf.txt");
  expect(attachmentName("spec.md", "text/plain")).toBe("spec.md");
  expect(attachmentName("'; rm -rf * #", "text/plain")).toBe("rm--rf-");
  expect(attachmentName("日本語", "application/pdf")).toBe("file.pdf");
  const long = attachmentName(`${"a".repeat(300)}.png`, "image/png");
  expect(long).toHaveLength(ATTACHMENT_LIMITS.nameMax);
  expect(long.endsWith(".png")).toBe(true);
  for (const name of [long, attachmentName("x".repeat(300), "image/webp"), attachmentName("'; rm -rf * #", "text/plain")]) expect(AttachmentName.safeParse(name).success, name).toBe(true);
});

test("a name with an overlong extension, alone or twice, still comes out as a valid name", () => {
  const data = new TextEncoder().encode("notes\n");
  for (const length of [17, 99, 300]) {
    const raw = `a.${"e".repeat(length)}`;
    const inspected = inspectAttachments([{ name: raw, data }, { name: raw, data }]);
    if (!inspected.ok) throw new Error(inspected.reason);
    expect(new Set(inspected.files.map((file) => file.name)).size).toBe(2);
    for (const file of inspected.files) expect(AttachmentName.safeParse(file.name).success, file.name).toBe(true);
  }
  expect(attachmentName(`${"a".repeat(120)}.md`, "text/plain")).toBe(`${"a".repeat(97)}.md`);
  expect(attachmentName("a".repeat(120), "text/plain")).toBe("a".repeat(100));
});

test("the gate keeps the count and the sizes, refuses what no agent can read, and never returns one name twice", () => {
  const two = inspectAttachments([
    { name: "image.png", data: png },
    { name: "image.png", data: png },
    { name: "image.png", data: jpeg },
  ]);
  expect(two.ok && two.files.map((file) => [file.name, file.mediaType])).toEqual([
    ["image.png", "image/png"],
    ["image-2.png", "image/png"],
    ["image.png.jpg", "image/jpeg"],
  ]);
  expect(inspectAttachments([])).toEqual({ ok: true, files: [] });
  expect(inspectAttachments(Array.from({ length: ATTACHMENT_LIMITS.count + 1 }, () => ({ name: "a.txt", data: text("a") })))).toEqual({ ok: false, reason: "too_many" });
  expect(inspectAttachments([{ name: "empty.txt", data: new Uint8Array() }])).toEqual({ ok: false, reason: "empty", file: "empty.txt" });
  expect(inspectAttachments([{ name: "big.txt", data: new Uint8Array(ATTACHMENT_LIMITS.fileBytes + 1).fill(0x61) }])).toEqual({ ok: false, reason: "too_large", file: "big.txt" });
  expect(inspectAttachments([{ name: "brief.docx", data: bytes(0x50, 0x4b, 0x03, 0x04, 0x00) }])).toEqual({ ok: false, reason: "unsupported", file: "brief.docx" });
  const full = new Uint8Array(ATTACHMENT_LIMITS.fileBytes).fill(0x61);
  expect(inspectAttachments([1, 2, 3].map((n) => ({ name: `${n}.txt`, data: full })))).toEqual({ ok: false, reason: "over_total" });
});

test("the stored list names each file once", () => {
  const meta: AttachmentMeta = { name: "mock.png", media_type: "image/png", bytes: 10, sha256: "a".repeat(64) };
  expect(AttachmentMetas.safeParse([meta, { ...meta, name: "spec.md" }]).success).toBe(true);
  expect(AttachmentMetas.safeParse([meta, meta]).success).toBe(false);
  expect(AttachmentMetas.safeParse([{ ...meta, name: "../mock.png" }]).success).toBe(false);
});

test("the note lists each file's path, and a long task gives up its tail so the note arrives whole", () => {
  const files: AttachmentMeta[] = [
    { name: "mock.png", media_type: "image/png", bytes: 120 * 1024, sha256: "a".repeat(64) },
    { name: "spec.pdf", media_type: "application/pdf", bytes: 3 * 1024 * 1024, sha256: "b".repeat(64) },
  ];
  const note = attachmentsNote("/opt/factory/attachments", files);
  expect(note).toContain("- /opt/factory/attachments/mock.png (image/png, 120 KB)");
  expect(note).toContain("- /opt/factory/attachments/spec.pdf (application/pdf, 3.0 MB)");
  expect(withAttachmentsNote("Restyle the header", note, 16_000)).toBe(`Restyle the header\n\n${note}`);
  const cut = withAttachmentsNote("x".repeat(20_000), note, 16_000);
  expect(cut).toHaveLength(16_000);
  expect(cut.endsWith(`…\n\n${note}`)).toBe(true);
  expect(formatBytes(512)).toBe("512 B");
});
