import { mkdir, writeFile } from 'fs/promises';
import { join } from 'path';
import {
  LESSON_STATUSES,
  normalizePlan,
  type CoursePlan,
  type LessonStatus,
  type PlannedLesson,
} from '@learnmd/core';
import { getCourseConfig } from '../commands/create.js';
import {
  assertSafeName,
  courseDir,
  listLessonSlugs,
  readCourseConfig,
  savePlan,
  type CourseConfig,
} from './course.js';
import { CliError } from './errors.js';

const KEBAB = /^[a-z0-9]+(-[a-z0-9]+)*$/;
const COURSE_FIELDS = ['title', 'description', 'author', 'difficulty', 'estimatedTime'] as const;

type Raw = Record<string, unknown>;

const isRecord = (value: unknown): value is Raw =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const invalid = (message: string) => new CliError('INVALID_PLAN', message);

const isEmpty = (value: unknown) =>
  value === undefined || value === null || value === '' || (Array.isArray(value) && value.length === 0);

export interface PlanInput {
  objective?: string;
  audience?: string;
  decisions?: string[];
  glossary?: Record<string, string>;
  languages?: string[];
  lessonWords?: { min?: number; max?: number };
  lessonOutline?: string[];
  lessons: Array<Partial<PlannedLesson> & { slug: string }>;
  /** Course metadata, applied only where learnmd.json does not have it yet. */
  course: Raw;
}

function parseStrings(value: unknown, key: string, pattern: RegExp): string[] | undefined {
  if (value === undefined) return undefined;
  if (!Array.isArray(value) || !value.every((v) => typeof v === 'string' && pattern.test(v))) {
    throw invalid(`"${key}" must be an array of ${key === 'languages' ? 'language codes such as "es"' : 'non-empty strings'}`);
  }
  return value as string[];
}

function parseLessonWords(value: unknown): PlanInput['lessonWords'] {
  if (value === undefined) return undefined;
  const count = (n: unknown) => n === undefined || (Number.isInteger(n) && (n as number) > 0);
  if (!isRecord(value) || !count(value.min) || !count(value.max) || (value.min === undefined && value.max === undefined)) {
    throw invalid('"lessonWords" must be { "min"?: positive integer, "max"?: positive integer }');
  }
  if (value.min !== undefined && value.max !== undefined && (value.min as number) > (value.max as number)) {
    throw invalid('"lessonWords.min" is greater than "lessonWords.max"');
  }
  return value as PlanInput['lessonWords'];
}

export function parsePlanInput(text: string): PlanInput {
  let data: unknown;
  try {
    data = JSON.parse(text.replace(/^\uFEFF/, ''));
  } catch (error) {
    throw invalid(`Plan is not valid JSON: ${(error as Error).message}`);
  }
  if (!isRecord(data)) throw invalid('Plan must be a JSON object');
  const source = isRecord(data.plan) ? data.plan : data;
  if (!Array.isArray(source.lessons)) throw invalid('Plan needs a "lessons" array');

  const seen = new Set<string>();
  const lessons = source.lessons.map((item: unknown, index: number) => {
    if (!isRecord(item) || typeof item.slug !== 'string') throw invalid(`lessons[${index}] needs a "slug"`);
    const { slug } = item;
    if (!KEBAB.test(slug)) throw new CliError('INVALID_SLUG', `Lesson slug "${slug}" is not kebab-case`);
    if (seen.has(slug)) throw new CliError('DUPLICATE_SLUG', `Lesson slug "${slug}" appears more than once`);
    seen.add(slug);
    if (item.status !== undefined && !LESSON_STATUSES.includes(item.status as LessonStatus)) {
      throw invalid(`Lesson "${slug}" has an unknown status "${String(item.status)}"`);
    }
    for (const key of ['dependsOn', 'keyTerms', 'facts'] as const) {
      const value = item[key];
      if (value !== undefined && !(Array.isArray(value) && value.every((v) => typeof v === 'string'))) {
        throw invalid(`Lesson "${slug}": "${key}" must be an array of strings`);
      }
    }
    return item as Partial<PlannedLesson> & { slug: string };
  });

  const course: Raw = {};
  for (const field of COURSE_FIELDS) if (data[field] !== undefined) course[field] = data[field];

  return {
    course,
    lessons,
    languages: parseStrings(source.languages, 'languages', /^[A-Za-z]{2,3}(-[A-Za-z0-9]+)*$/),
    lessonOutline: parseStrings(source.lessonOutline, 'lessonOutline', /\S/),
    lessonWords: parseLessonWords(source.lessonWords),
    objective: typeof source.objective === 'string' ? source.objective : undefined,
    audience: typeof source.audience === 'string' ? source.audience : undefined,
    decisions: Array.isArray(source.decisions) ? source.decisions.map(String) : undefined,
    glossary: isRecord(source.glossary) ? (source.glossary as Record<string, string>) : undefined,
  };
}

const rank = (status: LessonStatus) => LESSON_STATUSES.indexOf(status);

function mergeLesson(
  existing: PlannedLesson | undefined,
  incoming: Partial<PlannedLesson> & { slug: string },
  force: boolean
): PlannedLesson {
  if (!existing || force) {
    return { ...incoming, title: incoming.title ?? existing?.title ?? incoming.slug, status: incoming.status ?? 'planned' };
  }
  const merged: PlannedLesson = { ...existing, ...incoming } as PlannedLesson;
  if (existing.status !== 'planned') {
    if (!incoming.status || rank(incoming.status) < rank(existing.status)) merged.status = existing.status;
    for (const key of ['summary', 'keyTerms', 'facts', 'updatedAt'] as const) {
      if (isEmpty(incoming[key]) && existing[key] !== undefined) Object.assign(merged, { [key]: existing[key] });
    }
  }
  return merged;
}

