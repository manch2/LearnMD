import { readFile } from 'fs/promises';
import matter from 'gray-matter';
import { normalizePlan, type CoursePlan } from '@learnmd/core';
import { assertSafeName, configLessons, lessonFile, lessonPath, listCourses, listLessonSlugs, requireCourse, readCourseConfig } from './course.js';
import { CliError } from './errors.js';
import { checkLinksStatus, externalLinks, type ExternalLink, type Fetcher } from './links.js';
import { checkOutline, countProse } from './prose.js';
import { lineAt, loadCompiler, maskCode, parseLiteral, scanTags, type MdxCompiler, type Tag } from './mdx.js';

export type Severity = 'error' | 'warning';

export interface Issue {
  code: string;
  severity: Severity;
  lesson: string;
  file: string;
  line?: number;
  message: string;
  hint: string;
}

export interface ValidationReport {
  course: string;
  ok: boolean;
  errors: number;
  warnings: number;
  checked: string[];
  /** Planned lessons that are not written yet and were therefore not checked. */
  skipped: string[];
  mdxCheck: 'compiler' | 'structural';
  /** How to get the full check, when only the structural one was possible. */
  mdxHint?: string;
  /** Words of prose per checked lesson, as compared with `lessonWords`. */
  words: Record<string, number>;
  issues: Issue[];
}

const MIN_WORDS = 30;
const RECOMMENDED_WORDS = 120;
const FULL_MDX_HINT =
  'Only tags and braces were checked. For the full MDX check, add @mdx-js/rollup to the project devDependencies and install them.';

const PLACEHOLDERS = [
  /auto-generated lesson content/i,
  /contenido autogenerado/i,
  /Is this lesson auto-generated\?/i,
];

interface CourseIndex {
  /** Course id to the lesson slugs it declares (files and plan). */
  courses: Map<string, { files: Set<string>; known: Set<string> }>;
}

async function indexCourses(root: string): Promise<CourseIndex> {
  const courses: CourseIndex['courses'] = new Map();
  for (const course of await listCourses(root)) {
    const files = new Set(await listLessonSlugs(root, course));
    const config = await readCourseConfig(root, course).catch(() => null);
    const planned = normalizePlan(config?.plan)?.lessons.map((l) => l.slug) ?? [];
    courses.set(course, { files, known: new Set([...files, ...planned]) });
  }
  return { courses };
}

type Report = (code: string, severity: Severity, message: string, hint: string, line?: number) => void;

