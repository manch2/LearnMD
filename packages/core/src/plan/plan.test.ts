import { describe, expect, it } from 'vitest';
import {
  buildLessonContext,
  getLessonStatus,
  getNextLesson,
  normalizePlan,
  orderByPlan,
  summarizePlan,
} from './index';

const plan = normalizePlan({
  objective: 'Learn Git',
  decisions: ['Use the terminal'],
  glossary: { commit: 'A saved snapshot' },
  lessons: [
    { slug: 'intro', title: 'Intro', status: 'ready', summary: 'What Git is', notes: 'private', facts: ['Ana uses Windows'] },
    { slug: 'remotes', title: 'Remotes', status: 'planned', dependsOn: ['commits'] },
    { slug: 'commits', title: 'Commits', status: 'planned', dependsOn: ['intro'] },
    { slug: 'odd', title: 'Odd', status: 'whatever' },
  ],
})!;

describe('course plan', () => {
  it('returns null without a plan and treats unknown statuses as planned', () => {
    expect(normalizePlan(undefined)).toBeNull();
    expect(normalizePlan({ lessons: 'no' })).toBeNull();
    expect(getLessonStatus(plan, 'odd')).toBe('planned');
  });

  it('survives malformed dependencies', () => {
    const broken = normalizePlan({ lessons: [{ slug: 'a', dependsOn: 'intro', keyTerms: 3 }] })!;
    expect(getNextLesson(broken)?.slug).toBe('a');
  });

  it('treats lessons outside the plan as ready', () => {
    expect(getLessonStatus(null, 'any')).toBe('ready');
    expect(getLessonStatus(plan, 'legacy')).toBe('ready');
  });

  it('skips planned lessons whose dependencies are not ready', () => {
    expect(getNextLesson(plan)?.slug).toBe('commits');
  });

  it('finishes drafts before starting planned lessons', () => {
    const lessons = plan.lessons.map((l) => (l.slug === 'odd' ? { ...l, status: 'draft' as const } : l));
    expect(getNextLesson({ ...plan, lessons })?.slug).toBe('odd');
  });

  it('summarizes progress', () => {
    expect(summarizePlan(plan)).toEqual({
      total: 4, planned: 3, draft: 0, ready: 1, percent: 25, next: 'commits',
    });
  });

  it('gives only what is needed to write one lesson', () => {
    const context = buildLessonContext(plan, 'commits')!;
    expect(context.decisions).toEqual(['Use the terminal']);
    expect(context.previous).toEqual([
      { slug: 'intro', title: 'Intro', summary: 'What Git is', keyTerms: undefined, facts: ['Ana uses Windows'] },
    ]);
    expect(context.upcoming.map((l) => l.slug)).toEqual(['odd']);
    expect(buildLessonContext(plan, 'missing')).toBeNull();
  });

  it('passes on the writing rules of the course', () => {
    const ruled = normalizePlan({ languages: ['es'], lessonWords: { min: 350, max: 600 }, lessonOutline: ['Quiz'], lessons: [{ slug: 'a' }] })!;
    expect(buildLessonContext(ruled, 'a')!.course).toEqual({ languages: ['es'], lessonWords: { min: 350, max: 600 }, lessonOutline: ['Quiz'] });
  });

  it('orders by plan and leaves unknown lessons last', () => {
    const items = ['legacy', 'commits', 'intro'].map((slug) => ({ slug }));
    expect(orderByPlan(plan, items).map((i) => i.slug)).toEqual(['intro', 'commits', 'legacy']);
  });
});
