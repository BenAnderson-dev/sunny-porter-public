import { estimateTokens } from "./config.js";
import type { WalkResult } from "./drive.js";
import type { ExtractOutcome } from "./extract.js";

/**
 * Coverage is computed as DATA first, then rendered. That separation is the
 * whole trick: when you later want this in a Google Sheet or a weekly WhatsApp
 * nudge, you write a new renderer and change nothing else.
 */
export interface FolderCoverage {
  folder: string;
  textDocs: number;
  mediaFiles: number;
  skipped: number;
  words: number;
  tokens: number;
  lastModified: string | null;
  staleDays: number | null;
}

export function buildCoverage(
  outcomes: ExtractOutcome[],
  walk: WalkResult,
): FolderCoverage[] {
  const byFolder = new Map<string, FolderCoverage>();

  // Seed with EVERY visited folder, so folders with zero docs still show up.
  // An empty folder is the most important row in this report.
  const seed = (folder: string): FolderCoverage => {
    let row = byFolder.get(folder);
    if (!row) {
      row = {
        folder,
        textDocs: 0,
        mediaFiles: 0,
        skipped: 0,
        words: 0,
        tokens: 0,
        lastModified: null,
        staleDays: null,
      };
      byFolder.set(folder, row);
    }
    return row;
  };

  for (const f of walk.visitedFolders) seed(f.path.join(" / "));

  for (const outcome of outcomes) {
    const folder = outcome.item.path.join(" / ") || "(root)";
    const row = seed(folder);

    if (outcome.kind === "text") {
      row.textDocs += 1;
      row.words += outcome.text.trim().split(/\s+/).filter(Boolean).length;
      row.tokens += estimateTokens(outcome.text);
    } else if (outcome.kind === "manifest") {
      row.mediaFiles += 1;
    } else {
      row.skipped += 1;
    }

    const modified = outcome.item.modifiedTime;
    if (modified && (!row.lastModified || modified > row.lastModified)) {
      row.lastModified = modified;
    }
  }

  const now = Date.now();
  for (const row of byFolder.values()) {
    row.staleDays = row.lastModified
      ? Math.floor((now - Date.parse(row.lastModified)) / 86_400_000)
      : null;
  }

  return [...byFolder.values()].sort((a, b) => a.folder.localeCompare(b.folder));
}

/**
 * The bundle owns an outline: "## folder", then "### document". A document that
 * brings its own Markdown headings breaks it -- a Google Doc exported as
 * markdown opens with "# Request For Time Off SOP", which outranks the "###"
 * header naming it, so the document appears to end and a new top-level section
 * appears to begin. Demote every heading in the body to sit below "###".
 *
 * Markdown stops at h6, so headings already three deep inside a document clamp
 * there. Lossy, but only for the deepest nesting, and a flattened sub-heading
 * beats a document that escapes its own section.
 *
 * C# NOTE: the obvious approach is one multiline regex over the whole string
 * (`/^#{1,6} /gm`, i.e. RegexOptions.Multiline). We split into lines instead
 * because fences are stateful -- whether a "# x" is a heading depends on lines
 * above it, and a regex has nowhere to keep that flag.
 */
const DOC_HEADING_DEPTH = 3; // documents are rendered under "### <name>"
const MAX_HEADING_DEPTH = 6; // markdown has no h7

