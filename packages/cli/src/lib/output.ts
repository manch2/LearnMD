import chalk from 'chalk';
import { CliError } from './errors.js';

export interface JsonOption {
  json?: boolean;
}

export function errorPayload(error: unknown) {
  return error instanceof CliError
    ? { code: error.code, message: error.message, ...error.details }
    : { code: 'UNEXPECTED_ERROR', message: error instanceof Error ? error.message : String(error) };
}

/**
 * Run a command and print its result: one JSON document with `--json`, readable
 * text otherwise. Failures set a non-zero exit code.
 */
export async function run<T>(
  options: JsonOption,
  action: () => Promise<T>,
  print: (result: T) => void,
  failed?: (result: T) => boolean
): Promise<void> {
  const log = console.log;
  // Anything a library logs must not corrupt the JSON document on stdout.
  if (options.json) console.log = console.error;
  try {
    const result = await action();
    console.log = log;
    if (options.json) process.stdout.write(`${JSON.stringify(result)}\n`);
    else print(result);
    if (failed?.(result)) process.exitCode = 1;
  } catch (error) {
    console.log = log;
    process.exitCode = 1;
    const payload = errorPayload(error);
    if (options.json) {
      process.stdout.write(`${JSON.stringify({ error: payload })}\n`);
      return;
    }
    console.error(chalk.red(`${payload.code}: ${payload.message}`));
    const issues = (payload as { issues?: Array<Parameters<typeof formatIssue>[0]> }).issues;
    issues?.forEach((issue) => console.error(formatIssue(issue)));
  } finally {
    console.log = log;
  }
}

export function formatIssue(issue: {
  severity: string;
  code: string;
  file: string;
  line?: number;
  message: string;
  hint: string;
}): string {
  const tone = issue.severity === 'error' ? chalk.red : chalk.yellow;
  const place = issue.line ? `${issue.file}:${issue.line}` : issue.file;
  return `  ${tone(issue.severity)} ${issue.code} ${place}\n    ${issue.message}. ${chalk.gray(issue.hint)}`;
}