function checkFrontmatter(source: string, report: Report): { body: string } {
  const block = /^---[ \t]*\n([\s\S]*?)\n?---[ \t]*(\n|$)/.exec(source);
  if (!block) {
    if (/^---[ \t]*\n/.test(source)) {
      report('INVALID_FRONTMATTER', 'error', 'Frontmatter is not closed', 'Add a "---" line after the frontmatter keys', 1);
    } else {
      report('MISSING_TITLE', 'error', 'Lesson has no frontmatter title', 'Start the file with ---, title: ..., ---', 1);
    }
    return { body: source };
  }
  const body = block[0].replace(/[^\n]/g, ' ') + source.slice(block[0].length);
  let data: Record<string, unknown>;
  try {
    // Passing options disables gray-matter's cache, which would hide a repeated parse error.
    data = matter(source, {}).data;
  } catch (error) {
    const mark = (error as { mark?: { line?: number } }).mark;
    report(
      'INVALID_FRONTMATTER',
      'error',
      `Frontmatter is not valid YAML: ${(error as Error).message.split('\n')[0]}`,
      'Quote values that contain ":" or quotes',
      mark?.line === undefined ? 1 : mark.line + 1
    );
    return { body };
  }
  const title = data.title;
  const hasTitle =
    typeof title === 'string'
      ? title.trim() !== ''
      : typeof title === 'object' && title !== null && Object.values(title).some((v) => String(v ?? '').trim() !== '');
  if (!hasTitle) report('MISSING_TITLE', 'error', 'Frontmatter has no title', 'Add title: (text or { en, es })', 1);

  block[1].split('\n').forEach((line, i) => {
    if (/^\s*(description|en|es):\s*['"]?Description for /.test(line)) {
      report('PLACEHOLDER_TEXT', 'error', 'Scaffold description is still present', 'Write a real description', i + 2);
    }
  });
  return { body };
}

function checkQuizzes(source: string, tags: Tag[], report: Report): void {
  const quizIds = new Set<string>();
  for (const tag of tags.filter((t) => t.name === 'Quiz' && !t.closing)) {
    const line = lineAt(source, tag.start);
    const id = tag.attributes.id?.value;
    if (id && quizIds.has(id)) {
      report('QUIZ_DUPLICATE_ID', 'warning', `Quiz id "${id}" is used twice`, 'Give each quiz its own id', line);
    }
    if (id) quizIds.add(id);

    const attribute = tag.attributes.questions;
    const noQuestions = () =>
      report('QUIZ_NO_QUESTIONS', 'error', 'Quiz has no questions', 'Add questions={[{ id, type, question, options, correctAnswer }]}', line);
    if (!attribute) {
      noQuestions();
      continue;
    }
    const text = source.slice(attribute.start, attribute.start + attribute.value.length);
    const parsed = parseLiteral(text);
    if (!parsed) {
      report('QUIZ_UNREADABLE', 'warning', 'Quiz questions are not a literal array and were not checked', 'Write the questions inline', line);
      continue;
    }
    if (!Array.isArray(parsed.value) || parsed.value.length === 0) {
      noQuestions();
      continue;
    }
    const ids = new Set<unknown>();
    for (const question of parsed.value as Array<Record<string, any>>) {
      const offset = parsed.offsets.get(question);
      const at = offset === undefined ? line : lineAt(source, attribute.start + offset);
      const name = question?.id ?? '?';
      if (!question?.id) {
        report('QUIZ_MISSING_QUESTION_ID', 'error', 'Quiz question has no id', 'Add a unique id such as "q1"', at);
      } else if (ids.has(question.id)) {
        report('QUIZ_DUPLICATE_QUESTION_ID', 'error', `Question id "${name}" is repeated`, 'Make question ids unique in the quiz', at);
      }
      ids.add(question?.id);
      if (question?.type === 'input') continue;
      const options: unknown[] = Array.isArray(question?.options) ? question.options.map((o: any) => o?.id) : [];
      const answers: unknown[] = [question?.correctAnswer].flat();
      if (answers.length === 0 || answers.some((a) => !options.includes(a))) {
        report(
          'QUIZ_INVALID_ANSWER',
          'error',
          `Question "${name}": correctAnswer is not one of the option ids`,
          `Set correctAnswer to one of: ${options.join(', ') || '(add options first)'}`,
          at
        );
      }
    }
  }
}

function checkLinks(
  masked: string,
  tags: Tag[],
  course: string,
  slug: string,
  index: CourseIndex,
  report: Report
): void {
  const links: Array<{ target: string; index: number }> = [];
  for (const match of masked.matchAll(/(?<!!)\[[^[\]\n]*\]\(\s*<?([^)\s>]+)/g)) {
    links.push({ target: match[1], index: match.index! });
  }
  for (const tag of tags) {
    for (const key of ['href', 'to']) {
      const attribute = tag.attributes[key];
      if (attribute && !attribute.expression) links.push({ target: attribute.value, index: tag.start });
    }
  }

  for (const link of links) {
    if (/^([a-z][\w+.-]*:|\/\/|#|\?)/i.test(link.target)) continue;
    const { pathname } = new URL(link.target, `http://local/courses/${course}/${slug}`);
    const route = /^\/courses\/([^/]+)(?:\/([^/]+))?\/?$/.exec(pathname);
    const relative = !link.target.startsWith('/');
    const extension = /\.([A-Za-z0-9]+)$/.exec(route?.[2] ?? pathname)?.[1];
    if (extension && !/^mdx?$/i.test(extension)) continue;
    if (!route) {
      if (relative || pathname.startsWith('/courses/')) {
        report('BROKEN_LESSON_LINK', 'error', `Link "${link.target}" does not point to a lesson`, 'Use /courses/<course>/<lesson>', lineAt(masked, link.index));
      }
      continue;
    }
    const line = lineAt(masked, link.index);
    const targetCourse = decodeURIComponent(route[1]);
    const lesson = route[2] && decodeURIComponent(route[2]).replace(/\.mdx?$/i, '');
    const entry = index.courses.get(targetCourse);
    if (!entry || (lesson && !entry.known.has(lesson))) {
      report('BROKEN_LESSON_LINK', 'error', `Link "${link.target}" points to a lesson or course that does not exist`, 'Use /courses/<course>/<lesson> with an existing slug', line);
    } else if (lesson && extension) {
      report('BROKEN_LESSON_LINK', 'error', `Link "${link.target}" includes a file extension`, `Link to /courses/${targetCourse}/${lesson}`, line);
    } else if (lesson && !entry.files.has(lesson)) {
      report('UNWRITTEN_LESSON_LINK', 'warning', `Link "${link.target}" points to a lesson that is not written yet`, 'Keep it only if the lesson will be written', line);
    }
  }
}

async function checkSyntax(
  source: string,
  body: string,
  problems: Array<{ index: number; message: string }>,
  compiler: MdxCompiler | null,
  report: Report
): Promise<void> {
  const hint = 'Close every tag and brace; escape a literal "<" or "{" with a backslash';
  if (!compiler) {
    for (const problem of problems) report('MDX_SYNTAX', 'error', problem.message, hint, lineAt(source, problem.index));
    return;
  }
  try {
    await compiler(body);
  } catch (error) {
    const failure = error as { line?: number; reason?: string; message: string; place?: any };
    // Unclosed tags carry the position only inside the message, as "(line:column-...)".
    const inMessage = /\((\d+):\d+/.exec(failure.reason ?? failure.message)?.[1];
    const line = failure.line ?? failure.place?.start?.line ?? failure.place?.line ?? (Number(inMessage) || undefined);
    report('MDX_SYNTAX', 'error', failure.reason ?? failure.message, hint, line);
  }
}

async function validateLesson(
  root: string,
  course: string,
  slug: string,
  index: CourseIndex,
  compiler: MdxCompiler | null,
  plan: CoursePlan | null
): Promise<{ issues: Issue[]; words?: number; links: ExternalLink[] }> {
  const file = lessonFile(course, slug);
  const issues: Issue[] = [];
  const report: Report = (code, severity, message, hint, line) => {
    issues.push({ code, severity, lesson: slug, file, ...(line ? { line } : {}), message, hint });
  };

  let source: string;
  try {
    source = (await readFile(lessonPath(root, course, slug), 'utf-8')).replace(/^\uFEFF/, '').replace(/\r\n/g, '\n');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    report('MISSING_FILE', 'error', 'Lesson file does not exist', `Create ${file}`);
    return { issues, links: [] };
  }

  const { body } = checkFrontmatter(source, report);
  const masked = maskCode(body);
  const { tags, problems } = scanTags(masked);

  masked.split('\n').forEach((line, i) => {
    if (PLACEHOLDERS.some((pattern) => pattern.test(line))) {
      report('PLACEHOLDER_TEXT', 'error', 'Scaffold placeholder text is still present', 'Replace it with real lesson content', i + 1);
    }
  });
  await checkSyntax(source, body, problems, compiler, report);
  checkQuizzes(source, tags, report);
  checkLinks(masked, tags, course, slug, index, report);

  const words = countProse(masked, tags, plan?.languages);
  const { min, max } = plan?.lessonWords ?? {};
  const wanted = min ?? Math.min(RECOMMENDED_WORDS, max ?? RECOMMENDED_WORDS);
  if (words < wanted || words < MIN_WORDS) {
    report(
      'LESSON_TOO_SHORT',
      words < MIN_WORDS ? 'error' : 'warning',
      `Lesson has only ${words} words of prose`,
      `Aim for at least ${wanted} words of explanation`
    );
  } else if (max && words > max) {
    report('LESSON_TOO_LONG', 'warning', `Lesson has ${words} words of prose`, `Keep it under ${max} words or split it`);
  }
  if (plan?.lessonOutline?.length) {
    const { missing, unordered } = checkOutline(plan.lessonOutline, body, masked, tags);
    for (const part of missing) {
      report('OUTLINE_PART_MISSING', 'warning', `Required part "${part}" is missing`, `Add a heading "## ${part}"`);
    }
    for (const part of unordered) {
      report('OUTLINE_OUT_OF_ORDER', 'warning', `Part "${part}" is out of order`, `Order: ${plan.lessonOutline.join(', ')}`);
    }
  }
  return { issues, words, links: externalLinks(masked) };
}

export interface ValidateOptions {
  lesson?: string;
  /** Also request every external address; off by default because it needs the network. */
  checkLinks?: boolean;
  fetcher?: Fetcher;
}

export async function validateCourse(
  root: string,
  course: string,
  options: ValidateOptions = {}
): Promise<ValidationReport> {
  const only = options.lesson;
  const config = await requireCourse(root, course);
  const plan = normalizePlan(config.plan);
  const files = await listLessonSlugs(root, course);
  const skipped: string[] = [];
  let targets: string[];

  if (only) {
    assertSafeName(only, 'lesson');
    const known = [...files, ...configLessons(config), ...(plan?.lessons.map((l) => l.slug) ?? [])];
    if (!known.includes(only)) throw new CliError('LESSON_NOT_FOUND', `Course "${course}" has no lesson "${only}"`);
    targets = [only];
  } else {
    const planned = new Set(plan?.lessons.filter((l) => l.status === 'planned').map((l) => l.slug));
    const declared = plan ? plan.lessons.map((l) => l.slug) : configLessons(config);
    targets = [...new Set([...declared, ...files])].filter((slug) => !planned.has(slug));
    skipped.push(...planned);
  }

  const index = await indexCourses(root);
  const compiler = await loadCompiler(root);
  const issues: Issue[] = [];
  const words: Record<string, number> = {};
  const links: Array<ExternalLink & { lesson: string }> = [];
  for (const slug of targets) {
    const result = await validateLesson(root, course, slug, index, compiler, plan);
    issues.push(...result.issues);
    if (result.words !== undefined) words[slug] = result.words;
    links.push(...result.links.map((link) => ({ ...link, lesson: slug })));
  }
  if (options.checkLinks) {
    const failures = await checkLinksStatus(links.map((link) => link.url), options.fetcher);
    for (const { url, line, lesson } of links) {
      const failure = failures.get(url);
      if (!failure) continue;
      issues.push({
        code: failure.code,
        severity: failure.severity,
        lesson,
        file: lessonFile(course, lesson),
        line,
        message: `${url} (${failure.detail})`,
        hint: failure.severity === 'error' ? 'Replace or remove the link' : 'Open it in a browser to confirm it works',
      });
    }
  }

  const errors = issues.filter((issue) => issue.severity === 'error').length;
  return {
    course,
    ok: errors === 0,
    errors,
    warnings: issues.length - errors,
    checked: targets,
    skipped,
    mdxCheck: compiler ? 'compiler' : 'structural',
    ...(compiler ? {} : { mdxHint: FULL_MDX_HINT }),
    words,
    issues,
  };
}

/** Several courses at once; every course of the project when none is named. */
export async function validateProject(root: string, options: ValidateOptions = {}, names: string[] = []) {
  if (options.lesson) throw new CliError('COURSE_REQUIRED', 'Name exactly one course when using --lesson');
  const selected = [...new Set(names)];
  if (selected.length === 0) {
    for (const course of await listCourses(root)) {
      if (await readCourseConfig(root, course)) selected.push(course);
    }
  }
  const courses: ValidationReport[] = [];
  for (const course of selected) courses.push(await validateCourse(root, course, options));
  const sum = (key: 'errors' | 'warnings') => courses.reduce((total, report) => total + report[key], 0);
  return { ok: courses.every((report) => report.ok), errors: sum('errors'), warnings: sum('warnings'), courses };
}
