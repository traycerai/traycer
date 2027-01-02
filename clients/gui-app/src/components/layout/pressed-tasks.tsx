import { useCallback, useEffect, useState, type ReactNode } from "react";
import { readTaskAddress } from "@traycer-clients/shared/task-address";
import { HeldTaskSession } from "@/components/settings/environment/held-task-session";

/** Long enough for the task's own tab to have taken over on a slow computer. */
const HOLD_MS = 10_000;

/**
 * Starts reading a task as a link to it is pressed. Its tab asks for it only
 * once its screen has been drawn, and over a network that wait comes on top of
 * every answer. A press that opens nothing lets go of the task again.
 */
export function PressedTasks(): ReactNode {
  const [pressed, setPressed] = useState<readonly string[]>([]);
  useEffect(() => {
    const start = (event: MouseEvent): void => {
      const taskId = pressedTask(event);
      if (taskId === null) return;
      setPressed((held) => (held.includes(taskId) ? held : [...held, taskId]));
    };
    // A finger that touches a row may be starting to scroll: its click decides.
    const startUnlessTouch = (event: PointerEvent): void => {
      if (event.pointerType !== "touch") start(event);
    };
    document.addEventListener("pointerdown", startUnlessTouch, true);
    document.addEventListener("click", start, true);
    return () => {
      document.removeEventListener("pointerdown", startUnlessTouch, true);
      document.removeEventListener("click", start, true);
    };
  }, []);
  const letGo = useCallback((taskId: string): void => {
    setPressed((held) => held.filter((id) => id !== taskId));
  }, []);
  return pressed.map((taskId) => (
    <PressedTask key={taskId} taskId={taskId} letGo={letGo} />
  ));
}

function PressedTask(props: {
  readonly taskId: string;
  readonly letGo: (taskId: string) => void;
}): ReactNode {
  const { taskId, letGo } = props;
  const [holderId] = useState(() => `press-${crypto.randomUUID()}`);
  useEffect(() => {
    const timer = setTimeout(() => letGo(taskId), HOLD_MS);
    return () => clearTimeout(timer);
  }, [letGo, taskId]);
  return (
    <HeldTaskSession taskId={taskId} holderId={holderId}>
      {null}
    </HeldTaskSession>
  );
}

/** The task a plain press on a link opens here, or `null`. */
function pressedTask(event: MouseEvent): string | null {
  if (event.button !== 0 || event.ctrlKey || event.metaKey || event.shiftKey) {
    return null;
  }
  const link =
    event.target instanceof Element ? event.target.closest("a[href]") : null;
  if (
    !(link instanceof HTMLAnchorElement) ||
    link.origin !== window.location.origin ||
    link.getAttribute("aria-disabled") === "true" ||
    // A phase becomes a task only once it is opened.
    new URLSearchParams(link.search).has("migrationSource")
  ) {
    return null;
  }
  return readTaskAddress(link.pathname)?.epicId ?? null;
}
