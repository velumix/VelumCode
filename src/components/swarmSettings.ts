/** Pure swarm composer settings, kept out of the component so they can be tested. */

export const SWARM_ENABLED_KEY = "velum:swarm-enabled";
export const SWARM_TARGETS_KEY = "velum:swarm-targets";
export const DEFAULT_SWARM_TARGETS = ["bonsai-fast", "codex", "claude"];

export function readSwarmEnabled(raw: string | null): boolean {
  return raw === "1";
}

/** Invalid or missing stored values fall back to the default roster. */
export function parseSwarmTargets(raw: string | null): string[] {
  if (raw) {
    try {
      const parsed: unknown = JSON.parse(raw);
      if (Array.isArray(parsed) && parsed.every((value) => typeof value === "string")) {
        return parsed;
      }
    } catch {
      // Fall through to the defaults.
    }
  }
  return [...DEFAULT_SWARM_TARGETS];
}
