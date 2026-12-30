#!/usr/bin/env node

import { program } from 'commander';
import { createCommand } from './commands/create.js';
import { devCommand } from './commands/dev.js';
import { buildCommand } from './commands/build.js';
import { initCommand } from './commands/init.js';
import { addCourseCommand, addLessonCommand } from './commands/add.js';
import { syncCommand } from './commands/sync.js';
import {
  doneCommand,
  nextCommand,
  planCommand,
  startCommand,
  statusCommand,
  validateCommand,
} from './commands/plan.js';
import { exportScormCommand } from './commands/export.js';

import { createRequire } from 'module';
const require = createRequire(import.meta.url);
const pkg = require('../package.json');
const version = pkg.version;

// With --json, usage errors must be a JSON document too. Set before adding commands so they inherit it.
const wantsJson = process.argv.includes('--json');
if (wantsJson) {
  program.exitOverride().configureOutput({ writeErr: () => {} });
}

const collect = (value: string, previous: string[] = []) => [...previous, value];

program
  .name('learnmd')
  .description('CLI for creating and building LearnMD courses')
  .version(version);

program
  .command('create')
  .description('Create a new LearnMD project')
  .argument('[name]', 'Project name')
  .option('-t, --template <template>', 'Template to use', 'default')
  .option('-l, --language <language>', 'Site language: en or es', 'en')
  .option('-n, --non-interactive', 'Run without interactive prompts')
  .action(createCommand);

program
  .command('init')
  .description('Initialize LearnMD in an existing project')
  .action(initCommand);

program
  .command('dev')
  .description('Start development server')
  .option('-p, --port <port>', 'Port to run on', '3000')
  .option('-h, --host <host>', 'Host to run on', 'localhost')
  .action(devCommand);

program
  .command('build')
  .description('Build for production')
  .option('-o, --out <dir>', 'Output directory', 'dist')
  .option('--base <base>', 'Base path', '/')
  .action(buildCommand);

program
  .command('add')
  .description('Add new resources (course, lesson, or page)')
  .argument('<type>', 'Type of resource (course, lesson, page)')
  .argument('<name>', 'Name/Title of the resource')
  .option('-c, --course <courseName>', 'Course name to add the lesson to (defaults to demo-course)')
  .option('-n, --non-interactive', 'Run without interactive prompts')
  .option('-d, --difficulty <difficulty>', 'Difficulty level for course')
  .option('-t, --time <time>', 'Estimated completion time for course')
  .option('-a, --author <author>', 'Author of the course')
  .option('--desc, --description <description>', 'Description of the course or lesson')
  .action(async (type, name, options) => {
    if (type === 'course') {
      await addCourseCommand(name, options);
    } else if (type === 'lesson') {
      await addLessonCommand(name, options);
    } else if (type === 'page') {
      const { addPageCommand } = await import('./commands/add.js');
      await addPageCommand(name, options);
    } else {
      console.error('Invalid resource type. Use "course", "lesson", or "page".');
    }
  });

program
  .command('sync')
  .description('Sync a directory of MDX files to update the learnmd.json lessons array')
  .argument('<course>', 'Course name to sync')
  .option('-n, --non-interactive', 'Run without interactive prompts')
  .action((course, options) => {
    syncCommand(course, options);
  });

program
  .command('plan')
  .description('Create or update a course plan from a JSON file')
  .argument('<course>', 'Course name')
  .option('-f, --file <file>', 'Plan JSON file ("-" reads stdin)')
  .option('--force', 'Allow downgrading and overwriting written lessons')
  .option('--overview', 'Create overview.mdx from the plan if the course has none')
  .option('--json', 'Machine-readable output')
  .action(planCommand);

program
  .command('status')
  .description('Show course progress')
  .argument('[course]', 'Course name')
  .option('--json', 'Machine-readable output')
  .action(statusCommand);

program
  .command('next')
  .description('Show the context needed to write the next lesson')
  .argument('<course>', 'Course name')
  .option('--lesson <slug>', 'A specific lesson')
  .option('--max-chars <n>', 'Size budget; older lessons are shortened to fit (default 8000)')
  .option('--lesson-context <slug>', 'Only the full notes of one lesson')
  .option('--json', 'Machine-readable output')
  .action(nextCommand);

program
  .command('validate')
  .description('Check written lessons of the named courses, or of all')
  .argument('[course...]', 'Course names (all courses when omitted)')
  .option('--lesson <slug>', 'Only this lesson')
  .option('--check-links', 'Also request external links (needs the network)')
  .option('--json', 'Machine-readable output')
  .action(validateCommand);

program
  .command('start')
  .description('Mark a planned lesson as draft')
  .argument('<course>', 'Course name')
  .argument('<lesson>', 'Lesson slug')
  .option('--json', 'Machine-readable output')
  .action(startCommand);

program
  .command('done')
  .description('Validate a lesson and mark it ready')
  .argument('<course>', 'Course name')
  .argument('<lesson>', 'Lesson slug')
  .option('--summary <text>', 'What the lesson teaches')
  .option('--term <name[=definition]>', 'Key term; with =definition it joins the glossary (repeatable)', collect)
  .option('--fact <text>', 'Detail later lessons must not contradict (repeatable)', collect)
  .option('--decision <text>', 'Decision later lessons must respect (repeatable)', collect)
  .option('--json', 'Machine-readable output')
  .action(doneCommand);

const exportGroup = program.command('export').description('Export courses to another format');
exportGroup
  .command('scorm')
  .description('Export the selected courses as SCORM packages')
  .argument('[course...]', 'Courses to export (asks in a terminal when omitted)')
  .option('--all', 'Export every course')
  .option('--combined', 'One package with a unit per course, instead of one package per course')
  .option('--out-dir <dir>', 'Folder for the packages (default "scorm")')
  .option('-o, --out <file>', 'Zip file name; one course or --combined only')
  .option('--scorm-version <version>', 'SCORM version: 1.2 or 2004', '1.2')
  .option('--title <title>', 'Package title; one course or --combined only')
  .option('--dist <dir>', 'Use an existing build instead of building the project')
  .option('--force', 'Export even if validation finds errors')
  .option('-n, --non-interactive', 'Never prompt')
  .option('--json', 'Machine-readable output')
  .action(exportScormCommand);

try {
  program.parse();
} catch (error) {
  // Only reached with --json, where exitOverride throws instead of exiting.
  const { code, message, exitCode } = error as { code?: string; message: string; exitCode?: number };
  if (exitCode !== 0) {
    process.stdout.write(`${JSON.stringify({ error: { code: code ?? 'USAGE_ERROR', message } })}\n`);
  }
  process.exitCode = exitCode ?? 1;
}
