import { useState } from "react";
import type {
  ConnectorBindingDetails,
  ConnectorBotKey,
} from "@traycer/protocol/environment/connector-bot-settings";
import {
  useTriggerChanges,
  type TriggerChange,
} from "@/hooks/bot-triggers/use-trigger-changes";

/** A trigger as the list draws it. */
export interface ListedTrigger {
  readonly binding: ConnectorBindingDetails;
  /** Removed here, and still drawn, with Undo. */
  readonly removed: boolean;
  readonly pending: boolean;
  /** The last press on it wasn't saved. */
  readonly failed: boolean;
}

/** One removed here, also after Undo. */
interface RemovedTrigger {
  readonly binding: ConnectorBindingDetails;
  /** Its place in the list as it was drawn at the press. */
  readonly at: number;
}

/**
 * A bot's triggers with the ones removed here, each in its old place for as
 * long as the list is open. A press works at once.
 */
export function useListedTriggers(
  bot: ConnectorBotKey,
  bindings: readonly ConnectorBindingDetails[],
): {
  readonly triggers: readonly ListedTrigger[];
  readonly change: (
    binding: ConnectorBindingDetails,
    change: TriggerChange,
  ) => Promise<void>;
} {
  const { applyTriggerChange, pending, failed } = useTriggerChanges(bot);
  const [kept, setKept] = useState<readonly RemovedTrigger[]>([]);
  const drawn = withRemoved(bindings, kept);
  return {
    triggers: drawn.map(({ binding, removed }) => ({
      binding,
      removed,
      pending: pending.has(binding.id),
      failed: failed.has(binding.id),
    })),
    change: async (binding, change) => {
      const { id } = binding;
      if (pending.has(id)) return;
      // Kept from the press on, so the row doesn't leave between the list's
      // answer and this one.
      const leaves = change.op === "remove" && change.keep === null;
      if (leaves) {
        const at = drawn.findIndex((row) => row.binding.id === id);
        setKept((current) => [
          ...current.filter((row) => row.binding.id !== id),
          { binding, at },
        ]);
      }
      const answer = await applyTriggerChange(change);
      // One brought back stays kept: the list with it in is drawn only after
      // this answer, and the row would be gone until then.
      if (leaves && answer !== null && answer.restorable === null)
        setKept((current) => current.filter((row) => row.binding.id !== id));
    },
  };
}

function withRemoved(
  bindings: readonly ConnectorBindingDetails[],
  kept: readonly RemovedTrigger[],
): readonly Pick<ListedTrigger, "binding" | "removed">[] {
  const drawn = bindings
    .filter(({ id }) => kept.every(({ binding }) => binding.id !== id))
    .map((binding) => ({ binding, removed: false }));
  for (const { binding, at } of kept.toSorted((a, b) => a.at - b.at)) {
    // One brought back stands last in the list until that is read again.
    const back = bindings.find(({ id }) => id === binding.id);
    drawn.splice(at, 0, {
      binding: back ?? binding,
      removed: back === undefined,
    });
  }
  return drawn;
}
