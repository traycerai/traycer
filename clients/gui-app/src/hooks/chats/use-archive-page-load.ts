import { useEffect, useMemo, useSyncExternalStore } from "react";
import { useStore } from "zustand";
import { CHAT_RECORD_SELECT_LIST_MINOR } from "@traycer/protocol/host/epic/chat-records";
import { useEpicSessionHostClient } from "@/hooks/epic/use-epic-session-host-client";
import { useHostMethodSchemaVersion } from "@/hooks/host/use-host-supports-method";
import { useReactiveHostReadiness } from "@/hooks/host/use-reactive-host-readiness";
import {
  archiveLoaderFor,
  type ArchiveLoadStatus,
} from "@/lib/chats/archive-loader";
import { useOpenEpicHandle } from "@/providers/use-open-epic-handle";

const subscribeToNothing = (): (() => void) => () => undefined;
const unverified = (): ArchiveLoadStatus => "unverified";
const noRetry = (): void => undefined;

export function useArchivePageLoad(
  enabled: boolean,
  hostId: string | null,
): {
  readonly partial: boolean;
  readonly status: ArchiveLoadStatus;
  readonly retry: () => void;
} {
  const { store } = useOpenEpicHandle();
  const partial = useStore(
    store,
    (state) => state.chatListCoverage === "unarchived",
  );
  const client = useEpicSessionHostClient();
  const loader = useMemo(
    () => (enabled && partial ? archiveLoaderFor(store) : null),
    [enabled, partial, store],
  );
  const readiness = useReactiveHostReadiness(loader === null ? null : client);
  const version = useHostMethodSchemaVersion(
    readiness.hostId,
    "epic.listChatRecords",
  );
  const supported =
    version !== null &&
    (version.major > 1 || version.minor >= CHAT_RECORD_SELECT_LIST_MINOR);
  const canSend =
    readiness.canExecute && readiness.hostId === hostId && supported;
  const viewer = readiness.requestContextUserId;
  useEffect(() => {
    if (
      loader === null ||
      client === null ||
      !canSend ||
      hostId === null ||
      viewer === null
    )
      return;
    return loader.acquire({ client, hostId, viewer });
  }, [loader, client, canSend, hostId, viewer]);
  const status = useSyncExternalStore(
    loader?.subscribe ?? subscribeToNothing,
    loader?.getStatus ?? unverified,
    unverified,
  );
  return { partial, status, retry: loader?.retry ?? noRetry };
}
