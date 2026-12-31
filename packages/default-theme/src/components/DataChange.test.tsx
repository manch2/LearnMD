import React, { StrictMode } from 'react';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { describe, expect, it, vi } from 'vitest';
// @ts-ignore
import { useMDXComponents } from '@mdx-js/react';
import { HOOKS, LearnMDProvider, useLearnMD, createDefaultUserProfile } from '@learnmd/core';
import { CourseViewer } from './CourseViewer';
import { ProfileViewer } from './ProfileViewer';

const progressFor = (completed: string[]) => ({
  c: {
    courseId: 'c',
    lessons: {},
    completedLessons: completed,
    totalPoints: 0,
    badges: [],
    startedAt: 1,
    lastAccessedAt: 1,
  },
});

/** Storage whose user can be swapped, with reads that can be held back. */
function fakeStorage() {
  let user = { name: 'Ada', completed: ['one'] };
  let gate: Promise<void> = Promise.resolve();
  const read = async <T,>(value: () => T): Promise<T> => {
    const snapshot = value();
    await gate;
    return snapshot;
  };
  const storage: any = {
    getUserProfile: vi.fn(() =>
      read(() => ({
        ...createDefaultUserProfile(),
        name: user.name,
        badges: user.name ? [{ id: 'b', name: `badge of ${user.name}`, description: '', earnedAt: 1 }] : [],
      }))
    ),
    getAllCourseProgress: vi.fn(() => read(() => (user.completed.length ? progressFor(user.completed) : {}))),
    getCourseProgress: vi.fn(() => read(() => (user.completed.length ? progressFor(user.completed).c : null))),
    saveUserProfile: vi.fn(async () => {}),
    saveCourseProgress: vi.fn(async () => {}),
    completeLesson: vi.fn(async () => {}),
  };
  return {
    storage,
    switchTo: (next: typeof user) => (user = next),
    hold() {
      let release!: () => void;
      gate = new Promise((resolve) => (release = resolve));
      return () => {
        gate = Promise.resolve();
        release();
      };
    },
  };
}

let learnmd: any;
function Grab() {
  learnmd = useLearnMD();
  return null;
}
const changed = (payload: object = {}) =>
  act(async () => void (await learnmd.emit(HOOKS.DATA_CHANGED, payload)));

const renderWith = (storage: any, path: string, ui: React.ReactNode) =>
  render(
    <StrictMode>
      <LearnMDProvider config={{ storage, gamification: false }}>
        <Grab />
        <MemoryRouter initialEntries={[path]}>{ui}</MemoryRouter>
      </LearnMDProvider>
    </StrictMode>
  );

describe('DATA_CHANGED', () => {
  it('drops the previous user from the profile at once and ignores older reads', async () => {
    const data = fakeStorage();
    renderWith(data.storage, '/profile', <ProfileViewer />);
    expect(await screen.findByText('badge of Ada')).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText('Full Name'), { target: { value: 'Ada typed' } });

    // A read for Ada is still on its way when she signs out.
    const release = data.hold();
    await changed({ courseId: 'c' });
    data.switchTo({ name: '', completed: [] });
    release();
    await changed();

    await waitFor(() => expect(screen.getByText('No course progress yet.')).toBeInTheDocument());
    expect(screen.queryByText('badge of Ada')).toBeNull();
    expect(screen.getByLabelText('Full Name')).toHaveValue('');
  });

  it('shows nothing of the previous user while the new data is being read', async () => {
    const data = fakeStorage();
    renderWith(data.storage, '/profile', <ProfileViewer />);
    await screen.findByText('badge of Ada');
    const release = data.hold();
    data.switchTo({ name: 'Grace', completed: [] });
    await changed();
    expect(screen.queryByText('badge of Ada')).toBeNull();
    expect(screen.getByLabelText('Full Name')).toHaveValue('');
    await act(async () => release());
    expect(await screen.findByText('badge of Grace')).toBeInTheDocument();
  });

  it('resets course progress and quiz results', async () => {
    const data = fakeStorage();
    data.switchTo({ name: 'Ada', completed: [] });
    function LessonWithQuiz() {
      const { Quiz } = useMDXComponents() as any;
      return (
        <Quiz id="q" questions={[{ id: '1', type: 'input', question: 'Say yes', correctAnswer: 'yes' }]} />
      );
    }
    const lessons = [{ courseSlug: 'c', slug: 'one', Component: LessonWithQuiz, frontmatter: { title: 'One' } }];
    renderWith(
      data.storage,
      '/courses/c/one',
      <Routes>
        <Route path="/courses/:courseId/*" element={<CourseViewer allLessons={lessons} />} />
      </Routes>
    );
    fireEvent.change(await screen.findByLabelText('Your answer'), { target: { value: 'yes' } });
    fireEvent.click(screen.getByRole('button', { name: 'Submit Answer' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Finish Quiz' }));
    expect(screen.getByText('Review Answers')).toBeInTheDocument();

    await changed();
    expect(screen.queryByText('Review Answers')).toBeNull();
    expect(await screen.findByLabelText('Your answer')).toBeInTheDocument();
    expect(screen.getByLabelText('Your answer')).toHaveValue('');

    data.switchTo({ name: 'Grace', completed: ['one'] });
    await changed();
    expect(await screen.findByText('100%', { selector: 'span' })).toBeInTheDocument();
    data.switchTo({ name: '', completed: [] });
    await changed();
    expect(await screen.findByText('0%')).toBeInTheDocument();
  });
});
