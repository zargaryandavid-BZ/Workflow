import "server-only";

import type { SupabaseClient } from "@supabase/supabase-js";
import { ensureGdriveSettings } from "@/lib/gdrive-settings";
import { proofsDriveClient } from "@/lib/gdrive-proofs";
import { parseDriveIdFromUrl } from "@/lib/google-drive";
import { driveFolderUrlFromOrderSpecs } from "@/lib/webhook-line-folder";
import {
  findTrashedDriveFolder,
  type DriveTrashLookupClient,
  type TrashedDriveFolder,
} from "@/lib/drive-trashed-folder";

/** The order's own Drive folder, if it (or a parent) is in the Trash. */
export async function loadOrderTrashedDriveFolder(
  client: SupabaseClient,
  order: { tenant_id: string; specs: unknown }
): Promise<TrashedDriveFolder | null> {
  const url = driveFolderUrlFromOrderSpecs(
    (order.specs ?? null) as Record<string, unknown> | null
  );
  const folderId = url ? parseDriveIdFromUrl(url) : null;
  if (!folderId) return null;
  try {
    const settings = await ensureGdriveSettings(client, order.tenant_id);
    const { drive } = proofsDriveClient(settings);
    return await findTrashedDriveFolder(
      drive as unknown as DriveTrashLookupClient,
      folderId
    );
  } catch {
    return null;
  }
}
