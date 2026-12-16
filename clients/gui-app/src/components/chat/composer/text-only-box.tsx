import { use, useMemo, type ReactNode } from "react";
import { HostRuntimeContext, useHostBinding } from "@/lib/host";
import { refusingHostBinding } from "@/lib/host/binding-host-client";
import { ComposerDropScopeContext } from "./composer-drop-scope";
import { TextOnlyBoxContext } from "./text-only-box-context";

/**
 * The top of a message box that takes text only while `textOnly`: a new
 * task's box before its create is answered. Every host client resolved below
 * refuses to send, so no control of the box, today's or one added later,
 * reaches a host, and files dropped on the pane are not offered to it. The
 * same elements stay mounted as `textOnly` turns off, so the box keeps its
 * node, text, caret and focus.
 */
export function TextOnlyBoxGate(props: {
  readonly textOnly: boolean;
  readonly children: ReactNode;
}): ReactNode {
  const { textOnly, children } = props;
  const binding = useHostBinding();
  const refusing = useMemo(
    () => (binding === null ? null : refusingHostBinding(binding)),
    [binding],
  );
  const drop = use(ComposerDropScopeContext);
  return (
    <HostRuntimeContext value={textOnly ? refusing : binding}>
      <ComposerDropScopeContext value={textOnly ? null : drop}>
        <TextOnlyBoxContext value={textOnly}>{children}</TextOnlyBoxContext>
      </ComposerDropScopeContext>
    </HostRuntimeContext>
  );
}
