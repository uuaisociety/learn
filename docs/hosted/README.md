# Hosted LearnHarness

This is the app side of the UUAIS gateway contract v1. The gateway authenticates the student, manages unlock and billing, and supplies model policy. LearnHarness owns the lesson, encrypted student records and inference requests. See [STATUS.md](STATUS.md) for verified behavior, limitations and open integration decisions, and [SEAMS.md](SEAMS.md) for the upstream merge checklist.

## Run

Use Node 24, the installed dependencies including `tsx`, the complete application tree, and one Node process per data volume. Run from the repository root. The image needs the server source, Pi packages, prompt assets, session query worker, image worker, PDF assets, public assets and the hosted Next build. Build with no student records or production secrets in the build context. The upstream Next font loader needs Google Fonts access at build time or an available cache.

```sh
npm run build:hosted
# In the runtime environment, inject the required configuration below.
UUAIS_HOSTED=1 npm run start:hosted
```

The hosted build uses Webpack and a dedicated TypeScript project. The entry point is `src/hosted/server.ts`. Using `next start`, `next dev`, the standalone server or Electron skips the Node request boundary. Keep the listener private to the gateway. Restrict runtime egress to the configured gateway origin, disable HTTP header/body tracing and crash dumps, and disable swap or use encrypted swap. The gateway must strip incoming UUAIS headers, set fresh signed headers, enforce browser origin and CSRF protections, limit requests and keep internal routes private. Treat the app and gateway link as sensitive. The gateway forwards a usable data key.

| Variable | Required value |
| --- | --- |
| `UUAIS_HOSTED` | `1` at runtime. The hosted build script sets this at build time. Leave it unset for normal desktop behavior. |
| `UUAIS_GATEWAY_HMAC_SECRET` | Unpadded base64url for at least 32 random bytes, shared with the gateway for inbound messages. |
| `UUAIS_APP_HMAC_SECRET` | Independent secret of the same format for app signatures. |
| `UUAIS_GATEWAY_INTERNAL_URL` | Private HTTP(S) origin, for example `http://gateway:8787`. No credentials, path, query or fragment. |
| `UUAIS_DATA_DIR` | Absolute private local directory on a case-sensitive filesystem with SQLite locking. Only the app account should be able to modify it. |
| `UUAIS_BACKUP_TOKEN` | Independent random bearer credential for the backup client. Omitting it disables backup access. |
| `UUAIS_UPLOAD_QUOTA_BYTES` | Optional positive integer per student. Defaults to 209715200 bytes (200 MiB). |
| `OTEL_EXPORTER_OTLP_ENDPOINT` | Optional OTLP/HTTP JSON base URL. Omit to disable traces and metrics. |
| `UUAIS_ERROR_DSN` | Optional generic JSON webhook URL. Omit to disable error reporting. |
| `HOST`, `PORT` | Defaults are `0.0.0.0` and `3000`. Use a private network or bind to loopback. |
| `UUAIS_ATLAS_DIR` | Absolute read-only folder containing the course-atlas `data/` tree (`/opt/atlas` in `Dockerfile.hosted`). Without it the Course selector reports that the course data is unavailable. |

Keep provider credentials out of the app environment. The hosted entry ignores desktop credentials.

## Request and inference lifecycle

