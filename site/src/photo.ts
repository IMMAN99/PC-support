/* Reading the English text in a photo on the visitor's own device: Tesseract from our own site (assets/vendor), downloaded only when it is used.
   Same steps and texts as the live page (assets/js/site/app.js: processVisionFile, extractVisibleTextFromImage, buildVisionOcrFallbackReport). */
import { web } from "./api";
import type { Photo } from "./ai";

/** At most 1200 px; a PNG screenshot stays PNG up to 1.5 MB, because JPEG blurs small text. */
export async function prepare(file: File): Promise<Photo> {
  const src = URL.createObjectURL(file), img = new Image();
  try {
    img.src = src; await img.decode();
    const k = Math.min(1, 1200 / Math.max(img.naturalWidth, img.naturalHeight)), c = document.createElement("canvas");
    c.width = Math.round(img.naturalWidth * k); c.height = Math.round(img.naturalHeight * k);
    c.getContext("2d")!.drawImage(img, 0, 0, c.width, c.height);
    let mime = "image/png", url = file.type === mime ? c.toDataURL(mime) : "";
    if (!url || url.length * .75 > 1.5 * 1024 * 1024) url = c.toDataURL(mime = "image/jpeg", .82);
    return { url, mime, kb: Math.round((url.length - url.indexOf(",")) * .75 / 1024), name: file.name };
  } finally { URL.revokeObjectURL(src); }
}

interface Ocr { recognize(image: string, lang: string, o: object): Promise<{ data?: { text?: string } }> }
const at = (name: string) => new URL(`assets/vendor/tesseract-7.0.0/${name}`, document.baseURI).href;
let loading: Promise<Ocr> | null = null;
const load = () => loading ??= new Promise<Ocr>((ok, no) => {
  const s = document.createElement("script"), lib = () => (window as unknown as { Tesseract?: Ocr }).Tesseract;
  const fail = () => { s.remove(); loading = null; no(new Error("OCR_LIBRARY_LOAD_FAILED")); };   // a later try may work
  s.src = at("tesseract.min.js"); s.onerror = fail; s.onload = () => { const l = lib(); if (l) ok(l); else fail(); };
  document.head.append(s);
});
export async function readText(url: string, progress: (percent: number) => void): Promise<string> {
  if (!web || import.meta.env.VITE_OFFLINE) throw new Error("OCR_OFFLINE");   // the one-file page has no library beside it
  const r = await (await load()).recognize(url, "eng", {
    workerPath: at("worker.min.js"), corePath: at(""), langPath: at(""), workerBlobURL: false,
    cacheMethod: "none",   // the library would keep its language file in the browser; we promise to store nothing without a yes
    logger: (i: { status: string; progress?: number }) => { if (i.status === "recognizing text") progress(Math.round((i.progress ?? 0) * 100)); },
  });
  return (r.data?.text ?? "").trim();
}

export const CODES = ["CRITICAL_PROCESS_DIED", "MEMORY_MANAGEMENT", "WHEA_UNCORRECTABLE_ERROR", "SYSTEM_SERVICE_EXCEPTION", "IRQL_NOT_LESS_OR_EQUAL", "PAGE_FAULT_IN_NONPAGED_AREA", "INACCESSIBLE_BOOT_DEVICE", "SYSTEM_THREAD_EXCEPTION_NOT_HANDLED", "VIDEO_TDR_FAILURE", "KERNEL_SECURITY_CHECK_FAILURE"];
const codeIn = (s: string) => CODES.find((c) => new RegExp(c.replaceAll("_", "[_\\s-]*"), "i").test(s));
/** What was found, and what this result does not tell. A code from the visitor's own notes is never called read from the photo. */
export function report(t: (k: string) => string, read: string, notes: string, failed: boolean): string {
  const put = (k: string, x = "") => t(`ai.ocr.r.${k}`).replace(/\{\w+\}/, () => x), one = (s: string) => s.replace(/\s+/g, " ").trim().slice(0, 1800);
  const seen = codeIn(read), told = codeIn(notes);
  return put("title") + (seen ? put("image.code", seen) + put("image.note") + put("image.next")
    : told ? put("notes.code", told) + put(failed ? "notes.note.noocr" : "notes.note") + put("notes.next")
    : failed ? put("noocr.code") + put("noocr.next") : put("none.code") + put("none.next"))
    + (one(read) ? put("text", one(read)) : put(failed ? "text.noocr" : "text.none")) + (one(notes) ? put("notes", one(notes)) : "") + put("limit");
}
