# Philip Lee's Music Program — RSVP site

- **Public page:** https://philipblee.github.io/mt_rsvp/
- **Admin:** https://philipblee.github.io/mt_rsvp/admin/

The front end in `docs/` is plain HTML/CSS/JS served by GitHub Pages. Firebase (project `mt-rsvp-a5e2b`) stores events and RSVPs and runs the Cloud Functions in `functions/`, which handle the Zoom link, emails, reminders, unsubscribe, Meetup import and the nightly backup.

```
docs/                 GitHub Pages site
  index.html          public page (upcoming on top, past below)
  admin/index.html    admin (Google sign-in, admins only)
  js/config.js        Firebase web config + defaults (public, safe to commit)
functions/            Cloud Functions (Node 22)
firestore.rules       who can read/write what
storage.rules         photo uploads (admins only)
```

## One-time deploy (Windows, from PyCharm's terminal)

Run these from `C:\mt_rsvp`.

1. **Install function dependencies**
   ```
   cd functions
   npm install
   npm test
   cd ..
   ```
2. **Store the email secrets in Firebase.** Each command prompts for the value, so nothing goes in the code.
   ```
   firebase functions:secrets:set GMAIL_USER          (the sending Gmail address)
   firebase functions:secrets:set GMAIL_APP_PASSWORD  (the 16-character app password, no spaces)
   firebase functions:secrets:set UNSUB_SECRET        (type any long random text, e.g. mash the keyboard for 40 characters)
   ```
3. **Deploy rules and functions**
   ```
   firebase deploy --only firestore:rules,storage,functions
   ```
   The first deploy turns on a few Google Cloud APIs and can take 5 to 10 minutes. If it asks about an artifact cleanup policy, answer **Y**. If it fails with an Eventarc or permissions error on the first try, wait 2 minutes and run it again. That's normal for a brand-new project.
4. **Push to GitHub**
   ```
   git init
   git add .
   git commit -m "RSVP site v1"
   git branch -M main
   git remote add origin https://github.com/philipblee/mt_rsvp.git
   git push -u origin main
   ```
5. **Turn on GitHub Pages:** repo → Settings → Pages → Source **Deploy from a branch** → Branch **main**, folder **/docs** → Save. The site appears at the URL above in a minute or two.
6. **Make yourself an admin:** open the admin page, sign in with Google. It says "Not authorized" and shows your UID. In the Firebase console → Firestore → **Start collection** `admins` → Document ID = that UID → add a field `name` (string) = `Philip` → Save. Reload the admin page. Repeat for your wife after she signs in once.
7. **Settings tab:** set the Reply-To email (where guest replies go).

## Each month

1. Admin → **+ New event** → paste the Meetup link → **Import** (or type it in).
2. Fix the location, trim Meetup-only text, paste the Zoom link, tick **Published** and **RSVPs open** → **Create event**.
3. RSVP to your own event with your email to check the confirmation email.
4. Share https://philipblee.github.io/mt_rsvp/ (never the Zoom link).
5. On the night, open the event in admin on your phone. Add building RSVPs and walk-ins and tap **Came?**. Afterward, open **Edit event details**, enter the final attendance and an optional recap, and tick **This already happened**.

## Nightly backup

The `backupFirestore` function runs every day at 3:00 AM ET and exports **all** Firestore collections to `gs://mt-rsvp-a5e2b-backups/<date>_<time>` (for example `2026-12-08_0300`). The bucket deletes exports older than 30 days (`backup/lifecycle.json`). Code: `functions/lib/backup.js`.

**One-time setup** (needs the Google Cloud CLI: `winget install Google.CloudSDK`, then `gcloud auth login`):
```
cd C:\mt_rsvp
gcloud config set project mt-rsvp-a5e2b
$num = gcloud projects describe mt-rsvp-a5e2b --format="value(projectNumber)"
$loc = gcloud firestore databases describe --database="(default)" --format="value(locationId)"
$bloc = @{ nam5 = "us"; eur3 = "eu" }[$loc]; if (-not $bloc) { $bloc = $loc }
gcloud storage buckets create gs://mt-rsvp-a5e2b-backups --location=$bloc --uniform-bucket-level-access
gcloud storage buckets update gs://mt-rsvp-a5e2b-backups --lifecycle-file=backup/lifecycle.json
gcloud projects add-iam-policy-binding mt-rsvp-a5e2b --member="serviceAccount:$num-compute@developer.gserviceaccount.com" --role="roles/datastore.importExportAdmin" --condition=None
gcloud storage buckets add-iam-policy-binding gs://mt-rsvp-a5e2b-backups --member="serviceAccount:service-$num@gcp-sa-firestore.iam.gserviceaccount.com" --role="roles/storage.admin"
firebase deploy --only functions:backupFirestore
```

