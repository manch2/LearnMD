import React, { type ReactNode } from 'react';
import { BrowserRouter, HashRouter, Navigate, useLocation } from 'react-router-dom';
import { SingleCourseContext, coursePath, getSingleCourse } from './singleCourse';

export interface LearnMDRouterProps {
  /** Ignored in hash mode, where the deployment path is already outside the hash. */
  basename?: string;
  mode?: 'hash' | 'browser';
  /** Serve only this course: every other route leads to it. Defaults to `VITE_LEARNMD_COURSE`. */
  singleCourse?: string;
  children: ReactNode;
}

function envMode(): string | undefined {
  try {
    // Vite replaces this expression statically; elsewhere `env` is undefined.
    // @ts-ignore
    return import.meta.env.VITE_LEARNMD_ROUTER;
  } catch {
    return undefined;
  }
}

function OnlyCourse({ courseId, children }: { courseId: string; children: ReactNode }) {
  const { pathname } = useLocation();
  const [, section, current] = pathname.split('/');
  const inCourse = section === 'courses' && (current === courseId || current === encodeURIComponent(courseId));
  return inCourse ? <>{children}</> : <Navigate replace to={coursePath(courseId)} />;
}

export function LearnMDRouter({ basename, mode, singleCourse, children }: LearnMDRouterProps) {
  const course = singleCourse || getSingleCourse();
  const content = course ? (
    <SingleCourseContext.Provider value={course}>
      <OnlyCourse courseId={course}>{children}</OnlyCourse>
    </SingleCourseContext.Provider>
  ) : (
    children
  );

  if ((mode ?? envMode()) === 'hash') {
    return <HashRouter>{content}</HashRouter>;
  }
  return <BrowserRouter basename={basename}>{content}</BrowserRouter>;
}
