import { useCallback, useState } from "react";
import {
  DEFAULT_SWARM_TARGETS,
  parseSwarmTargets,
  readSwarmEnabled,
  SWARM_ENABLED_KEY,
  SWARM_TARGETS_KEY,
} from "./swarmSettings";

/** Swarm toggle and target roster for the composer, persisted locally. */
export function useSwarmSettings() {
  const [swarmEnabled, setEnabled] = useState<boolean>(() => {
    try {
      return readSwarmEnabled(localStorage.getItem(SWARM_ENABLED_KEY));
    } catch {
      return false;
    }
  });
  const [swarmTargets, setTargets] = useState<string[]>(() => {
    try {
      return parseSwarmTargets(localStorage.getItem(SWARM_TARGETS_KEY));
    } catch {
      return [...DEFAULT_SWARM_TARGETS];
    }
  });

  const setSwarmEnabled = useCallback((next: boolean) => {
    setEnabled(next);
    try {
      localStorage.setItem(SWARM_ENABLED_KEY, next ? "1" : "0");
    } catch {
      // Preferences are optional.
    }
  }, []);

  const setSwarmTargets = useCallback((next: string[]) => {
    setTargets(next);
    try {
      localStorage.setItem(SWARM_TARGETS_KEY, JSON.stringify(next));
    } catch {
      // Preferences are optional.
    }
  }, []);

  return { swarmEnabled, swarmTargets, setSwarmEnabled, setSwarmTargets };
}
