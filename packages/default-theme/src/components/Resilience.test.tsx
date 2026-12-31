import React, { StrictMode } from 'react';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { describe, expect, it, vi } from 'vitest';
// @ts-ignore
import { useMDXComponents } from '@mdx-js/react';
import { HOOKS, LearnMDProvider, StorageManager, useLearnMD, type GuardDecision, type PluginContext } from '@learnmd/core';
import { CourseViewer } from './CourseViewer';
import { CourseOverview } from './CourseOverview';
import { Quiz } from './Quiz';

const questions = [
  { id: '1', type: 'input' as const, question: 'First?', correctAnswer: 'a', explanation: 'Because A' },
  { id: '2', type: 'input' as const, question: 'Second?', correctAnswer: 'b', explanation: 'Because B' },
];
function WithQuiz() {
  const { Quiz: MdxQuiz } = useMDXComponents() as any;
  return <MdxQuiz id="q" questions={questions} />;
}
const lessons = [
  { courseSlug: 'c', slug: 'one', Component: WithQuiz, frontmatter: { title: 'One' } },
  { courseSlug: 'c', slug: 'two', Component: () => <p>second lesson</p>, frontmatter: { title: 'Two' } },
];

let learnmd: any;
function Grab() {
  learnmd = useLearnMD();
  return null;
}
const emit = (hook: string, payload: object = {}) => act(async () => void (await learnmd.emit(hook, payload)));

function setup(path = '/courses/c/one', prefix = `r${Math.random()}`) {
  const state: { decision: GuardDecision; events: string[] } = { decision: { allow: true }, events: [] };
  const storage = new StorageManager(prefix);
  const plugin = {
    name: 'spy',
    version: '1',
    onLoad(ctx: PluginContext) {
      ctx.registerGuard!({ name: 'g', canAccess: async () => state.decision });
      [HOOKS.COURSE_START, HOOKS.LESSON_START, HOOKS.LESSON_COMPLETE, HOOKS.COURSE_COMPLETE].forEach((name) =>
        ctx.registerHook(name, () => void state.events.push(name))
      );
    },
  };
  const config = { storage, plugins: [plugin] };
  render(
    <StrictMode>
      <LearnMDProvider config={config}>
        <Grab />
        <MemoryRouter initialEntries={[path]}>
          <Routes>
            <Route path="/courses/:courseId/*" element={<CourseViewer allLessons={lessons} />} />
          </Routes>
        </MemoryRouter>
      </LearnMDProvider>
    </StrictMode>
  );
  const count = (name: string) => state.events.filter((event) => event === name).length;
  return { state, storage, count };
}

const answer = async (value: string) => {
  fireEvent.change(screen.getByLabelText('Your answer'), { target: { value } });
  fireEvent.click(screen.getByRole('button', { name: 'Submit Answer' }));
};

describe('revalidating access', () => {
  it('keeps the quiz while asking again and through a failed check', async () => {
    const { state } = setup();
    fireEvent.change(await screen.findByLabelText('Your answer'), { target: { value: 'half' } });
    await emit(HOOKS.ACCESS_CHANGED);
    expect(screen.getByLabelText('Your answer')).toHaveValue('half');
    state.decision = { allow: false, reason: 'unavailable' };
    await emit(HOOKS.ACCESS_CHANGED);
    expect(screen.getByLabelText('Your answer')).toHaveValue('half');
    state.decision = { allow: false, reason: 'forbidden' };
    await emit(HOOKS.ACCESS_CHANGED);
    expect(await screen.findByText('Access denied')).toBeInTheDocument();
    expect(screen.queryByLabelText('Your answer')).toBeNull();
  });

  it('does not keep it through a failed check for another user', async () => {
    const { state } = setup();
    await screen.findByLabelText('Your answer');
    state.decision = { allow: false, reason: 'unavailable' };
    await emit(HOOKS.DATA_CHANGED);
    await emit(HOOKS.ACCESS_CHANGED);
    expect(await screen.findByText('Content unavailable')).toBeInTheDocument();
  });

  it('keeps a message sent just before the course is closed', async () => {
    const { state } = setup();
    await screen.findByLabelText('Your answer');
    state.decision = { allow: false, reason: 'unauthenticated' };
    await act(async () => {
      await learnmd.emit(HOOKS.NOTIFY, { level: 'warning', message: 'session expired' });
      await learnmd.emit(HOOKS.ACCESS_CHANGED);
    });
    await screen.findByText('Sign in required');
    expect(screen.getByText('session expired')).toBeInTheDocument();
  });
});

