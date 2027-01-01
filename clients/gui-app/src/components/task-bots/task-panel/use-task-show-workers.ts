import { useArrangementValue } from "@/lib/layout-overrides";

/** A tab follows the layout until its menu has made an explicit choice. */
export function useTaskShowWorkers(choice: boolean | undefined) {
  const defaultShowWorkers = useArrangementValue("showWorkers");
  return { showWorkers: choice ?? defaultShowWorkers, defaultShowWorkers };
}
