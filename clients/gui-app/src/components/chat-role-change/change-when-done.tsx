import type { ReactNode } from "react";
import { AskWhatCanChange } from "@/components/chat-role-change/ask-what-can-change";
import { useEpicStore } from "@/hooks/use-epic-store";
import {
  canChangeAny,
  useSupportedChanges,
} from "@/lib/chat-role-change/supported-changes";

/**
 * Says while a task migrates that its chats can be changed afterwards. Nothing
 * for a computer that has not named a change.
 */
export function ChangeWhenDone(props: { readonly hostId: string }): ReactNode {
  const { hostId } = props;
  const epicId = useEpicStore((state) => state.epicId);
  const supported = useSupportedChanges(epicId, hostId);
  return (
    <>
      <AskWhatCanChange epicId={epicId} hostIds={[hostId]} />
      {supported !== null && canChangeAny(supported)
        ? "You can change chats when this finishes"
        : null}
    </>
  );
}
