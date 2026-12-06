/** Pure formatting for bot automation runs, shared by BotsPanel and its subcomponents. */

export interface RunTiming {
  started_at: number;
  finished_at: number | null;
}

export interface RunTokens {
  input_tokens?: number | null;
  output_tokens?: number | null;
}

export function runMinutes(run: RunTiming, now = Date.now() / 1000): number {
  const end = run.finished_at ?? now;
  return Math.max(0, (end - run.started_at) / 60);
}

export function runLabel(run: RunTiming & { max_minutes: number }, now = Date.now() / 1000): string {
  const mins = runMinutes(run, now);
  const shown = mins < 1 ? "<1m" : `${Math.round(mins)}m`;
  return `${shown} of ${run.max_minutes}m`;
}

export function tokenLabel(run: RunTokens): string {
  const parts: string[] = [];
  if (run.input_tokens != null) parts.push(`${run.input_tokens.toLocaleString()} in`);
  if (run.output_tokens != null) parts.push(`${run.output_tokens.toLocaleString()} out`);
  return parts.join(" · ");
}
