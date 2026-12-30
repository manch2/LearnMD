import { createContext, useContext } from 'react';

/**
 * The only course this build serves, from `VITE_LEARNMD_COURSE` (set by the
 * SCORM packager). Undefined outside Vite or when the variable is not set.
 */
export function getSingleCourse(): string | undefined {
  try {
    // Vite replaces this expression statically; elsewhere `env` is undefined.
    // @ts-ignore
    return import.meta.env.VITE_LEARNMD_COURSE || undefined;
  } catch {
    return undefined;
  }
}

/** Carries the `singleCourse` prop of LearnMDRouter. */
export const SingleCourseContext = createContext<string | undefined>(undefined);

export function useSingleCourse(): string | undefined {
  return useContext(SingleCourseContext) || getSingleCourse();
}

export const coursePath = (courseId: string) => `/courses/${encodeURIComponent(courseId)}`;
