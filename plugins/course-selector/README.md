# Course selector

Built-in plugin of the UUAIS Learning System. It lets students choose the Uppsala University course they are studying, using the open [course-atlas](https://github.com/All-Light/course-atlas) data: syllabi, entry requirements and learning outcomes. Lessons then teach toward the course's learning outcomes.

It is a fork of the **Course Atlas** plugin (same author, AGPL-3.0). The upstream documentation follows below. The fork changes three things:
- **Hosted mode** (`UUAIS_ATLAS_DIR` set): the data is read from the folder baked into the server image. The source settings are ignored and nothing is downloaded.
- **Shared index:** the snapshot and search index are built once per process and shared by every student. Nothing derived from public data is written into students' encrypted stores. Each student's chosen courses and outcome progress stay in their own encrypted store.
- **Renamed:** user-facing name "Course selector" (Swedish "Kursväljaren"). Course data attribution: "course-atlas, CC BY-SA 4.0; source: Uppsala University syllabi".

---

Official syllabi in your lessons. The plugin reads data from the open course-atlas
repository: university course syllabi (learning outcomes, examination, entry
requirements) and Sweden's national school syllabi (central content, grading criteria). Lessons teach toward your course's learning outcomes, and you see which
outcomes you have shown.

![A course page: the learning outcomes of Single Variable Calculus, with the ones you have shown](docs/screenshots/course.png)

## What it does

- **Course Atlas page** (sidebar): search courses and school syllabi by code or name; add
  the courses you take to **My courses**, each with its syllabus version and your progress.
- **Course page**: learning outcomes with your status, examination parts, entry
  requirements and content, every syllabus version on file, and a link to the official text.
  **Study** or **Practise** a course, or one learning outcome; mark outcomes you already know.
- **In lessons**: the prober, teacher and practice agents get tools to search and read
  syllabi and to record outcomes you have demonstrated, and are told which courses you take.
  A lesson's top bar shows its syllabus.

### Screenshots

The progress shown is example data.

**Search** by code or name, across university courses and school syllabi.

![Searching for calculus courses](docs/screenshots/search.png)

**My courses**, each with its syllabus version and your progress.

![My courses with one course and its outcome progress](docs/screenshots/my-courses.png)

**The rest of the syllabus**: examination parts, entry requirements and content.

![A course page's examination, entry requirements and content](docs/screenshots/course-details.png)

**School syllabi** from Skolverket, with their central content.

![The national syllabus Matematik nivå 1c with its central content](docs/screenshots/school-syllabus.png)

**In a lesson**, the Course syllabus button opens the syllabus the lesson works toward.

![A lesson with its course syllabus open over it](docs/screenshots/lesson.png)

## Data source

By default the plugin reads the public repository
[All-Light/course-atlas](https://github.com/All-Light/course-atlas), so it works on any
machine with no setup. It downloads the `data/` of the branch's latest commit once, then
checks daily for a newer commit (or now, with **Check for new data**).

In **Settings → Course Atlas** you can point it at a fork (`owner/name` and a branch), or
at a **folder** with a local checkout (the folder containing `data/`), read in place, for
working on the data itself.

The plugin builds a search index of the data and keeps it, your courses and your outcome
progress in its own data folder. Nothing is sent anywhere except the GitHub downloads.

## Development

```bash
npm install
npm run sdk -- ../../learnharness     # plugin API types from a LearnHarness checkout
npm test && npm run typecheck
npm run smoke -- /path/to/course-atlas  # read real data through the plugin's code
npm run install:local -- ../../learnharness/data/plugins
```

Licence: AGPL-3.0-only. Bundled: typebox (MIT), yaml (ISC), fflate (MIT).
