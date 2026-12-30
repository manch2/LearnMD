import React, { useState, useCallback, useContext, useEffect, useId, useRef } from 'react';
import { getTranslatedString } from '@learnmd/core';
import { useI18n } from '../hooks';
import { QuizLifecycleContext } from './quizLifecycle';
import { focusRing, primaryBar, primaryButton, primaryText, primaryTint, primaryBorder } from './themeClasses';

export interface QuizQuestion {
  id: string;
  type: 'multiple-choice' | 'true-false' | 'input';
  question: string;
  options?: Array<{ id: string; label: string }>;
  correctAnswer: string | string[];
  explanation?: string;
  points?: number;
}

export interface QuizProps {
  id: string;
  questions: QuizQuestion[];
  passingScore?: number;
  allowRetry?: boolean;
  showCorrectAnswers?: boolean;
  onComplete?: (results: QuizResults) => void;
  initialCompleted?: boolean;
  /** Score to show for a completed quiz. `null`: it was completed without one. */
  initialScore?: number | null;
}

export interface QuizResults {
  score: number;
  totalQuestions: number;
  passed: boolean;
  answers: QuizAnswer[];
}

export interface QuizAnswer {
  questionId: string;
  selectedAnswer: string;
  correct: boolean;
}

const normalizeText = (value: string) => value.trim().toLowerCase();

function isCorrectAnswer(question: QuizQuestion, answer: string): boolean {
  const accepted = Array.isArray(question.correctAnswer) ? question.correctAnswer : [question.correctAnswer];
  if (question.type !== 'input') return accepted.includes(answer);
  return accepted.some((value) => normalizeText(String(value)) === normalizeText(answer));
}

