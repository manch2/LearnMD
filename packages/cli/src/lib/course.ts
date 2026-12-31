import { readdir, readFile, writeFile } from 'fs/promises';
import { join } from 'path';
import { normalizePlan, type CoursePlan } from '@learnmd/core';
import { CliError } from './errors.js';

/** Same order in every language and machine, unlike `localeCompare`. */
const byCode = (a: string, b: string) => Number(a > b) - Number(a < b);

export type CourseConfig = Record<string, unknown> & { lessons?: unknown; plan?: unknown };

export const courseDir = (root: string, course: string) => join(root, 'courses', course);
export const configPath = (root: string, course: string) => join(courseDir(root, course), 'learnmd.json');
export const lessonPath = (root: string, course: string, slug: string) =>
  join(courseDir(root, course), 'lessons', `${slug}.mdx`);
export const lessonFile = (course: string, slug: string) => `courses/${course}/lessons/${slug}.mdx`;

/** Course and lesson names become file paths, so they must not escape the course folder. */
export function assertSafeName(name: string, kind: 'course' | 'lesson'): void {
  if (/[\\/]/.test(name) || name === '' || name === '.' || name === '..') {
    throw new CliError('INVALID_NAME', `Invalid ${kind} name: "${name}"`);
  }
}

const isMissing = (error: unknown) => (error as NodeJS.ErrnoException)?.code === 'ENOENT';

export async function readCourseConfig(root: string, course: string): Promise<CourseConfig | null> {
  let text: string;
  try {
    text = await readFile(configPath(root, course), 'utf-8');
  } catch (error) {
    if (isMissing(error)) return null;
    throw error;
  }
  try {
    const parsed = JSON.parse(text.replace(/^\uFEFF/, ''));
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) throw new Error('not an object');
    return parsed as CourseConfig;
  } catch (error) {
    throw new CliError(
      'INVALID_COURSE_CONFIG',
      `courses/${course}/learnmd.json is not valid JSON: ${(error as Error).message}`
    );
  }
}

export async function writeCourseConfig(root: string, course: string, config: CourseConfig): Promise<void> {
  await writeFile(configPath(root, course), JSON.stringify(config, null, 2));
}

export async function listLessonSlugs(root: string, course: string): Promise<string[]> {
  try {
    const files = await readdir(join(courseDir(root, course), 'lessons'));
    return files
      .filter((file) => file.endsWith('.mdx'))
      .map((file) => file.slice(0, -'.mdx'.length))
      .sort(byCode);
  } catch (error) {
    if (isMissing(error)) return [];
    throw error;
  }
}

export async function listCourses(root: string): Promise<string[]> {
  try {
    const entries = await readdir(join(root, 'courses'), { withFileTypes: true });
    return entries
      .filter((entry) => entry.isDirectory())
      .map((entry) => entry.name)
      .sort(byCode);
  } catch (error) {
    if (isMissing(error)) return [];
    throw error;
  }
}

export const configLessons = (config: CourseConfig): string[] =>
  Array.isArray(config.lessons) ? config.lessons.filter((s): s is string => typeof s === 'string') : [];

/**
 * The `lessons` array lists the lessons that have files: plan order first, then
 * the rest in the order they already had, then new files alphabetically.
 */
export function orderLessons(plan: CoursePlan | null, previous: string[], files: string[]): string[] {
  const available = new Set(files);
  const ordered = [...(plan?.lessons.map((l) => l.slug) ?? []), ...previous, ...files];
  return [...new Set(ordered)].filter((slug) => available.has(slug));
}

export async function requireCourse(root: string, course: string): Promise<CourseConfig> {
  assertSafeName(course, 'course');
  const config = await readCourseConfig(root, course);
  if (!config) throw new CliError('COURSE_NOT_FOUND', `courses/${course}/learnmd.json does not exist`);
  return config;
}

export async function requirePlan(
  root: string,
  course: string
): Promise<{ config: CourseConfig; plan: CoursePlan }> {
  const config = await requireCourse(root, course);
  const plan = normalizePlan(config.plan);
  if (!plan) {
    throw new CliError('NO_PLAN', `Course "${course}" has no plan. Create one with: learnmd plan ${course} --file plan.json`);
  }
  return { config, plan };
}

/** Persist the plan and keep the legacy `lessons` array in step with it. */
export async function savePlan(
  root: string,
  course: string,
  config: CourseConfig,
  plan: CoursePlan
): Promise<void> {
  const files = await listLessonSlugs(root, course);
  config.lessons = orderLessons(plan, configLessons(config), files);
  config.plan = plan;
  await writeCourseConfig(root, course, config);
}
