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
import { enqueuePersistChatRunSettings } from "@/lib/chats/chat-run-settings-write-queue";
import {
  providerKnowsAuto,
  settleKeptPicks,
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
 * there are any. Answers whether a kept Auto still waits to be in force.
 */
export function useSettleKeptPicks(input: {
  readonly chat: ChatKey;
  readonly handle: ChatSessionStoreHandle | null;
  readonly client: HostClient<HostRpcRegistry> | null;
}): boolean {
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
  const step = useRef<(() => void) | null>(null);
  const rows = useRef(harnesses);
  useLayoutEffect(() => {
    rows.current = harnesses;
    step.current?.();
  }, [harnesses]);
  const { mutateAsync } = useEpicUpdateChatRunSettingsForClient(client);
  const writeSettings = useCallback(
    (settings: ChatRunSettings) =>
      enqueuePersistChatRunSettings(mutateAsync, { epicId, chatId, settings }),
    [mutateAsync, epicId, chatId],
  );
  const [settledHandle, setSettledHandle] = useState<typeof handle>(null);
  useEffect(() => {
    if (handle === null) return;
    const settlement = settleKeptPicks({
      session: handle.store,
      chat,
      knowsAuto: () => {
        const known = rows.current;
        if (known === undefined) return null;
        return (harnessId: ProviderId) =>
          providerKnowsAuto(known, harnessId) !== false;
      },
      writeSettings,
      onSettled: (settled) => setSettledHandle(settled ? handle : null),
    });
    step.current = settlement.step;
    settlement.step();
    return () => {
      step.current = null;
      settlement.dispose();
    };
  }, [handle, chat, writeSettings]);
  return asks && settledHandle !== handle;
}

/** What a chat's tile shows of its session, beside a kept Auto. */
export interface KeptAutoGate {
  /** The session, once it may be shown. */
  readonly handle: ChatSessionStoreHandle | null;
  readonly snapshotLoaded: boolean;
  /** Auto is not in force after ten seconds: the chat is on its own mode. */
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
}): KeptAutoGate {
  const { chat, handle, snapshotLoaded } = input;
  const live =
    handle === null || handle.servingHostId === POOL_HOST_ID ? null : handle;
  const client = useTabHostClient();
  const waits = useSettleKeptPicks({ chat, handle: live, client });
  const [lateHandle, setLateHandle] = useState<typeof live>(null);
  const [shownHandle, setShownHandle] = useState<typeof live>(null);
  useEffect(() => {
    if (!waits || !snapshotLoaded) return;
    const timer = setTimeout(() => setLateHandle(live), KEPT_AUTO_WAIT_MS);
    return () => clearTimeout(timer);
  }, [waits, snapshotLoaded, live]);
  if (!waits && lateHandle !== null) setLateHandle(null);
  const late = waits && lateHandle === live;
  const closed = waits && !late && shownHandle !== live;
  if (live !== null && snapshotLoaded && !closed && shownHandle !== live)
    setShownHandle(live);
  return {
    handle: closed ? null : handle,
    snapshotLoaded: snapshotLoaded && !closed,
    late,
  };
}
