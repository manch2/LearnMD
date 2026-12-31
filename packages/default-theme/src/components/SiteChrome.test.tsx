import React from 'react';
import { fireEvent, render, screen } from '@testing-library/react';
import { HashRouter, MemoryRouter, Route, Routes } from 'react-router-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { LearnMDProvider, createDefaultUserProfile } from '@learnmd/core';
import { MainLayout, Header } from '../layouts/MainLayout';
import { ProfileViewer } from './ProfileViewer';
import { Search } from './Search';

const results = [
  { courseSlug: 'c', lessonSlug: 'one', lessonTitle: 'One', excerpt: 'x', score: 1 },
  { courseSlug: 'c', lessonSlug: 'draft', lessonTitle: 'Draft', excerpt: 'x', score: 1 },
];
const coursesConfig = { c: { plan: { lessons: [{ slug: 'draft', title: 'Draft', status: 'draft' }] } } } as any;
const open = () => fireEvent.change(screen.getByRole('textbox'), { target: { value: 'o' } });

afterEach(() => window.history.replaceState(null, '', '/'));

describe('Search', () => {
  it('navigates with the hash router and hides lessons that are not ready', () => {
    render(
      <HashRouter>
        <Routes>
          <Route path="/" element={<Search results={results} onSearch={vi.fn()} coursesConfig={coursesConfig} />} />
          <Route path="/courses/:courseId/*" element={<p>lesson page</p>} />
        </Routes>
      </HashRouter>
    );
    open();
    expect(screen.queryByText('Draft')).toBeNull();
    expect(screen.getByRole('link', { name: /One/ })).toHaveAttribute('href', '#/courses/c/one');
    fireEvent.click(screen.getByRole('link', { name: /One/ }));
    expect(screen.getByText('lesson page')).toBeInTheDocument();
    expect(window.location.hash).toBe('#/courses/c/one');
  });

  it('uses the course of the current route when the result names none', () => {
    render(
      <MemoryRouter initialEntries={['/courses/k/intro']}>
        <Routes>
          <Route
            path="/courses/:courseId/*"
            element={<Search results={[{ ...results[0], courseSlug: undefined }]} onSearch={vi.fn()} />}
          />
        </Routes>
      </MemoryRouter>
    );
    open();
    expect(screen.getByRole('link', { name: /One/ })).toHaveAttribute('href', '/courses/k/one');
  });
});

describe('profile progress', () => {
  it('counts only ready lessons', async () => {
    const storage: any = {
      getUserProfile: async () => createDefaultUserProfile(),
      getAllCourseProgress: async () => ({
        c: { courseId: 'c', completedLessons: ['one', 'draft'], lessons: {}, progressPercentage: 90 },
      }),
    };
    const courses = ['one', 'two', 'draft'].map((slug) => ({ courseSlug: 'c', slug, frontmatter: {} }));
    const { container } = render(
      <LearnMDProvider config={{ storage, gamification: false }}>
        <MemoryRouter>
          <ProfileViewer courses={courses} coursesConfig={coursesConfig} />
        </MemoryRouter>
      </LearnMDProvider>
    );
    await screen.findByText('C');
    expect(container.querySelector('[style*="width"]')).toHaveStyle({ width: '50%' });
  });
});

describe('layout chrome', () => {
  const page = (theme: object) => (
    <LearnMDProvider config={{ title: 'Site', theme, navigation: [{ label: 'About', path: '/about' }] }}>
      <MemoryRouter>
        <MainLayout>
          <MainLayout>
            <Header />
            <p>content</p>
          </MainLayout>
        </MainLayout>
      </MemoryRouter>
    </LearnMDProvider>
  );

  it('shows the configured logo and footer once, with named controls', () => {
    render(page({ logoUrl: '/logo.png', logoAlt: 'Acme', footer: { en: 'Degree project', es: 'Proyecto' } }));
    expect(screen.getByRole('img', { name: 'Acme' })).toHaveAttribute('src', '/logo.png');
    expect(screen.queryByText('📚')).toBeNull();
    expect(screen.getAllByText('Degree project')).toHaveLength(1);
    expect(screen.getByRole('link', { name: 'User Profile' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Switch to/ })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Menu' })).toBeInTheDocument();
  });

  it('keeps the default icon and adds no footer without configuration', () => {
    const { container } = render(page({}));
    expect(screen.getByText('📚')).toBeInTheDocument();
    expect(container.querySelector('footer')).toBeNull();
  });

  it('skips to the content without touching the hash', () => {
    render(page({}));
    const links = screen.getAllByRole('link', { name: 'Skip to content' });
    expect(links).toHaveLength(1);
    fireEvent.click(links[0]);
    expect(document.activeElement).toHaveTextContent('content');
    expect(document.activeElement?.tagName).toBe('P');
    expect(window.location.hash).toBe('');
  });
});
