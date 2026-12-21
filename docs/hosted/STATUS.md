# Hosted app status · 2026-12-21

[GitHub Actions](../../.github/workflows/uuais-hosted.yml) builds `ghcr.io/uuaisociety/learn-app` and signs the image with keyless Cosign. The image for `2fabc67f` passed signature verification and the staging deploy check.

Real-device checks on phones and in Safari remain open. Exercise sign-in and unlock, course selection, the tutorial, uploads, session controls and recovery after an interrupted turn.

## What the checks cover

- [Hosted integration tests](../../tests/hosted.test.ts) exercise signed requests, key expiry, tenant separation, tool restrictions, interrupted turns, graph rollback, session expiry, backup and erasure.
- [Course tests](../../tests/hosted-courses.test.ts) check the shared syllabus index, encrypted progress, prompt consistency and English-only behavior. [Quota tests](../../tests/hosted-quota.test.ts) check attachment accounting and space released on deletion.
- [Export tests](../../tests/hosted-portability.test.ts) open restored sessions and graph data with the desktop readers.
- The [compiled smoke test](../../scripts/smoke-hosted.mjs) starts the production build with a mock gateway. It exercises authenticated pages and assets, blocked routes, concurrent student requests, stream reattachment, uploads, course selection and export. It does not contact a live AI provider.

## Known limits

- Run one app process per data volume. Key leases, live subscriptions, pending guidance and retry queues are process-local. A crash can lose streamed tokens since the last durable write. An interrupted saved question can be retried after restart.
- Session lists decrypt full chat records. Graph ledgers are encrypted arrays. Check memory use and latency with large histories, concurrent uploads and maintenance running.
- A text turn accepts one upload. The derived text can exceed the model's context window even when the file passes upload limits.
- The app wipes key buffers on release. JavaScript strings, runtime copies and crash dumps can outlive them. Older snapshots can contain deleted session keys. Follow the [storage and retention guidance](README.md#storage-and-retention) when restoring data.

## Local checks

Use Node 24 from the repository root with dependencies installed as described in [Run](README.md#run). Start in a clean shell without deployment credentials. The commands below isolate profile data in a fresh directory under the checkout.

```sh
set -e
mkdir -p tmp
TMPDIR="$(mktemp -d "$PWD/tmp/hosted-checks.XXXXXX")"
export TMPDIR
export LH_DATA_DIR="$TMPDIR/data" LH_AUTH_FILE="$TMPDIR/auth.json"
export UUAIS_DATA_DIR="$TMPDIR/hosted"
unset UUAIS_HOSTED

bash .github/scripts/public-repo-guard.sh
npx tsc --noEmit -p tsconfig.hosted.json
NODE_ENV=test npx tsx --test tests/hosted.test.ts tests/hosted-courses.test.ts tests/hosted-quota.test.ts tests/hosted-portability.test.ts
NODE_ENV=test npx tsx --test tests/hosted-errors.test.tsx tests/hosted-sidebar.test.tsx tests/hosted-settings.test.tsx tests/hosted-session-controls.test.tsx tests/hosted-transcript.test.tsx tests/course-selector-ui.test.tsx tests/tutorial-ui.test.tsx
npm --prefix plugins/course-selector test
npm run build:hosted
node scripts/smoke-hosted.mjs
```

For upstream upgrades, also review the [merge checklist](SEAMS.md) and run the desktop checks in the hosted workflow.