1. The Node guard validates the canonical path, identity HMAC and signed time window. Missing or invalid identity returns 401. Student data needs a canonical 32-byte key. Missing or incorrect keys return 423. Authenticated static assets work while locked. Unknown app routes are denied. Internal requests have independent authentication.
2. The guard removes the key header before Next and runs the handler inside an AsyncLocalStorage scope shared across Next bundles. The Next proxy verifies the identity and API allowlist again. All content access resolves the current uid at call time. Live registries, event delivery, session queries, extraction and worker admission use the same owner.
3. Request buffers are wiped on response finish, disconnect or timeout. Notification streams release the key after admission. Detached work owns a copy through settlement with a 30-minute ceiling for a turn and 10 minutes for background work. Restartable extraction parks on a gateway 423 and re-reads uncovered messages after a keyed request. Wake retries are process-local. Erasure revokes outstanding leases.
4. The app polls signed `GET /internal/policy` at startup and every 60 seconds. A bad response leaves the last validated policy in place. Before the first valid policy there is no model selection, upload admission or expiry sweep. A kill switch prevents new inference.
5. The only provider is `uuais`. Requests go to `/ai/v1/chat/completions` with a signed role, uid and chat ID. Pi supplies session affinity and a dummy bearer value. The gateway owns provider credentials, stable pseudonymous cache keys, model routing and quotas. Role choices, prompts and the positive tool list are server controlled. Desktop installs, local file access, code execution, dictation, subscriptions and external research routes are unavailable.

## Storage and retention

Each `users/<uid>.db` uses synchronous SQLite with WAL, foreign keys and secure deletion. A wrapped account key for the misc family authenticates the unlock before a new record family is created. Content is UTF-8 JSON using upstream record shapes. AES-256-GCM blobs use a version byte of 1, a 12-byte nonce, the ciphertext and a 16-byte tag.

The record ID includes the kind, for example `chat:chat_...`. Content AAD is `uid|records|recordId|content`. Wrapped DEK AAD is `uid|dek|session|chatId` for chats, jobs and uploads, or `uid|dek|family|0` for graph, settings, courses and misc. Only identifiers, kinds, timestamps, lengths and pin status are exposed in SQLite. Titles, snapshots, side chats and usage stay inside the sealed record. A graph merge and its coverage checkpoint commit in one transaction. Saved-session SQL runs in a disposable process on the calling student's decrypted evidence.

Every five minutes and at startup, maintenance removes expired unpinned sessions and stale temporary files. Removing a wrapped session DEK cascades to its records in one transaction. Graph information is retained. The app cannot revoke older backups that contain a wrapped DEK. Limit snapshot retention and enforce erasure rules on restore.

The upload quota counts UTF-8 bytes of derived Markdown and stored base64 image data in snapshots and inline submissions. The same image stored both as a snapshot and in a message uses space in both records. Raw bytes, ordinary chat text and SQLite overhead do not count against this limit. The first attachment write indexes existing encrypted records under the student's key. Admission and storage share a transaction. Deleting or expiring a session releases its quota. A refused write returns HTTP 413 with `error.code` set to `uuais_quota_storage`.

The app checks the data volume at startup and every five minutes. It warns when at most 20% is available. The signed stats response includes total database and sidecar bytes, the mean and maximum per student, and volume capacity and available bytes. There are no student identifiers or individual rows.

## Optional monitoring

Both destinations are off by default. Use private HTTP(S) endpoints without URL credentials, query strings or fragments. Under the gateway-only egress policy, arrange a private relay on the gateway before enabling either destination. The app does not follow redirects or forward request headers. Keep retention to 30 days.

