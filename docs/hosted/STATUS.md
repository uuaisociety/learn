# Hosted implementation status

Tested on 2026-12-21 with Node 24.13.0, Next 16.4.6 and the supplied dependency symlink, based on `uuais-main` at `3633dd47`. This is a server implementation for integration testing. It still needs gateway integration, deployment checks and independent security review before a student pilot.

## Implemented and exercised

- Signed ingress before Next, path-bound internal authentication, independent backup bearer, key validation, 401/423 responses, route allowlist and per-request ALS. An authenticated student cannot reattach to someone else's chat or abort their turn.
- Per-student synchronous SQLite, WAL, wrapped AES-GCM keys, encrypted upstream records, transactional graph merges, isolated evidence queries, event delivery, worker admission and detached work. Job records are supported. Built-in desktop job execution is disabled.
- Gateway-only Pi provider, model and effort selection by role, policy polling, last-good cache, kill switch, fixed tools and prompts, session affinity, and non-blocking safety calls for main text messages. No local provider setup or plugin install surfaces.
- Account erasure, aggregate stats, health, streaming SQLite backup and student ZIP export. Crypto-shredding removes the session key and associated records while retaining the graph. Session listing, pinning and derived attachments are available over HTTP.
- The production smoke starts the actual compiled Next app and a local mock gateway. It exercises authenticated SSR, assets, model/settings/graph APIs, blocked routes, concurrent student lists, cross-account refusal, streaming and reattachment, a second tutor turn with an upload, another student's live SSE feed and ZIP export.
- A separate local restore check generated four encrypted SQLite backups with uid lengths 1, 91, 92 and 128, extracted the resulting archive with GNU tar, ran SQLite `PRAGMA integrity_check` on each restored database and decrypted each original record under its own key. All four passed. The archive contained neither the fixture plaintext nor the raw key bytes.

