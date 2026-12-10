import { StreamableFile } from "@nestjs/common";
import { createReadStream } from "node:fs";
import { join } from "node:path";
import type { Response } from "express";
import { config } from "../config.js";

/** Streams a stored upload through an authorised admin route: nosniff, no cache, PDFs as downloads, no original file name. */
export function streamStoredFile(res: Response, file: { storedName: string; mimeType: string }) {
  res.set({
    "Content-Type": file.mimeType,
    "X-Content-Type-Options": "nosniff",
    "Cache-Control": "no-store",
    "Content-Security-Policy": "sandbox; default-src 'none'",
    "Content-Disposition": `${file.mimeType === "application/pdf" ? "attachment" : "inline"}; filename="document.${file.storedName.split(".").pop()}"`,
  });
  return new StreamableFile(createReadStream(join(config.storageDir, file.storedName)));
}
