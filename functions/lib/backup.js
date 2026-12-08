// Nightly Firestore backup: exports every collection to a Cloud Storage bucket.
// The bucket deletes exports older than 30 days (backup/lifecycle.json).
// Setup and restore steps: README.md → "Nightly backup".

const BACKUP_BUCKET = "gs://mt-rsvp-a5e2b-backups";

// Folder name for one export, in ET, e.g. "2026-12-08_0300".
function backupFolder(date = new Date()) {
  const p = Object.fromEntries(
    new Intl.DateTimeFormat("en-CA", {
      timeZone: "America/New_York", year: "numeric", month: "2-digit", day: "2-digit",
      hour: "2-digit", minute: "2-digit", hourCycle: "h23",
    }).formatToParts(date).map((x) => [x.type, x.value]),
  );
  return `${p.year}-${p.month}-${p.day}_${p.hour}${p.minute}`;
}

// Starts the export. collectionIds: [] means all collections.
async function exportFirestore(adminClient, projectId, bucket = BACKUP_BUCKET, date = new Date()) {
  const outputUriPrefix = `${bucket}/${backupFolder(date)}`;
  const [operation] = await adminClient.exportDocuments({
    name: adminClient.databasePath(projectId, "(default)"),
    outputUriPrefix,
    collectionIds: [],
  });
  return { operation: operation.name, outputUriPrefix };
}

module.exports = { BACKUP_BUCKET, backupFolder, exportFirestore };
