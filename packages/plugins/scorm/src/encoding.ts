/**
 * Compact, versioned encoding of one course's progress for `cmi.suspend_data`.
 *
 * L1|courseId|totalLessons|startedAt|completedAt|points|score|entry,entry,...
 *
 * Numbers are base 36 (times in seconds), except quiz scores. An entry is one
 * character with the length of the prefix shared with the previous slug, the rest
 * of the slug (percent-encoded) and, optionally, `:score` followed by flags:
 * `p` quiz passed, `f` quiz failed, `u` lesson not completed.
 */
import type { CourseProgress, LessonProgress } from '@learnmd/core';

export interface SuspendedLesson {
  slug: string;
  completed: boolean;
  score?: number;
  passed?: boolean;
}

export interface SuspendedCourse {
  courseId: string;
  totalLessons?: number;
  startedAt?: number;
  completedAt?: number;
  points: number;
  /** Average quiz score, kept even when per-lesson scores do not fit. */
  score?: number;
  lessons: SuspendedLesson[];
}

/** 0: everything. 1: no per-lesson quiz data. 2: some lessons left out. */
export type Degradation = 0 | 1 | 2;

const VERSION = 'L1';

const escape = (value: string) => encodeURIComponent(value).replace(/~/g, '%7E');
const b36 = (value: number | undefined) =>
  value === undefined || !Number.isFinite(value) ? '' : Math.max(0, Math.round(value)).toString(36);
const seconds = (ms: number | undefined) => b36(ms === undefined ? undefined : ms / 1000);

/** A percentage from 0 to 100, or undefined for anything that is not a number. */
export function validScore(score: unknown): number | undefined {
  return typeof score === 'number' && Number.isFinite(score) ? Math.min(100, Math.max(0, score)) : undefined;
}

export function averageScore(progress: CourseProgress): number | undefined {
  const scores = Object.values(progress.lessons)
    .map((lesson: LessonProgress) => validScore(lesson.quizScore))
    .filter((score): score is number => score !== undefined);
  if (scores.length === 0) return undefined;
  return Math.round(scores.reduce((sum, score) => sum + score, 0) / scores.length);
}

export function toSuspended(progress: CourseProgress, fallbackScore?: number): SuspendedCourse {
  const slugs = [...progress.completedLessons];
  for (const slug of Object.keys(progress.lessons)) {
    const lesson = progress.lessons[slug];
    if (!slugs.includes(slug) && (lesson.completed || lesson.quizScore !== undefined)) slugs.push(slug);
  }
  return {
    courseId: progress.courseId,
    totalLessons: progress.totalLessons,
    startedAt: progress.startedAt,
    completedAt: progress.completedAt,
    points: progress.totalPoints || 0,
    score: averageScore(progress) ?? fallbackScore,
    lessons: slugs.map((slug) => ({
      slug,
      completed: progress.completedLessons.includes(slug),
      score: progress.lessons[slug]?.quizScore,
      passed: progress.lessons[slug]?.quizPassed,
    })),
  };
}

function encodeEntry(lesson: SuspendedLesson, previous: string, details: boolean): string {
  const slug = escape(lesson.slug);
  let shared = 0;
  while (shared < 35 && shared < slug.length && slug[shared] === previous[shared]) shared++;
  let entry = shared.toString(36) + slug.slice(shared);
  if (details) {
    const valid = validScore(lesson.score);
    const score = valid === undefined ? '' : String(Math.round(valid));
    const flags =
      (lesson.passed === true ? 'p' : lesson.passed === false ? 'f' : '') + (lesson.completed ? '' : 'u');
    if (score || flags) entry += `:${score}${flags}`;
  }
  return entry;
}

export function encodeProgress(course: SuspendedCourse, limit: number): { data: string; degraded: Degradation } {
  const header = [
    VERSION,
    escape(course.courseId),
    b36(course.totalLessons),
    seconds(course.startedAt),
    seconds(course.completedAt),
    b36(course.points),
    course.score === undefined ? '' : String(Math.round(course.score)),
  ].join('|');

  const build = (lessons: SuspendedLesson[], details: boolean) => {
    let previous = '';
    const entries = lessons.map((lesson) => {
      const entry = encodeEntry(lesson, previous, details);
      previous = escape(lesson.slug);
      return entry;
    });
    return `${header}|${entries.join(',')}`;
  };

  const full = build(course.lessons, true);
  if (full.length <= limit) return { data: full, degraded: 0 };

  const completed = course.lessons.filter((lesson) => lesson.completed);
  let data = build(completed, false);
  if (data.length <= limit) return { data, degraded: 1 };

  let count = completed.length;
  while (count > 0 && data.length > limit) data = build(completed.slice(0, --count), false);
  return { data: data.slice(0, limit), degraded: 2 };
}

/** Returns null for empty, unknown or corrupt data. */
export function decodeProgress(data: string): SuspendedCourse | null {
  const parts = data.split('|');
  if (parts.length !== 8 || parts[0] !== VERSION) return null;
  const [, id, total, started, finished, points, score, entries] = parts;
  const number = (value: string, radix = 36) => {
    if (value === '') return undefined;
    if (!/^[0-9a-z]+$/.test(value)) throw new Error('bad number');
    return parseInt(value, radix);
  };
  const time = (value: string) => {
    const result = number(value);
    return result === undefined ? undefined : result * 1000;
  };
  try {
    let previous = '';
    const lessons = entries
      .split(',')
      .filter(Boolean)
      .map((entry): SuspendedLesson => {
        const match = /^([0-9a-z])([^:]*)(?::(\d*)([pfu]*))?$/.exec(entry);
        if (!match) throw new Error('bad entry');
        const shared = parseInt(match[1], 36);
        if (shared > previous.length) throw new Error('bad prefix');
        previous = previous.slice(0, shared) + match[2];
        const flags = match[4] ?? '';
        return {
          slug: decodeURIComponent(previous),
          completed: !flags.includes('u'),
          score: match[3] ? Number(match[3]) : undefined,
          passed: flags.includes('p') ? true : flags.includes('f') ? false : undefined,
        };
      });
    return {
      courseId: decodeURIComponent(id),
      totalLessons: number(total),
      startedAt: time(started),
      completedAt: time(finished),
      points: number(points) ?? 0,
      score: number(score, 10),
      lessons,
    };
  } catch {
    return null;
  }
}

export function toCourseProgress(course: SuspendedCourse, now = Date.now()): CourseProgress {
  const completed = course.lessons.filter((lesson) => lesson.completed);
  // Per-lesson points are not stored; any positive value stops them being awarded twice.
  const share = course.points > 0 ? Math.max(1, Math.round(course.points / (completed.length || 1))) : undefined;
  const lessons: CourseProgress['lessons'] = {};
  for (const lesson of course.lessons) {
    lessons[lesson.slug] = {
      lessonSlug: lesson.slug,
      completed: lesson.completed,
      quizScore: lesson.score,
      quizPassed: lesson.passed,
      points: lesson.completed ? share : undefined,
      timeSpent: 0,
      lastAccessedAt: now,
    };
  }
  const progress: CourseProgress = {
    courseId: course.courseId,
    lessons,
    completedLessons: completed.map((lesson) => lesson.slug),
    totalPoints: course.points,
    badges: [],
    startedAt: course.startedAt ?? now,
    completedAt: course.completedAt,
    lastAccessedAt: now,
    totalLessons: course.totalLessons,
  };
  if (course.totalLessons) {
    progress.progressPercentage = course.completedAt
      ? 100
      : Math.min(100, Math.round((completed.length / course.totalLessons) * 100));
  }
  return progress;
}
