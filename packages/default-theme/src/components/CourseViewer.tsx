import React, { createContext, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { ThemeProvider } from '../hooks';
import { CourseLayout, MainLayout, Header } from '../layouts';
// @ts-ignore
import { MDXProvider } from '@mdx-js/react';
import { Quiz } from './Quiz';
import { VideoEmbed } from './VideoEmbed';
import { Progress } from './Progress';
import { LanguageSwitcher } from './LanguageSwitcher';
import { Paragraph } from './Paragraph';
import { Title } from './Title';
import { HOOKS, Course, useLearnMD } from '@learnmd/core';
import { CourseOverview } from './CourseOverview';
import { useI18n } from '../hooks/useI18n';
import { defaultMDXComponents } from './mdx';
import { AccessGate } from './AccessGate';
import { PluginSlot } from './PluginSlot';
import { buildCourseOutline, courseDisplayTitle } from './courseOutline';
import { LessonBody } from './LessonBody';
import { MDXLink } from './MDXLink';
import { QuizLifecycleContext, type QuizLifecycle } from './quizLifecycle';

import { Navigate, useParams, useNavigate } from 'react-router-dom';
import { coursePath, useSingleCourse } from './singleCourse';
import { primaryButton } from './themeClasses';
import { useDataVersion, useStoredData } from '../hooks/useStoredData';

/** Same order in every language and machine, unlike `localeCompare`. */
const byCode = (a: string, b: string) => Number(a > b) - Number(a < b);

export interface CourseViewerProps {
  allLessons: Array<{ courseSlug: string; slug: string; Component: React.ComponentType; frontmatter: Record<string, unknown> }>;
  coursesConfig?: Record<string, Course>;
  /** Content of each course's overview page (its `overview.mdx`), by course slug. */
  overviews?: Record<string, React.ComponentType>;
}

interface LessonState {
  isCompleted: boolean;
  /** Score of the lesson's quiz, or null when none was recorded. */
  quizScore: number | null;
  courseProgress: number;
  completeQuiz: (results: { score: number; passed: boolean }) => Promise<void>;
}

const LessonContext = createContext<LessonState | null>(null);

// Module-level so their identity is stable: a re-render must not remount a quiz.
function LessonQuiz(props: any) {
  const lesson = useContext(LessonContext);
  return (
    <Quiz
      {...props}
      initialCompleted={lesson?.isCompleted}
      initialScore={lesson?.quizScore ?? null}
      onComplete={async (results: any) => {
        props.onComplete?.(results);
        if (results.passed) await lesson?.completeQuiz(results);
      }}
    />
  );
}

function LessonProgressBar(props: any) {
  const lesson = useContext(LessonContext);
  // A label mentioning "Lesson" describes the current lesson, not the course.
  const value = props.label?.toLowerCase().includes('lesson') ? 100 : lesson?.courseProgress ?? 0;
  return <Progress {...props} value={value} />;
}

const lessonComponents = {
  ...defaultMDXComponents,
  Quiz: LessonQuiz,
  VideoEmbed,
  Progress: LessonProgressBar,
  LanguageSwitcher,
  Paragraph,
  Title,
};

/** Components the app provided keep priority for links. */
const withLessonComponents = (outer: Record<string, any>) => ({
  ...outer,
  ...lessonComponents,
  a: outer.a ?? MDXLink,
});

/** The course title, already shown as the h1 of the overview. */
const OverviewTitleContext = createContext('');

function OverviewHeading({ children, ...props }: any) {
  const title = useContext(OverviewTitleContext);
  if (typeof children === 'string' && children.trim() === title) return null;
  return <h2 {...props}>{children}</h2>;
}

const withOverviewComponents = (outer: Record<string, any>) => ({
  ...withLessonComponents(outer),
  h1: OverviewHeading,
  Title: (props: any) =>
    (props.level ?? 1) === 1 ? <OverviewHeading>{props.children}</OverviewHeading> : <Title {...props} />,
});

/** Courses already announced during this visit, per LearnMD instance. */
const startedCourses = new WeakMap<object, Set<string>>();

function CourseStart({ courseId }: { courseId: string }) {
  const learnmd = useLearnMD() as any;
  useEffect(() => {
    const started = startedCourses.get(learnmd) ?? new Set<string>();
    startedCourses.set(learnmd, started);
    if (started.has(courseId)) return;
    started.add(courseId);
    void Promise.resolve(learnmd.ready).then(() => learnmd.emit?.(HOOKS.COURSE_START, { courseId }));
  }, [learnmd, courseId]);
  return null;
}

/**
 * Announces a lesson when the person goes to it. `announced` outlives remounts,
 * so a change of access or of data does not announce it again.
 */
function LessonStart({
  courseId,
  lessonSlug,
  announced,
  onOpen,
}: {
  courseId: string;
  lessonSlug: string;
  announced: React.MutableRefObject<string>;
  onOpen: (key: string) => void;
}) {
  const learnmd = useLearnMD() as any;
  useEffect(() => {
    const key = `${courseId}/${lessonSlug}`;
    onOpen(key);
    if (announced.current === key) return;
    announced.current = key;
    void Promise.resolve(learnmd.ready).then(() => learnmd.emit?.(HOOKS.LESSON_START, { courseId, lessonSlug }));
  }, [learnmd, courseId, lessonSlug, announced, onOpen]);
  return null;
}

export function CourseViewer(props: CourseViewerProps) {
  const singleCourse = useSingleCourse();
  const { courseId } = useParams();
  if (singleCourse && courseId !== singleCourse) return <Navigate replace to={coursePath(singleCourse)} />;
  return <CourseView {...props} />;
}

function CourseView({ allLessons, coursesConfig = {}, overviews }: CourseViewerProps) {
  const { courseId = '', '*': pathLessonSlug } = useParams();
  const navigate = useNavigate();
  const learnmd = useLearnMD() as any;
  const { storage, completeLesson } = learnmd;
  const { currentLanguage, translate } = useI18n();

  const version = useDataVersion(courseId);
  const { epoch, latest } = version;
  const [contentKey, setContentKey] = useState('');

  const courseLessons = useMemo(() => allLessons.filter(l => l.courseSlug === courseId), [allLessons, courseId]);
  const courseConfig = coursesConfig[courseId];
  const outline = buildCourseOutline(courseLessons, courseConfig, currentLanguage);
  const readyLessons = outline.filter(l => l.ready);
  const readySlugs = new Set(readyLessons.map(l => l.slug));

  // If no specific lesson slug is provided, we are at the course root -> show overview
  const isOverview = !pathLessonSlug;
  const currentSlug = pathLessonSlug || '';

  const currentEntry = outline.find(l => l.slug === currentSlug);
  const Component = currentEntry?.ready ? courseLessons.find(l => l.slug === currentSlug)?.Component : undefined;

  const currentIndex = readyLessons.findIndex(l => l.slug === currentSlug);
  const prevLesson = currentIndex > 0 ? readyLessons[currentIndex - 1] : null;
  const nextLesson = currentIndex >= 0 && currentIndex < readyLessons.length - 1 ? readyLessons[currentIndex + 1] : null;

  const { data: stored, refresh: refreshProgress } = useStoredData(
    courseId,
    async () => {
      const progress = await storage.getCourseProgress(courseId);
      return { completed: (progress?.completedLessons ?? []) as string[], lessons: progress?.lessons ?? {} };
    },
    { version, refreshOn: currentSlug }
  );
  const storedCompleted = stored?.completed;
  const completedLessons = (storedCompleted ?? []).filter(slug => readySlugs.has(slug));
  const courseProgress = readyLessons.length > 0
    ? Math.min(100, Math.round((completedLessons.length / readyLessons.length) * 100))
    : 0;

  // Lessons can all be done without anyone having said the course is: two
  // devices that each did a part, or a pending lesson that left the course.
  const completing = useRef(false);
  const reconciled = useRef(new Set<string>());
  useEffect(() => {
    if (!storedCompleted || completing.current || readySlugs.size === 0) return;
    if (![...readySlugs].every(slug => storedCompleted.includes(slug))) return;
    // Once for each state read, so a listener that reports a change cannot loop.
    const key = `${courseId}:${epoch}:${[...readySlugs].join()}:${[...storedCompleted].sort(byCode).join()}`;
    if (reconciled.current.has(key)) return;
    reconciled.current.add(key);
    void Promise.resolve(learnmd.reconcileCompletion?.(courseId, [...readySlugs]))
      .then(changed => (changed ? refreshProgress() : undefined))
      .catch(console.error);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [stored]);

  const complete = async (result?: { score: number; passed: boolean }) => {
    // The attempt belongs to whoever was here when this was rendered.
    if (latest.current.epoch !== epoch) return;
    completing.current = true;
    try {
      if (result && completedLessons.includes(currentSlug)) {
        // Already completed: record the score without announcing the lesson again.
        await storage.completeLesson(courseId, currentSlug, result.score, result.passed);
        await learnmd.emit?.(HOOKS.PROGRESS_UPDATE, await storage.getCourseProgress(courseId));
      } else {
        await completeLesson(courseId, currentSlug, {
          lessons: [...readySlugs],
          ...(result ? { score: result.score, passed: result.passed } : {}),
        });
      }
    } finally {
      completing.current = false;
    }
    await refreshProgress();
  };

  const announcedLesson = useRef('');
  useEffect(() => {
    // Leaving the lesson means that coming back to it is a new visit.
    if (announcedLesson.current !== `${courseId}/${currentSlug}`) announcedLesson.current = '';
  }, [courseId, currentSlug]);

  const handleNavigate = (slug: string) => {
    void navigate(`/courses/${courseId}/${slug}`);
  };

  const handleCompleteAndNext = async () => {
    if (courseId && currentSlug) {
      await complete();
      if (latest.current.epoch !== epoch) return;
      handleNavigate(nextLesson ? nextLesson.slug : ''); // '' goes back to the overview
    }
  };

  const quizLifecycle: QuizLifecycle = {
    async beforeAttempt(quizId) {
      const answers: any[] = (await learnmd.emit?.(HOOKS.BEFORE_QUIZ_SUBMIT, { courseId, lessonSlug: currentSlug, quizId })) ?? [];
      const veto = answers.find(answer => answer && answer.allow === false);
      return veto ? { allow: false, message: veto.message } : { allow: true };
    },
    async afterAttempt({ quizId, score, passed }) {
      await learnmd.emit?.(HOOKS.AFTER_QUIZ_SUBMIT, { courseId, lessonSlug: currentSlug, quizId, score, passed });
    },
  };

  const courseTitle = courseDisplayTitle(courseId, courseConfig, currentLanguage);
  const Overview = overviews?.[courseId];
  const lessonFrontmatter = courseLessons.find(l => l.slug === currentSlug)?.frontmatter?.title;
  const lessonTitle = lessonFrontmatter ? (currentEntry?.title ?? '') : '';

  const navigation = [{
    type: 'module' as const,
    id: `module-${courseId}`,
    title: courseTitle,
    children: outline.map(l => ({
      type: 'lesson' as const,
      id: l.slug,
      title: l.title,
      slug: l.slug,
      completed: completedLessons.includes(l.slug),
      disabled: !l.ready
    }))
  }];

  const courseDefaults: Course = {
    id: courseId,
    title: courseTitle,
    modules: [],
    lessons: readyLessons.map(l => l.slug),
    frontmatter: {} as Course['frontmatter'],
    basePath: `/courses/${courseId}`,
  };
  const courseData: Course = Object.assign(courseDefaults, courseConfig);

  const slotProps = { courseId };

  return (
    <AccessGate
      request={{ kind: 'course', path: `/courses/${courseId}`, courseId }}
      deniedFrame={view => (
        <MainLayout>
          <Header />
          <main id="main-content">{view}</main>
        </MainLayout>
      )}
    >
      {outline.length > 0 && <CourseStart courseId={courseId} />}
      <ThemeProvider>
        <CourseLayout
          courseTitle={courseTitle}
          navigation={navigation}
          currentLessonSlug={currentSlug}
          completedLessons={completedLessons}
          progress={courseProgress}
          onNavigate={handleNavigate}
          contentKey={contentKey}
        >
          <div className="prose dark:prose-invert prose-lg px-4 sm:px-8 py-6 max-w-3xl mx-auto pb-24">
            {isOverview ? (
              <>
                <PluginSlot key={`before-${courseId}-${epoch}`} slot="course:before" slotProps={slotProps} className="not-prose" />
                <CourseOverview
                  course={courseData}
                  lessons={outline}
                  overviewContent={Overview && (
                    <OverviewTitleContext.Provider value={courseTitle}>
                      <MDXProvider components={withOverviewComponents}>
                        <Overview />
                      </MDXProvider>
                    </OverviewTitleContext.Provider>
                  )}
                  onStartCourse={readyLessons.length === 0 ? undefined : () => {
                    const firstUncompleted = readyLessons.find(l => !completedLessons.includes(l.slug));
                    handleNavigate((firstUncompleted ?? readyLessons[0]).slug);
                  }}
                  completedLessons={completedLessons}
                  courseProgress={courseProgress}
                />
                <PluginSlot key={`after-${courseId}-${epoch}`} slot="course:after" slotProps={slotProps} className="not-prose" />
              </>
            ) : Component ? (
              <AccessGate
                key={`${courseId}/${currentSlug}`}
                request={{ kind: 'lesson', path: `/courses/${courseId}/${currentSlug}`, courseId, lessonSlug: currentSlug }}
              >
                <LessonStart courseId={courseId} lessonSlug={currentSlug} announced={announcedLesson} onOpen={setContentKey} />
                <LessonBody key={epoch} title={lessonTitle}>
                <PluginSlot slot="lesson:before" slotProps={{ courseId, lessonSlug: currentSlug }} className="not-prose" />
                <LessonContext.Provider
                  value={{
                    isCompleted: completedLessons.includes(currentSlug),
                    quizScore: stored?.lessons[currentSlug]?.quizScore ?? null,
                    courseProgress,
                    completeQuiz: complete,
                  }}
                >
                  <QuizLifecycleContext.Provider value={quizLifecycle}>
                    <MDXProvider components={withLessonComponents}>
                      <Component />
                    </MDXProvider>
                  </QuizLifecycleContext.Provider>
                </LessonContext.Provider>
                <PluginSlot slot="lesson:after" slotProps={{ courseId, lessonSlug: currentSlug }} className="not-prose" />
                </LessonBody>
              
              <div className="mt-16 pt-8 border-t border-[rgb(var(--border-color))] flex flex-col sm:flex-row items-center justify-between gap-4">
                <div className="w-full sm:w-auto">
                  {prevLesson && (
                    <button 
                      onClick={() => handleNavigate(prevLesson.slug)}
                      className="w-full px-6 py-3 border border-[rgb(var(--border-color))] hover:bg-[rgb(var(--bg-secondary))] text-[rgb(var(--text-primary))] font-medium rounded-lg transition-colors flex items-center justify-center gap-2"
                    >
                      <span>←</span> {translate('course.previous')}
                    </button>
                  )}
                </div>
                
                <div className="w-full sm:w-auto flex flex-col sm:flex-row gap-4 ml-auto">
                  {!completedLessons.includes(currentSlug) && (
                    <button 
                      onClick={handleCompleteAndNext}
                      className={`w-full px-6 py-3 ${primaryButton} font-bold rounded-lg transition-colors shadow-sm`}
                    >
                      {nextLesson ? translate('course.mark_complete') : translate('course.finish')}
                    </button>
                  )}
                  {completedLessons.includes(currentSlug) && nextLesson && (
                    <button 
                      onClick={() => handleNavigate(nextLesson.slug)}
                      className="w-full px-6 py-3 bg-[rgb(var(--bg-secondary))] hover:bg-[rgb(var(--border-color))] text-[rgb(var(--text-primary))] font-bold rounded-lg transition-colors shadow-sm flex items-center justify-center gap-2"
                    >
                      {translate('course.next')} <span>→</span>
                    </button>
                  )}
                  {completedLessons.includes(currentSlug) && !nextLesson && (
                    <button 
                      onClick={() => handleNavigate('')}
                      className="w-full px-6 py-3 bg-[rgb(var(--bg-secondary))] hover:bg-[rgb(var(--border-color))] text-[rgb(var(--text-primary))] font-bold rounded-lg transition-colors shadow-sm flex items-center justify-center gap-2"
                    >
                      {translate('course.return_overview')} <span>→</span>
                    </button>
                  )}
                </div>
              </div>
              </AccessGate>
            ) : currentEntry && !currentEntry.ready ? (
              <div className="not-prose text-center p-8">
                <h1 className="text-2xl font-bold mb-3 text-[rgb(var(--text-primary))]">{currentEntry.title}</h1>
                <p className="font-semibold text-[rgb(var(--text-secondary))]">{translate('course.coming_soon')}</p>
                <p className="mb-6 text-[rgb(var(--text-muted))]">{translate('course.coming_soon_message')}</p>
                <button
                  type="button"
                  onClick={() => handleNavigate('')}
                  className="px-6 py-3 bg-[rgb(var(--bg-secondary))] hover:bg-[rgb(var(--border-color))] text-[rgb(var(--text-primary))] font-bold rounded-lg"
                >
                  {translate('course.return_overview')}
                </button>
              </div>
            ) : (
              <div className="text-center p-8">
                <h1 className="text-lg text-[rgb(var(--text-muted))]">{translate('course.not_found')}</h1>
              </div>
            )}
          </div>
        </CourseLayout>
      </ThemeProvider>
    </AccessGate>
  );
}
