import { use, type ReactNode } from "react";
import { SurfaceActivityProvider } from "@/components/home/composer/surface-activity-context";
import { ComposerDropScopeContext } from "./composer-drop-scope";
import { TextOnlyBoxContext } from "./text-only-box-context";

/**
 * The top of a message box that takes text only while `textOnly`: a new
 * task's box before its create is answered, when the person can type, edit
 * and queue, or before its computer has started, when they can type, edit and
 * ask why Send is off. Nothing else. It is not the active composer then, so no
 * shortcut or palette command reaches its controls, and files dropped on the
 * pane are not offered to it. The same elements stay mounted as `textOnly`
 * turns off, so the box keeps its node, text, caret and focus.
 */
export function TextOnlyBoxGate(props: {
  readonly textOnly: boolean;
  readonly children: ReactNode;
}): ReactNode {
  const { textOnly, children } = props;
  const drop = use(ComposerDropScopeContext);
  return (
    <SurfaceActivityProvider active={!textOnly}>
      <ComposerDropScopeContext value={textOnly ? null : drop}>
        <TextOnlyBoxContext value={textOnly}>{children}</TextOnlyBoxContext>
      </ComposerDropScopeContext>
    </SurfaceActivityProvider>
  );
}
