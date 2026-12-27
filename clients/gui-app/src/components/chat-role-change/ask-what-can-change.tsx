import type { ReactNode } from "react";
import { useAskSupportedChanges } from "@/lib/chat-role-change/supported-changes";

/** Asks each computer what it can change in the task, while it is mounted. */
export function AskWhatCanChange(props: {
  readonly epicId: string;
  readonly hostIds: readonly string[];
}): ReactNode {
  return props.hostIds.map((hostId) => (
    <AskComputer key={hostId} epicId={props.epicId} hostId={hostId} />
  ));
}

function AskComputer(props: {
  readonly epicId: string;
  readonly hostId: string;
}): ReactNode {
  useAskSupportedChanges(props.epicId, props.hostId);
  return null;
}