export function mergePlan(existing: CoursePlan | null, input: PlanInput, force = false): CoursePlan {
  const known = new Map((existing?.lessons ?? []).map((l) => [l.slug, l]));
  const incoming = new Map(input.lessons.map((l) => [l.slug, mergeLesson(known.get(l.slug), l, force)]));
  // A file that lists every known lesson defines the order; a partial one keeps the current order.
  const complete = [...known.keys()].every((slug) => incoming.has(slug));
  const order = complete ? [...incoming.keys()] : [...new Set([...known.keys(), ...incoming.keys()])];

  const decisions = force && input.decisions ? input.decisions : [...(existing?.decisions ?? []), ...(input.decisions ?? [])];
  const plan: CoursePlan = {
    ...(existing ?? {}),
    version: 1,
    decisions: [...new Set(decisions)],
    glossary: { ...(existing?.glossary ?? {}), ...(input.glossary ?? {}) },
    lessons: order.map((slug) => incoming.get(slug) ?? (known.get(slug) as PlannedLesson)),
  };
  if (input.objective !== undefined) plan.objective = input.objective;
  if (input.audience !== undefined) plan.audience = input.audience;
  if (input.languages !== undefined) plan.languages = input.languages;
  if (input.lessonWords !== undefined) plan.lessonWords = input.lessonWords;
  if (input.lessonOutline !== undefined) plan.lessonOutline = input.lessonOutline;
  return plan;
}

export function assertDependencies(plan: CoursePlan, fileSlugs: string[] = []): void {
  const byslug = new Map(plan.lessons.map((l) => [l.slug, l]));
  const files = new Set(fileSlugs);
  for (const lesson of plan.lessons) {
    for (const dep of lesson.dependsOn ?? []) {
      if (!byslug.has(dep) && !files.has(dep)) {
        throw new CliError('UNKNOWN_DEPENDENCY', `Lesson "${lesson.slug}" depends on unknown lesson "${dep}"`);
      }
    }
  }
  const state = new Map<string, 'visiting' | 'done'>();
  const visit = (slug: string, trail: string[]) => {
    if (state.get(slug) === 'done') return;
    if (state.get(slug) === 'visiting') {
      const cycle = [...trail.slice(trail.indexOf(slug)), slug].join(' -> ');
      throw new CliError('DEPENDENCY_CYCLE', `Dependency cycle: ${cycle}`);
    }
    state.set(slug, 'visiting');
    for (const dep of byslug.get(slug)?.dependsOn ?? []) visit(dep, [...trail, slug]);
    state.set(slug, 'done');
  };
  for (const lesson of plan.lessons) visit(lesson.slug, []);
}

const titleFromSlug = (slug: string) =>
  slug.split(/[-_]+/).map((word) => word.charAt(0).toUpperCase() + word.slice(1)).join(' ');

/** Plain Markdown from the plan, written only when asked and never over an existing file. */
async function writeOverview(root: string, course: string, title: string, plan: CoursePlan): Promise<boolean> {
  const lessons = plan.lessons
    .map((l, i) => `${i + 1}. ${typeof l.title === 'string' ? l.title : Object.values(l.title)[0]}`)
    .join('\n');
  // MDX reads "<" and "{" as code, so free text from the plan is escaped.
  const body = [`# ${title}`, plan.objective, plan.audience, lessons]
    .filter(Boolean)
    .join('\n\n')
    .replace(/[\\<{]/g, '\\$&');
  try {
    await writeFile(join(courseDir(root, course), 'overview.mdx'), `---\ntitle: ${JSON.stringify(title)}\n---\n\n${body}\n`, {
      flag: 'wx',
    });
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'EEXIST') return false;
    throw error;
  }
}

export async function applyPlan(root: string, course: string, text: string, force = false, overview = false) {
  assertSafeName(course, 'course');
  const input = parsePlanInput(text);
  const current = await readCourseConfig(root, course);
  const existing = current ? normalizePlan(current.plan) : null;
  const plan = mergePlan(existing, input, force);
  assertDependencies(plan, await listLessonSlugs(root, course));

  const title = typeof input.course.title === 'string' ? input.course.title : titleFromSlug(course);
  const config: CourseConfig = current
    ? { ...input.course, ...current }
    : { ...(JSON.parse(getCourseConfig(title)) as Raw), ...input.course };

  await mkdir(join(courseDir(root, course), 'lessons'), { recursive: true });
  await savePlan(root, course, config, plan);
  const shownTitle =
    typeof config.title === 'string' ? config.title : String(Object.values((config.title ?? {}) as Raw)[0] ?? title);
  const overviewCreated = overview && (await writeOverview(root, course, shownTitle, plan));
  return { created: !current, plan, overviewCreated };
}

/** Register a lesson that was just scaffolded. Courses without a plan are left alone. */
export async function markScaffolded(root: string, course: string, slug: string, title: string): Promise<void> {
  const config = await readCourseConfig(root, course);
  const plan = config && normalizePlan(config.plan);
  if (!config || !plan) return;
  const entry = plan.lessons.find((l) => l.slug === slug);
  if (entry) entry.status = 'draft';
  else plan.lessons.push({ slug, title, status: 'draft' });
  await savePlan(root, course, config, plan);
}
