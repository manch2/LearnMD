import React from 'react';
import { fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { LearnMDProvider } from '@learnmd/core';
import { LearnMDRouter } from './LearnMDRouter';
import { CourseViewer } from './CourseViewer';
import { CatalogViewer } from './CatalogViewer';
import { Search } from './Search';
import { getSingleCourse } from './singleCourse';

const lessons = [{ courseSlug: 'c', slug: 'one', Component: () => <p>body</p>, frontmatter: { title: 'One' } }];
const config = {
  navigation: [{ label: 'About', path: '/about' }],
  theme: { footer: 'My footer', logoText: 'Brand' },
};

function Where() {
  return <span data-testid="path">{useLocation().pathname}</span>;
}

const app = (
  <>
    <Where />
    <Routes>
      <Route path="/" element={<CatalogViewer courses={lessons} />} />
      <Route path="/about" element={<p>about page</p>} />
      <Route path="/courses/:courseId/*" element={<CourseViewer allLessons={lessons} />} />
    </Routes>
  </>
);

const at = (url: string, singleCourse?: string) => {
  window.history.replaceState(null, '', url);
  return render(
    <LearnMDProvider config={config}>
      <LearnMDRouter singleCourse={singleCourse}>{app}</LearnMDRouter>
    </LearnMDProvider>
  );
};

const expectCourseOnly = () => {
  expect(screen.getByTestId('path')).toHaveTextContent('/courses/c');
  expect(screen.queryByRole('link', { name: 'About' })).toBeNull();
  expect(screen.queryByRole('link', { name: 'User Profile' })).toBeNull();
  expect(screen.queryByRole('button', { name: 'Menu' })).toBeNull();
  expect(screen.getByRole('link', { name: /Brand/ })).toHaveAttribute('href', '/courses/c');
  expect(screen.getByRole('button', { name: /Switch to/ })).toBeInTheDocument();
  expect(screen.getByText('My footer')).toBeInTheDocument();
  expect(screen.getByText('0%')).toBeInTheDocument();
};

afterEach(() => {
  vi.unstubAllEnvs();
  window.history.replaceState(null, '', '/');
});

describe('single course', () => {
  it('is off by default', () => {
    expect(getSingleCourse()).toBeUndefined();
    at('/about');
    expect(screen.getByText('about page')).toBeInTheDocument();
  });

  it.each(['/', '/about', '/profile', '/courses/other', '/nothing/here'])(
    'leads %s to the course named by the environment',
    (url) => {
      vi.stubEnv('VITE_LEARNMD_COURSE', 'c');
      expect(getSingleCourse()).toBe('c');
      at(url);
      expectCourseOnly();
    }
  );

  it('can be asked for with a prop, and keeps lesson routes', () => {
    at('/courses/c/one', 'c');
    expect(screen.getByText('body')).toBeInTheDocument();
    expect(screen.getByTestId('path')).toHaveTextContent('/courses/c/one');
    expect(screen.queryByRole('link', { name: 'About' })).toBeNull();
  });

  it('applies to an app with its own router', () => {
    vi.stubEnv('VITE_LEARNMD_COURSE', 'c');
    render(
      <LearnMDProvider config={config}>
        <MemoryRouter initialEntries={['/']}>{app}</MemoryRouter>
      </LearnMDProvider>
    );
    expectCourseOnly();
  });

  it('keeps search inside the course', () => {
    vi.stubEnv('VITE_LEARNMD_COURSE', 'c');
    const result = { lessonSlug: 'x', excerpt: '', score: 1 };
    render(
      <Search
        onSearch={vi.fn()}
        results={[
          { ...result, courseSlug: 'c', lessonTitle: 'Inside' },
          { ...result, courseSlug: 'd', lessonTitle: 'Outside' },
        ]}
      />
    );
    fireEvent.change(screen.getByRole('textbox'), { target: { value: 'x' } });
    expect(screen.getByText('Inside')).toBeInTheDocument();
    expect(screen.queryByText('Outside')).toBeNull();
  });
});