- Session expiry on sidebar rows (orange from the warning day, Keep beside each row, Export in the row menu and everything from Settings → Account) and uploads in the session composer, against the existing pin, uploads and Markdown routes. The interactive tutorial at `/tutorial` and its Setup hand-over (see [README.md](README.md#tutorial)).
- Course selector (native, hosted only): shared in-memory course-atlas index from `UUAIS_ATLAS_DIR`, sealed per-student courses and outcome progress, the plugin's tutor instructions and `atlas_*` tools, export and erasure, the `/courses` page, a sidebar entry and the Setup hand-over. On the full course-atlas data (3,099 entries, 23,341 records), the hosted js-yaml reader returns the same index and records as the plugin's reader. The desktop plugin is unchanged.

### Hosted student cleanup (2026-12-21)

- Settings opens on Appearance and links to account and key management at `/gw/settings`. Students can change reading, theme, graph rendering and keyboard preferences. Provider setup, subscription connections, plugin management, dictation and policy-controlled settings stay out of student navigation and shortcuts.
- The composer keeps session uploads and omits desktop file paths, dictation and model controls. The map no longer offers file extraction. Course selector copy and opening messages are English. Original syllabus data remains available when a translation is missing.
- On phones the sidebar starts closed and closes on navigation. Session titles truncate beside the controls. The sidebar links to **Take the tour**. Finishing or skipping clears the two scripted session layouts and the saved step.
- Hosted icon requests use the UUAIS mark. Authenticated Next build assets, including bundled fonts, inherit Next's immutable one-year policy. Pages and student data retain `no-store`.

## Remaining work and release risks

- The app supports one `input.uploadId` per text turn. A large document is sent as derived text and can exceed the model context budget. Settings → Account downloads the ZIP.
- The Course selector has no in-lesson "Course syllabus" button, no "Teach from syllabi" switch (its instructions and tools are always on, so every student's prefix is the same) and no data-source settings (the data is baked in). The student's courses end the system prompt; if a provider's chat template places tool schemas after the system text, those schemas are not cached across students.
- The hosted plugin allowlist is empty. The encrypted JSON data/state hook and agent/task ports are available to host code. The upstream plugin host hands arbitrary backend code a filesystem directory, so it remains disabled. No hosted plugin lifecycle or install flow is enabled.
- Safety requests run in parallel with teaching. Mode `on` can display support, terms or rate notices and add guidance to the next tutor turn. Shadow mode stays silent. The gateway enforces throttling and supplies quota errors without a reset date, so the app says “next week”. Pending guidance and notices are process-local. Check the real gateway and browser before changing policy.
- Queues, admission, live subscriptions, policy and key leases belong to one process. Do not start overlapping app replicas on the same volume. Graph ledgers are encrypted arrays, and listing sessions decrypts full chat records. Large histories, denials of service, parsing concurrency, busy-database behavior, synchronous maintenance latency and memory use need load testing.
- Restartable extraction parks on a gateway 423 or an expired lease. Wake work can park on a missing local key. These retries are in-memory and rely on subsequent keyed requests. Restart recovery for all pending work, cancellation of every in-flight operation on erase or timeout, and immediate resumption of interrupted compaction are incomplete. Normal compaction eligibility is rechecked on later turns. Erasure revokes current leases. The gateway must invalidate active browser sessions and prevent stale requests from recreating an account.
- Request and work key buffers are wiped on release. JavaScript strings, copies owned by the HTTP runtime, OS memory and system crash artifacts cannot be reliably zeroed by the application. Restrict runtime logs and the app network. Older backups can contain a deleted session's wrapped key. Enforce retention and check erasure records on restore.
- There has been no live gateway, external provider, browser UI, real-user, large-load or independent security test. Existing Next warnings concern dynamic desktop subscription imports and the plugin host's createRequire call. The hosted route and plugin gates exclude those capabilities.

## Integration decisions to confirm

- Are both services decoding their unpadded base64url HMAC secrets to bytes and issuing path-bound internal tokens with at most 60 seconds of lifetime and 5 seconds of clock tolerance?
- Which metrics secret, encoding and timestamp format does the gateway expect for app events? The current client uses HMAC-SHA256 with the app secret, a `metrics|` domain prefix, base64url output and ISO timestamps. Chat hashes include the uid. Metrics are best effort.
- Should the policy include per-model context, modality, pricing and output limits? The current catalog assumes text and image input, a 200,000-token context, 8,192 output tokens and zero local prices. The gateway owns actual usage accounting.
- Confirm the new pin and attachment request shapes, the stats field names, frontend behavior for blocked features, and whether a policy allowing larger uploads should change the local hard ceilings. The current defaults and HTTP examples are in [README.md](README.md).
- Should expiry use additional kinds of activity? Main transcript updates, side-thread writes and successful uploads extend the deadline. Renaming, viewing, pinning and background usage writes do not. Expired graph provenance is retained and labelled.

## Reproduce the checks

Use a fresh scratch directory under the checkout. The commands below assume Bash and Node 24.13.0 on PATH. The workspace used a symlink to the supplied app dependencies. No packages were added or installed. Do not point these commands at a real profile.

```bash
mkdir -p tmp
export TMPDIR="$PWD/tmp" NODE_ENV=test
export LH_DATA_DIR="$PWD/tmp/data" LH_AUTH_FILE="$PWD/tmp/auth.json"
unset UUAIS_HOSTED
npx tsx --test tests/{chat-store-events,desktop-api,events,graph,jobs,plugin-document-proxy,render-settings,session-query-store,settings-store,worker-request-admission}.test.ts
npx tsx --test tests/hosted.test.ts
npx tsx --test tests/hosted-courses.test.ts tests/course-selector-ui.test.tsx
(cd plugins/course-selector && npm test)
LH_DATA_DIR="$PWD/tmp/post/data" LH_AUTH_FILE="$PWD/tmp/post/auth.json" npx tsx --test --test-concurrency=2 tests/{chat-store-events,desktop-api,events,graph,jobs,plugin-document-proxy,render-settings,session-query-store,settings-store,worker-request-admission,extraction,extraction-triggers-and-routes,side-chat,side-chat-delivery,turn-liveness,hosted}.test.ts
LH_DATA_DIR="$PWD/tmp/post2/data" LH_AUTH_FILE="$PWD/tmp/post2/auth.json" npx tsx --test --test-concurrency=2 tests/{hosted,side-chat,dismissal-park,plugin-task-records,plugin-submission-projection-images,learner-image-snapshots,plugin-document-browser-access}.test.ts tests/plugin-worker-activity.test.tsx
npx tsc --noEmit -p tsconfig.hosted.json
npx tsc --noEmit
git diff --name-only -z uuais-main..HEAD -- '*.ts' '*.tsx' '*.mjs' | xargs -0 npx eslint
npx eslint --no-ignore scripts/smoke-hosted.mjs
git diff --name-only -z uuais-main..HEAD -- '*.ts' '*.tsx' '*.mjs' | xargs -0 npx eslint --no-ignore
NODE_ENV=production NEXT_TELEMETRY_DISABLED=1 UUAIS_DATA_DIR="$PWD/tmp/build" npm run build:hosted
node scripts/smoke-hosted.mjs
LH_DATA_DIR="$PWD/tmp/full-final/data" LH_AUTH_FILE="$PWD/tmp/full-final/auth.json" npm test
```

| Check | Result |
| --- | --- |
| Hosted student cleanup (2026-12-21) | 190 tests passed in 15 focused files. ESLint passed on changed code. Hosted and root TypeScript passed with the app and individual plugin dependencies linked from the main checkout. The compiled cache assertion, production build and phone browser check remain for the build machine. |
| Before implementation, 10 focused desktop suites | 173 passed |
| Hosted tests on the final implementation | 10 passed, including AEAD corruption and wrong-key rejection, key lifetime, parked work, tenant separation, rollback, two-turn prefix equality, expiry, uploads, backup and erasure |
| Expanded storage, extraction, turns and isolation run | 348 passed at that stage |
| Additional attachment, side-chat and plugin regression run | 88 passed at that stage |
| Hosted TypeScript, production build and compiled server smoke | Passed |
| ESLint for changed code | Passed with no warnings or errors using --no-ignore for all changed source and test files. The project ignores scripts by default. |
| Root TypeScript (initial run without plugin dependencies) | Failed with 274 diagnostics confined to five plugin packages. Their independent dependencies, including learnharness-plugin-api, CodeMirror and html-to-image, are absent. No app or test diagnostics. |
| Full suite | Final run had 6,943 tests with 6,934 passes, 5 failures and 4 skips. All 10 hosted tests passed. |
| Course selector (2026-12-21, branch `native-course-selector`) | Hosted 10, hosted Course selector 5 and its page 2 tests passed; the plugin's 19 tests passed with its source unchanged. Hosted TypeScript, ESLint on changed files, the production build and the extended smoke (page, Setup redirect, two students, export) passed. Full suite: 6,955 tests, 6,946 passed, 5 failed, 4 skipped. One failure (`render-update-settings` pins the desktop build env) was fixed and its file passes 18 of 18. The other four (drawing-pad-sheet, next-compression-drain, provider-runtime-payload, subscription-auth) fail the same way on unmodified `8d40c5a7`: 24 tests, 4 failures on both. |

The first full run had 6,920 passes, 9 failures and 4 skips. It detected a stale desktop SDK reference caused by exposing hosted fields on the shared ChatSummary type. That change was removed and the API still exposes the hosted fields. The SDK check passed on rerun. On the following subset both an unmodified archive of `uuais-main` and the implementation had 46 passes and the same four failures.

```bash
LH_DATA_DIR="$PWD/tmp/rerun/data" LH_AUTH_FILE="$PWD/tmp/rerun/auth.json" npx tsx --test --test-concurrency=2 tests/{custom-provider-restart,drawing-pad-sheet,next-compression-drain,plugin-api-reference,provider-runtime-payload,subscription-auth}.test.ts tests/{host-markdown,selection-toolbar-integration}.test.tsx
```

The four reproducible upstream failures are drawing-pad-sheet (missing html-to-image), next-compression-drain and provider-runtime-payload (dependency realpaths outside the checkout via the required symlink), and subscription-auth (Pi package export resolution). The fifth failure in the final full run was host-markdown's light-theme token color comparison. It passed on both branches at concurrency two and all 12 tests in the file passed in isolation. The cause of the discrepancy in the full run remains unconfirmed. No upstream test expectations were changed.

```bash
LH_DATA_DIR="$PWD/tmp/markdown/data" LH_AUTH_FILE="$PWD/tmp/markdown/auth.json" npx tsx --test tests/host-markdown.test.tsx
```
