import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import { POOL_HOST_ID } from "@traycer-clients/shared/host-client/host-directory";
import type { ChatRunSettings } from "@traycer/protocol/host/agent/gui/subscribe";
import type { ProviderId } from "@/components/home/data/landing-options";
import { useTabHostClient } from "@/hooks/host/use-tab-host-client";
import { useEpicUpdateChatRunSettingsForClient } from "@/hooks/epic/use-epic-chat-mutations";
import { useGuiHarnessesQueryForClient } from "@/hooks/harnesses/use-gui-harness-catalog";
import { useSandboxRow } from "@/hooks/sandboxes/use-sandbox-list-query";
import { enqueuePersistChatRunSettings } from "@/lib/chats/chat-run-settings-write-queue";
import {
  providerKnowsAuto,
  settleKeptPicks,
  type KeptAutoState,
} from "@/lib/chats/settle-kept-picks";
import type { HostRpcRegistry } from "@/lib/host";
import type { ChatSessionStoreHandle } from "@/stores/chats/chat-session-store";
import {
  useKeptPicks,
  type KeptPicksChat,
} from "@/stores/composer/kept-picks-store";

/** How long a chat stays closed for a kept Auto the host has not taken. */
const KEPT_AUTO_WAIT_MS = 10_000;

type ChatKey = Omit<KeptPicksChat, "userId">;

/**
 * Settles the chat's kept picks through a session with its own host, while
 * there are any. Answers where a kept Auto stands in it.
 */
export function useSettleKeptPicks(input: {
  readonly chat: ChatKey;
  readonly handle: ChatSessionStoreHandle | null;
  readonly client: HostClient<HostRpcRegistry> | null;
}): KeptAutoState {
  const { client } = input;
  const { chat, kept } = useKeptPicks(input.chat);
  const { epicId, chatId } = chat;
  const handle = kept === null ? null : input.handle;
  const autoKept = kept?.permissionMode === "auto";
  const asks = autoKept && handle !== null;
  const harnesses = useGuiHarnessesQueryForClient(client, {
    enabled: asks,
    subscribed: asks,
  }).data?.harnesses;
  const awake =
    useSandboxRow("hostId", input.chat.hostId, handle !== null)?.state ===
    "awake";
  const step = useRef<(() => void) | null>(null);
  const known = useRef({ harnesses, awake });
  useLayoutEffect(() => {
    known.current = { harnesses, awake };
    step.current?.();
  }, [harnesses, awake]);
  const { mutateAsync } = useEpicUpdateChatRunSettingsForClient(client);
  const writeSettings = useCallback(
    (settings: ChatRunSettings) =>
      enqueuePersistChatRunSettings(mutateAsync, { epicId, chatId, settings }),
    [mutateAsync, epicId, chatId],
  );
  const [reached, setReached] = useState<{
    readonly handle: ChatSessionStoreHandle;
    readonly state: KeptAutoState;
  } | null>(null);
  useEffect(() => {
    if (handle === null) return;
    const settlement = settleKeptPicks({
      session: handle.store,
      chat,
      knowsAuto: () => {
        const rows = known.current.harnesses;
        if (rows === undefined) return null;
        return (harnessId: ProviderId) => providerKnowsAuto(rows, harnessId);
      },
      writeSettings,
      sandboxAwake: () => known.current.awake,
      onState: (state) =>
        setReached((before) =>
          before?.handle === handle && before.state === state
            ? before
            : { handle, state },
        ),
    });
    step.current = settlement.step;
    settlement.step();
    return () => {
      step.current = null;
      settlement.dispose();
    };
  }, [handle, chat, writeSettings]);
  if (!asks) return "settled";
  return reached?.handle === handle ? reached.state : "waits";
}

/** What a chat's tile shows of its session, beside a kept Auto. */
export interface KeptAutoGate {
  /** The session, once it may be shown. */
  readonly handle: ChatSessionStoreHandle | null;
  readonly snapshotLoaded: boolean;
  /**
   * The chat is on its own mode: Auto is not in force after ten seconds, or its
   * agent knows none.
   */
  readonly late: boolean;
}

/**
 * Keeps a live chat closed until a kept Auto is in force in it, so that nothing
 * can be pressed there on Full access.
 */
export function useKeptAutoGate(input: {
  readonly chat: ChatKey;
  readonly handle: ChatSessionStoreHandle | null;
  readonly snapshotLoaded: boolean;
  /** The host closed the session: what it says is not kept waiting. */
  readonly refused: boolean;
}): KeptAutoGate {
  const { chat, handle, snapshotLoaded, refused } = input;
  const live =
    handle === null || handle.servingHostId === POOL_HOST_ID ? null : handle;
  const client = useTabHostClient();
  const auto = useSettleKeptPicks({ chat, handle: live, client });
  const waits = auto === "waits";
  const late = useWaitedTooLong(live, waits && snapshotLoaded);
  const [shownHandle, setShownHandle] = useState<typeof live>(null);
  const opens = !waits || late;
  const shown = shownHandle === live;
  if (live !== null && snapshotLoaded && opens && !shown) setShownHandle(live);
  const closed = snapshotLoaded && !opens && !shown && !refused;
  return {
    handle: closed ? null : handle,
    snapshotLoaded: snapshotLoaded && !closed,
    late: late || auto === "lacks",
  };
}

/** Whether `live` has waited for `KEPT_AUTO_WAIT_MS` without a break. */
function useWaitedTooLong(
  live: ChatSessionStoreHandle | null,
  waits: boolean,
): boolean {
  const [lateHandle, setLateHandle] = useState<typeof live>(null);
  useEffect(() => {
    if (!waits) return;
    const timer = setTimeout(() => setLateHandle(live), KEPT_AUTO_WAIT_MS);
    return () => clearTimeout(timer);
  }, [waits, live]);
  if (!waits && lateHandle !== null) setLateHandle(null);
  return waits && lateHandle === live;
}
