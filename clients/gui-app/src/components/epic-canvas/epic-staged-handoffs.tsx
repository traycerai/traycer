import { use, useLayoutEffect, useState } from "react";
import { useMaybeOpenEpicHandle } from "@/providers/use-open-epic-handle";
import { getEpicSessionController } from "@/lib/registries/epic-session-controller";
import {
  EpicSessionContext,
  EpicSessionHostClientContext,
  getEpicSessionHandleHostClient,
  getOpenEpicRegistry,
  isEpicSessionHandleDead,
} from "@/lib/registries/epic-session-registry";
import { TaskPresentationContext } from "@/lib/registries/task-presentation";
import { useAuthStore } from "@/stores/auth/auth-store";
import type { OpenEpicStoreHandle } from "@/stores/epics/open-epic/store";
import {
  modalHandoffPending,
  useStagedSandboxStore,
} from "@/stores/composer/staged-sandbox-store";
import {
  newConversationSurfaceKey,
  tabSurfaceKey,
} from "@/stores/host/surface-host-selection-store";
import { NewConversationModalHost } from "./sidebar/new-conversation-modal";
import { NewTerminalStagedHandoff } from "./sidebar/new-terminal-staged-handoff";

function useHandoffHandle(
  epicId: string,
  current: OpenEpicStoreHandle | null,
  pending: boolean,
) {
  const task = use(TaskPresentationContext);
  const viewer = useAuthStore((state) => state.profile?.userId ?? null);
  const [previous, setPrevious] = useState(current);
  const retained =
    pending &&
    previous !== null &&
    previous.userId === viewer &&
    task?.status !== "withdrawn" &&
    !isEpicSessionHandleDead(previous) &&
    getOpenEpicRegistry().peek(epicId) === previous;
  const handle = current ?? (retained ? previous : null);
  if (handle !== previous) setPrevious(handle);
  const holding = pending && handle !== null;
  useLayoutEffect(() => {
    if (holding) return getEpicSessionController().holdOwedWrite(epicId);
  }, [holding, epicId]);
  return handle;
}

/** The send owns its original modal body until it settles. Only these owners
 * can retain a handle across deselection, independently of the canvas. */
export function EpicStagedHandoffs(props: {
  readonly epicId: string;
  readonly tabId: string;
  readonly active: boolean;
}) {
  const { epicId, tabId } = props;
  const current = useMaybeOpenEpicHandle();
  const sending = useStagedSandboxStore(({ bySurface }) =>
    modalHandoffPending(bySurface[newConversationSurfaceKey(epicId)], tabId),
  );
  const launching = useStagedSandboxStore(({ bySurface }) => {
    const stage = bySurface[tabSurfaceKey("new-terminal", tabId)];
    return !!stage && stage.phase !== "staged" && stage.failure === null;
  });
  const handle = useHandoffHandle(epicId, current, sending || launching);
  if (handle === null) return null;
  return (
    <EpicSessionContext value={handle}>
      <EpicSessionHostClientContext
        value={getEpicSessionHandleHostClient(handle)}
      >
        {current || sending ? (
          <NewConversationModalHost
            {...props}
            active={current !== null && props.active}
          />
        ) : null}
        {current || launching ? (
          <NewTerminalStagedHandoff epicId={epicId} tabId={tabId} />
        ) : null}
      </EpicSessionHostClientContext>
    </EpicSessionContext>
  );
}
