import { access } from 'fs/promises';
import { join } from 'path';
import {
  buildLessonContext,
  getNextLesson,
  normalizePlan,
  summarizePlan,
  type PlanSummary,
  type CoursePlan,
  type LessonContext,
  type PlannedLesson,
} from '@learnmd/core';
import {
  assertSafeName,
  courseDir,
  configLessons,
  lessonFile,
  lessonPath,
  listCourses,
  listLessonSlugs,
  readCourseConfig,
  requireCourse,
  requirePlan,
  savePlan,
} from './course.js';
import { CliError } from './errors.js';
import { projectLanguages } from './project.js';
import { validateCourse, type Issue } from './validate.js';

export interface CourseStatus extends Partial<PlanSummary> {
  course: string;
  hasPlan: boolean;
  /** Lessons that should have a file and do not. Planned lessons are not expected to. */
  missingFiles: string[];
  /** Files the plan (or, without one, the `lessons` array) does not list. */
  unplannedFiles: string[];
}

export async function courseStatus(root: string, course: string): Promise<CourseStatus> {
  const config = await requireCourse(root, course);
  const plan = normalizePlan(config.plan);
  const files = await listLessonSlugs(root, course);
  const expected = plan
    ? plan.lessons.filter((l) => l.status !== 'planned').map((l) => l.slug)
    : configLessons(config);
  const listed = new Set(plan ? plan.lessons.map((l) => l.slug) : expected);
  return {
    course,
    hasPlan: !!plan,
    ...(plan ? summarizePlan(plan) : {}),
    missingFiles: expected.filter((slug) => !files.includes(slug)),
    unplannedFiles: files.filter((slug) => !listed.has(slug)),
  };
}

export async function projectStatus(root: string, course?: string): Promise<CourseStatus[]> {
  if (course) return [await courseStatus(root, course)];
  const statuses: CourseStatus[] = [];
  for (const name of await listCourses(root)) {
    if (await readCourseConfig(root, name)) statuses.push(await courseStatus(root, name));
  }
  return statuses;
}

/** Just enough to write a valid lesson; sent with every `next`, so keep it short. */
export function authoringReference(plan: CoursePlan, languages?: string[]): string {
  const { min, max } = plan.lessonWords ?? {};
  const length = min && max ? `${min}-${max}` : max ? `at most ${max}` : `at least ${min ?? 120}`;
  const written = languages?.length
    ? `Write every text in: ${languages.join(', ')}${
        languages.length > 1 ? ` (one <${languages.join('>, <')}> child per language inside <Title>/<Paragraph>)` : ''
      }.`
    : "Write in the course's language.";
  const outline = plan.lessonOutline?.length ? `\nRequired headings, in order: ${plan.lessonOutline.join(' | ')}.` : '';
  return `MDX file, no imports. Frontmatter: title, description, duration ("10 minutes"). Plain Markdown is fine (tables and > quotes work); components are optional:
<Title level={1-6}>, <Paragraph>
<Callout type="info|warning|tip|danger|success" title?>
<Quiz id questions={[{id,type:"multiple-choice"|"true-false",question,options:[{id,label}],correctAnswer:optionId,explanation?}]}/>
<VideoEmbed provider="youtube|vimeo|onedrive|googledrive|custom" id|url/>
<Progress value={0-100}/>
A literal < or { in text breaks MDX: write \\< \\{ or put it in \`code\`.
Lesson links: /courses/<course>/<slug>.
${written}
Length: ${length} words of prose (frontmatter, code, quizzes, link lists and repeated translations do not count).${outline}`;
}

export const DEFAULT_MAX_CHARS = 8000;
const RECENT_LESSONS = 3;

type Previous = LessonContext['previous'][number] & { short?: boolean };

const firstSentence = (text: string | undefined) =>
  text === undefined ? undefined : (/^[\s\S]*?[.!?](?=\s|$)/.exec(text.trim())?.[0] ?? text.trim()).slice(0, 200);

/**
 * Shorten the oldest lessons until the output fits. Direct dependencies and the
 * latest lessons keep their full notes.
 */
