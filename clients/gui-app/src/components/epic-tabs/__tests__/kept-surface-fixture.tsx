import type { ReactNode } from "react";
import {
  HeldPaneFocusContext,
  PaneSurfaceActivityContext,
  PaneVisibilityContext,
  useProvidedHeldPaneFocus,
} from "@/components/epic-tabs/pane-visibility-context";
import {
  SurfacePresenceContext,
  useProvidedSurfacePresence,
} from "@/components/epic-tabs/surface-presence";

/**
 * A surface that stays mounted behind the screen, with what
 * `HostedChatSurfaceContextBridge` tells the chat in it about being shown.
 */
export function KeptSurface(props: {
  readonly visible: boolean;
  readonly focused: boolean;
  readonly children: ReactNode;
}): ReactNode {
  const { visible, focused } = props;
  const held = useProvidedHeldPaneFocus(visible, focused);
  const presence = useProvidedSurfacePresence(visible);
  return (
    <PaneSurfaceActivityContext value={{ visible, focused }}>
      <PaneVisibilityContext value={visible}>
        <HeldPaneFocusContext value={held}>
          <SurfacePresenceContext value={presence}>
            {props.children}
          </SurfacePresenceContext>
        </HeldPaneFocusContext>
      </PaneVisibilityContext>
    </PaneSurfaceActivityContext>
  );
}
