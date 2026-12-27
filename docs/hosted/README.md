# Hosted LearnHarness

This is the app behind the [UUAIS Learning System](../../PRODUCT.md). The gateway handles sign-in, unlock, model policy and billing. The app runs lessons, stores encrypted student records and sends inference requests to the gateway.

See [status and verification](STATUS.md) for deployment checks and limitations. Use the [merge checklist](SEAMS.md) when bringing in upstream changes.

## Run

Use Node 24 and one Node process per data volume. From the repository root, install the app and plugin dependencies, build with Webpack and start the [hosted server](../../src/hosted/server.ts) with the runtime settings below.

```sh
npm ci
npm run plugins:setup
npm run build:hosted
UUAIS_HOSTED=1 npm run start:hosted
```

The [hosted image](../../Dockerfile.hosted) includes the server source, runtime dependencies, Next build and course data. Keep student records and production credentials out of the build context. The build needs access to font and course assets.

Use the custom entry point for every hosted request. Running Next directly bypasses the Node guard. Keep the listener private to the gateway, limit outbound requests to approved destinations and disable request header and body logging. The gateway forwards a usable data key.

### Required configuration

| Variable | Value |
| --- | --- |
| `UUAIS_HOSTED` | `1` at runtime. The build script sets it for the build. Leave it unset for desktop. |
| `UUAIS_GATEWAY_HMAC_SECRET` | Gateway signing key, at least 32 random bytes encoded as unpadded base64url. |
| `UUAIS_APP_HMAC_SECRET` | Independent app signing key in the same format. |
| `UUAIS_GATEWAY_INTERNAL_URL` | Private HTTP(S) origin without credentials, path, query or fragment. |
| `UUAIS_DATA_DIR` | Absolute private directory on a case-sensitive filesystem with SQLite locking. |

### Optional configuration

| Variable | Behavior |
| --- | --- |
| `HOST`, `PORT` | Bind address and port. The default listener uses all IPv4 interfaces on port 3000. |
| `UUAIS_ATLAS_DIR` | Absolute path to a read-only course-atlas checkout containing `data/`. Without it, course data is unavailable. |
| `UUAIS_BACKUP_TOKEN` | Separate bearer credential. Omit to disable backup access. |
| `UUAIS_UPLOAD_QUOTA_BYTES` | Positive integer per student. Defaults to 200 MiB. |
| `UUAIS_SHUTDOWN_MS` | Graceful shutdown deadline in milliseconds. Defaults to 25000. |
| `OTEL_EXPORTER_OTLP_ENDPOINT` | OTLP/HTTP JSON base URL for traces and metrics. |
| `UUAIS_ERROR_DSN` | JSON webhook for server and inference transport errors. |

[Monitoring](../../src/hosted/observability.ts) is off by default. The exporter posts to `/v1/traces` and `/v1/metrics` under the OTLP base URL. It reports route groups, timing, status and token counts. Webhook entries contain only route, status and duration. Batches hold up to 512 samples and flush every five seconds and at graceful shutdown. Failed deliveries are dropped.

## Request lifecycle

1. The [Node guard](../../src/hosted/entry.ts) verifies the signed identity and checks the path before Next runs. Invalid identity returns 401. Authenticated static assets work while locked. Student data requires a valid 32-byte key or the app returns 423.
2. The guard removes the key header and scopes work to the student with AsyncLocalStorage. The [Next proxy](../../proxy.ts) checks identity and allowed API routes again. The custom server handles hosted and internal endpoints directly.
3. [Key leases](../../src/hosted/tenant.ts) end on response completion, disconnect or timeout. Notification streams release the key after admission. Detached work holds a separate copy for up to 30 minutes per turn or 10 minutes for background work. Erasure revokes active leases.
4. The app fetches `GET /internal/policy` at startup. When the cached policy is at least a minute old, requests wait for a shared refresh before using it. Background reads trigger a refresh without waiting. A failed refresh leaves the last validated policy in place. Model selection, uploads and expiry require a policy. The kill switch blocks new inference.
5. The [hosted provider](../../src/hosted/provider.ts) sends requests only to the gateway's `/ai/v1/chat/completions`, signing the student ID, chat ID and role. While a lesson has no plan and the tutor can write one, it also signs `step: "plan"`, so the gateway can use its planning model. Keep provider credentials out of the app. Safety classification runs separately via `POST /internal/safety`. Shadow mode produces no student notices.

The app signs policy, safety and event requests with its own key. [Lifecycle events](../../src/hosted/policy.ts) sent to `POST /internal/events` contain a type, student ID, ISO timestamp and optional chat ID. The gateway hashes the identifiers before storage.

## Debug mode

