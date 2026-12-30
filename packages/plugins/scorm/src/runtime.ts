/** Keeps one LMS session and the LearnMD progress in step. */
import { createDefaultUserProfile, type CourseProgress, type UserProfile } from '@learnmd/core';
import { ScormConnection } from './api.js';
import { decodeProgress, encodeProgress, toCourseProgress, toSuspended, averageScore } from './encoding.js';
import { LmsStorage } from './storage.js';

export interface ScormOptions {
  /** Course reported to the LMS. Defaults to the course the package was launched with. */
  courseId?: string;
  completion?: 'all-lessons' | 'passed';
  /** Percentage, 70 by default. Used to report passed or failed. */
  passingScore?: number;
}

const SUSPEND_LIMIT = { '1.2': 4096, '2004': 64000 } as const;
const LOCATION_LIMIT = { '1.2': 255, '2004': 1000 } as const;
// Status only moves up this scale.
const LESSON_STATUS_RANK: Record<string, number> = { incomplete: 1, failed: 2, completed: 3, passed: 4 };
const SUCCESS_RANK: Record<string, number> = { unknown: 0, failed: 1, passed: 2 };

const two = (value: number) => String(value).padStart(2, '0');

export function formatSessionTime(ms: number, version: '1.2' | '2004'): string {
  const hundredths = Math.max(0, Math.round(ms / 10));
  const hours = Math.floor(hundredths / 360000);
  const minutes = Math.floor(hundredths / 6000) % 60;
  const secs = Math.floor(hundredths / 100) % 60;
  const rest = hundredths % 100;
  if (version === '1.2') {
    return `${String(Math.min(hours, 9999)).padStart(4, '0')}:${two(minutes)}:${two(secs)}.${two(rest)}`;
  }
  return `PT${hours}H${minutes}M${secs}${rest ? `.${two(rest)}` : ''}S`;
}

/** SCORM 1.2 gives names as "Last, First". */
function displayName(raw: string): string {
  const [last, ...first] = raw.split(',');
  return first.length ? `${first.join(',').trim()} ${last.trim()}`.trim() : raw.trim();
}

export class ScormRuntime {
  readonly storage: LmsStorage;
  private courseId: string | undefined;
  private readonly startedAt = Date.now();
  private readonly v12: boolean;
  private lessonStatus = 'incomplete';
  private completed = false;
  private success = 'unknown';
  private previousRaw: number | undefined;
  private restoredScore: number | undefined;
  private fresh = false;
  private location = '';
  private timer: ReturnType<typeof setTimeout> | undefined;
  private dirty = false;
  private degradedWarned = false;

