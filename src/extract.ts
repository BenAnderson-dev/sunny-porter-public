import type { drive_v3 } from "googleapis";
import { GOOGLE_MIME } from "./config.js";
import type { DriveItem } from "./drive.js";

/**
 * The MIME router. This is the heart of the script.
 *
 * Every file in Drive lands in exactly one of three buckets:
 *   TEXT     -> real content, goes into the prompt bundle
 *   MANIFEST -> a photo or video. Claude cannot read it, but a human can WATCH
 *               it, so we keep the name + link and let the agent hand it over.
 *   SKIPPED  -> we tried and failed. Reported honestly, never silently dropped.
 */
export type ExtractOutcome =
  | { kind: "text"; item: DriveItem; text: string }
  | { kind: "manifest"; item: DriveItem; reason: string }
  | { kind: "skipped"; item: DriveItem; reason: string };

const MANIFEST_PREFIXES = ["image/", "video/", "audio/"];

/** A real Word file, as opposed to a Google Doc (which exports instead). */
const DOCX_MIME =
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document";

export async function extract(
  drive: drive_v3.Drive,
  item: DriveItem,
): Promise<ExtractOutcome> {
  try {
    // --- Google-native files: must be EXPORTED, not downloaded ---------------
    if (item.mimeType === GOOGLE_MIME.doc) {
      const text = await exportFile(drive, item.id, "text/markdown", "text/plain");
      return { kind: "text", item, text };
    }

    if (item.mimeType === GOOGLE_MIME.sheet) {
      // CAVEAT: CSV export only returns the FIRST tab. If a source sheet
      // grows multiple tabs, this quietly loses data -- so we say so
      // in the bundle rather than pretending it is complete.
      const text = await exportFile(drive, item.id, "text/csv");
      return { kind: "text", item, text: `(first sheet tab only)\n\n${text}` };
    }

    if (item.mimeType === GOOGLE_MIME.slides) {
      const text = await exportFile(drive, item.id, "text/plain");
      return { kind: "text", item, text };
    }

    // --- Real binary files ---------------------------------------------------
    if (item.mimeType === "application/pdf") {
      const text = await extractPdfText(drive, item.id);
      if (text === null) {
        return {
          kind: "manifest",
          item,
          reason: "PDF text extraction unavailable (scanned image, or unpdf not installed)",
        };
      }
      return { kind: "text", item, text };
    }

    if (item.mimeType === DOCX_MIME) {
      const text = await extractDocxText(drive, item.id);
      if (text === null) {
        return {
          kind: "manifest",
          item,
          reason: "DOCX text extraction unavailable (no text layer, or mammoth not installed)",
        };
      }
      return { kind: "text", item, text };
    }

    if (item.mimeType.startsWith("text/") || item.mimeType === "application/json") {
      const buf = await downloadFile(drive, item.id);
      return { kind: "text", item, text: buf.toString("utf8") };
    }

    if (MANIFEST_PREFIXES.some((p) => item.mimeType.startsWith(p))) {
      return { kind: "manifest", item, reason: "media file -- link only" };
    }

    return { kind: "skipped", item, reason: `unhandled type: ${item.mimeType}` };
  } catch (err) {
    /**
     * C# NOTE: `catch (err)` gives you `unknown`, not `Exception`. You cannot
     * reach for `.Message` -- you must narrow first. Annoying, correct.
     */
    const message = err instanceof Error ? err.message : String(err);
    return { kind: "skipped", item, reason: message };
  }
}

async function exportFile(
  drive: drive_v3.Drive,
  fileId: string,
  mimeType: string,
  fallbackMimeType?: string,
): Promise<string> {
  try {
    const res = await drive.files.export(
      { fileId, mimeType },
      { responseType: "text" },
    );
    return String(res.data);
  } catch (err) {
    if (!fallbackMimeType) throw err;
    const res = await drive.files.export(
      { fileId, mimeType: fallbackMimeType },
      { responseType: "text" },
    );
    return String(res.data);
  }
}

async function downloadFile(drive: drive_v3.Drive, fileId: string): Promise<Buffer> {
  const res = await drive.files.get(
    { fileId, alt: "media", supportsAllDrives: true },
    { responseType: "arraybuffer" },
  );
  return Buffer.from(res.data as ArrayBuffer);
}

/**
 * Graceful degradation: if `unpdf` is missing or the PDF is a scan with no text
 * layer, we return null and the file falls through to the manifest instead of
 * crashing the whole sync. One bad PDF must never take down the pipeline.
 */
async function extractPdfText(
  drive: drive_v3.Drive,
  fileId: string,
): Promise<string | null> {
  let extractText: typeof import("unpdf").extractText;
  try {
    ({ extractText } = await import("unpdf"));
  } catch {
    return null;
  }

  const buf = await downloadFile(drive, fileId);
  const { text } = await extractText(new Uint8Array(buf), { mergePages: true });
  const merged = Array.isArray(text) ? text.join("\n") : text;
  return merged.trim().length > 0 ? merged : null;
}

/**
 * Same graceful degradation as the PDF path: a .docx with no real text (all
 * images, say) returns null and falls through to the manifest rather than
 * landing an empty SOP in the bundle.
 *
 * C# NOTE: mammoth is CommonJS (`export = mammoth`) where `unpdf` is native
 * ESM, so TypeScript surfaces the whole module object as `.default` rather
 * than as named exports. That interop seam is the only reason this importer
 * does not look like `extractPdfText` above.
 */
async function extractDocxText(
  drive: drive_v3.Drive,
  fileId: string,
): Promise<string | null> {
  let mammoth: typeof import("mammoth");
  try {
    mammoth = (await import("mammoth")).default;
  } catch {
    return null;
  }

  const buf = await downloadFile(drive, fileId);
  const { value } = await mammoth.extractRawText({ buffer: buf });
  return value.trim().length > 0 ? value : null;
}