Debug mode records an account's own model calls and lets it inspect, repeat, edit and rewind them at `/debug`. The gateway grants it at sign-in by adding `"debug": true` to the signed identity. Everyone else gets no link or recording, a 403 for the page and a 404 for the API. There is no way to see another account's calls, as they are sealed with that account's data key.

- **Recorded:** the request and reply of every model call, headers, timing, tokens, cost, fallbacks and tool runs. Keys, tokens and cookies are replaced before anything is written. The safety check runs in the gateway, so only its result and duration are kept.
- **Storage:** records use the `debug-*` kinds under one key per session, or key `0` for calls outside a session. Repeated messages are stored once. Recordings expire after 30 days, and the oldest go first above 200 MB. Deleting a session deletes its recordings.
- **Editing:** every change first saves the version before it. Rewinding also restores the lesson plan from the last plan left in the transcript. The knowledge map stays as it is. The gateway takes the session out of the model comparison first, and nothing changes if that fails.
- **System prompt:** a replaced prompt takes the place of the whole prompt in later tutor calls, course text included.

## Storage and retention

Each student has a SQLite database at `users/<uid>.db`. [The store](../../src/hosted/db.ts) uses WAL, foreign keys and secure deletion. It encrypts JSON records with AES-256-GCM. Identifiers, record kinds, timestamps, lengths and pin status remain visible. A [sealed value](../../src/hosted/crypto.ts) contains version byte 1, a 12-byte nonce, ciphertext and a 16-byte tag.

- Content uses authenticated data `uid|records|recordId|content`, where the record ID includes its kind.
- Chats, jobs and uploads share a wrapped session key bound to `uid|dek|session|chatId`. Other key families use `uid|dek|family|0`.
- Deleting a session removes its wrapped key and associated records in one transaction. The knowledge map survives. Older backups can still contain the key, so apply erasure records when restoring a backup.

[Maintenance](../../src/hosted/daily.ts) runs daily at 03:30 Europe/Stockholm. The app records successful completion in `UUAIS_DATA_DIR/maintenance.last` and catches up on startup or after suspension, on the next request or within an hour of resumed uptime. It removes expired unpinned sessions and stale temporary files, and warns when free volume space reaches 20% or less. Transcript updates, side exchanges and successful uploads extend session life. Viewing, renaming and pinning do not reset the activity timestamp. Unpinning an idle session can make it eligible for the next sweep.

The [upload quota](../../src/hosted/quota.ts) counts derived Markdown and stored base64 image data. A snapshot and an inline copy count separately. The first attachment write indexes existing records. Deletion or expiry releases space. A full quota returns HTTP 413 with `error.code` set to `uuais_quota_storage`.

## Student experience

- **Course selector** opens at `/courses` or through `/?setup=course`. The [native integration](../../plugins/course-selector/README.md) shares an in-memory syllabus index. Programmes and course packages are read-only. Choose a track and plan revision to browse a programme by semester, or open a package to see its latest dated list. Where UU supplies only prose, the page shows the original curriculum and its source. Course titles open the selector or, for unresolved entries, UU. Enrolments, outcome progress and session links live in the student's encrypted `courses:0` record. Lessons use the same four `atlas_*` tools and shared instructions before adding student-specific context.
  - Course pages show the catalogue description and the plan in force unless the student already follows a version. The selector includes upcoming plans and same-term amendments. Switching keeps marks on matching outcomes. Existing lessons keep their original plan.
  - English sections are supplemented with labelled Swedish originals. Unsplit outcome text is readable without tracking.
  - Programmes and packages are read-only catalogue pages. Discontinued courses stay searchable and open to existing students. New enrolments are blocked.
