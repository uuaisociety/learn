# Hosted merge checklist

Review these upstream files when merging LearnHarness. Sizes are added and removed lines relative to `uuais-main` at `3633dd47`. Preserve the existing path with `UUAIS_HOSTED` unset. New policy and persistence behavior belongs in `src/hosted/`.

| File | + / − | Reason |
| --- | ---: | --- |
| `.gitignore` | 5 / 0 | Keep local scratch and the dependency symlink out of Git; track the Course selector's atlas test fixture, which the `data/` rule hid. |
| `app/page.tsx` | 9 / 1 | Redirect the Setup hand-over: `?setup=course` to the Course selector, `?setup=tutorial[&course=choose]` to the tutorial. |
| `app/api/activity/abort/route.ts` | 5 / 1 | Check ownership before job, extraction or turn cancellation and refuse plugin-worker cancellation. |
| `app/api/jobs/route.ts` | 2 / 1 | Return 404 for a chat outside the current account. |
| `app/globals.css` | 7 / 5 | Move the radius ladder into the runtime `@theme`, so the UUAIS skin can set its corner scale (desktop values unchanged). |
| `app/layout.tsx` | 12 / 2 | Load the UUAIS skin, mark `<html>` with `uuais`, pick UUAIS Paper or Ink from the `uuais-scheme` cookie, mount the scheme sync. |
| `instrumentation.ts` | 1 / 0 | Skip desktop plugin and connection bootstrap. |
| `components/sidebar.tsx` | 12 / 1 | Add the hosted-only Course selector entry next to Teaching and Practice. |
| `components/lh-mark.tsx` | 3 / 0 | Show the UU AI Society mark instead of the LearnHarness mark. |
| `components/settings/appearance.tsx` | 4 / 2 | Without a chosen theme, use the theme the layout resolved (hosted: by color scheme). |
| `next.config.ts` | 14 / 4 | Select the hosted TS project, avoid standalone output and keep Node-only coverage code out of the browser barrel. Expose `LH_HOSTED` to client components for hosted-only entries. |
| `package-lock.json` | 1 / 0 | The root entry lists `js-yaml` (no resolved package changes). |
| `package.json` | 3 / 0 | Add hosted build and custom-server commands without changing existing scripts. Declare `js-yaml`, already installed through `electron-updater`, for the course-atlas reader. |
| `proxy.ts` | 8 / 0 | Repeat the signed identity and route checks before Next API dispatch. |
| `src/agent/background-capture.ts` | 1 / 0 | Disable debug capture of background requests. |
| `src/agent/models.ts` | 10 / 1 | Register the gateway provider only and route engine construction by role. |
| `src/agent/prompt-segments.ts` | 1 / 0 | Skip per-profile prompt files. |
| `src/agent/provider-events.ts` | 1 / 0 | Disable provider debug files. |
| `src/agent/subagents/aborts.ts` | 2 / 0 | Resolve job cancellation controllers in tenant state. |
| `src/agent/subagents/extraction.ts` | 35 / 34 | Resolve extraction registries, failures and audit locks per uid, scope background work and commit each graph batch atomically. |
| `src/agent/subagents/runner.ts` | 1 / 0 | Prevent direct dispatch of desktop job kinds. |
| `src/agent/teacher-agent.ts` | 2 / 1 | Filter the final agent tools, including the contributions the handler supplies (hosted: only the Course selector's). |
| `src/agent/tools/jobs.ts` | 1 / 0 | Remove built-in job tools before construction. |
| `src/agent/worker-request-admission.ts` | 19 / 4 | Record waiter ownership, bind ALS at queueing and skip students already using two permits. |
| `src/core/events.ts` | 9 / 0 | Bind each subscriber to its emitting tenant without adding an identifier to the wire. |
| `src/core/graph.ts` | 2 / 0 | Label a retained graph contribution after the chat expires. |
| `src/core/settings.ts` | 5 / 3 | Hosted appearance defaults: sans titles, a 46rem transcript, 600-weight headings. |
| `src/core/themes.ts` | 6 / 2 | List UUAIS Paper and Ink first in hosted builds. |
| `src/server/chat-handler.ts` | 16 / 4 | Resolve an uploaded attachment, sign the correct model role, replace plugin contributions with the native Course selector's, start safety classification and pass session identity to turns. |
| `src/server/compaction.ts` | 4 / 2 | Keep compaction in-flight state and detached keys per student. |
| `src/server/desktop-access.ts` | 1 / 0 | Close the exceptional streamed plugin endpoint that bypasses Next proxy matching. |
| `src/server/dismissal-park.ts` | 2 / 0 | Scope pending dismissals by student. |
| `src/server/graph.ts` | 3 / 0 | Read graph revision timestamps from SQLite. |
| `src/server/jobs.ts` | 21 / 6 | Resolve wake queues and live agents at call time, hold a background lease and skip desktop connection watching. |
| `src/server/keys.ts` | 5 / 1 | Skip provider environment hydration, provider discovery and custom connections. |
| `src/server/model-catalog.ts` | 5 / 2 | Expose gateway models only and avoid remote catalog or subscription refresh. |
| `src/server/pi/ui-stream.ts` | 4 / 2 | Carry the chat ID and hold a detached key through the agent loop and settlement. |
| `src/server/plugin-worker-activity.ts` | 2 / 0 | Scope plugin task activity by uid. |
| `src/server/plugins.ts` | 2 / 0 | Deny desktop plugin runtime creation and return an unavailable question resolver. |
| `src/server/session-query/runtime.ts` | 5 / 3 | Resolve the disposable evidence-worker lock by tenant. |
| `src/server/side-chat.ts` | 26 / 22 | Resolve side runs and settlement failures per student, hold a detached key and select the side role. |
| `src/server/stores.ts` | 2 / 2 | Set hosted worker capacity and skip custom provider boot. |
| `src/server/submission-images.ts` | 7 / 1 | Normalize inline images under the hosted upload policy before persistence. |
| `src/server/theme-boot.ts` | 4 / 3 | Accept the theme for a record without one. |
| `src/server/turn-liveness.ts` | 8 / 6 | Use per-user liveness and preparation owner maps, resolved at each call. |
| `src/server/turn-runs.ts` | 3 / 0 | Scope stream handles and failure notices by uid. |
| `src/store/auth.ts` | 2 / 0 | Return an empty local key map and refuse credential writes. |
| `src/store/chats.ts` | 33 / 10 | Replace JSON persistence, list and evidence scans, deletion and settings stamping while retaining upstream transcript operations. |
| `src/store/graph.ts` | 4 / 2 | Select the encrypted graph adapter and skip legacy file cleanup. |
| `src/store/jobs.ts` | 12 / 2 | Replace job persistence, list and deletion with session-owned encrypted records. |
| `src/store/plugin-agent-records.ts` | 3 / 0 | Select a tenant-bound encrypted agent record store. |
| `src/store/plugin-task-records.ts` | 5 / 0 | Select encrypted task records and skip desktop task recovery. |
| `src/store/prompt-overrides.ts` | 6 / 1 | Return no overrides and refuse edits. |
| `src/store/render-settings.ts` | 4 / 0 | Store rendering preferences in the graph family. |
| `src/store/settings.ts` | 6 / 0 | Use encrypted preference deltas, enforce hosted policy and deny desktop file access. |
| `src/store/source-organization.ts` | 3 / 1 | Select the encrypted organization adapter. |
| `src/store/themes.ts` | 6 / 1 | Store and enumerate encrypted custom themes. |

### UUAIS design seams (design track)

These keep the upstream path unchanged when `UUAIS_HOSTED` is unset: `LH_UUAIS_UI` is empty in desktop builds, and the boot screen mounts only when hosted.

| File | + / − | Reason |
| --- | ---: | --- |
| `app/layout.tsx` | 6 / 0 | Mount the hosted loading screen (`BootScreen`) first in `<body>` and import the namespaced hosted CSS. |
| `components/chat.tsx` | 7 / 0 | Append the "Recall while you wait" anchor last in the transcript tail. |
| `components/chat.tsx` (tutorial) | 15 / 1 | Hosted only: the upload control in the composer and its `uploadId` on the next send, and an optional `pagePath` so the tutorial can show a real session at `/tutorial`. (Session expiry and Keep moved to the sidebar rows; the top bar carries no hosted controls.) |
| `components/composer.tsx` | 13 / 2 | An optional `attach` slot that replaces the desktop file-path button (hosted uploads). |
| `components/hosted/student-graph.ts` | 6 / 0 | `beginScriptedGraph()` isolates the tutorial graph from the recall cache and prevents writes to the stored shape. |
| `src/server/index.ts` | 2 / 0 | Export the tutorial's script builder to `app/tutorial/page.tsx`. |
| `tests/helpers/plugin-chrome.tsx` | 2 / 2 | An optional `push` hook on the fixture router. |
| `components/plan-block.tsx` | 7 / 0 | Call the plan-progress hook from `PlanDiagram`, and mark edges (`data-plan-edge`) and the current node's halo (`data-plan-glow`). |
| `next.config.ts` | 2 / 1 | Inline `LH_UUAIS_UI=1` for browser code in hosted builds only (desktop `env` stays version and homepage). |

The UI lives in `components/hosted/`, not `src/hosted/ui/`: the import law (`eslint.config.mjs`) lets `components/` import only the core barrel from `src/`. `components/hosted/boot/paint.ts` and `boot.css` must stay byte-identical to `gateway/web/src/boot/`.

### Hosted student controls

- `src/agent/tools.ts` and `src/agent/tools/practice.ts` include only present job tools before argument preparation. Hosted `jobTools()` is empty, and Practice does not apply the prober’s settings toggles. Keep the final dispatch allowlist in place. `tests/hosted.test.ts` covers both registries and a Practice turn.
- `components/settings/settings-dialog.tsx` guards desktop panels and subscription providers at build time and starts the hosted read when opening the dialog. Preserve the save sequence across that read. The opt-in `plainBackdrop` on `components/host-dialog.tsx` keeps the Settings dim overlay without filtering the entire viewport behind it. `components/plugins.tsx` skips the blocked plugin catalog and its reconnect hooks.
- `components/settings/appearance.tsx` retains the layout’s active theme and defers the catalog until Settings first opens. `src/store/themes.ts` lists custom themes in one tenant transaction. `tests/hosted-settings.test.tsx` checks startup, parallel reads, retargeting and reopening.
- `components/settings/settings-dialog.tsx` limits navigation and deep links to student preferences and links to the gateway account page. `components/settings/appearance-section.tsx` retains graph rendering, hides policy-owned extraction settings and uses browser font fallback copy. `tests/settings-dialog-interaction.test.tsx` covers the hosted dialog.
- `src/core/keyboard.ts` removes dictation, model and effort shortcuts from the hosted registry shared by Settings, the cheat sheet and keyboard dispatch.
- `components/stats-bar.tsx` omits dictation and model controls. `components/chat.tsx` omits side dictation and keeps server errors out of desktop setup. `components/setup-cta.tsx` leaves model admission to the gateway.
- `components/composer.tsx` keeps the supplied upload slot and skips the path picker. `tests/render-composer.test.tsx` checks both cases. `components/notes-import.tsx` hides file extraction in both graph views.
- `src/hosted/entry.ts` lets Next apply its production cache policy only under `/_next/static/`. Check the header guard in Next's router on upgrades. `tests/hosted.test.ts` exercises the boundary and `scripts/smoke-hosted.mjs` checks the compiled response.
- The hosted entry serves `/icon.svg` and `/favicon.ico` from `lib/uuais-mark.ts`, sharing the path with `components/hosted/uuais-mark.tsx`. Leave Next's desktop `app/icon.svg` untouched.
- `components/sidebar.tsx` tracks hosted phone navigation, including draft mode changes, without saving phone toggles. `app/uuais.css` sizes the title and rename field within the session bar. `components/chat.tsx` keeps the Plan label accessible on narrow screens.
- `components/sidebar.tsx` links to the tour beside Settings. `components/tutorial/tutorial.tsx` clears the two scripted session keys via the existing panel layout store and discards draft handoffs and uploads. `tests/tutorial-ui.test.tsx` covers finish and skip.

### Hosted transcript

- `components/chat.tsx` passes the bottom-follow release to `components/dock-height.ts` for upward wheel input forwarded from the hosted dock. A wheel consumed inside the question stays local. `app/uuais.css` keeps older transcript rows laid out so replacing estimated heights cannot shift the scroll range while reading.
- `src/core/content-reader.ts` marks inline code separately from fenced and indented code. The hosted display path in `src/core/math-delims.ts` recovers a single backtick-wrapped, parseable dollar formula containing TeX commands and protects paired prices.
- `components/ai-elements/message.tsx` runs `components/hosted/atlas-references.tsx` on sanitized prose. `components/course-selector.tsx` consumes the validated `/courses#atlas=…` fragment once, including any term, then removes it from history. Keep references out of request URLs and leave other links under Streamdown's safety checks.
- `src/hosted/{student,uploads}.ts` and `src/server/chat-handler.ts` keep the file name and PDF page count on the sealed learner message. `src/core/native-messages.ts` strips this metadata before inference. The prompt separator in `lib/hosted-upload.ts` also lets `components/{chat,hosted-upload}.tsx` collapse older extracts with no file metadata. Keep the original text intact for replay.
- Check `tests/{hosted-transcript,course-selector-ui,dock-height}.test.tsx` and the bounded uploads case in `tests/hosted.test.ts` after merging upstream.

### Hosted sidebar, Settings and tutorial polish (2026-12-21)

| File | + / − | Reason |
| --- | ---: | --- |
| `components/sidebar.tsx` | 38 / 6 | `SessionRow` reads the hosted `pinned`/`warnAt`/`expiresAt` list fields: from the warning day the row carries `data-expiring` and says "Deletes in N days" in place of its time. Each row is wrapped in `HostedKeepRow` (Keep beside the row, never inside its button). The tutorial's scripted lesson row (`tour: true`) opens nothing and has no context menu. The session context menu adds Keep / Stop keeping. The footer adds Feedback under "Take the tour" and the AI allowance meter right of Settings. |
| `components/activity-dock.tsx` | 6 / 3 | Hosted: no "Background agents" header; the section renders only while something runs (map updates). |
| `components/settings/settings-dialog.tsx` | 12 / 6 | Hosted: an Account section (whole-account ZIP, the gateway account page, version and credit) replaces the nav link to `/gw/settings`; General (desktop updates) is hidden. |
| `components/settings/keyboard-section.tsx` | 2 / 1 | Hosted: drop the storage-key footnote (the section hint already says "Stored on this device"). |

The hosted code is `components/hosted-session-controls.tsx` (row expiry and Keep), `components/hosted/sidebar-tools.tsx` (allowance meter, Feedback), `components/hosted/account-section.tsx`, the tutorial's spotlight and coach motion (`components/tutorial/tutorial.tsx`, `components/hosted/motion.css`) and the row, footer and grain rules in `app/uuais.css`. The meter reads `GET /gw/api/ai-keys/usage`; Feedback posts `{ message, page?, includeContext? }` to `POST /gw/api/feedback`, with `page` only when the student ticks the box and the chat id replaced by `:id`. While the tour runs, its transport lists the scripted lesson on top of `GET /api/chats` (five days left), answers its pin route in the browser and lets Feedback through. `tests/hosted-session-controls.test.tsx`, `tests/hosted-sidebar.test.tsx`, `tests/tutorial-ui.test.tsx` and `tests/settings-dialog-interaction.test.tsx` cover these.

### Hosted failure recovery and student support

- `instrumentation-client.ts` installs the hosted browser fetch guard before hydration. `components/server-events.tsx` probes a keyed route on EventSource errors because browsers hide its HTTP status. `app/layout.tsx` and `src/server/index.ts` expose an opaque account scope for drafts. `components/{home,new-session,chat}.tsx` register the live text and restore it once after unlock or sign-in. Keep accepted submissions out of this handoff.
- `components/session-core.ts` maps both HTTP refusals and Pi's live or saved assistant errors with `lib/hosted-errors.ts`. `components/{chat,side-thread}.tsx` show only student copy and suppress inappropriate retries. `components/{chat,stats-bar}.tsx` omit the session microphone and prices, including the detail popover.
- `app/api/chats/route.ts` and both write-ahead catches in `src/server/chat-handler.ts` return hosted storage errors before Next can commit a bare 500. The turn gate checks the policy kill switch before engine selection. Preserve the client code mappings in `lib/hosted-errors.ts` and the session creation fallback in `components/start-session.ts`.
- `src/server/chat-handler.ts`, `src/core/ports.ts` and `src/store/chats.ts` mark the write-ahead text question inside its sealed record. Normal settlement clears the marker. Only another app process projects the orphan as a failed assistant message, so both reload and Retry use the same history. Keep one process per volume. A hard crash can lose streamed tokens since the last durable write.
- `src/hosted/provider.ts` submits classification concurrently. `src/hosted/safety.ts` and `src/server/events-stream.ts` deliver tenant-scoped notices and replay them on reconnect. Keep `hosted-notice` private to the hosted SSE channel and out of the plugin event types. `components/chat.tsx` anchors each notice to its learner message. The hosted contribution in `src/server/chat-handler.ts` appends one-turn guidance after the course prompt. Safety state stays in memory and requires both policy and response mode on. The gateway counts and throttles abuse. Parsed uploads are labelled untrusted before dispatch.
- Exercise `tests/hosted-errors.test.tsx` and `tests/hosted.test.ts` on upgrades, especially Pi's error format, write-ahead and Retry semantics, Next client instrumentation and the SSE event vocabulary.

## New files

The Node entry, route list and HMAC logic live in `src/hosted/{server,entry,routes,auth}.ts`. Storage, leases and maintenance live in `src/hosted/{crypto,db,tenant,stores,graph-merge,maintenance}.ts`. Inference and student HTTP operations live in `src/hosted/{policy,provider,student,uploads}.ts`. The native Course selector lives in `src/hosted/{atlas,courses}.ts`, `lib/hosted-courses.ts`, `components/course-selector.tsx` and `app/courses/page.tsx`; it imports the plugin's pure `atlas.ts`, `instructions.ts` and types, so plugin changes to those files reach hosted mode. The session expiry and Keep (sidebar rows) and uploads are `components/hosted-session-controls.tsx` and `components/hosted-upload.tsx`. The tutorial is `app/tutorial/page.tsx`, `components/tutorial/{tutorial.tsx,transport.ts}`, `lib/tutorial-lesson.ts` and `src/hosted/tutorial-script.ts`. The UUAIS look lives in `app/uuais.css` (scoped to `html.uuais`), `app/fonts/uuais/` (Instrument Sans and Martian Mono, SIL OFL), `src/core/uuais-themes.ts` (the UUAIS Paper and Ink themes, the same tokens as the gateway's `web/src/uuais-tokens.css`) and `components/hosted/{uuais-mark,uuais-scheme}.tsx`; `tests/uuais-themes.test.ts` checks hosted and desktop defaults and AA contrast. The hosted build uses `tsconfig.hosted.json`. The executable checks are `tests/hosted.test.ts`, `tests/hosted-courses.test.ts`, `tests/course-selector-ui.test.tsx`, `tests/hosted-session-controls.test.tsx`, `tests/tutorial-ui.test.tsx`, `tests/uuais-themes.test.ts`, `scripts/smoke-hosted.mjs` and `scripts/tutorial-browser-check.mjs`.

## Review on every upstream merge

- Check newly introduced desktop file reads, credentials, debug writes, module globals and async work detached from a request.
- Keep new API paths and tools denied until their storage, permissions and external traffic have been reviewed. Check the streamed document exception separately.
- Retest a real Webpack build, the Node entry and reattachment to the same turn through another route bundle. Check the browser coverage alias whenever the core barrel changes.
- Keep hosted HTTP-only fields out of the public plugin SDK. Exercise graph checkpoint rollback, two-user session search and the two-turn prefix test with the installed Pi version.
