// An error with the HTTP status the API answers with.
import type { LintIssue } from './lint.ts';

export class TubError extends Error {
  readonly status: number;
  readonly issues?: LintIssue[];
  constructor(status: number, message: string, issues?: LintIssue[]) {
    super(message);
    this.status = status;
    this.issues = issues;
  }
}