function fitBudget<T extends LessonContext>(output: T, plan: CoursePlan, maxChars: number, note: string) {
  const size = (value: unknown) => JSON.stringify(value).length;
  if (size(output) <= maxChars) return output;

  const position = new Map(plan.lessons.map((l, i) => [l.slug, i]));
  const target = position.get(output.lesson.slug)!;
  const before = output.previous.filter((l) => position.get(l.slug)! < target);
  const keep = new Set([...(output.lesson.dependsOn ?? []), ...before.slice(-RECENT_LESSONS).map((l) => l.slug)]);
  const previous: Previous[] = [...output.previous];
  const trimmed = { shortened: 0, titleOnly: 0, note };
  const result = { ...output, previous, trimmed };

  for (let i = 0; i < previous.length && size(result) > maxChars; i++) {
    if (keep.has(previous[i].slug)) continue;
    const { slug, title, summary } = previous[i];
    previous[i] = { slug, title, summary: firstSentence(summary), short: true };
    trimmed.shortened++;
  }
  // Very long courses: the oldest keep only their title.
  for (let i = 0; i < previous.length && size(result) > maxChars; i++) {
    if (keep.has(previous[i].slug)) continue;
    previous[i] = { slug: previous[i].slug, title: previous[i].title, short: true };
    trimmed.shortened--;
    trimmed.titleOnly++;
  }
  if (size(result) > maxChars) result.upcoming = result.upcoming.slice(0, RECENT_LESSONS);
  return result;
}

export interface NextOptions {
  slug?: string;
  maxChars?: number;
  /** How the CLI was invoked, for the commands suggested in the output. */
  command?: string;
}

export async function nextLesson(root: string, course: string, options: NextOptions = {}) {
  const { plan } = await requirePlan(root, course);
  const { slug, maxChars = DEFAULT_MAX_CHARS, command = 'learnmd' } = options;
  const target = slug ?? getNextLesson(plan)?.slug;
  if (!target) {
    const status = new Map(plan.lessons.map((l) => [l.slug, l.status]));
    const blocked = plan.lessons
      .filter((l) => l.status !== 'ready')
      .map((l) => ({
        slug: l.slug,
        waitingOn: (l.dependsOn ?? []).filter((dep) => (status.get(dep) ?? 'ready') !== 'ready'),
      }));
    if (blocked.length) return { courseId: course, lesson: null, reason: 'blocked' as const, blocked };
    const overview = await exists(join(courseDir(root, course), 'overview.mdx'));
    return {
      courseId: course,
      lesson: null,
      reason: 'complete' as const,
      ...(overview ? {} : { overview: `Missing: write courses/${course}/overview.mdx to introduce the course.` }),
    };
  }

  const context = buildLessonContext(plan, target);
  if (!context) throw new CliError('LESSON_NOT_FOUND', `"${target}" is not in the plan of "${course}"`);
  const output = {
    courseId: course,
    ...context,
    file: lessonFile(course, target),
    fileExists: await exists(lessonPath(root, course, target)),
    authoring: authoringReference(plan, plan.languages ?? (await projectLanguages(root))),
    whenDone: `${command} done ${course} ${target} --summary "<statements later lessons can rely on, not a list of topics>" --fact "<name, value or open question>" --term "name=definition"`,
  };
  return fitBudget(
    output,
    plan,
    maxChars,
    `Older lessons are shortened. Full notes of one: ${command} next ${course} --lesson-context <slug>`
  );
}

async function exists(path: string): Promise<boolean> {
  try {
    await access(path);
    return true;
  } catch {
    return false;
  }
}

/** Everything stored about one lesson, for when `next` shortened it. */
export async function lessonNotes(root: string, course: string, slug: string) {
  const { plan } = await requirePlan(root, course);
  const notes = plan.lessons.find((l) => l.slug === slug);
  if (!notes) throw new CliError('LESSON_NOT_FOUND', `"${slug}" is not in the plan of "${course}"`);
  return { courseId: course, notes };
}

