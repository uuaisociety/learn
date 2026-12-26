# Product

<!-- impeccable:product-schema 1 -->

## Platform

web

The UUAIS Learning System at [learn.uuais.com](https://learn.uuais.com) is a hosted, multi-tenant fork of LearnHarness. Students use it in a browser on a laptop, tablet or phone.

## Users

UU AI Society (UUAIS) members, mostly UU students on the Uppsala and Gotland campuses and across all programmes, use the tutor to prepare for seminars, labs and exams, practise a skill or catch up on a concept. They often study late, on laptops, in short to medium sessions. Students can start with a UU course or ask a question without one.

Society admins monitor usage and spend. Superadmins manage model policy and allowances. The admin dashboard has no conversation browser. After 5, 10, 20 and 40 answered questions in a session, and so on, students rate how the lesson is going. Admins read that rating and any comment without a name, and see the last question, answer and reply only when the student ticks the box. Students can also write to the society directly.

## Product Purpose

Give members a private place to practise explaining what they know. The tutor checks prior knowledge, plans a sequence of steps and asks students to predict, recall and explain. The knowledge map connects what they learn across sessions.

Success means students return to study, can explain what they learned and stay within the society's AI budget.

## Positioning

Course selector connects lessons to official UU syllabi, entry requirements and learning outcomes. Members study for free within a weekly AI allowance. They can also connect their own OpenRouter key at their own expense.

## Operating Context

1. **Sign in** with a society account. During setup, read the ground rules, save the recovery code, choose whether to add a course and take or skip the tutorial.
2. **Unlock** automatically with the browser's device key. On a new browser, use the recovery code or a passkey previously added in Settings.
3. **Study** with a teaching or practice session. Ask side questions, attach permitted material and review the knowledge map. A tutor turn takes about 8–15 seconds, so waiting is a recurring part of the experience. Recall prompts give students something to practise while the tutor responds.
4. **Keep or export** work from the sidebar. By default, unpinned sessions expire after 30 days of inactivity, with a warning from day 23. Viewing a session does not reset the timer. The knowledge map survives session expiry. Settings → Account downloads an unencrypted ZIP while unlocked.

## Capabilities and Constraints

- Students control appearance, graph rendering and keyboard preferences. The gateway sets tutor models and reasoning effort.
- Course selector is built in. Hosted sessions exclude desktop plugins, local file tools, code execution, dictation, demos and visual generation.
- Student records are encrypted at rest. The running service processes unlocked content and sends lesson context to AI providers. Uploaded text and processed images can remain in the session.
- The gateway locks idle sessions after 15 minutes. A saved device key can unlock them again. There is no public-computer mode. On a shared browser, use **Forget this device** and sign out.

## Brand Commitments

- Use **UU AI Society** or **UUAIS**. Refer to the university only as **UU**. The society runs the service. Avoid implying university endorsement.
- Write in plain, warm English. Describe what students can do and what happens to their data. Use it@uuais.com for support and feedback.
- Carry the UUAIS identity from uuais.com: its palette, type and mark.
- Credit LearnHarness (AGPL-3.0) with a source link and course-atlas (CC BY-SA 4.0) for UU syllabus data.

## Evidence on Hand

[Hosted checks](docs/hosted/STATUS.md) cover implementation behavior. No user research or testimonials exist yet. Treat claims about learning outcomes, usage and satisfaction as goals until the pilot provides evidence, and never invent student quotes or numbers.

## Product Principles

1. Ask students to reason through a problem and keep graded work their own.
2. Connect teaching and practice to the course's learning outcomes.
3. Make the wait useful: keep the next step clear during long turns and make interrupted work recoverable.
4. Stay calm under exam stress. The interface should lower anxiety, not add to it.
5. Explain the limits of privacy, recovery and retention before students rely on them.

## Accessibility & Inclusion

Target WCAG 2.2 AA. Support keyboard navigation, label live states for screen readers and respect `prefers-reduced-motion`. Keep student support, including Studenthälsan, easy to find. The hosted interface and lesson starters are English only. Where an English syllabus is missing, show the original with a language note.
