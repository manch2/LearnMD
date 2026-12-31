import { getLessonStatus, getTranslatedString, normalizePlan, orderByPlan } from '@learnmd/core';

export interface OutlineLesson {
  slug: string;
  title: string;
  /** False for planned or draft lessons, which are listed as coming soon. */
  ready: boolean;
}

interface LessonFile {
  slug: string;
  frontmatter?: Record<string, unknown>;
}

/**
 * The lessons of a course in display order, merging the lesson files with the
 * course plan (or, without a plan, the `lessons` list of the course config).
 */
export function buildCourseOutline(
  files: LessonFile[],
  courseConfig: unknown,
  language: string
): OutlineLesson[] {
  const config = courseConfig as { plan?: unknown; lessons?: unknown } | undefined;
  const plan = normalizePlan(config?.plan);
  const translated = (value: unknown) =>
    value ? getTranslatedString(value as Record<string, string>, language) : '';

  const entries: OutlineLesson[] = files.map((file) => ({
    slug: file.slug,
    title:
      translated(file.frontmatter?.title) ||
      translated(plan?.lessons.find((lesson) => lesson.slug === file.slug)?.title) ||
      file.slug,
    ready: getLessonStatus(plan, file.slug) === 'ready',
  }));

  if (plan) {
    const known = new Set(entries.map((entry) => entry.slug));
    for (const lesson of plan.lessons) {
      if (known.has(lesson.slug)) continue;
      known.add(lesson.slug);
      entries.push({ slug: lesson.slug, title: translated(lesson.title) || lesson.slug, ready: false });
    }
    return orderByPlan(plan, entries);
  }

  const listed = Array.isArray(config?.lessons)
    ? config.lessons.filter((item): item is string => typeof item === 'string')
    : [];
  if (listed.length === 0) return entries;
  const position = new Map(listed.map((slug, index) => [slug, index]));
  const at = (entry: OutlineLesson) => position.get(entry.slug) ?? Number.MAX_SAFE_INTEGER;
  return [...entries].sort((a, b) => at(a) - at(b));
}

/** The configured course title or, failing that, the slug made readable. */
export function courseDisplayTitle(courseId: string, courseConfig: unknown, language: string): string {
  const title = (courseConfig as { title?: unknown } | undefined)?.title;
  if (title) {
    const translated = getTranslatedString(title as Record<string, string>, language);
    if (translated) return translated;
  }
  const words = courseId.replace(/[-_]+/g, ' ');
  return words.charAt(0).toUpperCase() + words.slice(1);
}
