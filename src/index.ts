import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { config, estimateTokens } from "./config.js";
import { createDriveClient, walkFolder } from "./drive.js";
import { extract, type ExtractOutcome } from "./extract.js";
import { buildCoverage, renderBundle, renderCoverage, renderManifest } from "./render.js";

async function main(): Promise<void> {
  console.log("Connecting to Google Drive…");
  const drive = createDriveClient();

  console.log("Walking the folder tree…");
  const walk = await walkFolder(drive, config.rootFolderId);
  const exclusions: string[] = [];
  if (walk.skippedFolders.length) {
    exclusions.push(`${walk.skippedFolders.length} excluded folder(s)`);
  }
  if (walk.skippedFiles.length) {
    exclusions.push(`${walk.skippedFiles.length} excluded file(s)`);
  }
  console.log(
    `  found ${walk.items.length} files across ${walk.visitedFolders.length} folders` +
      (exclusions.length ? ` (skipped ${exclusions.join(" and ")})` : ""),
  );

  console.log("Extracting content…");
  const outcomes: ExtractOutcome[] = [];
  for (const item of walk.items) {
    const outcome = await extract(drive, item);
    outcomes.push(outcome);
    const mark = outcome.kind === "text" ? "✓" : outcome.kind === "manifest" ? "▸" : "✗";
    console.log(`  ${mark} ${item.path.join("/")}/${item.name}`);
  }

  const bundle = renderBundle(outcomes);
  const manifest = renderManifest(outcomes);
  const coverage = buildCoverage(outcomes, walk);
  const skipped = outcomes.filter((o) => o.kind === "skipped");
  const report = renderCoverage(coverage, walk, skipped);

  await mkdir(config.outDir, { recursive: true });
  await writeFile(path.join(config.outDir, "sops.md"), bundle, "utf8");
  await writeFile(path.join(config.outDir, "manifest.md"), manifest, "utf8");
  await writeFile(path.join(config.outDir, "coverage.md"), report, "utf8");

  // ---- The bit you actually care about on the first run --------------------
  console.log("\nCoverage");
  console.table(
    coverage.map((r) => ({
      Folder: r.folder,
      Docs: r.textDocs,
      Media: r.mediaFiles,
      Words: r.words,
      Tokens: r.tokens,
      Stale: r.staleDays ?? "—",
    })),
  );

  const tokens = estimateTokens(bundle);
  const costPerQuestion = (tokens / 1_000_000) * 1.0; // Haiku 4.5: $1 / M input tokens
  console.log(`\nBundle: ${bundle.length.toLocaleString()} chars ≈ ${tokens.toLocaleString()} tokens`);
  console.log(
    `Uncached input cost per question: ~$${costPerQuestion.toFixed(4)} ` +
      `(≈ $${(costPerQuestion * 30 * 30).toFixed(2)}/mo at 30 questions/day)`,
  );
  console.log(`\nWrote ${config.outDir}/sops.md, manifest.md, coverage.md`);

  const empties = coverage.filter((r) => r.textDocs === 0).length;
  if (empties > 0) {
    console.log(`\n⚠️  ${empties} folder(s) have no readable SOP. See coverage.md.`);
  }
}

main().catch((err: unknown) => {
  console.error("\nSync failed:", err instanceof Error ? err.message : err);
  process.exitCode = 1;
});