export function demoteHeadings(text: string): string {
  // Content inside a fence is literal -- a "# comment" in a shell snippet is not
  // a heading. No SOP has one today, but this stops a future paste from getting
  // silently rewritten.
  let inFence = false;
  return text
    .split("\n")
    .map((line) => {
      if (/^\s{0,3}(```|~~~)/.test(line)) {
        inFence = !inFence;
        return line;
      }
      if (inFence) return line;
      // Up to 3 leading spaces still makes a heading; 4+ makes a code block, so
      // the {0,3} bound is what keeps indented code from being rewritten.
      return line.replace(
        /^( {0,3})(#{1,6})(\s+)/,
        (_match, indent: string, hashes: string, gap: string) =>
          indent +
          "#".repeat(Math.min(hashes.length + DOC_HEADING_DEPTH, MAX_HEADING_DEPTH)) +
          gap,
      );
    })
    .join("\n");
}

/** The artifact that actually gets fed to Claude. */
export function renderBundle(outcomes: ExtractOutcome[]): string {
  const parts: string[] = [
    "# Operations SOP Bundle",
    "",
    `Generated: ${new Date().toISOString()}`,
    "",
    "Every section below is a document from the Operations Google Drive.",
    "When answering, cite the document title and give the Source link so the",
    "reader can open the original. If the SOPs do not cover a question, say so",
    "plainly and say who to ask. Never invent a procedure.",
    "",
    "---",
    "",
  ];

  const texts = outcomes.filter(
    (o): o is Extract<ExtractOutcome, { kind: "text" }> => o.kind === "text",
  );

  let currentFolder: string | null = null;
  for (const o of texts) {
    const folder = o.item.path.join(" / ") || "(root)";
    if (folder !== currentFolder) {
      parts.push(`## ${folder}`, "");
      currentFolder = folder;
    }
    parts.push(
      `### ${o.item.name}`,
      `Source: ${o.item.webViewLink}`,
      `Last updated: ${o.item.modifiedTime.slice(0, 10)}`,
      "",
      demoteHeadings(o.text.trim().replace(/\n{3,}/g, "\n\n")),
      "",
      "---",
      "",
    );
  }

  parts.push(renderManifest(outcomes));
  return parts.join("\n");
}

/**
 * Claude cannot watch a training video. The operations manager can. So the bundle carries the
 * names and links, and the agent hands them over:
 *   "Hot tub drain procedure is in the Hot Tub SOP -- here is the video: <link>"
 */
export function renderManifest(outcomes: ExtractOutcome[]): string {
  const media = outcomes.filter((o) => o.kind === "manifest");
  if (media.length === 0) return "";

  const lines: string[] = [
    "## Reference media (photos & videos)",
    "",
    "These files cannot be read as text. When one is relevant, share the link.",
    "",
  ];

  let currentFolder: string | null = null;
  for (const o of media) {
    const folder = o.item.path.join(" / ") || "(root)";
    if (folder !== currentFolder) {
      lines.push(`**${folder}**`, "");
      currentFolder = folder;
    }
    lines.push(`- ${o.item.name} — ${o.item.webViewLink}`);
  }
  lines.push("");
  return lines.join("\n");
}

export function renderCoverage(
  coverage: FolderCoverage[],
  walk: WalkResult,
  skipped: ExtractOutcome[],
): string {
  const totalTokens = coverage.reduce((sum, r) => sum + r.tokens, 0);
  const emptyFolders = coverage.filter((r) => r.textDocs === 0);

  const lines: string[] = [
    "# SOP Coverage Report",
    "",
    `Generated: ${new Date().toISOString()}`,
    "",
    `- **Estimated prompt size:** ~${totalTokens.toLocaleString()} tokens`,
    `- **Folders with no SOP text:** ${emptyFolders.length}`,
    "",
    "## Coverage by folder",
    "",
    "| Folder | Docs | Media | Words | ~Tokens | Last updated | Stale (days) |",
    "| --- | ---: | ---: | ---: | ---: | --- | ---: |",
  ];

  for (const r of coverage) {
    const flag = r.textDocs === 0 ? " ⚠️" : "";
    lines.push(
      `| ${r.folder}${flag} | ${r.textDocs} | ${r.mediaFiles} | ${r.words} | ${r.tokens} | ${
        r.lastModified?.slice(0, 10) ?? "—"
      } | ${r.staleDays ?? "—"} |`,
    );
  }

  if (emptyFolders.length > 0) {
    lines.push(
      "",
      "## ⚠️ Folders with no readable SOP",
      "",
      "These will produce *no* answers. This list is your writing backlog.",
      "",
      ...emptyFolders.map((r) => `- ${r.folder}`),
    );
  }

  if (walk.skippedFolders.length > 0 || walk.skippedFiles.length > 0) {
    lines.push(
      "",
      "## Deliberately excluded",
      "",
      "Excluded by IGNORED_FOLDERS / IGNORED_FILES in .env — not a coverage gap.",
      "",
      ...walk.skippedFolders.map((f) => `- ${f} — folder`),
      ...walk.skippedFiles.map((f) => `- ${f} — file`),
    );
  }

  if (skipped.length > 0) {
    lines.push(
      "",
      "## Files that could not be read",
      "",
      ...skipped.map(
        (o) => `- ${o.item.path.join(" / ")} / ${o.item.name} — ${
          o.kind === "skipped" ? o.reason : ""
        }`,
      ),
    );
  }

  return lines.join("\n");
}
