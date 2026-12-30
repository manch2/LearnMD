import { describe, expect, it } from 'vitest';
import { mergeProgress, type ProgressDocument } from './index';

const doc = (over: Partial<ProgressDocument>): ProgressDocument => ({
  courseId: 'c', lessons: {}, completedLessons: [], totalPoints: 0, badges: [], startedAt: 10, lastAccessedAt: 10, ...over,
});

describe('mergeProgress', () => {
  const a = doc({ completedLessons: ['one'], totalPoints: 10, totalLessons: 4, startedAt: 5,
    lessons: { one: { lessonSlug: 'one', completed: true, completedAt: 7, quizScore: 50, quizPassed: false, timeSpent: 3, lastAccessedAt: 7, points: 10 } } });
  const b = doc({ completedLessons: ['two'], totalPoints: 20, totalLessons: 4, lastAccessedAt: 30,
    lessons: { one: { lessonSlug: 'one', completed: false, quizScore: 90, quizPassed: true, timeSpent: 9, lastAccessedAt: 20 },
      two: { lessonSlug: 'two', completed: true, timeSpent: 1, lastAccessedAt: 30, points: 20 } } });

  it('keeps the achievements of both sides', () => {
    const merged = mergeProgress(a, b);
    expect(merged.completedLessons).toEqual(['one', 'two']);
    expect(merged.progressPercentage).toBe(50);
    expect(merged.lessons.one).toEqual({ lessonSlug: 'one', completed: true, completedAt: 7, quizScore: 90, quizPassed: true, timeSpent: 9, lastAccessedAt: 20, points: 10 });
    expect(merged.totalPoints).toBe(30);
    expect(merged.startedAt).toBe(5);
  });

  it('is commutative and idempotent', () => {
    expect(mergeProgress(a, b)).toEqual(mergeProgress(b, a));
    const merged = mergeProgress(a, b);
    expect(mergeProgress(merged, merged)).toEqual(merged);
  });
});
