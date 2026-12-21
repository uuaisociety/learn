# Product

<!-- impeccable:product-schema 1 -->

> **Source of this record:** written 2026-12-21 from the owner's (UUAIS head of IT) explicit brief and decisions in the private plan, without an init interview. The owner asked for an uninterrupted build session. Facts marked *(inferred)* are the agent's reading of that brief and need confirming at the first design review.

## Platform

web

Desktop browsers first, with responsive phone and tablet layouts. Upstream LearnHarness also ships an Electron desktop app; the hosted product doesn't use it.

## Users

- **Primary:** members of UU AI Society (UUAIS), mostly **UU students** on the Uppsala and Gotland campuses, across all programmes, not only computer science.
- **What they're doing:** studying a specific UU course, before a seminar, a lab or an exam, or catching up on a concept they missed. They often study late, on laptops, in short to medium sessions.
- **What they need:** to understand and practise course material. The tutor probes what they know, plans a path to the course's learning outcomes, teaches step by step, checks understanding, and builds a personal knowledge map that carries across sessions.
- **Secondary:**
  - **UUAIS admins and superadmins**, who manage the AI model, the budget and usage in the uuais.com admin dashboard. They never see students' content.
  - **Course-curious members** with no specific course, who want to explore a topic.

## Product Purpose

The **UUAIS Learning System** at learn.uuais.com gives every UUAIS member a free, private AI tutor that teaches toward their actual UU course: its official learning outcomes and entry requirements, from course-atlas data.

**Success means:**
- Students come back during exam periods.
- They report understanding, not just answers.
- Sessions stay within the society's AI budget.
- No student's data is ever readable by anyone else, including UUAIS.

## Positioning

- **Built on LearnHarness's teaching method,** not a chat box: it measures understanding, plans a dependency graph, teaches one reasoning step at a time, and keeps a persistent knowledge graph.
- **Tied to real UU courses** through the native Course selector, which reads official syllabi and learning outcomes.
- **Run by the student society for its members,** free within a weekly allowance.
- **Private by default.** Each student has an encrypted account key. Their browser stores a device key for automatic unlock. A recovery code restores access on a new device. Students can also add a passkey in Settings.

## Operating Context

1. **Sign in** with the student's uuais.com account (Firebase: Google, GitHub or email link).
2. **Setup** follows Welcome → Ground rules → Recovery code → Course → Tutorial. Students accept the study rules, save their recovery code and choose whether to study a course. They can then take a short interactive tour. The rules cover copyrighted uploads, graded work, study use and the risk of incorrect answers.
3. **Unlock** happens automatically with the browser's device key. If it is unavailable, students use their recovery code or an optional registered passkey.
4. **Learn:** teaching sessions, practice sessions, side questions, uploads of their own notes and PDFs (deleted once parsed), and the knowledge graph.

**Waiting:** model responses take about 8–15 seconds per turn, so waiting is a real, recurring part of the experience.

**Session lifecycle:** sessions expire after 30 days idle unless pinned; a countdown is visible from day 23. Export is always available.

## Capabilities and Constraints

- **Inherited from LearnHarness:** prober, teacher and practice agents; quiz, explain and recall questions with confidence; lesson-plan graphs; side questions; the knowledge graph; KaTeX math; session export.
- **Hosted constraints:**
  - The tutor model and reasoning effort are chosen by UUAIS superadmins only; students can't change them.
  - These are off: file tools, demos and visuals, the code runner, dictation, and free plugin installs.
  - The hosted plugin system is off. Course selector is built into the app.
- **Budget:** a weekly AI allowance per student. Students may bring their own OpenRouter key.
- **Language.** The interface and opening messages are in English only. Syllabi without an English translation can appear in the original language.
- **Upstream compatibility:** the product UI is LearnHarness's UI, restyled. The redesign must stay mergeable with upstream's frequent UI changes, using theme tokens plus a few dedicated hosted components.
- **Undecided:** the final product name (currently "UUAIS Learning System"), and the exact concepts for the loading screen and the "tutor is thinking" moment. Both are to be approved by the owner in shaping.

## Brand Commitments

- **The UUAIS identity carries over from uuais.com** (binding, per the owner): see `/home/all-light/Desktop/Projects/uuais/DESIGN.md` and its `PRODUCT.md`.
- **Name:** UU AI Society, short form UUAIS. Student-run, and affiliated with but not part of UU. Never imply official university endorsement. In copy, name the university only as "UU", never in full (owner, 2026-12-21) *(inferred from uuais PRODUCT.md)*.
- **Voice:** warm, precise, quietly confident, members first, honest claims only.
- **Credit:** "Powered by LearnHarness (AGPL-3.0)" with a source link, plus attribution for course data ("course-atlas, CC BY-SA 4.0; source: UU syllabi").
- **Owner's explicit visual asks:** the current LearnHarness UI is "too basic"; they want **amazing animations, a loading screen, and something interactive while the tutor is thinking**, designed with impeccable as on uuais.

## Evidence on Hand

- **The model eval** (private ops repo): 72 tutor sessions graded blind, plus a TeX-rendering check, a safety-classifier eval and an extraction eval.
- **Measurements:** the real per-turn latency (about 8–15 s), and the course-atlas data for UU courses.
- **No user research or testimonials exist yet.** Don't fabricate student quotes, usage numbers or outcomes. The pilot (10–20 board members) is the first real evidence.

## Product Principles

1. **Understanding over answers.** Every surface favours the student thinking (predict, explain, recall) over handing out solutions, especially near graded work.
2. **Waiting is learning time.** Latency is unavoidable, so the wait should do something useful, not just decorate.
3. **Private by default, honest about limits.** Say plainly what UUAIS can and can't see. Never overclaim.
4. **Anchored in the real course.** UU learning outcomes and syllabi give the tutor its direction.
5. **Calm under exam stress.** The interface should lower anxiety, not add to it *(inferred from the study-late, exam-period context)*.

## Accessibility & Inclusion

- **WCAG 2.2 AA** (owner requirement in the plan): full keyboard use, and screen-reader labels for animated and live states.
- **Every animation honours `prefers-reduced-motion`.**
- **English only.**
- **Shared lab computers:** no special mode; the 15-minute idle lock applies (owner, 2026-12-21).
- **Students in distress** must be able to find support (Studenthälsan) easily.
