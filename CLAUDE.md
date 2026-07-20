# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## What this is

`sop-sync` reads a Standard Operating Procedure tree out of a Google Drive folder (read-only) and produces three Markdown files in `out/`:

- `out/sops.md` — the **prompt bundle**: every readable SOP with folder headers, Drive links, and dates. This is what gets fed to Claude.
- `out/manifest.md` — every photo/video with a link (media Claude can't read but a human can watch).
- `out/coverage.md` — which folders have SOPs vs. are empty, word/token counts, staleness. **The most valuable output** — the empty-folder list is the SOP-writing backlog.

It never writes to Drive. It will later feed a WhatsApp assistant for a short-term-rental operations manager.

## Commands

```powershell
npm install
npm run typecheck    # tsc --noEmit — this is the build/lint gate; run it after every change
npm run sync         # tsx src/index.ts — walks Drive and writes out/*.md
```

There is **no test suite** and no lint step beyond the compiler. `npm run typecheck` is the closest thing to a build — treat a clean `tsc` as the bar for "done."

## Auth — Application Default Credentials only (hard constraint)

**Never reintroduce a service-account key file.** Many Google orgs enforce `iam.disableServiceAccountKeyCreation`; there is no key file and never will be. `createDriveClient()` in `src/drive.ts` constructs `GoogleAuth` with scopes only — no `keyFile`. Do not add a `keyFile` branch, a `GOOGLE_APPLICATION_CREDENTIALS` code path, or a `service-account.json`.

- Local: `gcloud auth application-default login --client-id-file="oauth-client.json" --scopes="https://www.googleapis.com/auth/drive.readonly,https://www.googleapis.com/auth/cloud-platform"`
- Deploy (Cloud Run): the attached service account, no key.

**`--client-id-file` is mandatory when the org blocks the default gcloud client ID** — in that case ADC login MUST go through your own OAuth client, `oauth-client.json` at the repo root.

`oauth-client.json` is an OAuth *client* config (a client ID + secret used to run the login flow), **not** a service-account key — it does not violate the no-key rule above and is gitignored so it never lands in history. It is required infrastructure, not a stray secret; do not delete it.

Scopes matter too: the default ADC login has no Drive scope, so the `--scopes` flag above is also mandatory or the API returns `403 insufficient authentication scopes`.

## Architecture — the data flow

The pipeline is a straight line through `src/index.ts` (`main()`):

1. **`drive.ts` — `walkFolder()`** recursively depth-first walks the tree from `config.rootFolderId`, honoring `config.ignoredFolderNames`. Returns a `WalkResult`: `items` (files with their folder `path`), `skippedFolders`, and **`visitedFolders` including empty ones** — empties are deliberately tracked because a topic with no SOP is the point of the coverage report.
2. **`extract.ts` — `extract()`** is a MIME router: each file becomes exactly one `ExtractOutcome`. Google-native docs/sheets/slides are **exported** (not downloaded); PDFs go through `unpdf`; text/json are downloaded; images/video/audio become manifest entries; anything else is skipped. Failures are caught and returned as `skipped`, never thrown — one bad file must not crash the run.
3. **`render.ts`** turns outcomes into the three output strings.

### Two structural conventions worth preserving

- **`ExtractOutcome` is a discriminated union** (`{ kind: "text" | "manifest" | "skipped" }`). This is the core type. Every consumer switches on `.kind` and lets the compiler narrow. When adding a new file category or output, extend this union rather than adding side flags.
- **Coverage is computed as data, then rendered separately.** `buildCoverage()` returns `FolderCoverage[]` (plain data); `renderCoverage()` formats it as Markdown. This split is intentional: shipping coverage to a Google Sheet or a WhatsApp nudge later means writing a new renderer and changing nothing upstream. Keep new outputs on this build-data / render pattern.

### Config

`src/config.ts` centralizes all environment access behind a `required()` helper (env vars are `string | undefined` at runtime; validate at the boundary). `.env` drives `DRIVE_ROOT_FOLDER_ID`, `IGNORED_FOLDERS`, `OUT_DIR`. `GOOGLE_MIME` holds the Google-native MIME constants used by the extract router. When runtime validation grows (e.g. the future WhatsApp webhook), add **Zod** at the boundary rather than hand-rolling checks.

## TypeScript / project conventions

- **ESM with `.js` import specifiers.** Files are `.ts` on disk but imports use `./config.js` (the emitted name). This is required, not a mistake — keep it.
- **`tsconfig.json` is strict on purpose**: `strict`, `noUncheckedIndexedAccess`, `exactOptionalPropertyTypes`, `noImplicitOverride`. Under `exactOptionalPropertyTypes`, `{ prop: undefined }` differs from omitting `prop` — conditionally spread optional properties (`...(cond ? { prop } : {})`) instead of assigning `undefined`.
- **`catch` gives `unknown`.** Narrow with `err instanceof Error ? err.message : String(err)` before touching `.message`.
- Google Drive API types mark everything optional — guard fields (`if (!child.id) continue`) rather than assuming they're present.

## Audience note

The primary developer is a C#/.NET developer learning TypeScript. When a TypeScript idiom differs meaningfully from C#, a brief explanation of the difference is welcome alongside the change.
