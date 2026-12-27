import { useEffect, useEffectEvent, useLayoutEffect, useRef } from "react";
import type { TriggersOpening } from "@/components/task-bots/bot-settings-dialog-store";
import type { BotTriggersController } from "@/hooks/bot-triggers/use-bot-triggers";

/**
 * Opens the form a bot's window was opened on, once its triggers are read. A
 * new trigger was the window's whole errand, so `leave` runs when its form
 * closes, saved or cancelled.
 */
export function useTriggersOpening(
  on: TriggersOpening | null,
  triggers: Pick<
    BotTriggersController,
    | "phase"
    | "canEdit"
    | "adding"
    | "saving"
    | "setAdding"
    | "editProposed"
    | "setEditing"
  >,
  leave: () => void,
): void {
  const opened = useRef(false);
  const shown = useRef(false);
  const ready = triggers.phase === "ready" && triggers.canEdit;
  const open = useEffectEvent(() => {
    if (on?.kind === "trigger") triggers.setEditing(on.bindingId);
    else if (on?.kind === "new") {
      const { provider, installKey, start } = on;
      if (start === undefined) triggers.setAdding({ provider, installKey });
      else triggers.editProposed({ provider, installKey }, start);
    }
  });
  // Before paint, so the list doesn't show first.
  useLayoutEffect(() => {
    if (!ready || opened.current) return;
    opened.current = true;
    open();
  }, [ready]);
  const left = useEffectEvent(leave);
  const errand = on?.kind === "new";
  const adding = triggers.adding !== null;
  const { saving } = triggers;
  useEffect(() => {
    if (!errand) return;
    if (adding) shown.current = true;
    else if (shown.current && !saving) left();
  }, [errand, adding, saving]);
}
