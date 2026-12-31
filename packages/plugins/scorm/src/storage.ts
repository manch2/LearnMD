/**
 * LearnMD storage used inside an LMS. Data lives in memory; what the LMS does not
 * hold is mirrored to a localStorage entry that belongs to one learner and course.
 */
import type { CourseProgress, LearnMDStorage, LessonProgress, UserProfile } from '@learnmd/core';
import { validScore } from './encoding.js';

const clone = <T>(value: T): T => JSON.parse(JSON.stringify(value)) as T;

export class LmsStorage implements LearnMDStorage {
  private readonly data = new Map<string, unknown>();
  private readonly written = new Set<string>();

  /**
   * @param cacheKey localStorage key; null while nothing must be kept on this device
   * @param isLmsKey keys whose source of truth is the LMS: never cached locally
   * @param onWrite called after every write with the key that changed
   */
  constructor(
    private readonly cacheKey: () => string | null,
    private readonly isLmsKey: (key: string) => boolean,
    private readonly onWrite: (key: string) => void = () => {}
  ) {}

  /** Load what this device remembers, without undoing writes of this session. */
  restoreCache(): void {
    const cacheKey = this.cacheKey();
    if (!cacheKey) return;
    try {
      const cached = JSON.parse(localStorage.getItem(cacheKey) ?? '{}') as Record<string, unknown>;
      for (const [key, value] of Object.entries(cached)) {
        if (!this.isLmsKey(key) && !this.written.has(key)) this.data.set(key, value);
      }
    } catch (error) {
      console.warn('[scorm] ignoring unreadable local cache:', error);
    }
  }

  dropCache(): void {
    const cacheKey = this.cacheKey();
    if (!cacheKey) return;
    try {
      localStorage.removeItem(cacheKey);
    } catch {
      // storage blocked: nothing was cached
    }
  }

  /** Set initial values without reporting a write. */
  seed(key: string, value: unknown): void {
    this.data.set(key, clone(value));
  }

  peek<T>(key: string): T | null {
    return this.data.has(key) ? clone(this.data.get(key) as T) : null;
  }

  private persist(): void {
    const cacheKey = this.cacheKey();
    if (!cacheKey) return;
    try {
      const entries = [...this.data].filter(([key]) => !this.isLmsKey(key));
      localStorage.setItem(cacheKey, JSON.stringify(Object.fromEntries(entries)));
    } catch {
      // quota or blocked storage: the LMS still has the progress
    }
  }

  async get<T>(key: string): Promise<T | null> {
    return this.peek<T>(key);
  }

  async set<T>(key: string, value: T): Promise<void> {
    this.data.set(key, clone(value));
    this.written.add(key);
    this.persist();
    this.onWrite(key);
  }

  async remove(key: string): Promise<void> {
    this.data.delete(key);
    this.persist();
    this.onWrite(key);
  }

  async clear(): Promise<void> {
    for (const key of [...this.data.keys()]) await this.remove(key);
  }

  async keys(): Promise<string[]> {
    return [...this.data.keys()];
  }

  async getUserProfile(): Promise<UserProfile | null> {
    return this.peek<UserProfile>('userProfile');
  }

  async saveUserProfile(profile: UserProfile): Promise<void> {
    const score = profile.globalScore ?? profile.totalPoints ?? 0;
    const previous = this.peek<UserProfile>('userProfile');
    await this.set('userProfile', {
      ...profile,
      name: profile.name || previous?.name,
      globalScore: score,
      totalPoints: score,
    });
  }

  async getCourseProgress(courseId: string): Promise<CourseProgress | null> {
    return this.peek<CourseProgress>(`progress:${courseId}`);
  }

  async saveCourseProgress(progress: CourseProgress): Promise<void> {
    await this.set(`progress:${progress.courseId}`, progress);
  }

  async getAllCourseProgress(): Promise<Record<string, CourseProgress>> {
    const result: Record<string, CourseProgress> = {};
    for (const key of this.data.keys()) {
      if (key.startsWith('progress:')) result[key.slice('progress:'.length)] = this.peek<CourseProgress>(key)!;
    }
    return result;
  }

  async getLessonProgress(courseId: string, lessonSlug: string): Promise<LessonProgress | null> {
    return (await this.getCourseProgress(courseId))?.lessons[lessonSlug] ?? null;
  }

  async updateLessonProgress(courseId: string, lessonSlug: string, progress: Partial<LessonProgress>): Promise<void> {
    const now = Date.now();
    const course = (await this.getCourseProgress(courseId)) ?? {
      courseId,
      lessons: {},
      completedLessons: [],
      totalPoints: 0,
      badges: [],
      startedAt: now,
      lastAccessedAt: now,
    };
    const existing = course.lessons[lessonSlug] ?? { lessonSlug, completed: false, timeSpent: 0, lastAccessedAt: now };
    const changes = Object.fromEntries(
      Object.entries(progress).filter(([, value]) => value !== undefined)
    ) as Partial<LessonProgress>;
    if (changes.quizScore !== undefined) {
      const score = validScore(changes.quizScore);
      // The best attempt counts, whatever order the attempts are saved in.
      if (score === undefined || (existing.quizScore ?? -1) > score) {
        delete changes.quizScore;
        delete changes.quizPassed;
      } else changes.quizScore = score;
    }
    course.lessons[lessonSlug] = { ...existing, ...changes, lastAccessedAt: now };
    if (changes.completed && !course.completedLessons.includes(lessonSlug)) course.completedLessons.push(lessonSlug);
    if (changes.points) course.totalPoints += changes.points;
    course.lastAccessedAt = now;
    await this.saveCourseProgress(course);
  }

  async completeLesson(
    courseId: string,
    lessonSlug: string,
    quizScore?: number,
    quizPassed?: boolean,
    points?: number
  ): Promise<void> {
    await this.updateLessonProgress(courseId, lessonSlug, {
      completed: true,
      completedAt: Date.now(),
      quizScore,
      quizPassed,
      points,
    });
  }
}
