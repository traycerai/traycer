import { useCallback, useEffect, useRef } from "react";
import { useSurfacePresence } from "@/components/epic-tabs/surface-presence";
import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import type { HostRpcRegistry } from "@traycer/protocol/host/index";
import type { ChatRunSettings } from "@traycer/protocol/host/agent/gui/subscribe";

import { useChatPrestartRuntime } from "@/hooks/chats/use-chat-prestart-runtime";
import { useHostMethodSupport } from "@/hooks/host/use-host-supports-method";
import { useAccountContextStore } from "@/stores/auth/account-context-store";
import {
  catalogSettledFor,
  settingsFromDerived,
  type ComposerToolbarState,
  type ComposerToolbarStore,
} from "@/stores/composer/composer-toolbar-store";
import { readStagedWorktreeIntent } from "@/stores/worktree/worktree-intent-staging-store";

export function prestartCatalogReady(
  toolbar: ComposerToolbarState,
  hostId: string | null,
): boolean {
  const { catalog, selection } = toolbar;
  // The host cannot start an agent that is still downloading there.
  if (
    toolbar.pickDownloading ||
    toolbar.checkingNewBot ||
    catalog.waitingForPack
  )
    return false;
  return (
    catalog.defaultsSignedOutAccount !== true ||
    catalogSettledFor(toolbar, hostId) ||
    (catalog.hostId === hostId &&
      catalog.modelsFailed &&
      catalog.modelsHarnessId === selection.harnessId &&
      catalog.modelsProfileId === selection.profileId &&
      selection.modelSlug.length > 0)
  );
}

/**
 * Warms the chat's runtime when the person starts typing or changes a setting.
 *
 * A hook of its own, not part of the composer's body, because a callback keeps
 * every value captured in the scope it was made in. This one renews with focus
 * and the composer's submit handler with the turn. Made in one scope they would
 * hold each other's earlier renders, each with that render's transcript, for as
 * long as the chat stays open.
 */
export function useChatComposerPrestart(input: {
  readonly hostClient: HostClient<HostRpcRegistry> | null;
  readonly hostId: string;
  readonly epicId: string;
  readonly chatId: string;
  readonly focused: boolean;
  readonly resting: boolean;
  /** False while the box shows a restored draft, whose chat is not up yet. */
  readonly storedDraft: boolean;
  readonly prestartReady: boolean;
  /** The chat's host still asks whether the reader may open it. */
  readonly awaitsAccess: boolean;
  readonly toolbarStore: ComposerToolbarStore;
  readonly draftHasText: boolean;
  readonly draftHasImages: boolean;
}): {
  /** Ask again once the chat can be warmed. */
  readonly deferPrestart: () => void;
  readonly handleUserInput: (wasEmpty: boolean) => void;
} {
  const {
    hostClient,
    hostId,
    epicId,
    chatId,
    focused,
    resting,
    storedDraft,
    toolbarStore,
    draftHasText,
    draftHasImages,
  } = input;
  const prestartReady = input.prestartReady && !input.awaitsAccess;
  const prestartSupport = useHostMethodSupport(hostId, "chat.prestartRuntime");
  const { mutate: prestart } = useChatPrestartRuntime(
    hostClient,
    hostId,
    chatId,
  );
  const presence = useSurfacePresence(focused);
  const deferredChatIdRef = useRef<string | null>(null);
  const deferPrestart = useCallback(() => {
    deferredChatIdRef.current = chatId;
  }, [chatId]);
  const requestPrestart = useCallback(
    (settings: ChatRunSettings) => {
      if (!presence.isOnScreen()) return;
      if (resting) {
        deferredChatIdRef.current = chatId;
        return;
      }
      if (prestartSupport !== true) return;
      if (!storedDraft) return;
      if (
        readStagedWorktreeIntent({
          surface: "owner",
          hostId,
          epicId,
          ownerKind: "chat",
          ownerId: chatId,
        }) !== null
      )
        return;
      // The account can update in layout before the catalog observer renders.
      const toolbar = toolbarStore.getState();
      if (!prestartReady || !prestartCatalogReady(toolbar, hostId)) {
        deferredChatIdRef.current = chatId;
        return;
      }
      deferredChatIdRef.current = null;
      if (settings.model.length === 0) return;
      prestart({
        epicId,
        chatId,
        settings,
        accountContext: useAccountContextStore.getState().accountContext,
      });
    },
    [
      presence,
      resting,
      storedDraft,
      epicId,
      prestartSupport,
      hostId,
      chatId,
      prestart,
      prestartReady,
      toolbarStore,
    ],
  );
  useEffect(() => {
    if (!prestartReady) return;
    // Asked again when the chat comes back on screen, too.
    return presence.during(() => {
      if (deferredChatIdRef.current !== chatId) return undefined;
      if (!draftHasText && !draftHasImages) {
        deferredChatIdRef.current = null;
        return undefined;
      }
      requestPrestart(settingsFromDerived(toolbarStore.getState()));
      return undefined;
    });
  }, [
    presence,
    prestartReady,
    draftHasImages,
    draftHasText,
    requestPrestart,
    chatId,
    toolbarStore,
  ]);
  const handleUserInput = useCallback(
    (wasEmpty: boolean) => {
      if (wasEmpty && !draftHasText && !draftHasImages)
        requestPrestart(settingsFromDerived(toolbarStore.getState()));
    },
    [requestPrestart, toolbarStore, draftHasText, draftHasImages],
  );
  useEffect(() => {
    const onUserSettingsChange = () => {
      if (draftHasText || draftHasImages)
        requestPrestart(settingsFromDerived(toolbarStore.getState()));
    };
    toolbarStore.setState({ onUserSettingsChange });
    return () => toolbarStore.setState({ onUserSettingsChange: undefined });
  }, [toolbarStore, draftHasText, draftHasImages, requestPrestart]);

  return { deferPrestart, handleUserInput };
}