- `OTEL_EXPORTER_OTLP_ENDPOINT` receives [OTLP/HTTP JSON](https://opentelemetry.io/docs/specs/otlp/) on `/v1/traces` and `/v1/metrics`. Independent spans use random trace and span IDs. Attributes contain only allowlisted route groups, status codes and token counts. Delta metrics report request counts and elapsed time, plus model input (including cached tokens) and output counts.
- `UUAIS_ERROR_DSN` receives a JSON POST such as `{"errors":[{"route":"/api/chats","status":500,"durationMs":42}]}` for 5xx responses and inference transport failures (status 0). This is a generic webhook. No exception strings, stacks, headers, student IDs, model names or content are collected.
- The lazy exporter uses Node built-ins and adds no dependencies (about 6 KiB of TypeScript source). Delivery is best effort. Batches hold up to 512 samples, flush every five seconds and at graceful shutdown, and time out after two seconds. Excess samples and failed deliveries are dropped.

## Course selector

The desktop Course selector plugin cannot run in hosted mode, so hosted builds have a native port of it (`src/hosted/{atlas,courses}.ts`, `components/course-selector.tsx`, the `/courses` page and a sidebar entry). It imports the plugin's pure `atlas.ts` and `instructions.ts`, so syllabus handling and tutor wording stay the plugin's.

- **Shared data.** At startup the app indexes `UUAIS_ATLAS_DIR` once per process, in memory. Nothing derived from it is written to disk or to a student's database.
- **Per-student data.** Chosen courses, outcome progress, session-to-syllabus links and the syllabus language live in one sealed record, `courses:0`, under `DEK_courses`. It is exported as `courses.json` and erased with the account.
- **Tutor.** Main session turns get the plugin's prober, teacher and practice instructions and its four `atlas_*` tools. The instruction text and the tool schemas are the same for every student. After the byte-identical shared prefix come the student's courses, standing wellbeing and hosted file-access guidance, then any one-turn safety instruction (plan §4.6). Side answers also receive the standing guidance.
- **Setup.** `/?setup=course` redirects to `/courses`; `/?setup=tutorial` and `/?setup=tutorial&course=choose` redirect to the tutorial (below).
- **Privacy.** The page keeps the current course and search text in memory, not in the URL or browser storage. Starting a lesson uses the app's ordinary opening-message hand-over, which briefly stores the opening message in `sessionStorage` like any other new session.

## Session controls and uploads

Each session row in the sidebar has **Keep** (the pin route) at its right edge; from `warnAt` on, the row turns orange and says "Deletes in N days". The row's context menu has Keep and the per-session Markdown export; **Settings → Account** downloads everything (`GET /api/hosted/export`). The session composer's paperclip uploads one file to the uploads route; the readable form waits above the composer, and the next ordinary message carries its `uploadId`. Both are hosted only (`components/hosted-session-controls.tsx`, `components/hosted-upload.tsx`).

## Sidebar tools

At the foot of the sidebar, **Feedback** opens a short form that posts `{ message, page?, includeContext? }` to the gateway's `POST /gw/api/feedback` (the page, with any chat id replaced by `:id`, only when the student ticks "Include page and browser info"; never session content). The **AI allowance** meter, right of Settings, reads `GET /gw/api/ai-keys/usage` on load, when opened and when the tab returns after two minutes: a small ring with the percentage used this period, and a popover with used, left and the next reset (OpenRouter resets at midnight UTC; weeks start on Monday). It shows the student's own key the same way, and plain states when locked, without a key or when OpenRouter is unreachable (`components/hosted/sidebar-tools.tsx`).

## Tutorial

`/tutorial` (plan §8.1 item 5) is a three-minute guided lesson, "Why is the sky blue?", on the real components: the session with its question dock, plan, side questions, session controls and upload, the knowledge map, and a practice session. A small coach card walks through ten steps (Back, Next, Skip tour); Next does a step's task when the student hasn't. A spotlight (a Society Red ring, the rest of the page dimmed) glides to each step's target, and the progress segments fill as steps arrive; under reduced motion or after slow frames both only fade. Only the step number is kept, in `localStorage`, so a reload resumes the tour.

- **Scripted, local.** `src/hosted/tutorial-script.ts` builds the lesson on the server with the real core helpers. While the tour is open, `components/tutorial/transport.ts` wraps `fetch`: requests about the tour's own sessions and the map are answered in the browser; every other request except GET and HEAD is refused in the browser, except Feedback to the gateway. The sidebar's session list shows the scripted lesson on top, five days from deletion, so the Keep step points at a real row. So the tour calls no AI and writes nothing of the student's. Uploads are read locally and never sent. The tour's components get their own notification channel.
- **Hand-over.** The last step (or Skip tour) starts the student's first real lesson on the course they added most recently, through the Course selector's own start dialog. With no course added, it opens `/courses` when Setup said `course=choose`, else the home page.

## HTTP surfaces

| Request | Behavior |
| --- | --- |
| `GET /api/chats` | Adds `pinned`, ISO `expiresAt` and ISO `warnAt` (when the countdown starts: the policy's `warnFromDay`) to each summary. Both are null while pinned or before a policy is available. |
| `PUT /api/hosted/sessions/:id/pin` | JSON `{"pinned":true}` or `{"pinned":false}`. Returns the updated metadata. Unpinning an already idle chat can make it eligible at the next sweep. |
| `POST /api/hosted/sessions/:id/uploads` | One multipart field named `file`. Accepts UTF-8 text or Markdown, PDF and supported images. Policy limits are capped at 25 MiB and 300 PDF pages. Returns 201 with an ID, untrusted flag and derived Markdown or a session snapshot ID. Raw files stay in memory. |
| `GET /api/hosted/sessions/:id/uploads/:uploadId` | Returns the derived entry for its owning chat. |
| `POST /api/chat` | For a hosted attachment, send `{"chatId":"…","input":{"type":"text","text":"Explain this","uploadId":"…"}}`. Supply one upload per turn. The server resolves it in the current chat, labels untrusted text and uses processed image bytes. |
| `GET /api/hosted/courses/state` | The Course selector state: language, enrolments, outcome marks, data counts and institutions. |
| `POST /api/hosted/courses/:operation` | JSON body of at most 4 KiB. Operations: `search`, `course`, `school`, `enrol`, `unenrol`, `mark`, `linkSession` (own sessions only) and `settings` (`{"lang":"sv"|"en"}`). Changes return the new state and notify the student's open pages. Invalid input returns 400 with a message. |
| `GET /api/hosted/export` | Streams a plaintext ZIP with session JSON and Markdown, graph, settings, courses, derived uploads, themes, a README and a desktop restore folder. Protect the downloaded archive. |
| `GET /internal/health` | Signed health response with app version. |
| `GET /internal/stats` | Signed aggregate `dbCount`, `totalBytes`, `perStudent.{meanBytes,maxBytes}`, `volume.{totalBytes,availableBytes}` and `sessions` counts for `active`, `expiring` within seven days and `pinned`. |
| `POST /internal/users/:uid/erase` | Signed idempotent delete of the database, sidecars and tenant temporary files. Returns 204. Revoke the gateway session first. |
| `GET /internal/backup` | Separate bearer token. Streams a tar of SQLite online snapshots named `users/<uid>.db`. No student keys are required. |

The app expects `x-uuais-internal` signed over the exact path on internal routes other than backup. Requests to gateway policy, safety and event endpoints use the app secret. The hosted ZIP, pin and upload routes are served by the custom Node entry before the Next proxy.

## Restore an export in desktop LearnHarness

The original ZIP entries are for reading and archiving. Desktop reads session JSON under `chats/` and uses JSONL graph ledgers, a source map and wrapped positions. The ZIP now also includes that layout under `desktop/data/`. It duplicates the session and graph content, so allow space for both copies.

1. Download your own export while unlocked. Keep the ZIP and extracted files private. They are unencrypted.
2. Quit desktop LearnHarness. Back up the entire existing profile and move any existing `data` folder aside. This is a fresh restore. Merging folders could overwrite sessions or break graph references.
3. Copy the extracted `desktop/data` folder to the LearnHarness profile as `data`. The usual parent directory is `~/Library/Application Support/LearnHarness` on macOS, `%APPDATA%\\LearnHarness` on Windows or `~/.config/LearnHarness` on Linux. For a source checkout, set `LH_DATA_DIR` to the absolute path of the extracted `desktop/data` folder.
4. Open LearnHarness and check the sessions and knowledge map. Set up your own desktop model provider to continue lessons. Hosted account credentials, quotas and course enrolments do not transfer. The archive keeps separate copies of settings, courses, themes and derived uploads. Session transcripts and their snapshots travel with the chats.