  constructor(
    private readonly connection: ScormConnection,
    private readonly options: ScormOptions,
    launchCourseId?: string
  ) {
    this.v12 = connection.version === '1.2';
    const get = (a: string, b: string) => connection.get(this.v12 ? a : b);

    const learnerId = get('cmi.core.student_id', 'cmi.learner_id');
    const name = displayName(get('cmi.core.student_name', 'cmi.learner_name'));
    const status = get('cmi.core.lesson_status', 'cmi.completion_status');
    const entry = get('cmi.core.entry', 'cmi.entry');
    const mode = get('cmi.core.lesson_mode', 'cmi.mode');
    const raw = get('cmi.core.score.raw', 'cmi.score.raw');
    const suspend = connection.get('cmi.suspend_data');
    this.location = get('cmi.core.lesson_location', 'cmi.location');
    connection.readOnly = mode === 'review' || mode === 'browse';
    this.previousRaw = raw === '' || !Number.isFinite(Number(raw)) ? undefined : Number(raw);

    if (this.v12) {
      if (status in LESSON_STATUS_RANK) this.lessonStatus = status;
      this.completed = status === 'completed' || status === 'passed';
    } else {
      this.completed = status === 'completed';
      const success = connection.get('cmi.success_status');
      if (success in SUCCESS_RANK) this.success = success;
    }

    let restored = suspend ? decodeProgress(suspend) : null;
    if (suspend && !restored) console.warn('[scorm] unrecognised suspend_data, starting without it');
    if (restored && options.courseId && restored.courseId !== options.courseId) restored = null;
    this.courseId = options.courseId ?? restored?.courseId ?? launchCourseId;

    this.storage = new LmsStorage(
      () =>
        learnerId && this.courseId
          ? `learnmd-scorm:${encodeURIComponent(learnerId)}:${encodeURIComponent(this.courseId)}`
          : null,
      (key) => key === `progress:${this.courseId}`,
      (key) => this.changed(key)
    );
    this.fresh = !suspend && (entry === 'ab-initio' || status === 'not attempted' || status === 'unknown');
    this.loadCache();

    const cached = this.storage.peek<UserProfile>('userProfile');
    const profile = createDefaultUserProfile(cached ?? { id: learnerId || 'user-1' });
    profile.name = profile.name || name || undefined;
    // The copy of the tracked course inside the profile may be older than the LMS data.
    const known = this.courseId ? profile.coursesProgress[this.courseId]?.totalPoints : undefined;
    if (this.courseId) delete profile.coursesProgress[this.courseId];
    if (restored) {
      const progress = toCourseProgress(restored);
      this.restoredScore = restored.score;
      this.storage.seed(`progress:${restored.courseId}`, progress);
      profile.coursesProgress[restored.courseId] = progress;
      // Points earned on another device since this one last saw the course.
      const score =
        known === undefined
          ? Math.max(profile.globalScore, restored.points)
          : profile.globalScore + Math.max(0, restored.points - known);
      profile.globalScore = profile.totalPoints = score;
    }
    this.storage.seed('userProfile', profile);

    if (this.v12) {
      if (!(status in LESSON_STATUS_RANK)) connection.set('cmi.core.lesson_status', 'incomplete');
    } else if (!this.completed) {
      connection.set('cmi.completion_status', 'incomplete');
    }
    this.writeExit();
    connection.commit();
  }

  private loadCache(): void {
    if (this.fresh) this.storage.dropCache();
    else this.storage.restoreCache();
  }

  /** Review and browse visits are not recorded. */
  get review(): boolean {
    return this.connection.readOnly;
  }

  /** The course may only be known once the learner opens it. */
  private bind(courseId: string): void {
    if (this.courseId) return;
    this.courseId = courseId;
    this.loadCache();
  }

  /**
   * On relaunch of an unfinished course, point the URL at the bookmarked lesson.
   * Runs before the router mounts. A URL that already names a page is kept.
   */
  resume(): void {
    if (!this.courseId || !this.location || this.completed) return;
    const progress = this.storage.peek<CourseProgress>(`progress:${this.courseId}`);
    if (progress?.completedAt !== undefined) return;
    const course = `#/courses/${encodeURIComponent(this.courseId)}`;
    const { hash, pathname, search } = window.location;
    if (!['', '#/', course, `${course}/`].includes(hash)) return;
    window.history.replaceState(
      window.history.state,
      '',
      `${pathname}${search}${course}/${encodeURIComponent(this.location)}`
    );
  }

  visit(courseId: string, lessonSlug: string): void {
    this.bind(courseId);
    if (courseId !== this.courseId || lessonSlug === this.location) return;
    this.location = lessonSlug;
    this.schedule();
  }

  /** Commit soon; several writes in a row become one commit. */
  schedule(): void {
    this.dirty = true;
    this.timer ??= setTimeout(() => this.flush(), 0);
  }

  private changed(key: string): void {
    if (!key.startsWith('progress:')) return;
    this.bind(key.slice('progress:'.length));
    if (key === `progress:${this.courseId}`) this.schedule();
  }

