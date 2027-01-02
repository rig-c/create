/** Shared CLI command return shape for callers that report stdout, stderr, and an explicit exit code. */
export interface CommandResult {
  stdout: string;
  exit: number;
  stderr?: string;
}
