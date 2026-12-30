import React, { StrictMode } from 'react';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { describe, expect, it, vi } from 'vitest';
import { HOOKS, LearnMDProvider, type GuardDecision, type PluginContext } from '@learnmd/core';
import { CourseViewer } from './CourseViewer';
import { CatalogViewer } from './CatalogViewer';
import { Quiz } from './Quiz';

const questions = [{ id: 'q', type: 'input' as const, question: 'Capital?', correctAnswer: ['Bogota', 'Bogotá'] }];

const lesson = (slug: string, title: string, Component: React.ComponentType = () => <div>body {slug}</div>) => ({
  courseSlug: 'c',
  slug,
  Component,
  frontmatter: { title },
});

const QuizLesson = () => <WithMdx />;
function WithMdx() {
  const { Quiz: MdxQuiz } = useMDXComponents() as any;
  return <MdxQuiz id="quiz-1" questions={questions} />;
}
// @ts-ignore
import { useMDXComponents } from '@mdx-js/react';

function setup(
  path: string,
  { lessons, coursesConfig, deny, veto, extra }: {
    lessons: ReturnType<typeof lesson>[];
    coursesConfig?: any;
    deny?: (kind: string) => boolean;
    veto?: () => unknown;
    extra?: (ctx: PluginContext) => void;
  }
) {
  const events: Array<[string, any]> = [];
  let stored: any;
  const config = {
    storagePrefix: `t${Math.random()}`,
    plugins: [
      {
        name: 'spy',
        version: '1',
        async onLoad(ctx: PluginContext) {
          await Promise.resolve();
          stored = ctx.storage;
          const names = [HOOKS.COURSE_START, HOOKS.LESSON_START, HOOKS.AFTER_QUIZ_SUBMIT, HOOKS.LESSON_COMPLETE, HOOKS.COURSE_COMPLETE];
          names.forEach((name) => ctx.registerHook(name, (data) => void events.push([name, data])));
          ctx.registerHook(HOOKS.BEFORE_QUIZ_SUBMIT, () => veto?.());
          if (deny) {
            ctx.registerGuard!({
              name: 'g',
              canAccess: ({ kind }): GuardDecision => (deny(kind) ? { allow: false, reason: 'forbidden' } : { allow: true }),
            });
          }
          extra?.(ctx);
        },
      },
    ],
  };
  render(
    <StrictMode>
      <LearnMDProvider config={config}>
        <MemoryRouter initialEntries={[path]}>
          <Routes>
            <Route path="/courses/:courseId/*" element={<CourseViewer allLessons={lessons} coursesConfig={coursesConfig} />} />
          </Routes>
        </MemoryRouter>
      </LearnMDProvider>
    </StrictMode>
  );
  return { events, names: () => events.map(([name]) => name), storage: () => stored };
}

