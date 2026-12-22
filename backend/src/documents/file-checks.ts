import { constants, inflateSync } from "node:zlib";

/** Real type from the first bytes; the file name and the browser's type are ignored. */
export function detectType(buf: Buffer): { mime: "image/jpeg" | "image/png" | "application/pdf"; ext: string } | null {
  if (buf.length >= 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return { mime: "image/jpeg", ext: "jpg" };
  if (buf.length >= 8 && buf.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return { mime: "image/png", ext: "png" };
  if (buf.length >= 5 && buf.subarray(0, 5).toString("latin1") === "%PDF-") return { mime: "application/pdf", ext: "pdf" };
  return null;
}

/** Drops JPEG APP1 (EXIF/XMP, incl. GPS), APP13 (IPTC) and comment segments. Throws on a malformed file. */
export function stripJpegMetadata(buf: Buffer): Buffer {
  const out: Buffer[] = [buf.subarray(0, 2)];
  let i = 2;
  while (i < buf.length) {
    if (buf[i] !== 0xff) throw new Error("BAD_JPEG");
    while (i + 2 < buf.length && buf[i + 1] === 0xff) i++; // fill bytes: any number of 0xFF may pad a marker
    const marker = buf[i + 1];
    if (marker === 0xda) { out.push(buf.subarray(i)); return Buffer.concat(out); } // start of scan: rest is image data
    if (marker === 0xd9) { out.push(buf.subarray(i, i + 2)); return Buffer.concat(out); }
    if (marker >= 0xd0 && marker <= 0xd7) { out.push(buf.subarray(i, i + 2)); i += 2; continue; }
    const len = buf.readUInt16BE(i + 2);
    if (len < 2 || i + 2 + len > buf.length) throw new Error("BAD_JPEG");
    if (marker !== 0xe1 && marker !== 0xed && marker !== 0xfe) out.push(buf.subarray(i, i + 2 + len));
    i += 2 + len;
  }
  throw new Error("BAD_JPEG");
}

const PNG_DROP = new Set(["tEXt", "zTXt", "iTXt", "eXIf", "tIME"]);

/** Drops PNG text, EXIF and time chunks. Throws on a malformed file. */
export function stripPngMetadata(buf: Buffer): Buffer {
  const out: Buffer[] = [buf.subarray(0, 8)];
  let i = 8;
  while (i + 12 <= buf.length) {
    const len = buf.readUInt32BE(i);
    const type = buf.subarray(i + 4, i + 8).toString("latin1");
    const end = i + 12 + len;
    if (end > buf.length) throw new Error("BAD_PNG");
    if (!PNG_DROP.has(type)) out.push(buf.subarray(i, end));
    i = end;
    if (type === "IEND") return Buffer.concat(out);
  }
  throw new Error("BAD_PNG");
}

const names = (s: string) => s.replace(/#([0-9a-fA-F]{2})/g, (_, h: string) => String.fromCharCode(parseInt(h, 16)));
const ACTIVE = /\/(JavaScript|JS|Launch|EmbeddedFile|AA|RichMedia|XFA|SubmitForm|Encrypt)(?![A-Za-z0-9])/;
const MAX_INFLATED = 50 * 1024 * 1024; // all object streams of one file together

/** PDFs that can run code, send data, carry files or cannot be checked: /JavaScript, /JS, /Launch, /EmbeddedFile, /AA, /RichMedia, /XFA,
 *  /SubmitForm, /Encrypt (names with #xx escapes are decoded first), in the raw bytes and inside compressed object streams. */
export function pdfHasActiveContent(buf: Buffer): boolean {
  const raw = buf.toString("latin1");
  if (ACTIVE.test(names(raw))) return true;
  let left = MAX_INFLATED, from = 0;
  for (const m of raw.matchAll(/(?<!end)stream\r?\n?/g)) {
    const dict = names(raw.slice(from, m.index)); // everything since the previous stream: its dictionary is the last part
    from = m.index + m[0].length;
    if (!/\/ObjStm(?![A-Za-z0-9])/.test(dict) || !/\/Filter/.test(dict)) continue; // an unfiltered one was read above
    if (/\/Predictor/.test(dict)) return true;
    try {
      const inner = inflateSync(buf.subarray(from), { maxOutputLength: left, finishFlush: constants.Z_SYNC_FLUSH });
      left -= inner.length;
      if (left <= 0 || ACTIVE.test(names(inner.toString("latin1")))) return true;
    } catch { return true; } // another filter, damaged, or too large: it cannot be checked
  }
  return false;
}