**Run a backup now and check it:**
```
gcloud scheduler jobs run firebase-schedule-backupFirestore-us-central1 --location us-central1
gcloud firestore operations list
gcloud storage ls gs://mt-rsvp-a5e2b-backups/
```

**Restore** (pick a folder from `gcloud storage ls` above):
```
gcloud firestore import gs://mt-rsvp-a5e2b-backups/2026-12-08_0300/
```
Import writes every document in the backup back into Firestore. Documents with the same ID are overwritten with the backup version, documents deleted since the backup come back, and documents created since the backup are left alone. It takes a minute or two; `gcloud firestore operations list` shows progress.

**Keep a copy on your PC:** `gcloud storage cp -r gs://mt-rsvp-a5e2b-backups/2026-12-08_0300 C:\mt_rsvp_backups\`

## Testing locally (no real data touched)

Needs Java installed for the emulators.
```
firebase emulators:start --project demo-mt-rsvp
```
In a second terminal:
```
cd docs
python -m http.server 8000
```
Open http://localhost:8000/?emulator=1 and http://localhost:8000/admin/?emulator=1. Emulator data lives only in memory. The Emulator UI at http://127.0.0.1:4000 lets you add events and an `admins` document by hand. Emails won't send locally unless you copy `functions/.secret.local.example` to `functions/.secret.local` and fill in the real Gmail values.

## How it works

- **The Zoom link** is stored only in `eventSecrets/{eventId}`, which only admins can read. After a Zoom RSVP, the page calls the `getZoomLink` function, which checks that RSVP and returns the link (within 15 minutes of submitting). The confirmation email also contains it.
- **Emails** are sent through Gmail from the `sendRsvpAcknowledgement` function (on each web RSVP) and `sendEventReminders` (every 15 minutes, about 24 hours and 3 hours before each guest's start time). Times are shown in ET, plus the guest's own time zone when it's different.
- **Unsubscribe** links stop reminders and remove the address from the mailing list export. A new RSVP with "Keep me posted" ticked re-subscribes them.
- **People** (admin tab) has one record per email, filled in automatically from RSVPs (name, phone, programs RSVP'd and attended). You can also add potential attendees by hand. "Copy emails" gives the OK-to-email list for a Gmail Bcc, and the list downloads as CSV.
- **Merge duplicates** (v1.25): People → **Possible duplicates** lists records that look like the same person (same last name and same first name or nickname, or same phone). **Merge** on a row, pick the other record, and a side-by-side view lets you choose which name, phone and OK-to-email to keep. Attendance, RSVPs, plus-ones, texted/invited history and notes are combined; the record with the email is kept, RSVPs are re-pointed, and both personal links keep working (`oldTokens`).
- **Returning guests**: after one RSVP, the form remembers their name, email and phone on that device only and folds those fields away ("Edit details" / "Not you?").
- **Personal invite links**: People → **Copy link** gives a link (`?g=…`) to text or email one person. It fills in their details on any device. The token is random and only admins can see it.
- **Text invites**: People → **Text** (shown when there's a phone number) opens Messages with an invite to the next program and their personal link. People can be added with just a phone; when they RSVP from their link, the email they enter is merged into the same record.
- **Quick add** (on each event): Meetup, Building, Personal and Walk-in RSVPs with name, party size, in person/Zoom, and optional email/phone/note. The **headcount** table shows totals by source and in person vs. Zoom.
- **View-only access** (Settings): the concierge signs in at /admin/, sends you the code shown, you paste it in Settings → View-only access. They see only the live headcount and names for upcoming programs.
- **Invite emails**: on an event, **Invite people** emails everyone on People who is OK to email and hasn't RSVP'd or been invited yet. Each email has personal "RSVP in person" / "RSVP on Zoom" buttons that open the form already filled in, so the guest just taps Send RSVP. Use **Send a test to me** first.
- **Change or cancel**: every confirmation and reminder has a "Change or cancel RSVP" button (a signed link, no login). Guests can switch in person/Zoom, change party size, or cancel until the program starts. A change sends an updated confirmation; a cancel deletes the RSVP.
- Gmail allows about 500 emails a day, which is plenty for ~20 RSVPs × 3 emails.