  flush(): void {
    if (this.timer !== undefined) clearTimeout(this.timer);
    this.timer = undefined;
    if (!this.dirty || !this.connection.isOpen) return;
    this.dirty = false;
    this.report();
    this.connection.commit();
  }

  private report(): void {
    const progress = this.courseId ? this.storage.peek<CourseProgress>(`progress:${this.courseId}`) : null;
    if (this.location) {
      const element = this.v12 ? 'cmi.core.lesson_location' : 'cmi.location';
      this.connection.set(element, this.location.slice(0, LOCATION_LIMIT[this.connection.version]));
    }
    if (!progress) return;

    const limit = SUSPEND_LIMIT[this.connection.version];
    const { data, degraded } = encodeProgress(toSuspended(progress, this.restoredScore), limit);
    if (degraded && !this.degradedWarned) {
      this.degradedWarned = true;
      console.warn(
        degraded === 1
          ? '[scorm] progress is too large for suspend_data: per-lesson quiz results are not stored'
          : '[scorm] progress is too large for suspend_data: some completed lessons are not stored'
      );
    }
    this.connection.set('cmi.suspend_data', data);

    const score = averageScore(progress) ?? this.restoredScore;
    // Core sets completedAt only when every current lesson is done. Until then no score is
    // sent: the average of some quizzes would read as the grade of the course. It is kept
    // in suspend_data meanwhile.
    const done = progress.completedAt !== undefined;
    if (done) this.writeScore(score);
    this.writeStatus(done, score);
    this.writeExit();
  }

  private writeScore(score: number | undefined): void {
    if (score === undefined) return;
    const raw = Math.min(100, Math.max(0, score));
    // A finished attempt never gets a lower score.
    if (this.completed && this.previousRaw !== undefined && raw < this.previousRaw) return;
    const prefix = this.v12 ? 'cmi.core.score' : 'cmi.score';
    this.connection.set(`${prefix}.min`, '0');
    this.connection.set(`${prefix}.max`, '100');
    this.connection.set(`${prefix}.raw`, String(raw));
    if (!this.v12) this.connection.set('cmi.score.scaled', String(raw / 100));
    this.previousRaw = raw;
  }

  private writeStatus(done: boolean, score: number | undefined): void {
    if (!done) return;
    const graded =
      score !== undefined && (this.options.completion === 'passed' || this.options.passingScore !== undefined);
    const result = !graded ? undefined : score >= (this.options.passingScore ?? 70) ? 'passed' : 'failed';

    if (this.v12) {
      const next = result ?? 'completed';
      if (LESSON_STATUS_RANK[next] > LESSON_STATUS_RANK[this.lessonStatus]) {
        this.lessonStatus = next;
        this.completed = next !== 'failed';
        this.connection.set('cmi.core.lesson_status', next);
      }
      return;
    }
    if (!this.completed) {
      this.completed = true;
      this.connection.set('cmi.completion_status', 'completed');
    }
    if (result && SUCCESS_RANK[result] > SUCCESS_RANK[this.success]) {
      this.success = result;
      this.connection.set('cmi.success_status', result);
    }
  }

  private writeExit(): void {
    if (!this.v12) {
      // In 2004 the data is only given back after "suspend": with "normal", reviewing a
      // finished course would start empty (Moodle then also loses the total time).
      this.connection.set('cmi.exit', 'suspend');
      return;
    }
    const finished = this.completed && this.lessonStatus !== 'failed';
    this.connection.set('cmi.core.exit', finished ? '' : 'suspend');
  }

  /** Called on pagehide: the session always ends, even if the page is only cached. */
  leave(): void {
    if (!this.connection.isOpen) return;
    this.dirty = true;
    this.flush();
    this.connection.set(
      this.v12 ? 'cmi.core.session_time' : 'cmi.session_time',
      formatSessionTime(Date.now() - this.startedAt, this.connection.version)
    );
    this.writeExit();
    this.connection.commit();
    this.connection.finish();
  }
}
