import { test } from "node:test";
import assert from "node:assert/strict";
import {
  findTrashedDriveFolder,
  trashedFolderMessage,
  type DriveTrashLookupClient,
} from "./drive-trashed-folder.ts";

function client(map: Record<string, Record<string, unknown>>): DriveTrashLookupClient {
  return {
    files: {
      get: async ({ fileId }) => {
        const data = map[fileId];
        if (!data) throw new Error("not found");
        return { data: { id: fileId, ...data } };
      },
    },
  };
}

test("live folder → null", async () => {
  const d = client({ item: { name: "item", trashed: false, parents: ["root"] } });
  assert.equal(await findTrashedDriveFolder(d, "item"), null);
});

test("trashed with its parent → names the parent that was trashed (16231)", async () => {
  const d = client({
    item: { name: "26-16231_Za Dept._2_14x16", trashed: true, explicitlyTrashed: false, parents: ["order"] },
    order: {
      name: "26-16231_Za Dept._(2)",
      trashed: true,
      explicitlyTrashed: true,
      parents: ["root"],
      trashingUser: { displayName: "marianna" },
      trashedTime: "2026-12-29T19:23:48.482Z",
    },
    root: { name: "root", trashed: false },
  });
  const t = await findTrashedDriveFolder(d, "item");
  assert.deepEqual(t, {
    id: "order",
    name: "26-16231_Za Dept._(2)",
    trashedBy: "marianna",
    trashedAt: "2026-12-29T19:23:48.482Z",
  });
  assert.match(trashedFolderMessage(t!), /"26-16231_Za Dept\._\(2\)" is in the Trash — moved by marianna/);
});

test("trashed itself", async () => {
  const d = client({ item: { name: "item", trashed: true, explicitlyTrashed: true } });
  assert.equal((await findTrashedDriveFolder(d, "item"))?.id, "item");
});

test("unreadable folder → null; unreadable parent → the folder itself", async () => {
  assert.equal(await findTrashedDriveFolder(client({}), "x"), null);
  const d = client({ item: { name: "item", trashed: true, parents: ["gone"] } });
  assert.equal((await findTrashedDriveFolder(d, "item"))?.name, "item");
});
