import { use } from "react";
import {
  ChatAttachmentScopeContext,
  type ChatAttachmentScopeValue,
} from "@/components/chat/chat-attachment-scope-context";
import { ComposerStagedSurfaceKeyContext } from "@/components/composer/composer-staged-surface-key";
import { TabBodySelectedContext } from "@/components/epic-canvas/canvas/tab-body-selected-context";
import { TabHostContext } from "@/components/epic-canvas/hooks/use-tab-host-id";
import {
  PaneActivationFocusIntentContext,
  type PaneActivationFocusIntent,
} from "@/components/epic-canvas/pane-activation";
import {
  PaneFocusProbeContext,
  PanePortalContainerContext,
} from "@/components/epic-tabs/pane-visibility-context";
import { ComposerFocusLayoutContext } from "@/components/home/composer/composer-focus-layout-context";
import { ComposerTileIdContext } from "@/components/home/composer/composer-tile-context-internal";
import { SurfaceActivityContext } from "@/components/home/composer/surface-activity-context-internal";
import { EpicSessionContext } from "@/lib/registries/epic-session-registry";
import {
  ComposerStartupTextContext,
  type ComposerStartupText,
} from "./composer-startup-text-context";

import type { OpenEpicStoreHandle } from "@/stores/epics/open-epic/store";

export interface SendComposerSlotValues {
  readonly attachmentScope: ChatAttachmentScopeValue | null;
  readonly epicSession: OpenEpicStoreHandle | null;
  readonly hostId: string | null;
  readonly tileId: string;
  readonly stagedSurface: string | null;
  readonly surfaceActive: boolean;
  readonly tabSelected: boolean;
  readonly focusLayout: boolean;
  readonly focusIntent: PaneActivationFocusIntent;
  readonly focusProbe: () => boolean;
  readonly panePortal: HTMLElement | null;
  readonly startupText: ComposerStartupText | null;
}

export function useSendComposerSlotContexts(): SendComposerSlotValues {
  return {
    attachmentScope: use(ChatAttachmentScopeContext),
    epicSession: use(EpicSessionContext),
    hostId: use(TabHostContext),
    tileId: use(ComposerTileIdContext),
    stagedSurface: use(ComposerStagedSurfaceKeyContext),
    surfaceActive: use(SurfaceActivityContext),
    tabSelected: use(TabBodySelectedContext),
    focusLayout: use(ComposerFocusLayoutContext),
    focusIntent: use(PaneActivationFocusIntentContext),
    focusProbe: use(PaneFocusProbeContext),
    panePortal: use(PanePortalContainerContext),
    startupText: use(ComposerStartupTextContext),
  };
}