describe('course lifecycle', () => {
  it('announces the course and the lesson once under StrictMode', async () => {
    const { names } = setup('/courses/c/one', { lessons: [lesson('one', 'One'), lesson('two', 'Two')] });
    await screen.findByText('body one');
    await waitFor(() => expect(names()).toEqual([HOOKS.COURSE_START, HOOKS.LESSON_START]));
    fireEvent.click(screen.getByRole('button', { name: 'Two' }));
    await screen.findByText('body two');
    await waitFor(() => expect(names()).toEqual([HOOKS.COURSE_START, HOOKS.LESSON_START, HOOKS.LESSON_START]));
  });

  it('announces no lesson when access to it is denied, nor mounts it', async () => {
    const Body = vi.fn(() => <div>body</div>);
    const { names } = setup('/courses/c/one', { lessons: [lesson('one', 'One', Body)], deny: (kind) => kind === 'lesson' });
    await screen.findByText('Access denied');
    expect(Body).not.toHaveBeenCalled();
    expect(names()).toEqual([HOOKS.COURSE_START]);
    expect(screen.queryByText('Finish Course')).toBeNull();
  });

  it('hides the whole course when the course is denied', async () => {
    const { names } = setup('/courses/c', { lessons: [lesson('one', 'One')], deny: (kind) => kind === 'course' });
    await screen.findByText('Access denied');
    expect(screen.queryByText('One')).toBeNull();
    expect(names()).toEqual([]);
  });

  it('renders course and lesson slots registered asynchronously', async () => {
    const register = (ctx: PluginContext) => {
      (['header:actions', 'course:before', 'course:after', 'lesson:before', 'lesson:after'] as const).forEach((slot) =>
        ctx.registerComponent({
          slot,
          name: slot,
          component: ({ courseId, lessonSlug }: any) => <span>{`${slot}|${courseId ?? ''}|${lessonSlug ?? ''}`}</span>,
        })
      );
    };
    setup('/courses/c', { lessons: [lesson('one', 'One')], extra: register });
    expect(await screen.findByText('course:before|c|')).toBeInTheDocument();
    expect(screen.getByText('course:after|c|')).toBeInTheDocument();
    expect(screen.getByText('header:actions||')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'One' }));
    expect(await screen.findByText('lesson:before|c|one')).toBeInTheDocument();
    expect(screen.getByText('lesson:after|c|one')).toBeInTheDocument();
  });

  it('blocks a vetoed attempt, then reports it before completing the lesson', async () => {
    let allow = false;
    const { events, names } = setup('/courses/c/one', {
      lessons: [lesson('one', 'One', QuizLesson as any)],
      veto: () => (allow ? undefined : { allow: false, message: 'No more tries' }),
    });
    const field = await screen.findByLabelText('Your answer');
    fireEvent.change(field, { target: { value: '  bogota ' } });
    fireEvent.click(screen.getByRole('button', { name: 'Submit Answer' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('No more tries');
    expect(screen.queryByText('Congratulations!')).toBeNull();
    allow = true;
    fireEvent.click(screen.getByRole('button', { name: 'Submit Answer' }));
    await waitFor(() => expect(names()).toContain(HOOKS.COURSE_COMPLETE));
    fireEvent.click(screen.getByRole('button', { name: 'Finish Quiz' }));
    expect(screen.getByText('Review Answers')).toBeInTheDocument();
    expect(names().indexOf(HOOKS.AFTER_QUIZ_SUBMIT)).toBeLessThan(names().indexOf(HOOKS.LESSON_COMPLETE));
    expect(events.find(([name]) => name === HOOKS.AFTER_QUIZ_SUBMIT)![1]).toEqual({
      courseId: 'c', lessonSlug: 'one', quizId: 'quiz-1', score: 100, passed: true,
    });
  });

  it('reports failed attempts without completing the lesson', async () => {
    const { events, names } = setup('/courses/c/one', { lessons: [lesson('one', 'One', QuizLesson as any)] });
    fireEvent.change(await screen.findByLabelText('Your answer'), { target: { value: 'Lima' } });
    fireEvent.click(screen.getByRole('button', { name: 'Submit Answer' }));
    await waitFor(() => expect(names()).toContain(HOOKS.AFTER_QUIZ_SUBMIT));
    expect(events.find(([name]) => name === HOOKS.AFTER_QUIZ_SUBMIT)![1]).toMatchObject({ score: 0, passed: false });
    expect(names()).not.toContain(HOOKS.LESSON_COMPLETE);
  });
});

const plan = {
  c: {
    plan: {
      lessons: [
        { slug: 'two', title: 'Two', status: 'ready' },
        { slug: 'draft', title: 'Draft', status: 'draft' },
        { slug: 'one', title: 'One', status: 'ready' },
        { slug: 'later', title: 'Later', status: 'planned' },
      ],
    },
  },
};
const planned = [lesson('one', 'One'), lesson('two', 'Two'), lesson('draft', 'Draft')];

describe('course plan', () => {
  it('orders lessons, disables pending ones and skips them in next and completion', async () => {
    const { names } = setup('/courses/c/two', { lessons: planned, coursesConfig: plan });
    await screen.findByText('body two');
    const items = screen.getAllByRole('button').filter((b) => /^(One|Two|Draft|Later)/.test(b.textContent ?? ''));
    expect(items.map((b) => b.textContent)).toEqual(['Two', 'DraftComing soon', 'One', 'LaterComing soon']);
    expect(items[1]).toBeDisabled();
    expect(items[3]).toBeDisabled();
    fireEvent.click(screen.getByRole('button', { name: /Mark Complete/ }));
    await screen.findByText('body one');
    await waitFor(() => expect(screen.getByText('50%')).toBeInTheDocument());
    fireEvent.click(screen.getByRole('button', { name: 'Finish Course' }));
    await waitFor(() => expect(names()).toContain(HOOKS.COURSE_COMPLETE));
  });

  it('does not complete a course because of a lesson that is no longer ready', async () => {
    const run = setup('/courses/c', { lessons: planned, coursesConfig: plan });
    await screen.findByText('Syllabus');
    await act(() => run.storage().completeLesson('c', 'draft'));
    fireEvent.click(screen.getByRole('button', { name: 'Two' }));
    fireEvent.click(await screen.findByRole('button', { name: /Mark Complete/ }));
    await screen.findByText('body one');
    expect(run.names()).not.toContain(HOOKS.COURSE_COMPLETE);
  });

  it.each(['draft', 'later'])('does not open %s by URL', async (slug) => {
    const { names } = setup(`/courses/c/${slug}`, { lessons: planned, coursesConfig: plan });
    expect(await screen.findByText('This lesson is not published yet.')).toBeInTheDocument();
    expect(screen.queryByText(`body ${slug}`)).toBeNull();
    expect(names()).not.toContain(HOOKS.LESSON_START);
  });

  it('follows the lessons list when there is no plan', async () => {
    setup('/courses/c/two', { lessons: planned.slice(0, 2), coursesConfig: { c: { lessons: ['two', 'one'] } } });
    await screen.findByText('body two');
    fireEvent.click(screen.getByRole('button', { name: /Mark Complete/ }));
    expect(await screen.findByText('body one')).toBeInTheDocument();
  });

  it('does not show a course without ready lessons as complete', async () => {
    const config = { c: { plan: { lessons: [{ slug: 'later', title: 'Later', status: 'planned' }] } } };
    setup('/courses/c', { lessons: [], coursesConfig: config });
    expect((await screen.findAllByText('Later')).length).toBeGreaterThan(0);
    expect(screen.getByText('0%')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Review Course|Start Course|Continue Course/ })).toBeNull();
  });

  it('counts only ready lessons in the catalog', () => {
    render(
      <LearnMDProvider config={{}}>
        <MemoryRouter>
          <CatalogViewer courses={planned} coursesConfig={plan as any} />
        </MemoryRouter>
      </LearnMDProvider>
    );
    expect(screen.getByText('2 lessons inside')).toBeInTheDocument();
  });
});

describe('standalone Quiz', () => {
  it('accepts any listed input answer, trimmed and case-insensitive', () => {
    const onComplete = vi.fn();
    render(<Quiz id="q" questions={questions} onComplete={onComplete} />);
    const submit = screen.getByRole('button', { name: 'Submit Answer' });
    fireEvent.change(screen.getByLabelText('Your answer'), { target: { value: '   ' } });
    expect(submit).toBeDisabled();
    fireEvent.change(screen.getByLabelText('Your answer'), { target: { value: ' BOGOTÁ ' } });
    fireEvent.submit(screen.getByLabelText('Your answer').closest('form')!);
    expect(onComplete).toHaveBeenCalledWith(expect.objectContaining({ score: 100, passed: true }));
  });

  it('offers options as native radios', () => {
    render(
      <Quiz
        id="q"
        questions={[{ id: 'm', type: 'multiple-choice', question: 'Pick', options: [{ id: 'a', label: 'A' }], correctAnswer: 'a' }]}
      />
    );
    fireEvent.click(screen.getByRole('radio', { name: 'A' }));
    expect(screen.getByRole('radio', { name: 'A' })).toBeChecked();
  });
});