- **Tutorial** opens at `/tutorial` or through `/?setup=tutorial`. The [browser transport](../../components/tutorial/transport.ts) simulates lessons, uploads and map changes without calling AI or saving practice work. Feedback still reaches the gateway. Finishing or skipping clears the saved step and offers a lesson for the most recently added course. With no course, `course=choose` leads to Course selector. Otherwise the student returns home.
- **Sidebar** shows expiry warnings and **Keep** beside sessions. The row menu exports Markdown. **AI allowance** reads `GET /gw/api/ai-keys/usage`. **Feedback** sends a message to `POST /gw/api/feedback`. Page and browser context are opt-in. The app replaces chat IDs in the page path and omits the query string.
- **Question types.** The tutor picks a type for each question: multiple choice, free text, in your own words, fill in the blanks, find the mistake, debate or code. Harder questions lean towards writing. All written types are one tool (`explain`, or `recall` before teaching starts) with a [`format`](../../src/core/question-formats.ts), and are saved as written answers. The page marks only the blanks and the chosen line. The tutor judges the rest, and code is read, never run. A debate has at most four rounds and counts as one question. "Ask another way" repeats the question as another type without counting as an answer. Only what the page marks is reported as right or wrong. The blanks build on the [Formats plugin](https://github.com/Jeshroop/learnharness-plugins/tree/main/formats) by Jeshroop (AGPL-3.0-only).
- **Lesson check** asks "How are the last few questions going?" after 5, 10, 20 and 40 answered questions in a session, and each time that number doubles. If a question is open, it waits until the student picks a thumb. The comment is optional, and the last question, answer and tutor reply are sent only if the student ticks the box. [The server](../../src/hosted/feedback.ts) enforces the schedule and sends the rating to `POST /internal/lesson-feedback`. If a rating cannot be saved, the student continues.
- **Settings → Account** links to `/gw/settings` for account and key management and offers a ZIP of the student's data.

## HTTP reference

### Student requests

| Request | Behavior |
| --- | --- |
| `GET /api/chats` | Includes `pinned`, `expiresAt` and `warnAt`. Both timestamps are null while pinned or before a policy is available. |
| `PUT /api/hosted/sessions/:id/pin` | Accepts a JSON boolean field `pinned` and returns updated metadata. |
| `POST /api/hosted/sessions/:id/uploads` | One multipart `file` containing UTF-8 text, Markdown, PDF or a supported image. Policy limits are capped at 25 MiB and 300 PDF pages. Image limits also apply. Returns 201 with an ID, an untrusted flag and derived Markdown or a snapshot ID. |
| `GET /api/hosted/sessions/:id/uploads/:uploadId` | Returns the derived entry for the owning session. |
| `POST /api/chat` | Attach one upload to a text turn with `{"chatId":"…","input":{"type":"text","text":"Explain this","uploadId":"…"}}`. The server resolves it within that chat. |
| `GET /api/hosted/courses/state` | Returns enrolments, marks, language and source information. |
| `POST /api/hosted/courses/:operation` | Up to 4 KiB of JSON for `search`, `course`, `school`, `enrol`, `unenrol`, `mark` or `linkSession`. Legacy `settings` accepts `en` or `sv` but the hosted language stays English. |
| `GET /api/hosted/export` | Streams an unencrypted ZIP with sessions, graph, settings, courses, derived uploads, themes and desktop restore files. |

### Debug mode requests

These answer 404 without [debug mode](#debug-mode). All paths start with `/api/hosted/debug`.

| Request | Behavior |
| --- | --- |
| `GET /calls?chat=:id` | Recorded calls and turns, newest first. Without `chat`, the latest 200 calls across sessions. |
| `GET /calls/:id` | One call with its messages, tools, reply and raw stream. A part that is no longer stored is null. |
| `POST /calls/:id/replay` | Sends the recorded request again with `{"model", "effort", "prompt"?}`. Returns 202 with the new call's ID. Tools don't run and the session doesn't change. |
| `GET /models` | Models the gateway accepts for a repeat. |
| `GET /sessions/:id/export` | Every recorded call and turn of a session as JSON. |
| `GET /sessions/:id/transcript` | Stored messages without picture data, saved versions, the replaced system prompt and a `revision`. |
| `PUT /sessions/:id/transcript` | One change: `{"revision", "messages": [{"id", "message"?}]}` keeps the listed messages in order and removes the rest, `{"revision", "version"}` goes back to a saved version, and `{"revision", "prompt"}` sets the system prompt or clears it with null. Returns 409 during a turn or for an old revision. |

### Internal requests

Use a path-bound signature in `x-uuais-internal` for all routes except backup. The app accepts signatures valid for up to 60 seconds with five seconds of clock tolerance.

| Request | Behavior |
| --- | --- |
| `GET /internal/health` | Returns health and app version. |
| `GET /internal/stats` | Returns database count, total bytes, per-student mean and maximum, volume usage and counts of active, expiring and pinned sessions. Expiring covers the next seven days. |
| `POST /internal/users/:uid/erase` | Deletes the database, sidecars and student temporary files. Repeated requests return 204. Revoke gateway sessions first. |
| `GET /internal/backup` | Requires the backup bearer token. Streams a tar of SQLite snapshots named `users/<uid>.db` without unlocking student records. |

## Restore an export in desktop LearnHarness

1. Download the ZIP while unlocked and extract it somewhere private. Both the ZIP and extracted records are unencrypted.
2. Quit desktop LearnHarness. Back up the entire profile and move any existing `data` folder aside. Merging directories can overwrite sessions or break graph references.
3. Copy the extracted `desktop/data` directory into the desktop profile as `data`. For a source checkout, set `LH_DATA_DIR` to the absolute path of the extracted `desktop/data` directory.
4. Open LearnHarness and check the sessions and knowledge map. Configure a desktop model provider to continue. Hosted credentials, quotas and course enrolments do not transfer. The ZIP keeps separate copies of settings, courses, themes and derived uploads.
