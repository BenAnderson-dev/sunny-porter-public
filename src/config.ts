import "dotenv/config";

/**
 * C# NOTE
 * -------
 * There is no IConfiguration / IOptions here. Environment variables come in as
 * `string | undefined` and it is on YOU to prove they exist. TypeScript's types
 * vanish at runtime, so a function like `required()` below is not ceremony --
 * it is the only thing standing between you and `undefined is not a string`
 * three call frames deep at 11pm.
 */
function required(name: string): string {
  const value = process.env[name];
  if (!value || value.trim() === "") {
    throw new Error(
      `Missing required environment variable: ${name}\n` +
        `Copy .env.example to .env and fill it in.`,
    );
  }
  return value.trim();
}

export const config = {
  /** The Drive folder ID from the share link (the long string after /folders/). */
  rootFolderId: required("DRIVE_ROOT_FOLDER_ID"),

  /**
   * Auth is Application Default Credentials, always. There is no key-file option
   * on purpose:
   *   - on your laptop  -> the identity from `gcloud auth application-default login`
   *   - on Cloud Run    -> the attached service account, with no key file at all
   *
   * Downloadable service-account keys are long-lived passwords that leak, and many
   * Google orgs block creating them (iam.disableServiceAccountKeyCreation). Do not
   * reintroduce a keyFile path here.
   */

  /** Where the generated bundle + reports get written. */
  outDir: process.env.OUT_DIR?.trim() || "out",

  /**
   * Folder names that must never be ingested into the prompt bundle.
   * Matching is case-insensitive and exact on the folder name.
   *
   * "Drafts" is here because an unfinished SOP that confidently answers a
   * real operational question is worse than no answer at all.
   *
   * "Meeting Notes" is here for the same reason and one worse. Those
   * documents are agendas and weekly letters, not procedure: they carry open
   * questions and proposals that an assistant cannot distinguish from settled
   * policy, plus internal commentary and financials that do not belong in a
   * staff-facing assistant's context. If a real procedure only exists in a
   * meeting note, promote it to an SOP rather than un-ignoring this folder.
   */
  ignoredFolderNames: new Set(
    (process.env.IGNORED_FOLDERS ?? "Drafts, Meeting Notes")
      .split(",")
      .map((s) => s.trim().toLowerCase())
      .filter(Boolean),
  ),

  /**
   * Individual file names that must never be ingested. Matching is
   * case-insensitive and exact on the file NAME, so a name listed here is
   * excluded everywhere it appears in the tree -- there is no path or wildcard
   * matching. Add junk here as it turns up.
   *
   * "index.html" is the founding member: despite the name and its text/html
   * MIME type it is not HTML, it is a mislabelled Word file whose bytes are a
   * zip. The text/ branch in extract.ts believes the label, so it used to dump
   * ~9.5k tokens of binary into the bundle.
   */
  ignoredFileNames: new Set(
    (process.env.IGNORED_FILES ?? "index.html")
      .split(",")
      .map((s) => s.trim().toLowerCase())
      .filter(Boolean),
  ),
} as const;

/** Google's "native" file types are not real files -- they must be *exported*. */
export const GOOGLE_MIME = {
  folder: "application/vnd.google-apps.folder",
  doc: "application/vnd.google-apps.document",
  sheet: "application/vnd.google-apps.spreadsheet",
  slides: "application/vnd.google-apps.presentation",
} as const;

/** Rough token estimate. ~4 characters per token is close enough for budgeting. */
export function estimateTokens(text: string): number {
  return Math.ceil(text.length / 4);
}
