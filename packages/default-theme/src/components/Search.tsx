import React, { useState, useCallback } from 'react';
import { Link, useInRouterContext, useParams } from 'react-router-dom';
import { getLessonStatus, normalizePlan, type Course } from '@learnmd/core';
import { useSingleCourse } from './singleCourse';
import { useI18n } from '../hooks';

export interface SearchResult {
  lessonSlug: string;
  lessonTitle: string;
  moduleId?: string;
  moduleTitle?: string;
  excerpt: string;
  score: number;
  /** Lets the result link to its lesson and be checked against the course plan. */
  courseSlug?: string;
}

export interface SearchProps {
  results: SearchResult[];
  onSearch: (query: string) => void;
  placeholder?: string;
  className?: string;
  /** Results for planned or draft lessons are left out. */
  coursesConfig?: Record<string, Course>;
  /** Overrides where a result leads. */
  getResultPath?: (result: SearchResult) => string;
}

function isReady(result: SearchResult, coursesConfig?: Record<string, Course>): boolean {
  if (!result.courseSlug) return true;
  const config = coursesConfig?.[result.courseSlug] as { plan?: unknown } | undefined;
  return getLessonStatus(normalizePlan(config?.plan), result.lessonSlug) === 'ready';
}

export function Search({
  results,
  onSearch,
  placeholder,
  className = '',
  coursesConfig,
  getResultPath,
}: SearchProps) {
  const inRouter = useInRouterContext();
  const singleCourse = useSingleCourse();
  const { translate } = useI18n();
  const [query, setQuery] = useState('');
  const [isOpen, setIsOpen] = useState(false);

  const handleChange = useCallback(
    (e: React.ChangeEvent<HTMLInputElement>) => {
      const value = e.target.value;
      setQuery(value);
      onSearch(value);
      setIsOpen(value.length > 0);
    },
    [onSearch]
  );

  const handleFocus = () => {
    if (query.length > 0) {
      setIsOpen(true);
    }
  };

  // Tabbing from the field into the results must not close them.
  const handleBlur = (event: React.FocusEvent<HTMLDivElement>) => {
    if (!event.currentTarget.contains(event.relatedTarget as Node | null)) {
      setTimeout(() => setIsOpen(false), 200);
    }
  };

  const visible = results.filter(
    (result) =>
      (!singleCourse || !result.courseSlug || result.courseSlug === singleCourse) && isReady(result, coursesConfig)
  );

  return (
    <div className={`relative ${className}`} onBlur={handleBlur}>
      <div className="relative">
        <svg
          className="absolute left-3 top-1/2 -translate-y-1/2 w-5 h-5 text-[rgb(var(--text-muted))]"
          fill="none"
          viewBox="0 0 24 24"
          stroke="currentColor"
        >
          <path
            strokeLinecap="round"
            strokeLinejoin="round"
            strokeWidth={2}
            d="M21 21l-6-6m2-5a7 7 0 11-14 0 7 7 0 0114 0z"
          />
        </svg>
        <input
          type="text"
          value={query}
          onChange={handleChange}
          onFocus={handleFocus}
          placeholder={placeholder ?? translate('search.default_placeholder')}
          aria-label={placeholder ?? translate('search.default_placeholder')}
          className="input pl-10 pr-4"
        />
        {query && (
          <button
            type="button"
            aria-label={translate('search.clear')}
            onClick={() => {
              setQuery('');
              onSearch('');
              setIsOpen(false);
            }}
            className="absolute right-3 top-1/2 -translate-y-1/2 text-[rgb(var(--text-muted))] hover:text-[rgb(var(--text-secondary))]"
          >
            <svg className="w-5 h-5" fill="none" viewBox="0 0 24 24" stroke="currentColor">
              <path
                strokeLinecap="round"
                strokeLinejoin="round"
                strokeWidth={2}
                d="M6 18L18 6M6 6l12 12"
              />
            </svg>
          </button>
        )}
      </div>

      {isOpen && visible.length > 0 && (
        <div className="absolute top-full left-0 right-0 mt-2 bg-[rgb(var(--bg-primary))] border border-[rgb(var(--border-color))] rounded-lg shadow-lg z-50 max-h-80 overflow-y-auto">
          {visible.map((result) => {
            const key = `${result.courseSlug ?? ''}/${result.lessonSlug}`;
            const path = getResultPath?.(result);
            return inRouter ? (
              <RouterResult key={key} result={result} path={path} />
            ) : (
              <a key={key} href={path ?? fallbackPath(result)} className={RESULT_CLASS}>
                <ResultBody result={result} />
              </a>
            );
          })}
        </div>
      )}

      {isOpen && query && visible.length === 0 && (
        <div className="absolute top-full left-0 right-0 mt-2 bg-[rgb(var(--bg-primary))] border border-[rgb(var(--border-color))] rounded-lg shadow-lg p-4 text-center text-[rgb(var(--text-secondary))]">
          {translate('search.noResults')}
        </div>
      )}
    </div>
  );
}

const RESULT_CLASS =
  'block px-4 py-3 hover:bg-[rgb(var(--bg-tertiary))] transition-colors border-b border-[rgb(var(--border-color))] last:border-b-0';

function fallbackPath(result: SearchResult, courseId = result.courseSlug): string {
  return courseId ? `/courses/${courseId}/${result.lessonSlug}` : result.lessonSlug;
}

/** Goes through the router, so it works with browser and hash routing. */
function RouterResult({ result, path }: { result: SearchResult; path?: string }) {
  const { courseId } = useParams();
  return (
    <Link to={path ?? fallbackPath(result, result.courseSlug ?? courseId)} className={RESULT_CLASS}>
      <ResultBody result={result} />
    </Link>
  );
}

function ResultBody({ result }: { result: SearchResult }) {
  return (
    <>
      <div className="flex items-center gap-2 mb-1">
        {result.moduleTitle && (
          <span className="text-xs text-[rgb(var(--text-muted))]">{result.moduleTitle}</span>
        )}
        <span className="text-xs text-[rgb(var(--text-muted))]">/</span>
        <span className="text-sm font-medium text-[rgb(var(--text-primary))]">
          {result.lessonTitle}
        </span>
      </div>
      <p className="text-sm text-[rgb(var(--text-secondary))] line-clamp-2">{result.excerpt}</p>
    </>
  );
}

export default Search;
