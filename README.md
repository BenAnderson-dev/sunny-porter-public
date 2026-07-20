# Sunny Porter — SOP Sync

> **Public snapshot.** Sunny Porter is an AI operations assistant I'm building for a
> small short-term-rental business: a WhatsApp answering service that gives the
> cleaning crews and the operations manager conversational access to the company's
> standard operating procedures. This repo is its first shipped component —
> `sop-sync`, which turns a Google Drive SOP tree into an LLM-ready prompt bundle
> plus a documentation-coverage report. Business content and configuration live in
> a private repo; this mirror exists to make the engineering visible.

Pulls the Operations SOP tree out of Google Drive and produces three files:

| File | What it is |
|---|---|
| `out/sops.md` | The **prompt bundle** — every readable SOP, with folder headers, Drive links, and last-updated dates. This is what you'll feed to Claude. |
| `out/manifest.md` | Every photo and video, with a link. Claude can't watch a video, but the operations manager can — so the agent hands over the link. |
| `out/coverage.md` | Which folders have SOPs, which are empty, word counts, and how stale each one is. **Read this one first.** |

It reads Drive. It never writes to Drive.

---

## Part 1 — Google Cloud setup (~10 minutes, one time)

**There is no key file.** Most Google orgs now block downloadable service-account keys
(`iam.disableServiceAccountKeyCreation`), and they're right to — a JSON key is a
long-lived password that ends up in git history and old laptops.

Instead we use **Application Default Credentials (ADC)**. The code asks the
*environment* who it is:

| Where | Identity | How |
|---|---|---|
| Your laptop | You | `gcloud auth application-default login` |
| Cloud Run (later) | The `sunny-porter` service account | Attached at deploy — no key, ever |

Same code both places. Zero secrets on disk.

1. Create the project: <https://console.cloud.google.com/projectcreate> — name `Sunny Porter`, ID `sunny-porter`. Ignore the billing prompt; the Drive API doesn't need it.
2. Enable the Drive API: <https://console.cloud.google.com/apis/library/drive.googleapis.com> → **Enable**. Confirm `Sunny Porter` is the selected project in the top-left picker first.
3. Install the CLI: `winget install Google.CloudSDK` (then reopen your terminal).
4. Log in — **the `--scopes` flag is mandatory**, the default ADC login has no Drive scope and the API will reject it:

   ```powershell
   gcloud auth login
   gcloud config set project sunny-porter
   gcloud auth application-default login --scopes="https://www.googleapis.com/auth/drive.readonly,https://www.googleapis.com/auth/cloud-platform"
   gcloud auth application-default set-quota-project sunny-porter
   ```

   Sign in as the account that can already see the SOP folder. The consent screen
   will loudly warn about Drive access — that's correct, approve it.

5. **No Drive sharing needed yet.** You're running as yourself, and you already have
   access. The share-with-the-service-account step happens at deploy time.

> If you ever see `invalid_scope` or `403 insufficient authentication scopes`, you
> ran step 4 without the `--scopes` flag. Re-run it.

---

## Part 2 — Local setup (~5 minutes)

Install Node 22 LTS if you don't have it. On Windows:

```powershell
winget install OpenJS.NodeJS.LTS
```

Then, in this folder:

```powershell
npm install
copy .env.example .env      # macOS/Linux: cp .env.example .env
```

Open `.env` and set `DRIVE_ROOT_FOLDER_ID` to your own folder's ID (the long string in its Drive share link).

---

## Part 3 — Run it

```powershell
npm run sync
```

You'll get a live log as it walks the tree (`✓` = text extracted, `▸` = media, added to manifest, `✗` = couldn't read), then a coverage table, then a token count and a cost estimate.

Also useful — this is your compiler, and it's the closest thing to `dotnet build`:

```powershell
npm run typecheck
```

---

## What to look at first

**`out/coverage.md`.** Any folder with a ⚠️ has zero readable SOPs, which means the agent will have zero answers for that topic. That list is your writing backlog, and it's worth more to the business right now than the bot is.

Then skim `out/sops.md` and ask yourself the honest question: *if I were the operations manager, could I actually answer my job from this?* Wherever the answer is no, the fix is a Google Doc, not code.

---

## Troubleshooting

**"found 0 files"** — Either you're logged in as an account that can't see the folder, or `DRIVE_ROOT_FOLDER_ID` is wrong. Check with `gcloud auth application-default print-access-token` (should print a token) and confirm the folder ID in `.env` matches the one in your Drive share link.

**`403 insufficient authentication scopes`** — You ran `gcloud auth application-default login` without the `--scopes` flag. Re-run it with the flag from Part 1, step 4.

**`Could not load the default credentials`** — You haven't run `gcloud auth application-default login` yet, or you're in a different terminal than the one where you ran it.

**"Service account key creation is disabled"** — You're following the old instructions. There is no key file. See Part 1.

**`Google Drive API has not been used in project…`** — You skipped Part 1, step 2. Enable it, wait 60 seconds, retry.

**A PDF shows as `▸` instead of `✓`** — It's a scan with no text layer, or `unpdf` didn't install. It falls back to the manifest rather than crashing the run. That's intentional: one bad PDF must never take down the pipeline.

---

## Notes for a C# developer

- **`.js` in imports is not a typo.** You write `./config.ts` on disk but import `./config.js`. It refers to the emitted file. Everyone hates it; do it anyway.
- **`catch (err)` gives you `unknown`, not `Exception`.** You must narrow (`err instanceof Error`) before touching `.message`. Annoying, and correct.
- **Types evaporate at runtime.** `process.env.FOO` is `string | undefined` and TypeScript will not check it for you at 3am. That's why `config.ts` has a `required()` helper — it's not ceremony, it's the whole safety net. When you get to the WhatsApp webhook, this is where you'll add **Zod**.
- **`type` vs `interface`**: roughly `record` vs `interface`. Don't overthink it.
- **The discriminated union in `extract.ts`** (`{ kind: "text" | "manifest" | "skipped" }`) is TypeScript's answer to pattern matching. Switch on `kind` and the compiler narrows the type for you. This is the idiom worth stealing — it's how you'll model every webhook payload and tool result from here on.

---

## Where this goes next

`buildCoverage()` returns plain data and `renderCoverage()` formats it. That split is deliberate: writing the coverage table to a Google Sheet (tier 2) or firing a weekly WhatsApp nudge to the owner (tier 3) means writing a new renderer and changing nothing else.

Next milestone: a scheduled run (Cloud Run Job or a GitHub Action, both free at this volume) that drops `sops.md` into object storage, so the WhatsApp bot always reads a fresh bundle without ever calling Drive at question time.