describe('start events', () => {
  it('follow navigation only, not changes of access or data', async () => {
    const { state, count } = setup();
    await screen.findByLabelText('Your answer');
    await waitFor(() => expect(count(HOOKS.LESSON_START)).toBe(1));
    await emit(HOOKS.DATA_CHANGED);
    await emit(HOOKS.ACCESS_CHANGED);
    state.decision = { allow: false, reason: 'forbidden' };
    await emit(HOOKS.ACCESS_CHANGED);
    await screen.findByText('Access denied');
    state.decision = { allow: true };
    await emit(HOOKS.ACCESS_CHANGED);
    await screen.findByLabelText('Your answer');
    expect(count(HOOKS.LESSON_START)).toBe(1);
    expect(count(HOOKS.COURSE_START)).toBe(1);

    fireEvent.click(screen.getByRole('button', { name: 'Two' }));
    await screen.findByText('second lesson');
    await waitFor(() => expect(count(HOOKS.LESSON_START)).toBe(2));
    fireEvent.click(screen.getByRole('button', { name: 'One' }));
    await waitFor(() => expect(count(HOOKS.LESSON_START)).toBe(3));
  });
});

describe('reconciling completion', () => {
  it('marks a course finished elsewhere, on load and after a data change, once', async () => {
    const prefix = `rc${Math.random()}`;
    const first = new StorageManager(prefix);
    await first.completeLesson('c', 'one');
    await first.completeLesson('c', 'two');
    const { count, storage } = setup('/courses/c', prefix);
    await waitFor(() => expect(count(HOOKS.COURSE_COMPLETE)).toBe(1));
    await emit(HOOKS.DATA_CHANGED, { courseId: 'c' });
    await emit(HOOKS.DATA_CHANGED);
    expect((await storage.getCourseProgress('c'))?.completedAt).toBeDefined();
    expect(count(HOOKS.COURSE_COMPLETE)).toBe(1);

    await storage.clear();
    await storage.completeLesson('c', 'one');
    await emit(HOOKS.DATA_CHANGED);
    await storage.completeLesson('c', 'two');
    await emit(HOOKS.DATA_CHANGED, { courseId: 'c' });
    await waitFor(() => expect(count(HOOKS.COURSE_COMPLETE)).toBe(2));
  });
});

describe('completed lessons and their quiz', () => {
  it('show no score when none was recorded, and let the person take the quiz', async () => {
    const { count, storage } = setup();
    await screen.findByLabelText('Your answer');
    await act(() => storage.completeLesson('c', 'one'));
    await emit(HOOKS.DATA_CHANGED, { courseId: 'c' });
    expect(await screen.findByText('Lesson completed')).toBeInTheDocument();
    expect(screen.queryByText('100%', { selector: 'p' })).toBeNull();
    expect(screen.queryByText('Congratulations!')).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: 'Take the quiz' }));
    await answer('a');
    fireEvent.click(await screen.findByRole('button', { name: 'Next Question' }));
    await answer('b');
    await waitFor(async () => expect((await storage.getLessonProgress('c', 'one'))?.quizScore).toBe(100));
    expect(count(HOOKS.LESSON_COMPLETE)).toBe(0);
  });

  it('show the recorded score', async () => {
    const prefix = `s${Math.random()}`;
    await new StorageManager(prefix).completeLesson('c', 'one', 80, true);
    setup('/courses/c/one', prefix);
    expect(await screen.findByText('80%', { selector: 'p' })).toBeInTheDocument();
    expect(screen.queryByText(/correct$/i)).toBeNull();
    expect(screen.queryByText('Review Answers')).toBeNull();
  });
});

describe('last question', () => {
  it('shows its feedback before the result, which is already reported', async () => {
    const onComplete = vi.fn();
    render(<Quiz id="q" questions={[questions[1]]} onComplete={onComplete} />);
    await answer('b');
    expect(onComplete).toHaveBeenCalledTimes(1);
    expect(screen.getByText(/Because B/)).toBeInTheDocument();
    expect(screen.queryByText('Congratulations!')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Finish Quiz' }));
    expect(screen.getByText('Congratulations!')).toBeInTheDocument();
  });
});

describe('course cover', () => {
  const course = { id: 'c', title: 'C', modules: [], lessons: ['one'], frontmatter: {} as any, basePath: '/courses/c' };

  it('uses the full width without side content and does not underline the syllabus', () => {
    const view = render(
      <MemoryRouter>
        <CourseOverview course={course} />
      </MemoryRouter>
    );
    expect(view.container.querySelector('.md\\:grid-cols-3')).toBeNull();
    expect(screen.getByRole('link', { name: /one/ }).className).toContain('!no-underline');
    view.rerender(
      <MemoryRouter>
        <CourseOverview course={{ ...course, prerequisites: ['Git'] }} />
      </MemoryRouter>
    );
    expect(view.container.querySelector('.md\\:grid-cols-3')).not.toBeNull();
  });
});
