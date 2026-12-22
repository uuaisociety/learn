# Hosted merge checklist

Use this checklist when merging upstream LearnHarness. Review the sections matching the changed files, then run the [hosted checks](STATUS.md#local-checks). Keep desktop behavior intact with `UUAIS_HOSTED` unset. Keep hosted policy, storage and request handling in `src/hosted/`.

## Build and request handling

| Review area | What to preserve |
| --- | --- |
| [Build configuration](../../next.config.ts), [scripts](../../package.json) and [hosted image](../../Dockerfile.hosted) | Build with Webpack and `tsconfig.hosted.json`. Keep the hosted [lazy map views](../../components/hosted/map-views.ts) alias for [desktop graph imports](../../components/home-views.ts). Expose `LH_HOSTED` and `LH_UUAIS_UI` only for hosted builds. Keep the custom Node entry and its runtime dependencies. |
| [Node guard](../../src/hosted/entry.ts), [identity checks](../../src/hosted/auth.ts), [allowed routes](../../src/hosted/routes.ts) and [Next proxy](../../proxy.ts) | Check signed identity before Next, remove the data key header and reject unreviewed routes. Keep backup authentication separate. Only authenticated build assets under `/_next/static/` inherit Next's immutable cache policy. |
| [Startup](../../instrumentation.ts), [plugin runtime](../../src/server/plugins.ts) and [streamed document access](../../src/server/desktop-access.ts) | Skip desktop startup and plugin execution. Check routes excluded from the Next matcher separately. |
| [Client instrumentation](../../instrumentation-client.ts), [session access](../../components/hosted/session-access.ts) and [event subscriptions](../../components/server-events.tsx) | Install the access guard before hydration. Probe a keyed route when EventSource hides the HTTP failure. Restore an unsent draft once, only for the same account. |

## Student isolation

- **Request lifetime.** Check [tenant state](../../src/hosted/tenant.ts), [turn streaming](../../src/server/pi/ui-stream.ts), [side questions](../../src/server/side-chat.ts), [compaction](../../src/server/compaction.ts) and [jobs](../../src/server/jobs.ts). Resolve the student at call time. Detached work needs its own key lease until settlement.
- **Concurrent work.** Keep [turn handles](../../src/server/turn-runs.ts), [liveness](../../src/server/turn-liveness.ts), [event subscribers](../../src/core/events.ts) and [session queries](../../src/server/session-query/runtime.ts) scoped to the student. [Worker admission](../../src/agent/worker-request-admission.ts) must skip students already holding two permits without blocking the next student.
- **Ownership.** Review [job lookup](../../app/api/jobs/route.ts) and [cancellation](../../app/api/activity/abort/route.ts). Test reads, stream reattachment and aborts with a second account. A chat ID alone grants no access.
- **Persistence.** Check [chats](../../src/store/chats.ts), [jobs](../../src/store/jobs.ts), [graph](../../src/store/graph.ts), [settings](../../src/store/settings.ts) and [themes](../../src/store/themes.ts) against the [encrypted store](../../src/hosted/db.ts). Review new file reads, debug writes, caches and module globals for cross-account access. Keep session records tied to the session key so deletion also releases [attachment quota](../../src/hosted/quota.ts).
- **Session summaries.** The sidebar, graph labels and extraction costs share an in-memory index sealed with each session key. Each database handle keeps up to 128 entries of at most 2 KiB each. Every hit unwraps the current key. SQLite change counters trigger a fresh ciphertext comparison, and rollback or eviction drops the index. Keep pin state, retention policy and live projections outside it. See [cache tests](../../tests/hosted-perf.test.ts).
- **Study desk data.** [Chat summaries](../../src/core/contracts/chat.ts) carry optional hosted fields. [The chat store](../../src/store/chats.ts) projects compact plan, checks, practice conclusion and prompt data only in hosted mode. Join current course links once per list outside the sealed index. Never cache student marks with public syllabi.
- **Graph updates.** Keep [extraction](../../src/agent/subagents/extraction.ts) and [graph commits](../../src/hosted/graph-merge.ts) consistent. A failed merge must roll back both the graph and its coverage checkpoint. Check parked work after unlock.
- **Restart recovery.** Preserve the pending reply marker across [turn submission](../../src/server/chat-handler.ts) and chat storage. [Recovery](../../src/hosted/interrupted.ts) should offer Retry only for an unfinished question from a previous process.

## Inference and course data

- [Model selection](../../src/agent/models.ts), [provider discovery](../../src/server/model-catalog.ts) and [credential loading](../../src/server/keys.ts) must use gateway policy in hosted mode. Check the kill switch before saving a turn or calling the model.
- Review new tools at the [final agent registry](../../src/agent/teacher-agent.ts) and [hosted allowlist](../../src/hosted/provider.ts). Keep desktop jobs out of [tool construction](../../src/agent/tools/jobs.ts), [practice](../../src/agent/tools/practice.ts) and [dispatch](../../src/agent/subagents/runner.ts).
- Changes to the plugin's [atlas logic](../../plugins/course-selector/src/atlas.ts) or [instructions](../../plugins/course-selector/src/instructions.ts) also affect [hosted courses](../../src/hosted/courses.ts). Keep the shared prompt prefix and tool definitions independent of enrolment. Verify English lesson starters and original-language syllabus fallback.
- Check [uploads](../../src/hosted/uploads.ts), [inline images](../../src/server/submission-images.ts) and [message conversion](../../src/core/native-messages.ts). Treat extracted material as untrusted. Keep display metadata out of model input and preserve the original text for replay.
- [Safety guidance](../../src/hosted/safety.ts) requires both policy and response mode to be `on`. Scope notices to the student and question, and consume guidance for one turn. Keep `hosted-notice` on the [hosted event stream](../../src/server/events-stream.ts). Keep hosted HTTP fields out of the plugin API.

## Browser behavior

| Surface | Regression checks |
| --- | --- |
| [Study desk](../../app/page.tsx), [home](../../components/home.tsx), [server exports](../../src/server/index.ts) and [sidebar](../../components/sidebar.tsx) | Hosted home passes course progress with the page and shares the sidebar’s unfiltered chat snapshot. Keep the existing composer and picker, avoiding focus theft, transcript prefetch and graph layout on the desk. |
| [Map](../../app/map/page.tsx), [graph](../../components/graph-view.tsx) and [minimal view](../../components/minimal-home.tsx) | Keep the hosted sidebar link and private GET/HEAD page gate in the [entry](../../src/hosted/entry.ts). Preserve rendering preferences, Reasoning chains and hosted empty copy. Desktop retains its original home. |
| [Layout](../../app/layout.tsx), [styles](../../app/uuais.css) and [themes](../../src/core/uuais-themes.ts) | Check the boot screen, Paper and Ink themes, reduced motion and keyboard focus. Keep the hosted skin scoped to `html.uuais`. |
| [Sidebar](../../components/sidebar.tsx) and [session controls](../../components/hosted-session-controls.tsx) | Check phone navigation, keyboard access, expiry warnings, Keep, Markdown export, Feedback and the allowance meter. |
| [Settings](../../components/settings/settings-dialog.tsx) and [shortcuts](../../src/core/keyboard.ts) | Check preference saves during the first read, Account export and deep links. Keep desktop providers, plugin management, dictation and model controls unavailable. |
| [Chat](../../components/chat.tsx), [composer](../../components/composer.tsx) and [transcript](../../components/ai-elements/message.tsx) | Check uploads, scrolling during streaming, recall prompts, math and syllabus references. Convert only validated references in sanitized prose. |
| [Session errors](../../components/session-core.ts) and [error mapping](../../lib/hosted-errors.ts) | Check HTTP failures and live or saved assistant errors. Show actionable student copy and offer Retry only when useful. |
| [Setup redirects](../../app/page.tsx), [tutorial](../../components/tutorial/tutorial.tsx) and [transport](../../components/tutorial/transport.ts) | Keep scripted lessons and map changes separate from student data. Verify both skip and finish clear tutorial state and open the correct destination. |

## Returning to study

- [Sidebar and AppShell](../../components/sidebar.tsx) use hosted row metadata, per-folder progress groups, sentence-case navigation and a search disclosure. Keep the keyboard walk in displayed order, the search shortcut and local Tab path through filters. Load the unfiltered snapshot even when the sidebar starts closed. The phone bar appears only on the desk. [Hosted CSS](../../app/uuais.css) switches at 47.99rem and reserves space for the bar.
- [AppShell](../../components/sidebar.tsx) reads the existing boot handoff through [DeskReturn](../../components/hosted/desk-return.tsx) for the first route out of an unlocked desk. [Chat](../../components/chat.tsx) keeps rename and full-plan access, replaces coverage and phase with the hosted course and step bar, and adds a transcript return block only for the initially pending question. The [check fold](../../lib/hosted-study-checks.ts) matches saved answer occurrences for both the desk and the return block.
- [Question dock](../../components/question-dock.tsx), [plugin dock](../../components/plugin-question-dock.tsx) and [answered card](../../components/answered-card.tsx) put Recall and Prediction after the prompt and omit other kind labels. Keep optional thinking editable before selection and preserve drafts.
- [Course selector](../../components/course-selector.tsx) supplies the course and outcome as the creation title and passes the edited prompt separately to [SessionStarter](../../components/start-session.ts). Other starts still use the same text for both.
- [Plan diagram](../../components/plan-block.tsx) normalises the live edge length and renders the current dot in place of the desktop glow. Keep frozen transcript diagrams monochrome. The [header and diagram](../../components/hosted/plan-progress.ts) share a reduced-motion fallback.