export function Quiz({
  id,
  questions,
  passingScore = 70,
  allowRetry = true,
  showCorrectAnswers = true,
  onComplete,
  initialCompleted = false,
  initialScore = 100,
}: QuizProps) {
  const { currentLanguage, translate } = useI18n();
  const [currentQuestionIndex, setCurrentQuestionIndex] = useState(0);
  const [answers, setAnswers] = useState<QuizAnswer[]>([]);
  const [selectedAnswer, setSelectedAnswer] = useState<string | null>(null);
  const [showExplanation, setShowExplanation] = useState(false);
  const [submitted, setSubmitted] = useState(false);
  /** Result of a quiz recorded earlier: its answers are not kept. */
  const recorded = (score: number): QuizResults => ({
    score,
    totalQuestions: questions.length,
    passed: score >= passingScore,
    answers: [],
  });
  const [quizCompleted, setQuizCompleted] = useState(initialCompleted && initialScore !== null);
  const [results, setResults] = useState<QuizResults | null>(
    initialCompleted && initialScore !== null ? recorded(initialScore) : null
  );
  /** The person chose to answer a quiz of an already completed lesson. */
  const [taking, setTaking] = useState(false);

  const lifecycle = useContext(QuizLifecycleContext);
  const [checking, setChecking] = useState(false);
  const [blockedMessage, setBlockedMessage] = useState<string | null>(null);
  const checkingRef = useRef(false);
  const inputId = useId();
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  // Completion can be read from storage after mounting. An attempt the user has
  // already started is left alone.
  useEffect(() => {
    if (!initialCompleted || initialScore === null || taking || answers.length > 0 || selectedAnswer !== null) return;
    setQuizCompleted(true);
    setResults(recorded(initialScore));
    // Only a change in what was recorded matters here.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [initialCompleted, initialScore]);

  const currentQuestion = questions[currentQuestionIndex];
  const isLastQuestion = currentQuestionIndex === questions.length - 1;

  const calculateScore = useCallback(
    (quizAnswers: QuizAnswer[]): QuizResults => {
      const correctAnswers = quizAnswers.filter((a) => a.correct).length;
      const score = Math.round((correctAnswers / questions.length) * 100);

      return {
        score,
        totalQuestions: questions.length,
        passed: score >= passingScore,
        answers: quizAnswers,
      };
    },
    [questions.length, passingScore]
  );

  const handleAnswerSelect = (answer: string) => {
    if (submitted || checking) return;
    setSelectedAnswer(answer);
  };

  const evaluateAnswer = (answer: string) => {
    const newAnswer: QuizAnswer = {
      questionId: currentQuestion.id,
      selectedAnswer: answer,
      correct: isCorrectAnswer(currentQuestion, answer),
    };

    const newAnswers = [...answers, newAnswer];
    setAnswers(newAnswers);
    setSubmitted(true);
    setShowExplanation(true);

    if (isLastQuestion) {
      const finalResults = calculateScore(newAnswers);
      // The result is reported now; the screen changes once the feedback was read.
      setResults(finalResults);
      if (lifecycle) {
        // Listeners hear about the attempt before the lesson is marked complete.
        void lifecycle
          .afterAttempt({ quizId: id, score: finalResults.score, passed: finalResults.passed })
          .catch(console.error)
          .then(() => onComplete?.(finalResults));
      } else {
        onComplete?.(finalResults);
      }
    }
  };

  const handleSubmitAnswer = () => {
    const answer = currentQuestion.type === 'input' ? selectedAnswer?.trim() : selectedAnswer;
    if (!answer || submitted || checkingRef.current) return;

    if (!lifecycle || answers.length > 0) {
      evaluateAnswer(answer);
      return;
    }

    // Ask before revealing anything about the answer.
    checkingRef.current = true;
    setChecking(true);
    setBlockedMessage(null);
    void lifecycle
      .beforeAttempt(id)
      .catch(() => ({ allow: false, message: undefined }))
      .then((verdict) => {
        checkingRef.current = false;
        if (!mountedRef.current) return;
        setChecking(false);
        if (verdict.allow) evaluateAnswer(answer);
        else setBlockedMessage(verdict.message || translate('quiz.attempt_blocked'));
      });
  };

  const handleNextQuestion = () => {
    if (isLastQuestion) {
      setQuizCompleted(true);
      return;
    }
    setCurrentQuestionIndex((prev) => prev + 1);
    setSelectedAnswer(null);
    setSubmitted(false);
    setShowExplanation(false);
  };

  const handleRetry = () => {
    setCurrentQuestionIndex(0);
    setAnswers([]);
    setSelectedAnswer(null);
    setSubmitted(false);
    setShowExplanation(false);
    setQuizCompleted(false);
    setResults(null);
    setBlockedMessage(null);
    setTaking(true);
  };

  const completedWithoutScore =
    initialCompleted && initialScore === null && !taking && answers.length === 0 && selectedAnswer === null;
  if (completedWithoutScore) {
    return (
      <div data-learnmd-quiz="" className="bg-[rgb(var(--bg-primary))] shadow-sm border border-[rgb(var(--border-color))] rounded-xl p-8 my-8 text-center">
        <p className="text-lg font-bold mb-4 text-[rgb(var(--text-primary))]">{translate('quiz.lesson_completed')}</p>
        <button type="button" onClick={() => setTaking(true)} className={`px-6 py-3 rounded-xl font-bold transition-colors shadow-sm ${primaryButton}`}>
          {translate('quiz.take')}
        </button>
      </div>
    );
  }

  if (quizCompleted && results) {
    return (
      <div data-learnmd-quiz="" className="bg-[rgb(var(--bg-primary))] shadow-md border border-gray-200 dark:border-gray-800 rounded-xl p-8 my-8 transition-colors">
        <div className="text-center mb-8">
          <div
            className={`inline-flex items-center justify-center w-24 h-24 rounded-full mb-6 ${results.passed
                ? 'bg-emerald-100 dark:bg-emerald-900/40 text-emerald-600 dark:text-emerald-400'
                : 'bg-rose-100 dark:bg-rose-900/40 text-rose-600 dark:text-rose-400'
              }`}
          >
            {results.passed ? (
              <svg className="w-12 h-12" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                <path
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  strokeWidth={2}
                  d="M5 13l4 4L19 7"
                />
              </svg>
            ) : (
              <svg className="w-12 h-12" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                <path
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  strokeWidth={2}
                  d="M6 18L18 6M6 6l12 12"
                />
              </svg>
            )}
          </div>
          <h2 className="text-3xl font-extrabold !mt-0 mb-3 text-slate-900 dark:text-white">
            {results.passed ? translate('quiz.congratulations') || 'Congratulations!' : translate('quiz.keep_trying') || 'Keep Trying!'}
          </h2>
          <p className={`text-5xl font-black mb-3 ${primaryText}`}>{results.score}%</p>
          {results.answers.length > 0 && (
            <p className="text-lg font-medium text-slate-500 dark:text-gray-400">
              {results.answers.filter((a) => a.correct).length} {translate('quiz.of')} {results.totalQuestions} {translate('quiz.correct') || 'correct'}
            </p>
          )}
        </div>

        {showCorrectAnswers && results.answers.length > 0 && (
          <div className="space-y-4 mb-8">
            <h3 className="text-xl font-bold border-b border-gray-200 dark:border-gray-800 pb-2 mb-4 text-slate-800 dark:text-white">{translate('quiz.review_answers') || 'Review Answers'}</h3>
            {results.answers.map((answer, index) => {
              const question = questions.find((q) => q.id === answer.questionId);
              return (
                <div
                  key={answer.questionId}
                  className={`p-5 rounded-lg border ${answer.correct
                      ? 'bg-emerald-50 dark:bg-emerald-900/10 border-emerald-200 dark:border-emerald-800/50'
                      : 'bg-rose-50 dark:bg-rose-900/10 border-rose-200 dark:border-rose-800/50'
                    }`}
                >
                  <p className="text-sm font-semibold tracking-wide uppercase text-slate-500 dark:text-gray-400 mb-2">{translate('quiz.question')} {index + 1}</p>
                  <p className="text-lg font-medium text-slate-900 dark:text-gray-200 mb-3">{question ? getTranslatedString(question.question as unknown as Record<string, string>, currentLanguage) : ''}</p>
                  <p
                    className={`font-semibold ${answer.correct ? 'text-emerald-700 dark:text-emerald-400' : 'text-rose-700 dark:text-rose-400'}`}
                  >
                    {translate('quiz.your_answer')}: {(() => {
                      const opt = question?.options?.find((o) => o.id === answer.selectedAnswer);
                      return opt ? getTranslatedString(opt.label as unknown as Record<string, string>, currentLanguage) : answer.selectedAnswer;
                    })()}
                  </p>
                  {!answer.correct && (
                    <p className="font-semibold text-emerald-700 dark:text-emerald-400 mt-2">
                      {translate('quiz.correct_answer')}:{' '}
                      {(() => {
                        if (!question) return '';
                        const correctIds = Array.isArray(question.correctAnswer) ? question.correctAnswer : [question.correctAnswer];
                        const opts = question.options?.filter((o) => correctIds.includes(o.id));
                        if (opts?.length) {
                          return opts.map((o) => getTranslatedString(o.label as unknown as Record<string, string>, currentLanguage)).join(', ');
                        }
                        return correctIds.join(', ');
                      })()}
                    </p>
                  )}
                </div>
              );
            })}
          </div>
        )}

        {allowRetry && !results.passed && (
          <button onClick={handleRetry} className={`w-full py-4 rounded-xl font-bold transition-colors shadow-sm ${primaryButton}`}>
            {translate('quiz.retry') || 'Try Again'}
          </button>
        )}
      </div>
    );
  }

  return (
    <div data-learnmd-quiz="" className="bg-[rgb(var(--bg-primary))] shadow-sm border border-gray-200 dark:border-gray-800 rounded-xl p-6 lg:p-8 my-8 transition-colors">
      <div className="mb-6">
        <div className="flex justify-between items-end mb-3">
          <span className="text-sm font-bold uppercase tracking-wider text-slate-500 dark:text-gray-400">
            {translate('quiz.question')} {currentQuestionIndex + 1} {translate('quiz.of')} {questions.length}
          </span>
          {currentQuestion.points && (
            <span className="text-xs font-bold px-3 py-1 rounded-full bg-[rgb(var(--color-primary-100))] text-[rgb(var(--color-primary-accent,var(--color-primary-600)))]">{currentQuestion.points} pts</span>
          )}
        </div>
        <div className="h-2 w-full bg-gray-100 dark:bg-gray-800 rounded-full overflow-hidden">
          <div
            className={`h-full rounded-full transition-all duration-500 ease-out ${primaryBar}`}
            style={{ width: `${((currentQuestionIndex + 1) / questions.length) * 100}%` }}
          />
        </div>
      </div>

      <h2 className="text-2xl font-bold !mt-0 mb-6 text-slate-900 dark:text-white leading-snug">
        {getTranslatedString(currentQuestion.question, currentLanguage)}
      </h2>

      {currentQuestion.type === 'input' ? (
        <form
          className="mb-8"
          onSubmit={(event) => {
            event.preventDefault();
            handleSubmitAnswer();
          }}
        >
          <label htmlFor={`${inputId}-text`} className="block text-sm font-semibold mb-2 text-slate-700 dark:text-gray-200">
            {translate('quiz.answer_label')}
          </label>
          <input
            id={`${inputId}-text`}
            type="text"
            autoComplete="off"
            value={selectedAnswer ?? ''}
            readOnly={submitted || checking}
            aria-invalid={submitted ? !isCorrectAnswer(currentQuestion, selectedAnswer ?? '') : undefined}
            onChange={(event) => handleAnswerSelect(event.target.value)}
            className="w-full p-4 rounded-xl border-2 border-gray-200 dark:border-gray-700 bg-transparent text-slate-900 dark:text-gray-100 focus:outline-none focus:ring-2 focus:ring-[rgb(var(--color-primary-accent,var(--color-primary-500)))]"
          />
          {submitted && (
            <p role="status" className="mt-2 font-semibold text-slate-700 dark:text-gray-200">
              {isCorrectAnswer(currentQuestion, selectedAnswer ?? '')
                ? translate('quiz.correct')
                : translate('quiz.incorrect')}
            </p>
          )}
        </form>
      ) : (
      <div
        className="space-y-3 mb-8"
        role="radiogroup"
        aria-label={getTranslatedString(currentQuestion.question, currentLanguage)}
      >
        {currentQuestion.options?.map((option) => {
          const isSelected = selectedAnswer === option.id;
          const isCorrect = Array.isArray(currentQuestion.correctAnswer)
            ? currentQuestion.correctAnswer.includes(option.id)
            : currentQuestion.correctAnswer === option.id;
          const label = getTranslatedString(option.label, currentLanguage);

          let className = 'block p-4 rounded-xl border-2 cursor-pointer transition-all duration-200 focus-within:ring-2 focus-within:ring-[rgb(var(--color-primary-accent,var(--color-primary-500)))]';
          if (submitted) {
            if (isCorrect) {
              className += ' bg-emerald-50 dark:bg-emerald-900/20 border-emerald-500 dark:border-emerald-500 text-emerald-900 dark:text-emerald-100';
            } else if (isSelected && !isCorrect) {
              className += ' bg-rose-50 dark:bg-rose-900/20 border-rose-500 dark:border-rose-500 text-rose-900 dark:text-rose-100';
            } else {
              className += ' border-gray-200 dark:border-gray-800 opacity-50 text-slate-500 dark:text-gray-400';
            }
          } else {
            className += isSelected
              ? ` ${primaryBorder} ${primaryTint} text-[rgb(var(--text-primary))] shadow-sm`
              : ' border-gray-200 dark:border-gray-700 hover:border-[rgb(var(--color-primary-accent,var(--color-primary-500)))] hover:bg-gray-50 dark:hover:bg-gray-800 text-slate-700 dark:text-gray-200';
          }

          return (
            <label key={option.id} className={className}>
              <input
                type="radio"
                className="sr-only"
                name={`${inputId}-${currentQuestion.id}`}
                value={option.id}
                checked={isSelected}
                disabled={submitted || checking}
                onChange={() => handleAnswerSelect(option.id)}
              />
              <div className="flex items-center gap-4">
                <div
                  aria-hidden="true"
                  className={`w-6 h-6 rounded-full border-2 flex items-center justify-center transition-colors ${isSelected
                      ? `${primaryBorder} ${primaryBar}`
                      : 'border-gray-300 dark:border-gray-600'
                    }`}
                >
                  {isSelected && <div className="w-2.5 h-2.5 rounded-full bg-[rgb(var(--bg-primary))]" />}
                </div>
                <span className="font-medium text-lg">{label}</span>
              </div>
            </label>
          );
        })}
      </div>
      )}

      {showExplanation && currentQuestion.explanation && (
        <div className={`border-l-4 rounded-r-lg p-5 mb-8 bg-[rgb(var(--bg-secondary))] ${primaryBorder}`}>
          <p className="text-[rgb(var(--text-primary))]">
            <strong className="font-bold">{translate('quiz.explanation')}:</strong> {getTranslatedString(currentQuestion.explanation, currentLanguage)}
          </p>
        </div>
      )}

      {blockedMessage && (
        <p role="alert" className="mb-4 p-4 rounded-lg border-l-4 border-rose-500 bg-rose-50 dark:bg-rose-900/20 text-rose-800 dark:text-rose-200">
          {blockedMessage}
        </p>
      )}

      <div className="flex gap-4">
        {!submitted ? (
          <button
            onClick={handleSubmitAnswer}
            type="button"
            disabled={!selectedAnswer?.trim() || checking}
            className={`w-full py-4 rounded-xl font-bold text-lg disabled:opacity-50 disabled:cursor-not-allowed transition-colors shadow-sm ${primaryButton}`}
          >
            {translate('quiz.submit') || 'Submit Answer'}
          </button>
        ) : (
          <button type="button" onClick={handleNextQuestion} className={`w-full py-4 rounded-xl font-bold text-lg transition-colors shadow-sm ${primaryButton}`}>
            {isLastQuestion ? translate('quiz.finish') || 'Finish Quiz' : translate('quiz.next_question') || 'Next Question'}
          </button>
        )}
      </div>
    </div>
  );
}

export default Quiz;
