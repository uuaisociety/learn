# UUAIS Learning System

An AI tutor that finds out what you already know, plans a lesson from there, and asks you to think at every step. [UU AI Society](https://www.uuais.com) runs it for its members at [learn.uuais.com](https://learn.uuais.com).

It is a hosted version of **[LearnHarness](https://github.com/amosblomqvist/learnharness)**, the open-source learning app by Amos Blomqvist. The teaching method, the lesson engine and the knowledge graph come from there. This repository adds what a shared web service needs, a course catalogue, and its own interface.

> **Want a tutor on your own computer?** Use [LearnHarness](https://learnharness.ai). It is a desktop app with your own models, plugins and local files.

![A lesson in Statistical Machine Learning: the tutor plots why a model is biased, with the next question waiting below](docs/assets/hosted/lesson.png)

## What a student does

1. **Pick a course or ask about anything.** Course pages show the official syllabus. Start from a single learning outcome or from the whole course.
2. **Answer a few questions first.** The tutor finds where your understanding ends before it teaches.
3. **Follow the plan.** Each step builds on the last. You predict, read a short explanation, then check yourself.
4. **Practise later.** Practice sessions pose mixed problems without telling you which idea to use.
5. **Watch the map grow.** Ideas you have worked through are linked together and carried into later lessons.

| Start from a course | Pick up where you left off | See how the ideas connect |
| --- | --- | --- |
| ![A course page with its learning outcomes](docs/assets/hosted/course.png) | ![The home page with the current lesson, a warm-up question and the course outcomes](docs/assets/hosted/home.png) | ![Reasoning chains from the lesson: which ideas lead to which conclusion](docs/assets/hosted/map.png) |

## What this fork adds

| | LearnHarness | This fork |
| --- | --- | --- |
| Runs | On your computer | On a server, for many students, in the browser and on phones |
| AI models | You choose and pay | The society chooses. Each student has a weekly allowance and can connect their own OpenRouter account |
| Storage | Plain files you can open | One encrypted database per student, locked with a key the student holds |
| Courses | Optional plugin | Built in: search, syllabus versions, outcome marks and course materials |
| Home | Session list | A study desk: where you left off, quick recall questions, next steps |
| Questions | One type at a time | The tutor mixes multiple choice, writing, blanks, debates, code and spotting mistakes |
| Tools | Files, code, plugins, dictation, web research | Teaching tools and uploads only |
| Feedback | – | Thumbs on answers, and a short check after 5, 10, 20 and 40 questions, and so on |

Without the hosted build flag, the code still builds the ordinary LearnHarness app.

## How it fits together

```mermaid
flowchart LR
  B[Browser] --> G[Gateway<br/>sign-in, keys, allowance]
  G --> A[This app<br/>lessons and interface]
  A --> D[(One encrypted<br/>database per student)]
  A -- AI requests --> G
  G --> O[OpenRouter<br/>zero data retention]
```

**The gateway is not in this repository.** It handles sign-in, passes the student's key to the app while they study, picks the model and counts the allowance. The app refuses requests that the gateway hasn't signed, so the hosted version does not run on its own. The [hosted guide](docs/hosted/README.md) describes the settings, requests and signatures a gateway has to provide.

While a student is studying, the server holds their key in memory to run the tutor. Someone with full access to the server could read an open session, so this is encryption at rest, not end-to-end encryption.

## Run it

You need Node 24.

**The ordinary app**, with your own model key, at http://localhost:3000:

```sh
npm ci
npm run plugins:setup
npm run dev
```

**The hosted app**, behind your own gateway, with the [required settings](docs/hosted/README.md#required-configuration):

```sh
npm ci
npm run plugins:setup
npm run build:hosted
UUAIS_HOSTED=1 npm run start:hosted
```

`node scripts/smoke-hosted.mjs` checks a hosted build against a stand-in gateway, without calling an AI.

## Where to look

| You want to | Start here |
| --- | --- |
| Reuse the interface | [`components/hosted/`](components/hosted) and [`app/uuais.css`](app/uuais.css) |
| Use the course catalogue in desktop LearnHarness | [`plugins/course-selector/`](plugins/course-selector) |
| See how student data is separated and encrypted | [`src/hosted/`](src/hosted) and [Storage and retention](docs/hosted/README.md#storage-and-retention) |
| Merge a new LearnHarness version | [Merge checklist](docs/hosted/SEAMS.md) |
| Know what is tested and what isn't | [Status](docs/hosted/STATUS.md) |
| Understand the lesson engine | [LearnHarness documentation](docs/README.md) |

## Status

This is a pilot with a small group of students. We have no evidence yet that it improves results, and the tutor can be wrong.

## Questions and contributions

- **This fork:** open an [issue](https://github.com/uuaisociety/learn/issues) or write to it@uuais.com. Report security problems in the hosted parts by email, not in an issue.
- **The lesson engine, desktop app and plugins:** go to [LearnHarness](https://github.com/amosblomqvist/learnharness/issues), so everyone gets the fix. Its [security policy](SECURITY.md) covers that code.

## Licence and credits

[AGPL-3.0](LICENSE). If you run a changed version for others, you have to offer them its source.

- **[LearnHarness](https://github.com/amosblomqvist/learnharness)** by Amos Blomqvist and contributors (AGPL-3.0)
- **[course-atlas](https://github.com/All-Light/course-atlas)** for syllabus data (CC BY-SA 4.0)

UU AI Society is a student society. The service is not run or endorsed by the university.