async function updateLesson(
  root: string,
  course: string,
  slug: string,
  change: (lesson: PlannedLesson, plan: CoursePlan) => void,
  decisions: string[] = []
) {
  const { config, plan } = await requirePlan(root, course);
  const lesson = plan.lessons.find((l) => l.slug === slug);
  if (!lesson) throw new CliError('LESSON_NOT_FOUND', `"${slug}" is not in the plan of "${course}"`);
  change(lesson, plan);
  lesson.updatedAt = new Date().toISOString();
  plan.decisions = [...new Set([...plan.decisions, ...decisions])];
  await savePlan(root, course, config, plan);
  return { course, lesson, progress: summarizePlan(plan) };
}

export async function startLesson(root: string, course: string, slug: string) {
  assertSafeName(slug, 'lesson');
  return updateLesson(root, course, slug, (lesson) => {
    lesson.status = 'draft';
  });
}

/** `name=definition` also feeds the glossary; a bare `name` is only a key term. */
export function parseTerm(term: string): { name: string; definition?: string } {
  const at = term.indexOf('=');
  if (at === -1) return { name: term.trim() };
  return { name: term.slice(0, at).trim(), definition: term.slice(at + 1).trim() || undefined };
}

/** Add definitions to the glossary without ever replacing an agreed one. */
function addToGlossary(plan: CoursePlan, terms: ReturnType<typeof parseTerm>[]) {
  const added: Record<string, string> = {};
  const conflicts: Array<{ name: string; kept: string }> = [];
  for (const { name, definition } of terms) {
    if (!definition) continue;
    const existing = Object.keys(plan.glossary).find((key) => key.toLowerCase() === name.toLowerCase());
    if (existing === undefined) plan.glossary[name] = added[name] = definition;
    else if (plan.glossary[existing] !== definition) conflicts.push({ name: existing, kept: plan.glossary[existing] });
  }
  return { added, conflicts };
}

export interface DoneInput {
  summary?: string;
  terms?: string[];
  facts?: string[];
  decisions?: string[];
}

export async function completeLesson(root: string, course: string, slug: string, input: DoneInput) {
  const summary = input.summary?.trim();
  if (!summary) throw new CliError('SUMMARY_REQUIRED', 'Pass --summary with what the lesson teaches');
  const { plan } = await requirePlan(root, course);
  if (!plan.lessons.some((l) => l.slug === slug)) {
    throw new CliError('LESSON_NOT_FOUND', `"${slug}" is not in the plan of "${course}"`);
  }
  const report = await validateCourse(root, course, { lesson: slug });
  if (!report.ok) {
    throw new CliError('VALIDATION_FAILED', `Lesson "${slug}" has ${report.errors} error(s); it was not marked ready`, {
      issues: report.issues,
    });
  }
  const terms = (input.terms ?? []).map(parseTerm).filter((term) => term.name);
  const facts = (input.facts ?? []).map((fact) => fact.trim()).filter(Boolean);
  let glossary: ReturnType<typeof addToGlossary> = { added: {}, conflicts: [] };
  const result = await updateLesson(
    root,
    course,
    slug,
    (lesson, current) => {
      lesson.status = 'ready';
      lesson.summary = summary;
      if (terms.length) lesson.keyTerms = [...new Set(terms.map((term) => term.name))];
      if (facts.length) lesson.facts = facts;
      glossary = addToGlossary(current, terms);
    },
    input.decisions
  );
  const glossaryWarnings: Issue[] = glossary.conflicts.map(({ name, kept }) => ({
    code: 'GLOSSARY_CONFLICT',
    severity: 'warning',
    lesson: slug,
    file: `courses/${course}/learnmd.json`,
    message: `The glossary already defines "${name}" as "${kept}"; it was kept`,
    hint: 'Use the agreed definition in the lesson, or change it with `plan`',
  }));
  // Echo what is now on record, so the author can see it without reading the file.
  const stored = {
    summary,
    keyTerms: result.lesson.keyTerms ?? [],
    facts: result.lesson.facts ?? [],
    glossaryAdded: glossary.added,
    decisions: input.decisions ?? [],
  };
  return { ...result, stored, warnings: [...report.issues, ...glossaryWarnings] };
}
