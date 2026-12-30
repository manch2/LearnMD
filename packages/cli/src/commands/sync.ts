import chalk from 'chalk';
import { readdir } from 'fs/promises';
import { join } from 'path';
import { normalizePlan } from '@learnmd/core';
import { configLessons, listLessonSlugs, orderLessons, readCourseConfig, writeCourseConfig } from '../lib/course.js';

export interface SyncOptions {
  course?: string;
  nonInteractive?: boolean;
}

export async function syncCommand(courseSlug: string, options?: SyncOptions) {
  const isNonInteractive = options?.nonInteractive;
  
  if (!isNonInteractive) {
    console.log(chalk.blue(`\n🔄 Syncing lessons for course: ${courseSlug}\n`));
  } else {
    console.log(`Syncing lessons for course: ${courseSlug}`);
  }

  const root = process.cwd();

  try {
    // Fails when the course has no lessons folder
    await readdir(join(root, 'courses', courseSlug, 'lessons'));
    const files = await listLessonSlugs(root, courseSlug);

    // Update learnmd.json, keeping the planned or existing order
    const config = await readCourseConfig(root, courseSlug);
    if (!config) throw new Error(`courses/${courseSlug}/learnmd.json not found`);

    const slugs = orderLessons(normalizePlan(config.plan), configLessons(config), files);
    config.lessons = slugs;

    await writeCourseConfig(root, courseSlug, config);

    if (!isNonInteractive) {
      console.log(chalk.green(`✅ Synced ${slugs.length} lessons to ${courseSlug}/learnmd.json`));
      console.log(chalk.gray(`  Lessons: ${slugs.join(', ')}`));
    } else {
      console.log(`✅ Synced ${slugs.length} lessons to ${courseSlug}/learnmd.json`);
    }

  } catch (error) {
    console.error(chalk.red(`❌ Failed to sync course ${courseSlug}. Ensure the course directory exists.`));
    if (!isNonInteractive) {
      console.error(error);
    }
  }
}
