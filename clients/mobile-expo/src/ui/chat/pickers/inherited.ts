import { useQuery } from "@tanstack/react-query";
import type { ChatRunSettings } from "@traycer/protocol/host/agent/gui/subscribe";
import { useMemo } from "react";
import { queryClient } from "@/lib/query-client";
import { hostQueryKeys } from "@/lib/query-keys/host-query-keys";
import {
  selectEpicRunSettingsEntry,
  selectGlobalLastRunSettings,
  useComposerRunSettingsStore,
} from "@/stores/composer/composer-run-settings-store";
import { call } from "../../../live/directory/rpc";
import { useTaskLive } from "../../task/live";
import { ownerOf } from "../../task/writes";
import type { RunInput } from "./engine";
import { settingsSource } from "./settings-source";

const READ = "epic.getChatRunSettings";

/**
 * What a chat nobody has written to starts with. A thread takes its bot's
 * settings. A bot takes those of the task's newest chat, when neither the task
 * nor this computer has a last run to start from.
 */
export function useInherited(input: RunInput): {
  readonly settings: ChatRunSettings | null;
  readonly pending: boolean;
} {
  const { computer, target } = input;
  const { epicId } = target;
  const hostId = computer.remote?.hostId ?? null;
  const wanted =
    input.active &&
    hostId !== null &&
    epicId !== null &&
    input.settings === null &&
    !input.settingsPending;
  const { live } = useTaskLive(computer, wanted ? epicId : null);
  const remembered = useComposerRunSettingsStore(
    (state) =>
      epicId !== null &&
      (selectEpicRunSettingsEntry(state, epicId, hostId) !== null ||
        selectGlobalLastRunSettings(state, hostId) !== null),
  );
  const chatId = target.kind === "chat" ? target.chatId : null;
  const source = useMemo(
    () =>
      wanted ? settingsSource(live.rows, chatId, hostId, remembered) : null,
    [wanted, live, chatId, hostId, remembered],
  );
  const sourceHostId = source?.hostId ?? hostId;
  const params = { epicId: epicId ?? "", chatId: source?.id ?? "" };
  const { data, isLoading } = useQuery(
    {
      queryKey: hostQueryKeys.method(sourceHostId, READ, params),
      queryFn: async ({ signal }) => {
        const { remote } = await ownerOf(computer, sourceHostId);
        if (remote === null) throw new Error("Reconnect to this computer.");
        return call(remote, READ, params, signal);
      },
      enabled: source !== null,
      staleTime: 60_000,
      retry: 1,
    },
    queryClient,
  );
  const read = source === null ? null : (data?.settings ?? null);
  const isThread = source?.isThread ?? false;
  const settings = useMemo(
    () => (read === null || isThread ? read : { ...read, ultracode: false }),
    [read, isThread],
  );
  return {
    settings,
    pending: wanted && (live.status === "loading" || isLoading),
  };
}
