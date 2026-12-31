import React from 'react';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { HashRouter, MemoryRouter, Route, Routes, BrowserRouter } from 'react-router-dom';
import { afterEach, describe, expect, it } from 'vitest';
// @ts-ignore
import { useMDXComponents } from '@mdx-js/react';
import { LearnMDProvider, type PluginContext } from '@learnmd/core';
import { CourseViewer } from './CourseViewer';
import { CatalogViewer } from './CatalogViewer';
import { TableOfContents } from './TableOfContents';
import { LanguageSwitcher } from './LanguageSwitcher';
import { MDXLink } from './MDXLink';
import { Title } from './Title';

afterEach(() => window.history.replaceState(null, '', '/'));

const spanish = { defaultLanguage: 'es', availableLanguages: ['es'] };
const coursesConfig = {
  c: { title: 'Gestión del conocimiento', description: 'Que no se pierda.' },
  soon: {
    title: 'Curso futuro',
    description: 'Todavía en plan.',
    difficulty: 'beginner',
    estimatedTime: '40 minutos',
    plan: { lessons: [{ slug: 'a', title: 'A', status: 'planned' }] },
  },
} as any;
const lesson = (slug: string, Component: React.ComponentType = () => <p>body</p>) => ({
  courseSlug: 'c',
  slug,
  Component,
  frontmatter: { title: `Título ${slug}` },
});

const viewer = (
  path: string,
  lessons: ReturnType<typeof lesson>[],
  props: Partial<React.ComponentProps<typeof CourseViewer>> = {},
  config: object = {}
) =>
  render(
    <LearnMDProvider config={{ ...spanish, navigation: [{ label: 'Proyecto', path: '/p' }], ...config }}>
      <MemoryRouter initialEntries={[path]}>
        <Routes>
          <Route
            path="/courses/:courseId/*"
            element={<CourseViewer allLessons={lessons} coursesConfig={coursesConfig} {...props} />}
          />
        </Routes>
      </MemoryRouter>
    </LearnMDProvider>
  );

const headings = () => screen.getAllByRole('heading', { level: 1 }).map((node) => node.textContent);

describe('configured language', () => {
  it('applies to theme texts from the first render and offers no switcher', () => {
    const { container } = render(
      <LearnMDProvider config={spanish}>
        <main>
          <h2>Uno</h2>
        </main>
        <TableOfContents />
        <LanguageSwitcher />
      </LearnMDProvider>
    );
    expect(container.querySelector('button')).toBeNull();
    viewer('/courses/c/one', [lesson('one')]);
    expect(screen.getByRole('button', { name: /Finalizar curso/ })).toBeInTheDocument();
    expect(screen.queryByText('On this page')).toBeNull();
  });
});

describe('course and lesson titles', () => {
  it('uses the configured course title and adds the lesson title once', () => {
    viewer('/courses/c/one', [lesson('one')]);
    expect(headings()).toEqual(['Título one']);
    expect(screen.getAllByText('Gestión del conocimiento').length).toBeGreaterThan(0);
    expect(screen.queryByText('C')).toBeNull();
  });

  it('adds nothing when the lesson has its own h1', () => {
    viewer('/courses/c/one', [lesson('one', () => <Title>Propio</Title>)]);
    expect(headings()).toEqual(['Propio']);
  });

  it('gives way to a title a plugin adds, even late', async () => {
    const plugin = {
      name: 'titles',
      version: '1',
      async onLoad(ctx: PluginContext) {
        await Promise.resolve();
        ctx.registerComponent({ slot: 'lesson:before', name: 't', component: () => <h1>Del sitio</h1> });
      },
    };
    viewer('/courses/c/one', [lesson('one')], {}, { plugins: [plugin] });
    await screen.findByText('Del sitio');
    await waitFor(() => expect(headings()).toEqual(['Del sitio']));
  });

  it('renders the overview content without a second h1', () => {
    function Overview() {
      const { h1: H1 = 'h1' } = useMDXComponents() as any;
      return (
        <>
          <H1>Gestión del conocimiento</H1>
          <p>Para quién es</p>
        </>
      );
    }
    viewer('/courses/c', [lesson('one')], { overviews: { c: Overview } });
    expect(screen.getByText('Para quién es')).toBeInTheDocument();
    expect(headings()).toEqual(['Gestión del conocimiento']);
  });
});

