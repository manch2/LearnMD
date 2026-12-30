import React, { type ReactNode, useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { getTranslatedString, useLearnMD } from '@learnmd/core';
import { useMediaQuery } from '../hooks/useMediaQuery';
import { useSingleCourse } from '../components/singleCourse';
import { Progress } from '../components';
import { TableOfContents } from '../components/TableOfContents';
import { Header } from './MainLayout';
import { LayoutFrame } from './LayoutFrame';
import { focusRing, primaryText, primaryBar, primaryPill } from '../components/themeClasses';
import { useI18n } from '../hooks/useI18n';

export interface NavigationItem {
  type: 'module' | 'lesson';
  id: string;
  title: string;
  slug?: string;
  moduleId?: string;
  completed?: boolean;
  active?: boolean;
  /** Shown as "coming soon" and cannot be opened. */
  disabled?: boolean;
  children?: NavigationItem[];
}

export interface CourseLayoutProps {
  children: ReactNode;
  courseTitle: string;
  navigation: NavigationItem[];
  currentLessonSlug?: string;
  completedLessons: string[];
  progress: number;
  onNavigate: (lessonSlug: string) => void;
  sidebarCollapsible?: boolean;
  showProgress?: boolean;
  showNavigation?: boolean;
  footer?: ReactNode;
  /** Change it when new content is mounted to rebuild the table of contents. */
  contentKey?: string;
}

export function CourseLayout({
  children,
  courseTitle,
  navigation,
  currentLessonSlug,
  completedLessons,
  progress,
  onNavigate,
  sidebarCollapsible = true,
  showProgress = true,
  showNavigation = true,
  footer,
  contentKey,
}: CourseLayoutProps) {
  const { translate, currentLanguage } = useI18n();
  const { config } = useLearnMD() as any;
  const isDesktop = useMediaQuery('(min-width: 1280px)');
  const [drawerOpen, setDrawerOpen] = useState(false);
  const toggleRef = useRef<HTMLButtonElement>(null);
  const drawerRef = useRef<HTMLDivElement>(null);
  // Below the desktop width the index is a dialog over the lesson.
  const collapsible = sidebarCollapsible && showNavigation;
  const isDrawer = collapsible && !isDesktop;
  const isOpen = !isDrawer || drawerOpen;
  const singleCourse = useSingleCourse();
  const siteLinks: { label: string | Record<string, string>; path: string }[] = singleCourse
    ? []
    : config?.navigation ?? [];

  useEffect(() => setDrawerOpen(false), [currentLessonSlug, isDesktop]);

  useEffect(() => {
    const drawer = drawerRef.current;
    if (!isDrawer || !drawerOpen || !drawer) return;
    const focusable = () =>
      Array.from(drawer.querySelectorAll<HTMLElement>('a[href], button:not([disabled]), select, input'));
    focusable()[0]?.focus();

    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        setDrawerOpen(false);
        return;
      }
      if (event.key !== 'Tab') return;
      const items = focusable();
      const first = items[0];
      const last = items[items.length - 1];
      const inside = drawer.contains(document.activeElement);
      if (event.shiftKey && (!inside || document.activeElement === first)) {
        event.preventDefault();
        last?.focus();
      } else if (!event.shiftKey && (!inside || document.activeElement === last)) {
        event.preventDefault();
        first?.focus();
      }
    };
    document.addEventListener('keydown', onKeyDown);
    const toggle = toggleRef.current;
    return () => {
      document.removeEventListener('keydown', onKeyDown);
      toggle?.focus();
    };
  }, [isDrawer, drawerOpen]);

  const chooseLesson = (slug: string) => {
    setDrawerOpen(false);
    onNavigate(slug);
  };
  const [expandedModules, setExpandedModules] = useState<Set<string>>(
    new Set(navigation.map((m) => m.id))
  );

  const toggleModule = (moduleId: string) => {
    setExpandedModules((prev) => {
      const next = new Set(prev);
      if (next.has(moduleId)) {
        next.delete(moduleId);
      } else {
        next.add(moduleId);
      }
      return next;
    });
  };

  return (
    <LayoutFrame className="flex flex-col min-h-screen font-sans bg-[rgb(var(--bg-primary))] text-[rgb(var(--text-primary))] transition-colors duration-200">
      <Header 
        title={courseTitle}
        compact
        showMenuButton={!collapsible}
        actions={
          <div className="flex items-center gap-4">
            {collapsible && (
              <button
                ref={toggleRef}
                type="button"
                aria-label={translate('course.toggle_sidebar')}
                aria-expanded={drawerOpen}
                onClick={() => setDrawerOpen(!drawerOpen)}
                className="xl:hidden p-2 -ml-2 rounded-md hover:bg-[rgb(var(--bg-secondary))] mr-2"
              >
                <svg className="w-6 h-6" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M4 6h16M4 12h16M4 18h16" />
                </svg>
              </button>
            )}
            {showProgress && (
              <div className="hidden xl:flex items-center gap-3 w-36">
                <Progress value={progress} size="sm" />
                <span className="text-sm font-medium text-[rgb(var(--text-secondary))]">
                  {Math.round(progress)}%
                </span>
              </div>
            )}
          </div>
        }
      />

      {/* Main Container */}
      <div className="flex flex-1 overflow-hidden">
        {/* Left Sidebar */}
        {isDrawer && drawerOpen && (
          <div aria-hidden="true" className="fixed inset-0 z-40 bg-black/50" onClick={() => setDrawerOpen(false)} />
        )}
        {showNavigation && (
          <div
            ref={drawerRef}
            role={isDrawer ? 'dialog' : undefined}
            aria-modal={isDrawer && drawerOpen ? true : undefined}
            aria-label={isDrawer ? translate('course.contents') : undefined}
            className={`${
              isOpen ? 'translate-x-0' : '-translate-x-full invisible'
            } ${
              isDrawer ? 'fixed inset-y-0 left-0 z-50 max-w-[85vw]' : ''
            } w-72 flex-shrink-0 overflow-y-auto bg-[rgb(var(--bg-secondary))] border-r border-[rgb(var(--border-color))] transition-transform duration-300`}
          >
            {isDrawer && (
              <div className="flex justify-end p-2">
                <button
                  type="button"
                  aria-label={translate('course.close_contents')}
                  onClick={() => setDrawerOpen(false)}
                  className={`p-2 rounded-md ${focusRing}`}
                >
                  <span aria-hidden="true">×</span>
                </button>
              </div>
            )}
            <nav aria-label={translate('course.contents')} className="p-4 space-y-1">
              {navigation.map((module) => (
                <ModuleItem
                  key={module.id}
                  module={module}
                  isExpanded={expandedModules.has(module.id)}
                  currentLessonSlug={currentLessonSlug}
                  completedLessons={completedLessons}
                  onToggle={() => toggleModule(module.id)}
                  onNavigate={chooseLesson}
                />
              ))}
            </nav>
            {isDrawer && siteLinks.length > 0 && (
              <nav aria-label={translate('nav.main')} className="p-4 space-y-2 border-t border-[rgb(var(--border-color))]">
                {siteLinks.map((item) => (
                  <Link
                    key={item.path}
                    to={item.path}
                    className="block px-3 py-1 text-sm text-[rgb(var(--text-secondary))] hover:text-[rgb(var(--text-primary))]"
                  >
                    {getTranslatedString(item.label as Record<string, string>, currentLanguage)}
                  </Link>
                ))}
              </nav>
            )}
          </div>
        )}

        {/* Content Area */}
        <main id="main-content" tabIndex={-1} className="flex-1 min-w-0 overflow-y-auto w-full">
          <div className="max-w-[800px] mx-auto px-6 py-10 lg:px-12 lg:py-16">
            {children}
            {footer && (
              <div className="mt-16">{footer}</div>
            )}
          </div>
        </main>

        {/* Right Sidebar (Table of Contents) */}
        <div className="hidden xl:block w-64 flex-shrink-0 overflow-y-auto p-6 bg-transparent">
          <div className="sticky top-6">
            <TableOfContents key={contentKey} />
          </div>
        </div>
      </div>
    </LayoutFrame>
  );
}

