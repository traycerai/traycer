import type { ReactNode } from "react";
import {
  canChangeAny,
  useAskSupportedChanges,
  useSupportedChanges,
} from "@/lib/chat-role-change/supported-changes";

/**
 * Says while a task migrates that its chats can be changed afterwards. Nothing
 * for a computer that has not named a change.
 */
export function ChangeWhenDone(props: {
  readonly epicId: string;
  readonly hostId: string;
}): ReactNode {
  const { epicId, hostId } = props;
  useAskSupportedChanges(epicId, hostId);
  const supported = useSupportedChanges(epicId, hostId);
  return supported !== null && canChangeAny(supported)
    ? "You can change chats when this finishes"
    : null;
}
