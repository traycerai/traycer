import type { ReactNode } from "react";
import { OnceOneCanChange } from "@/components/chat-role-change/once-one-can-change";
import { RoleChangeHeading } from "@/components/chat-role-change/role-change-heading";
import { useHostIdsOfOwnChats } from "@/components/chat-role-change/use-host-ids-of-own-chats";
import { useIsMobileViewport } from "@/hooks/ui/use-mobile-viewport";
import { useDoneChange } from "@/lib/chat-role-change/role-change-store";

/** What the last change made of its chat, and on a phone how to change one. */
export function RoleChangeLine(props: {
  readonly epicId: string;
  /** What else stands there while there is no such change. */
  readonly otherwise: ReactNode;
}): ReactNode {
  const { epicId } = props;
  const isPhone = useIsMobileViewport();
  const done = useDoneChange(epicId);
  return (
    <>
      <RoleChangeHeading epicId={epicId} otherwise={props.otherwise} />
      {isPhone && done === null ? <HowToChange epicId={epicId} /> : null}
    </>
  );
}

/** The rows have no button on a phone, so a line says it. */
function HowToChange(props: { readonly epicId: string }): ReactNode {
  const hostIds = useHostIdsOfOwnChats(props.epicId);
  return hostIds.length === 0 ? null : (
    <OnceOneCanChange epicId={props.epicId} hostIds={hostIds}>
      Tap a thread or worker to change it
    </OnceOneCanChange>
  );
}