describe('course index on small screens', () => {
  it('starts closed, traps focus, and closes with Escape or a choice', async () => {
    viewer('/courses/c/one', [lesson('one'), lesson('two')]);
    const toggle = screen.getByRole('button', { name: 'Mostrar u ocultar la navegación del curso' });
    expect(toggle).toHaveAttribute('aria-expanded', 'false');
    expect(screen.queryByRole('button', { name: 'Menú' })).toBeNull();

    fireEvent.click(toggle);
    const dialog = screen.getByRole('dialog', { name: 'Contenido del curso' });
    const close = within(dialog).getByRole('button', { name: 'Cerrar el contenido del curso' });
    const link = within(dialog).getByRole('link', { name: 'Proyecto' });
    expect(document.activeElement).toBe(close);
    fireEvent.keyDown(document.activeElement!, { key: 'Tab', shiftKey: true });
    expect(document.activeElement).toBe(link);
    fireEvent.keyDown(document.activeElement!, { key: 'Tab' });
    expect(document.activeElement).toBe(close);

    fireEvent.keyDown(document.activeElement!, { key: 'Escape' });
    expect(toggle).toHaveAttribute('aria-expanded', 'false');
    expect(document.activeElement).toBe(toggle);

    fireEvent.click(toggle);
    fireEvent.click(within(dialog).getByRole('button', { name: 'Título two' }));
    expect(toggle).toHaveAttribute('aria-expanded', 'false');
    expect(document.activeElement).toBe(toggle);
    expect(headings()).toEqual(['Título two']);
  });
});

describe('Markdown links', () => {
  const links = (
    <>
      <MDXLink href="/page">internal</MDXLink>
      <MDXLink href="/base/other">with base</MDXLink>
      <MDXLink href="/docs/file.pdf">file</MDXLink>
      <MDXLink href="https://example.test/x">external</MDXLink>
      <MDXLink href="#part">anchor</MDXLink>
    </>
  );
  const href = (name: string) => screen.getByRole('link', { name }).getAttribute('href');

  it('respects the base path without doubling it', () => {
    window.history.replaceState(null, '', '/base/');
    render(<BrowserRouter basename="/base/">{links}</BrowserRouter>);
    expect(href('internal')).toBe('/base/page');
    expect(href('with base')).toBe('/base/other');
    expect(href('file')).toBe('/docs/file.pdf');
    expect(href('external')).toBe('https://example.test/x');
    expect(href('anchor')).toBe('#part');
  });

  it('works with the hash router, anchors included', () => {
    window.history.replaceState(null, '', '/#/here');
    render(
      <HashRouter>
        <Routes>
          <Route path="/here" element={links} />
          <Route path="/page" element={<p>target</p>} />
        </Routes>
      </HashRouter>
    );
    expect(href('internal')).toBe('#/page');
    fireEvent.click(screen.getByRole('link', { name: 'anchor' }));
    expect(window.location.hash).toBe('#/here');
    fireEvent.click(screen.getByRole('link', { name: 'internal' }));
    expect(screen.getByText('target')).toBeInTheDocument();
  });
});

describe('catalog', () => {
  it('lists planned courses as coming soon with their details', () => {
    const { container } = render(
      <LearnMDProvider config={spanish}>
        <MemoryRouter>
          <CatalogViewer courses={[lesson('one')]} coursesConfig={coursesConfig} />
        </MemoryRouter>
      </LearnMDProvider>
    );
    const card = screen.getByRole('link', { name: /Curso futuro/ });
    expect(card).toHaveTextContent('Todavía en plan.');
    expect(card).toHaveTextContent('Principiante');
    expect(card).toHaveTextContent('40 minutos');
    expect(card).toHaveTextContent('Próximamente');
    expect(card).not.toHaveTextContent(/(lección|lecciones) dentro/);
    expect(screen.getByRole('link', { name: /Gestión del conocimiento/ })).toHaveTextContent('1 lección dentro');
    expect(container.querySelectorAll('h1')).toHaveLength(1);
    expect(container.querySelector('main h3')).not.toBeNull();
  });
});
