import {
  TASK_TITLE_ACTION_IDS,
  type LayoutArrangement,
  type TaskTitleActionId,
} from "@/lib/layout/layout-arrangement";
import { useLayoutEditorStore } from "@/stores/layout/layout-editor-store";
import { useLayoutStore } from "@/stores/layout/layout-store";

/**
 * Route inspector, canvas and rail changes through recordGesture so undo
 * sees each change. A drag previews reflow and writes once on drop.
 *
 * Lives in `lib/layout/`, not beside the editor's own component code
 * (`components/layout-editor/layout-gestures.ts`), because the rail's
 * writers are a `lib/` module and cannot import from a component module;
 * `layout-gestures.ts` imports this the same way every other caller does.
 */
export function writeArrangement(arrangement: LayoutArrangement): void {
  useLayoutEditorStore.getState().recordGesture(() => {
    useLayoutStore.getState().setArrangement(arrangement);
  });
}

/**
 * Apply dock, placement bar and edge drops to the current arrangement so
 * a stale snapshot cannot overwrite other fields.
 */
export function writeArrangementField<K extends keyof LayoutArrangement>(
  key: K,
  value: LayoutArrangement[K],
): void {
  writeArrangement({ ...useLayoutStore.getState().arrangement, [key]: value });
}

/** One of the task menu's actions shown as a button beside the task's title, or not. */
export function setTaskTitleAction(
  id: TaskTitleActionId,
  shown: boolean,
): void {
  const chosen = useLayoutStore.getState().arrangement.taskTitleActions;
  writeArrangementField(
    "taskTitleActions",
    TASK_TITLE_ACTION_IDS.filter((entry) =>
      entry === id ? shown : chosen.includes(entry),
    ),
  );
}
