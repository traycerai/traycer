import { useEffect } from "react";
import {
  type MemoryPressureLevel,
  useMemoryPressureStore,
} from "@/stores/memory-pressure-store";

/** Raised on the app's page by the iOS shell (`CrashReporting`). */
const MEMORY_PRESSURE_EVENT = "traycerMemoryPressure";

function levelOf(event: Event): MemoryPressureLevel | null {
  const level: unknown = Reflect.get(event, "level");
  return level === "normal" || level === "warning" || level === "critical"
    ? level
    : null;
}

/**
 * Keeps `useMemoryPressureStore` at the level the shell last raised. Mounted
 * once, above everything that waits for a host, so no change is missed.
 */
export function MemoryPressureListener(): null {
  useEffect(() => {
    const listener = (event: Event): void => {
      const level = levelOf(event);
      if (level !== null) useMemoryPressureStore.setState({ level });
    };
    window.addEventListener(MEMORY_PRESSURE_EVENT, listener);
    return () => window.removeEventListener(MEMORY_PRESSURE_EVENT, listener);
  }, []);
  return null;
}
