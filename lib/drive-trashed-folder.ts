/**
 * Is an order's Drive folder in the Trash? Drive marks every folder and file
 * under a trashed folder as trashed too, and Workflow ignores trashed items, so
 * the Final PDF "disappears" even though it is still in Drive. 16231 (2026-12-29):
 * the order folder was trashed at 11:23, the proofs were uploaded into it at
 * 12:03, and the approval sat on "waiting for the proof" with no reason given.
 *
 * Read-only: this never restores anything (see drive-restore-from-trash.ts).
 */

export type TrashedDriveFolder = {
  /** The folder someone actually moved to the Trash (may be a parent). */
  id: string;
  name: string;
  trashedBy: string | null;
  trashedAt: string | null;
};

type FolderMeta = {
  id?: string | null;
  name?: string | null;
  trashed?: boolean | null;
  explicitlyTrashed?: boolean | null;
  parents?: (string | null)[] | null;
  trashingUser?: { displayName?: string | null } | null;
  trashedTime?: string | null;
};

export type DriveTrashLookupClient = {
  files: {
    get: (params: {
      fileId: string;
      fields: string;
      supportsAllDrives: boolean;
    }) => Promise<{ data: FolderMeta }>;
  };
};

const FIELDS =
  "id,name,trashed,explicitlyTrashed,parents,trashingUser(displayName),trashedTime";

function toInfo(meta: FolderMeta, fallbackId: string): TrashedDriveFolder {
  return {
    id: meta.id ?? fallbackId,
    name: meta.name?.trim() || "order folder",
    trashedBy: meta.trashingUser?.displayName?.trim() || null,
    trashedAt: meta.trashedTime ?? null,
  };
}

/**
 * Null when the folder is not in the Trash (or cannot be read — never guess).
 * Otherwise the folder that was moved to the Trash: the folder itself, or the
 * parent it was trashed with.
 */
export async function findTrashedDriveFolder(
  drive: DriveTrashLookupClient,
  folderId: string,
  maxDepth = 6
): Promise<TrashedDriveFolder | null> {
  const start = folderId.trim();
  if (!start) return null;
  let first: FolderMeta | null = null;
  let id: string | null = start;
  const seen = new Set<string>();
  for (let depth = 0; id && depth <= maxDepth && !seen.has(id); depth += 1) {
    seen.add(id);
    let meta: FolderMeta;
    try {
      meta = (
        await drive.files.get({ fileId: id, fields: FIELDS, supportsAllDrives: true })
      ).data;
    } catch {
      break;
    }
    if (depth === 0) {
      if (meta.trashed !== true) return null;
      first = meta;
    }
    if (meta.explicitlyTrashed === true) return toInfo(meta, id);
    if (meta.trashed !== true) break;
    id = (meta.parents ?? []).find((p): p is string => Boolean(p)) ?? null;
  }
  return first ? toInfo(first, start) : null;
}

/** One line for staff: what is in the Trash and what to do. */
export function trashedFolderMessage(
  folder: TrashedDriveFolder,
  formatTime: (iso: string) => string = (iso) => iso
): string {
  const who = folder.trashedBy ? ` by ${folder.trashedBy}` : "";
  const when = folder.trashedAt ? ` (${formatTime(folder.trashedAt)})` : "";
  return `Drive folder "${folder.name}" is in the Trash — moved${who}${when}. Workflow can't see the proof PDF inside it. Restore the folder in Google Drive and the approval sends by itself.`;
}
