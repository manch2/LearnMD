import chalk from 'chalk';
import { readFile } from 'fs/promises';
import { resolve } from 'path';
import { summarizePlan } from '@learnmd/core';
import { CliError } from '../lib/errors.js';
import { formatIssue, run, type JsonOption } from '../lib/output.js';
import { applyPlan } from '../lib/plan.js';
import {
  completeLesson,
  lessonNotes,
  nextLesson,
  projectStatus,
  startLesson,
  type DoneInput,
} from '../lib/progress.js';
import { invocationCommand } from '../lib/project.js';
import { validateCourse, validateProject, type ValidationReport } from '../lib/validate.js';

async function readInput(file: string): Promise<string> {
  if (file === '-') {
    const chunks: Buffer[] = [];
    for await (const chunk of process.stdin) chunks.push(Buffer.from(chunk as Buffer));
    return Buffer.concat(chunks).toString('utf-8');
  }
  try {
    return await readFile(resolve(process.cwd(), file), 'utf-8');
  } catch (error) {
    throw new CliError('FILE_NOT_READABLE', `Cannot read ${file}: ${(error as Error).message}`);
  }
}

export async function planCommand(
  course: string,
  options: JsonOption & { file?: string; force?: boolean; overview?: boolean }
) {
  await run(
    options,
    async () => {
      if (!options.file) throw new CliError('FILE_REQUIRED', 'Pass --file <plan.json> (or --file - for stdin)');
      const { created, plan, overviewCreated } = await applyPlan(
        process.cwd(),
        course,
        await readInput(options.file),
        options.force,
        options.overview
      );
      return {
        course,
        created,
        overviewCreated,
        progress: summarizePlan(plan),
        lessons: plan.lessons.map((l) => l.slug),
      };
    },
    ({ created, progress, overviewCreated }) => {
      if (overviewCreated) console.log(`Created courses/${course}/overview.mdx`);
      console.log(chalk.green(`${created ? 'Created' : 'Updated'} plan for ${course}: ${progress.total} lessons, ${progress.ready} ready`));
      if (progress.next) console.log(`Next: ${progress.next}  (learnmd next ${course})`);
    }
  );
}

export async function statusCommand(course: string | undefined, options: JsonOption) {
  await run(
    options,
    async () => ({ courses: await projectStatus(process.cwd(), course) }),
    ({ courses }) => {
      if (courses.length === 0) console.log('No courses found in courses/');
      for (const status of courses) {
        console.log(
          status.hasPlan
            ? `${chalk.bold(status.course)}  ${status.percent}%  ${status.ready}/${status.total} ready, ${status.draft} draft, ${status.planned} planned  next: ${status.next ?? '-'}`
            : `${chalk.bold(status.course)}  no plan`
        );
        if (status.missingFiles.length) console.log(chalk.yellow(`  missing files: ${status.missingFiles.join(', ')}`));
        if (status.unplannedFiles.length) console.log(chalk.yellow(`  files not listed: ${status.unplannedFiles.join(', ')}`));
      }
    }
  );
}

export async function nextCommand(
  course: string,
  options: JsonOption & { lesson?: string; maxChars?: string; lessonContext?: string }
) {
  if (options.lessonContext) {
    await run(
      options,
      () => lessonNotes(process.cwd(), course, options.lessonContext!),
      (result) => console.log(JSON.stringify(result.notes, null, 2))
    );
    return;
  }
  await run(
    options,
    () => {
      const maxChars = options.maxChars === undefined ? undefined : Number(options.maxChars);
      if (maxChars !== undefined && !(Number.isInteger(maxChars) && maxChars > 0)) {
        throw new CliError('INVALID_MAX_CHARS', '--max-chars must be a positive integer');
      }
      const command = invocationCommand(process.argv[1], process.cwd());
      return nextLesson(process.cwd(), course, { slug: options.lesson, maxChars, command });
    },
    (result) => {
      if ('reason' in result) {
        console.log(
          result.reason === 'complete'
            ? `Nothing left: every lesson of ${course} is ready.`
            : `Everything left is blocked:\n${result.blocked!.map((b) => `  ${b.slug} waits for ${b.waitingOn.join(', ')}`).join('\n')}`
        );
        if ('overview' in result && result.overview) console.log(result.overview);
        return;
      }
      const { authoring, whenDone, ...context } = result;
      console.log(JSON.stringify(context, null, 2));
      console.log(`\n${authoring}\n\nWhen done: ${whenDone}`);
    }
  );
}

function printReport(report: ValidationReport) {
  report.issues.forEach((issue) => console.log(formatIssue(issue)));
  const summary = `${report.course}: ${report.checked.length} lesson(s) checked, ${report.errors} error(s), ${report.warnings} warning(s) [MDX check: ${report.mdxCheck}]`;
  console.log(report.ok ? chalk.green(summary) : chalk.red(summary));
  if (report.mdxHint) console.log(chalk.gray(report.mdxHint));
}

export async function validateCommand(
  courses: string[],
  options: JsonOption & { lesson?: string; checkLinks?: boolean }
) {
  const settings = { lesson: options.lesson, checkLinks: options.checkLinks };
  // One course keeps its own report; none or several give one per course.
  if (courses.length === 1) {
    await run(options, () => validateCourse(process.cwd(), courses[0], settings), printReport, (report) => !report.ok);
    return;
  }
  await run(
    options,
    () => validateProject(process.cwd(), settings, courses),
    (result) => {
      if (result.courses.length === 0) console.log('No courses found in courses/');
      result.courses.forEach(printReport);
    },
    (result) => !result.ok
  );
}

export async function doneCommand(
  course: string,
  lesson: string,
  options: JsonOption & { summary?: string; term?: string[]; fact?: string[]; decision?: string[] }
) {
  const input: DoneInput = { summary: options.summary, terms: options.term, facts: options.fact, decisions: options.decision };
  await run(
    options,
    () => completeLesson(process.cwd(), course, lesson, input),
    ({ progress, warnings, stored }) => {
      warnings.forEach((issue) => console.log(formatIssue(issue)));
      console.log(`Stored summary: ${stored.summary}`);
      if (stored.keyTerms.length) console.log(`Stored terms: ${stored.keyTerms.join(', ')}`);
      for (const [name, definition] of Object.entries(stored.glossaryAdded)) console.log(`  glossary: ${name} = ${definition}`);
      stored.facts.forEach((fact) => console.log(`Stored fact: ${fact}`));
      stored.decisions.forEach((decision) => console.log(`Stored decision: ${decision}`));
      console.log(chalk.green(`${lesson} is ready. ${progress.ready}/${progress.total} (${progress.percent}%)`));
    }
  );
}

export async function startCommand(course: string, lesson: string, options: JsonOption) {
  await run(
    options,
    () => startLesson(process.cwd(), course, lesson),
    () => console.log(chalk.green(`${lesson} is now a draft`))
  );
}
