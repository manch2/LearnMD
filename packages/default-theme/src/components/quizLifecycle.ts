import { createContext } from 'react';

export interface QuizLifecycle {
  /** Called once per attempt, before the first answer is evaluated. */
  beforeAttempt(quizId: string): Promise<{ allow: boolean; message?: string }>;
  /** Called when an attempt ends, passed or not. */
  afterAttempt(result: { quizId: string; score: number; passed: boolean }): Promise<void>;
}

/** Optional: without a provider a quiz works on its own. */
export const QuizLifecycleContext = createContext<QuizLifecycle | null>(null);
