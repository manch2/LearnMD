import type { TranslatedString } from '../types';

/**
 * A course can be planned in full and written little by little, possibly by
 * different agents. The plan lives in `learnmd.json` under `plan` and keeps the
 * state another agent needs to resume without rereading everything.
 */
export type LessonStatus = 'planned' | 'draft' | 'ready';

export const LESSON_STATUSES: readonly LessonStatus[] = ['planned', 'draft', 'ready'];

export interface PlannedLesson {
  slug: string;
  title: string | TranslatedString;
  status: LessonStatus;
  objective?: string;
  /** What the lesson ended up teaching. Written when it becomes ready. */
  summary?: string;
  keyTerms?: string[];
  /** Concrete details later lessons must not contradict: names, values, open questions. */
  facts?: string[];
  dependsOn?: string[];
  notes?: string;
  updatedAt?: string;
}

export interface CoursePlan {
  version: 1;
  objective?: string;
  audience?: string;
  /** Decisions already taken that later lessons must respect. */
  decisions: string[];
  /** Agreed terms, so every lesson names things the same way. */
  glossary: Record<string, string>;
  /** Languages every lesson is written in. */
  languages?: string[];
  /** Words of prose per lesson, without frontmatter, code, quizzes or link lists. */
  lessonWords?: { min?: number; max?: number };
  /** Parts every lesson must have, in order, for example "Para profundizar". */
  lessonOutline?: string[];
  lessons: PlannedLesson[];
}

export interface PlanSummary {
  total: number;
  planned: number;
  draft: number;
  ready: number;
  percent: number;
  next: string | null;
}

export interface LessonContext {
  course: Pick<CoursePlan, 'objective' | 'audience' | 'languages' | 'lessonWords' | 'lessonOutline'>;
  decisions: string[];
  glossary: Record<string, string>;
  lesson: PlannedLesson;
  previous: Array<Pick<PlannedLesson, 'slug' | 'title' | 'summary' | 'keyTerms' | 'facts'>>;
  upcoming: Array<Pick<PlannedLesson, 'slug' | 'title'>>;
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const strings = (value: unknown): string[] | undefined =>
  Array.isArray(value) ? value.map(String) : undefined;

/** Read a plan from untrusted JSON. Returns null when the course has no plan. */
export function normalizePlan(raw: unknown): CoursePlan | null {
  if (!isRecord(raw) || !Array.isArray(raw.lessons)) return null;
  const lessons = raw.lessons
    .filter((item): item is Record<string, unknown> => isRecord(item) && typeof item.slug === 'string')
    .map(
      (item) =>
        ({
          ...item,
          title: item.title ?? item.slug,
          status: LESSON_STATUSES.includes(item.status as LessonStatus) ? item.status : 'planned',
          dependsOn: strings(item.dependsOn),
          keyTerms: strings(item.keyTerms),
          facts: strings(item.facts),
        }) as PlannedLesson
    );
  return {
    ...raw,
    version: 1,
    decisions: Array.isArray(raw.decisions) ? raw.decisions.map(String) : [],
    glossary: isRecord(raw.glossary) ? (raw.glossary as Record<string, string>) : {},
    languages: strings(raw.languages),
    lessonOutline: strings(raw.lessonOutline),
    lessonWords: isRecord(raw.lessonWords) ? (raw.lessonWords as CoursePlan['lessonWords']) : undefined,
    lessons,
  };
}

/** Lessons outside a plan count as ready, so existing courses keep working. */
export function getLessonStatus(plan: CoursePlan | null | undefined, slug: string): LessonStatus {
  return plan?.lessons.find((lesson) => lesson.slug === slug)?.status ?? 'ready';
}

/** Drafts are finished first; a planned lesson waits for its dependencies. */
export function getNextLesson(plan: CoursePlan): PlannedLesson | null {
  const draft = plan.lessons.find((lesson) => lesson.status === 'draft');
  if (draft) return draft;
  const known = new Map(plan.lessons.map((lesson) => [lesson.slug, lesson.status]));
  return (
    plan.lessons.find(
      (lesson) =>
        lesson.status === 'planned' &&
        (lesson.dependsOn ?? []).every((slug) => (known.get(slug) ?? 'ready') === 'ready')
    ) ?? null
  );
}

export function summarizePlan(plan: CoursePlan): PlanSummary {
  const count = (status: LessonStatus) => plan.lessons.filter((l) => l.status === status).length;
  const total = plan.lessons.length;
  const ready = count('ready');
  return {
    total,
    planned: count('planned'),
    draft: count('draft'),
    ready,
    percent: total === 0 ? 0 : Math.round((ready / total) * 100),
    next: getNextLesson(plan)?.slug ?? null,
  };
}

/** Everything an agent needs to write one lesson, and nothing else. */
export function buildLessonContext(plan: CoursePlan, slug: string): LessonContext | null {
  const index = plan.lessons.findIndex((lesson) => lesson.slug === slug);
  if (index === -1) return null;
  const course: LessonContext['course'] = {};
  if (plan.objective) course.objective = plan.objective;
  if (plan.audience) course.audience = plan.audience;
  if (plan.languages) course.languages = plan.languages;
  if (plan.lessonWords) course.lessonWords = plan.lessonWords;
  if (plan.lessonOutline) course.lessonOutline = plan.lessonOutline;
  return {
    course,
    decisions: plan.decisions,
    glossary: plan.glossary,
    lesson: plan.lessons[index],
    previous: plan.lessons
      .filter((lesson, i) => i !== index && lesson.status === 'ready')
      .map(({ slug: s, title, summary, keyTerms, facts }) => ({
        slug: s,
        title,
        summary,
        keyTerms,
        facts,
      })),
    upcoming: plan.lessons
      .slice(index + 1)
      .filter((lesson) => lesson.status !== 'ready')
      .map(({ slug: s, title }) => ({ slug: s, title })),
  };
}

/** Sort by plan order; lessons outside the plan go last in their current order. */
export function orderByPlan<T extends { slug: string }>(
  plan: CoursePlan | null | undefined,
  items: T[]
): T[] {
  if (!plan) return items;
  const position = new Map(plan.lessons.map((lesson, i) => [lesson.slug, i]));
  const at = (item: T) => position.get(item.slug) ?? Number.MAX_SAFE_INTEGER;
  return [...items].sort((a, b) => at(a) - at(b));
}
