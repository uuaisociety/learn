/** System-prompt additions for LearnHarness's agents. Short, because they are added
 * to every lesson while the plugin's tools are on; they only act when a session is
 * about a Course Atlas syllabus or the learner asks about their courses. */

const COMMON = `The Course selector holds official course syllabi (learning outcomes, content, examination, entry requirements) and Swedish national school syllabi (central content, grading criteria). A tag like [atlas:se/uu/1MA013@2025-HT] names a university course and the syllabus version that applies to the learner; [atlas:se/skolverket/MATE1C00X] names a national school course or subject. Read a tagged syllabus with atlas_read_course or atlas_read_school_syllabus before relying on it, and never invent learning outcomes, criteria or requirements.`;

export const PROBER = `${COMMON}
When the learner's message has such a tag, read the syllabus first, then probe what the learner already knows of its entry requirements and its learning outcomes (or central content). Do not teach yet.`;

export const TEACHER = `${COMMON}
When the session names a syllabus, teach toward it: cover its learning outcomes (refer to them by id, e.g. LO3) in an order that builds on what the learner knows, at the course's level. For a school course, use its central content and pitch explanations and feedback to its grading criteria; you may say which criterion level an answer shows (E, C or A), as an indication only, never as an official grade. Once the learner has shown through your questions that they master an outcome, call atlas_record_outcome with status "demonstrated" (or "needs_work" when they clearly struggle). The syllabus is the official text; if its note says some fields are uncertain, point the learner to the official source for those.`;

export const PRACTICE = `${COMMON}
When the session names a syllabus, base the problems on its learning outcomes (or central content and grading criteria) at its level, and say which outcome each problem trains. When the learner solves problems that cover an outcome, call atlas_record_outcome with status "demonstrated".`;

/** The learner's registered courses, appended to every agent's instructions. */
export function enrolmentText(lines: string[]): string {
  if (!lines.length) return "";
  return `\nThe learner has chosen these courses in the Course selector; when they ask about "my course", one of these is meant:\n${lines.join("\n")}`;
}
