# QA Audit Desk v2

This is a new, no-build static app under `v2/`. It runs alongside the existing root app; the root `index.html` and its data keys are not changed by this version. All front-end files are vanilla HTML, CSS, and JavaScript modules.

## Project files

| File | Purpose |
| --- | --- |
| `index.html` | Login, navigation, review panes, dialogs |
| `css/app.css`, `css/responsive.css` | Desktop-first and phone layouts |
| `js/app.js` | Screen rendering, interactions, local/offline workflow |
| `js/api.js` | Apps Script requests and session token handling |
| `js/store.js` | IndexedDB audit cache, local settings, and retry queue |
| `js/audit.js` | Case model, CSV/XLSX/JSON loading, accuracy and agent summaries |
| `js/export.js` | Dependency-free `.xlsx` and JSON download helpers |
| `Code.gs` | Complete Apps Script API |
| `manifest.json`, `sw.js`, `icon-*.png` | Installable PWA and offline app shell |

## 1. Create the Google Sheet backend

1. Create a Google Sheet for the audit data. Open **Extensions → Apps Script** and replace the editor contents with all of `Code.gs` from this folder.
2. In **Project Settings → Script Properties**, add `BOOTSTRAP_KEY` with a long, random one-time value. Keep it private; it is not part of the site source. For a standalone Apps Script project, also add `SPREADSHEET_ID` with the target spreadsheet ID. For a script opened from the spreadsheet, that property is optional.
3. In the Apps Script editor, select and run `setupWorkbook` once. Approve the requested spreadsheet permissions. It creates the `Users`, `Audits`, and `ActivityLog` sheets and their headers.
4. Choose **Deploy → New deployment → Web app**. Set **Execute as** to **Me** and **Who has access** to **Anyone**, then deploy and authorize. Copy the URL ending in `/exec`. Do not use a `/dev` URL for the live site.
5. Open the v2 site, expand **Backend connection**, paste the `/exec` URL, and save it.
6. Select **Set up the first administrator**. Enter the one-time `BOOTSTRAP_KEY`, an admin username, and a password of at least 12 characters. The API permits this only while `Users` is empty, hashes the password, then deletes the bootstrap property. Sign in with the new account.
7. Admins can add QA/Admin users, disable accounts, and reset passwords from **Users**.

To rotate server code later, update the Apps Script project and create a new web app deployment version. The site uses the URL saved in **Backend connection**; no API secret or password is embedded in the front end.

## 2. Publish on GitHub Pages

Enable **Settings → Pages → Deploy from a branch**, select branch `v2-qa-audit-app` and folder `/ (root)`. The existing root app remains at the site root; open the new app at:

`https://<account>.github.io/Audit-Box/v2/`

For a custom domain or a differently named repository, keep the app and service worker together under the same `v2/` directory. Serve over HTTPS; the service worker and install prompt require HTTPS (localhost is also supported for development).

## Roles, sessions, and data ownership

- Passwords are sent only to Apps Script over HTTPS. The backend stores a per-user random salt and SHA-256 password hash; plaintext passwords are not stored in the browser or sheet.
- The browser stores the bearer session token (8-hour expiry) and the non-secret endpoint URL. Audit drafts and an offline retry queue are kept in IndexedDB so work can continue without a network.
- Every protected API action requires a session token. The backend looks up the current user and role for each request. Admins can list all audits and manage users. QA users can list and update only audits owned by their account; the server enforces this on each upsert.
- Writes use `uid` as the audit key. The server serializes upserts with a script lock, retaining the original owner/creation time and updating the editor/timestamp, so retries do not append duplicate audit rows.
- While offline, the app keeps edits queued and shows the pending count. It retries on the browser `online` event and every two minutes. A valid session must have been established once on that browser before it can continue offline.
- The desktop folder backup is optional and available only in supported desktop browsers. After a restart, use **Resume folder access** if the browser asks for permission again. Phones use a downloadable JSON backup instead.

## Data model

| Sheet | Columns | Notes |
| --- | --- | --- |
| `Users` | `username`, `role`, `salt`, `passwordHash`, `disabled`, `createdAt`, `updatedAt`, `resetRequired` | One row per account; roles are `Admin` or `QA`. |
| `Audits` | `uid`, `user`, `createdAt`, `updatedAt`, `lastEditedBy`, `caseId`, `genexId`, `msisdn`, `topic`, `subTopic`, `ce`, `nonCe`, `rtc`, `qaComment`, `evaluationDate`, `accuracyPct`, `status`, `submittedAt`, `chatJson` | One upserted row per case uid. `chatJson` stores the transcript. |
| `ActivityLog` | `timestamp`, `actor`, `role`, `action`, `uid`, `details` | Login, account, and audit save events; QA history is limited to that QA user. |

Accuracy follows the legacy eight-category comment rule: each distinct known category at the beginning of a QA-comment line counts as one demark; the score is `(8 - demarks) / 8 × 100`.

## Backup, restore, and export

- **Backup** downloads JSON containing the signed-in user's audits, comment library, master report, settings, and available history. It never includes passwords or session tokens.
- **Restore** merges cases by uid and accepts both this version's JSON and the old v7 shape: `cases`, `hist`, `master`, `myAgents`, `lib`, and `prefs`.
- **Export Excel** creates an `.xlsx` with an **Audit Report** and **QA Dashboard** worksheet. The dashboard contains simple metrics only; it has no Training Model Cases, Audits/CE Fails Per Agent tables, or instruction notes.
- Master Reports can be loaded as CSV, JSON, or XLSX. Chat imports accept CSV, JSON, XLSX, and plain-text transcripts.

## Test checklist

- [ ] Open `/v2/` over HTTPS; confirm the PWA can be installed and its shell opens offline.
- [ ] Configure the Apps Script `/exec` URL, create the first Admin, then sign in.
- [ ] Add a QA user, sign in as QA, and confirm the QA user cannot list or update another user's audit by changing an API request.
- [ ] Load representative CSV, JSON, XLSX, and text chats; check all case fields and transcript rendering.
- [ ] Mark CE/NonCE/RTC Pass/Fail, add a categorized comment, verify accuracy, submit, edit, and confirm duplicate warnings and activity history.
- [ ] Confirm agent summary, CE-fail count beside Chats, daily target/pace, shift end, auto-next, pinned/recent comments, and quick copy.
- [ ] Disconnect after signing in, edit and submit an audit, confirm the visible queued count, reconnect, and confirm the same uid is updated in Sheets once.
- [ ] Upload a Master Report; export Excel and verify exactly the two named worksheets and the requested dashboard exclusions.
- [ ] Download and restore a current backup and an old v7 backup.
- [ ] On desktop Chrome/Edge, choose a backup folder, restart/reopen, and test permission re-grant. On Android, verify no folder picker appears and JSON download works.
- [ ] Check 1366×768 desktop layout, `Alt+←/→` navigation, `Alt+1`–`Alt+6` result shortcuts, `Alt+Enter` submit, `Alt+C` copy, dark/light themes, focus states, and phone navigation/input sizing.
