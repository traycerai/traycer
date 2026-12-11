import type { ReactNode } from "react";
import { ChatAttachmentScopeContext } from "@/components/chat/chat-attachment-scope-context";
import { ComposerStagedSurfaceKeyContext } from "@/components/composer/composer-staged-surface-key";
import { TabBodySelectedContext } from "@/components/epic-canvas/canvas/tab-body-selected-context";
import { TabHostContext } from "@/components/epic-canvas/hooks/use-tab-host-id";
import { PaneActivationFocusIntentContext } from "@/components/epic-canvas/pane-activation";
import {
  PaneFocusProbeContext,
  PanePortalContainerContext,
  PaneSurfaceActivityContext,
  PaneVisibilityContext,
} from "@/components/epic-tabs/pane-visibility-context";
import { ComposerFocusLayoutContext } from "@/components/home/composer/composer-focus-layout-context";
import { ComposerTileIdContext } from "@/components/home/composer/composer-tile-context-internal";
import { SurfaceActivityContext } from "@/components/home/composer/surface-activity-context-internal";
import { EpicSessionContext } from "@/lib/registries/epic-session-registry";
import { ComposerStartupTextContext } from "./composer-startup-text-context";

import type { SendComposerSlotValues } from "./use-send-composer-slot-contexts";

/** Only the shell leaves its controller. Reapply the slot's pane and control scopes. */
export function SendComposerSlotContexts(props: {
  readonly values: SendComposerSlotValues;
  readonly placement: { readonly visible: boolean; readonly focused: boolean };
  readonly children: ReactNode;
}): ReactNode {
  const { values, placement, children } = props;
  return (
    <PaneVisibilityContext value={placement.visible}>
      <PaneSurfaceActivityContext value={placement}>
        <PaneFocusProbeContext value={values.focusProbe}>
          <PaneActivationFocusIntentContext value={values.focusIntent}>
            <PanePortalContainerContext value={values.panePortal}>
              <EpicSessionContext value={values.epicSession}>
                <TabHostContext value={values.hostId}>
                  <ComposerTileIdContext value={values.tileId}>
                    <ComposerStagedSurfaceKeyContext
                      value={values.stagedSurface}
                    >
                      <ChatAttachmentScopeContext
                        value={values.attachmentScope}
                      >
                        <TabBodySelectedContext value={values.tabSelected}>
                          <SurfaceActivityContext value={values.surfaceActive}>
                            <ComposerFocusLayoutContext
                              value={values.focusLayout}
                            >
                              <ComposerStartupTextContext
                                value={values.startupText}
                              >
                                {children}
                              </ComposerStartupTextContext>
                            </ComposerFocusLayoutContext>
                          </SurfaceActivityContext>
                        </TabBodySelectedContext>
                      </ChatAttachmentScopeContext>
                    </ComposerStagedSurfaceKeyContext>
                  </ComposerTileIdContext>
                </TabHostContext>
              </EpicSessionContext>
            </PanePortalContainerContext>
          </PaneActivationFocusIntentContext>
        </PaneFocusProbeContext>
      </PaneSurfaceActivityContext>
    </PaneVisibilityContext>
  );
}
