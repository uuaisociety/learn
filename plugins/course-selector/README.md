# Course selector

Course selector connects LearnHarness lessons to syllabi from [course-atlas](https://github.com/All-Light/course-atlas). Search by code or name, add a course to **My courses** and choose a syllabus version. Start a teaching or practice session for a course or a single learning outcome. You can mark outcomes you know, and the tutor can record outcomes you demonstrate.

## Hosted UUAIS Learning System

The [native Course selector](../../src/hosted/courses.ts) runs at `/courses`. It reuses the plugin's [syllabus logic](src/atlas.ts) and [tutor instructions](src/instructions.ts). The desktop plugin host stays disabled.

The [hosted reader](../../src/hosted/atlas.ts) builds one shared in-memory index from the `data/` tree under `UUAIS_ATLAS_DIR`. The app stores each student's enrolments, outcome marks and session links in their encrypted account. The interface and lesson starters use English. A syllabus can appear in its original language when the English text is missing.

## Desktop plugin

Open **Settings → Course selector** to choose a data source, select English or Swedish, or toggle **Teach from syllabi**. By default the plugin downloads the public repository's data and checks for changes daily. You can select a different repository and branch or point it at a local checkout containing `data/`.

The [plugin backend](src/backend.ts) also supports a fixed `UUAIS_ATLAS_DIR`. When set, it uses that folder and shares the snapshot and index across the process, bypassing downloads and source preferences.

## Development

From the repository root with Node 24, install the app dependencies and prepare the plugin SDK and dependencies. The plugin build writes to `plugins/course-selector/dist/`.

```sh
npm ci
npm run plugins:setup
npm --prefix plugins/course-selector test
npm --prefix plugins/course-selector run typecheck
npm --prefix plugins/course-selector run build
```

The plugin uses the [AGPL-3.0-only licence](LICENSE). Course data comes from course-atlas (CC BY-SA 4.0), including UU syllabi and national school syllabi. The plugin bundles typebox (MIT), yaml (ISC) and fflate (MIT).