function ModuleItem({
  module,
  isExpanded,
  currentLessonSlug,
  completedLessons,
  onToggle,
  onNavigate,
}: {
  module: NavigationItem;
  isExpanded: boolean;
  currentLessonSlug?: string;
  completedLessons: string[];
  onToggle: () => void;
  onNavigate: (slug: string) => void;
}) {
  const { translate } = useI18n();

  return (
    <div className="mb-4">
      <button
        type="button"
        aria-expanded={isExpanded}
        onClick={onToggle}
        className="w-full flex items-center justify-between px-3 py-2 text-sm font-bold text-slate-900 dark:text-gray-100 tracking-wide hover:bg-gray-200 dark:hover:bg-gray-800 rounded-md transition-colors"
      >
        <span className="truncate">{module.title}</span>
        <svg
          className={`w-4 h-4 transition-transform duration-200 ${isExpanded ? 'rotate-90' : ''}`}
          fill="none"
          viewBox="0 0 24 24"
          stroke="currentColor"
        >
          <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M9 5l7 7-7 7" />
        </svg>
      </button>

      {isExpanded && module.children && module.children.length > 0 && (
        <ul className="mt-2 space-y-1 border-l border-gray-200 dark:border-gray-700 ml-4 pl-1">
          {module.children.map((lesson) => (
            <li key={lesson.id}>
              <button
                type="button"
                disabled={lesson.disabled}
                aria-current={currentLessonSlug === lesson.id ? 'page' : undefined}
                onClick={() => lesson.slug && onNavigate(lesson.slug)}
                className={`w-full flex items-center gap-3 px-3 py-2 text-sm rounded-md transition-colors ${
                  currentLessonSlug === lesson.id
                    ? `${primaryPill} font-semibold`
                    : 'text-slate-700 dark:text-gray-300 hover:bg-gray-100 dark:hover:bg-gray-800 hover:text-slate-900 dark:hover:text-gray-100'
                } disabled:opacity-60 disabled:cursor-not-allowed ${focusRing}`}
              >
                {completedLessons.includes(lesson.id) ? (
                  <svg className="w-4 h-4 flex-shrink-0 text-[rgb(var(--color-primary-accent,var(--color-primary-600)))]" fill="currentColor" viewBox="0 0 20 20">
                    <path fillRule="evenodd" d="M10 18a8 8 0 100-16 8 8 0 000 16zm3.707-9.293a1 1 0 00-1.414-1.414L9 10.586 7.707 9.293a1 1 0 00-1.414 1.414l2 2a1 1 0 001.414 0l4-4z" clipRule="evenodd" />
                  </svg>
                ) : (
                  <div className={`w-1.5 h-1.5 rounded-full flex-shrink-0 ml-1.5 ${currentLessonSlug === lesson.id ? primaryBar : 'bg-gray-300 dark:bg-gray-600'}`} />
                )}
                <span className="truncate text-left">{lesson.title}</span>
                {lesson.disabled && (
                  <span className="ml-auto flex-shrink-0 text-xs">{translate('course.coming_soon')}</span>
                )}
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

export interface LessonNavigationProps {
  previousLesson?: { slug: string; title: string };
  nextLesson?: { slug: string; title: string };
  onPrevious?: () => void;
  onNext?: () => void;
}

export function LessonNavigation({
  previousLesson,
  nextLesson,
  onPrevious,
  onNext,
}: LessonNavigationProps) {
  const { translate } = useI18n();
  return (
    <nav className="grid grid-cols-2 gap-4 py-8 mt-12 mb-8 border-t border-gray-200 dark:border-gray-800">
      {previousLesson ? (
        <button
          onClick={onPrevious}
          className="flex flex-col items-start px-6 py-4 rounded-lg border border-gray-200 dark:border-gray-700 hover:border-[rgb(var(--color-primary-accent,var(--color-primary-500)))] hover:shadow-md transition-all group text-left"
        >
          <span className="text-xs font-semibold text-gray-500 dark:text-gray-400 group-hover:text-[rgb(var(--color-primary-accent,var(--color-primary-600)))] transition-colors uppercase tracking-wider mb-1">
            &laquo; {translate('course.previous')}
          </span>
          <span className="text-lg font-medium text-[rgb(var(--color-primary-accent,var(--color-primary-600)))] transition-colors">
            {previousLesson.title}
          </span>
        </button>
      ) : (
        <div />
      )}

      {nextLesson ? (
        <button
          onClick={onNext}
          className="flex flex-col items-end px-6 py-4 rounded-lg border border-gray-200 dark:border-gray-700 hover:border-[rgb(var(--color-primary-accent,var(--color-primary-500)))] hover:shadow-md transition-all group text-right"
        >
          <span className="text-xs font-semibold text-gray-500 dark:text-gray-400 group-hover:text-[rgb(var(--color-primary-accent,var(--color-primary-600)))] transition-colors uppercase tracking-wider mb-1">
            {translate('course.next')} &raquo;
          </span>
          <span className="text-lg font-medium text-[rgb(var(--color-primary-accent,var(--color-primary-600)))] transition-colors">
            {nextLesson.title}
          </span>
        </button>
      ) : (
        <div />
      )}
    </nav>
  );
}

export default CourseLayout;
