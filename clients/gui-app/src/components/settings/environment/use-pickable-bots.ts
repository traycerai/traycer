import type { UseQueryResult } from "@tanstack/react-query";
import type { ConnectorEditableBot } from "@traycer/protocol/environment/connector-bot-settings";
import { useEditableBots } from "@/hooks/bot-connectors/use-editable-bots-query";
import type { PickableBots } from "./add-to-bot-picker";

/** The bots that an open picker offers. */
export function usePickableBots(
  environmentId: string,
  open: boolean,
): PickableBots {
  return pickable(useEditableBots(environmentId, open));
}

function pickable(
  read: UseQueryResult<readonly ConnectorEditableBot[]>,
): PickableBots {
  const bots = read.data ?? [];
  if (bots.length > 0) return { kind: "ready", bots };
  // An open picker acts on "none", so that may not be an old answer.
  if (read.isPending || read.isFetching) return { kind: "loading" };
  return read.isError
    ? { kind: "failed", retry: () => void read.refetch() }
    : { kind: "ready", bots };
}
