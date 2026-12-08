const test = require("node:test");
const assert = require("node:assert");
const { backupFolder, exportFirestore } = require("../lib/backup");

test("backupFolder uses ET date and time", () => {
  assert.strictEqual(backupFolder(new Date("2026-12-08T08:00:00Z")), "2026-12-08_0300"); // EST
  assert.strictEqual(backupFolder(new Date("2026-07-04T07:00:00Z")), "2026-07-04_0300"); // EDT
  assert.strictEqual(backupFolder(new Date("2026-12-09T03:30:00Z")), "2026-12-08_2230");
});

test("exportFirestore exports all collections to a dated folder", async () => {
  let req;
  const client = {
    databasePath: (p, d) => `projects/${p}/databases/${d}`,
    exportDocuments: async (r) => { req = r; return [{ name: "op/123" }]; },
  };
  const out = await exportFirestore(client, "mt-rsvp-a5e2b", "gs://b", new Date("2026-12-08T08:00:00Z"));
  assert.deepStrictEqual(req, { name: "projects/mt-rsvp-a5e2b/databases/(default)", outputUriPrefix: "gs://b/2026-12-08_0300", collectionIds: [] });
  assert.deepStrictEqual(out, { operation: "op/123", outputUriPrefix: "gs://b/2026-12-08_0300" });
});
