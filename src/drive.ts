import { google, type drive_v3 } from "googleapis";
import { config, GOOGLE_MIME } from "./config.js";

/**
 * C# NOTE
 * -------
 * `.js` in the import above is NOT a typo, and it is the single weirdest thing
 * about modern Node + TypeScript. You write `./config.ts` on disk but you
 * import `./config.js`, because the import refers to the *emitted* file. It
 * feels wrong. Everyone hates it. Do it anyway.
 */

/** A single item we discovered in the Drive tree, with its folder path attached. */
export interface DriveItem {
  id: string;
  name: string;
  mimeType: string;
  modifiedTime: string;
  webViewLink: string;
  /** Folder names from the root down, e.g. ["08 - Dome & Greenhouse"]. */
  path: string[];
}

export interface WalkResult {
  items: DriveItem[];
  /** Folders we deliberately skipped, so the report can say so out loud. */
  skippedFolders: string[];
  /** Individual files excluded by name, reported for the same reason. */
  skippedFiles: string[];
  /** Every folder we visited, including empty ones -- empties are the point. */
  visitedFolders: { name: string; path: string[] }[];
}

export function createDriveClient(): drive_v3.Drive {
  /**
   * With no keyFile, this resolves Application Default Credentials automatically:
   * your gcloud login locally, the attached service account on Cloud Run. Same
   * code, both places, zero secrets on disk.
   *
   * C# NOTE: this is the same idea as DefaultAzureCredential -- a chain of
   * credential sources tried in order. If it feels familiar, that is why.
   */
  const auth = new google.auth.GoogleAuth({
    // Read-only. The assistant must never be able to modify the source documents.
    scopes: ["https://www.googleapis.com/auth/drive.readonly"],
  });
  return google.drive({ version: "v3", auth });
}

/** List the direct children of one folder, following pagination to the end. */
async function listChildren(
  drive: drive_v3.Drive,
  folderId: string,
): Promise<drive_v3.Schema$File[]> {
  const files: drive_v3.Schema$File[] = [];
  let pageToken: string | undefined;

  do {
    const res = await drive.files.list({
      q: `'${folderId}' in parents and trashed = false`,
      fields:
        "nextPageToken, files(id, name, mimeType, modifiedTime, size, webViewLink)",
      pageSize: 1000,
      orderBy: "name",
      // Required if the folder ever moves into a Shared Drive. Harmless otherwise.
      supportsAllDrives: true,
      includeItemsFromAllDrives: true,
      ...(pageToken ? { pageToken } : {}),
    });

    files.push(...(res.data.files ?? []));
    pageToken = res.data.nextPageToken ?? undefined;
  } while (pageToken);

  return files;
}

/** Depth-first walk of the whole tree, honouring the ignore list. */
export async function walkFolder(
  drive: drive_v3.Drive,
  folderId: string,
  path: string[] = [],
): Promise<WalkResult> {
  const items: DriveItem[] = [];
  const skippedFolders: string[] = [];
  const skippedFiles: string[] = [];
  const visitedFolders: { name: string; path: string[] }[] = [];

  const children = await listChildren(drive, folderId);

  for (const child of children) {
    // Drive's types mark everything optional, so we guard rather than assume.
    if (!child.id || !child.name || !child.mimeType) continue;

    if (child.mimeType === GOOGLE_MIME.folder) {
      if (config.ignoredFolderNames.has(child.name.toLowerCase())) {
        skippedFolders.push([...path, child.name].join(" / "));
        continue;
      }

      const childPath = [...path, child.name];
      visitedFolders.push({ name: child.name, path: childPath });

      const nested = await walkFolder(drive, child.id, childPath);
      items.push(...nested.items);
      skippedFolders.push(...nested.skippedFolders);
      skippedFiles.push(...nested.skippedFiles);
      visitedFolders.push(...nested.visitedFolders);
      continue;
    }

    // Excluded by name. Checked here rather than in extract() so an ignored
    // file is never downloaded at all -- no API call, no tokens, no chance of
    // its bytes reaching the bundle.
    if (config.ignoredFileNames.has(child.name.toLowerCase())) {
      skippedFiles.push([...path, child.name].join(" / "));
      continue;
    }

    items.push({
      id: child.id,
      name: child.name,
      mimeType: child.mimeType,
      modifiedTime: child.modifiedTime ?? "",
      webViewLink: child.webViewLink ?? `https://drive.google.com/file/d/${child.id}/view`,
      path,
    });
  }

  return { items, skippedFolders, skippedFiles, visitedFolders };
}
