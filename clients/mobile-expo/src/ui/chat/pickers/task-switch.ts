import { useQueries } from "@tanstack/react-query";
import { GET_CHAT_RUN_SETTINGS_BATCH_MAX_IDS } from "@traycer/protocol/host/epic/chat-records";
import { useMemo } from "react";
import { useStore } from "zustand";
import { queryClient } from "@/lib/query-client";
import { hostQueryKeys } from "@/lib/query-keys/host-query-keys";
import { getChatSessionRegistry } from "@/lib/registries/chat-session-registry";
import { type Answer, call } from "../../../live/directory/rpc";
import { toast } from "../../parts";
import { useTaskLive } from "../../task/live";
import { useTranscript } from "../segments/context";
import { hostOf } from "./catalog";
import type { Run } from "./run";

const BATCH = "epic.getChatRunSettingsBatch";

export interface TaskSwitch {
  /** The task's other chats here on the same account and model. */
  readonly count: number;
  readonly move: (profileId: string | null) => void;
}

/**
 * The other chats of this task that run into the same limit. Only chats on the
 * same model: whether another account has room was checked for that model.
 */
export function useTaskSwitch(run: Run): TaskSwitch {
  const { computer, taskId, chat } = useTranscript();
  const { remote } = computer;
  const { live } = useTaskLive(computer, taskId);
  const { harnessId, profileId } = useStore(
    run.store,
    (state) => state.selection,
  );
  const model = useStore(
    run.store,
    (state) => state.selectedModel?.slug ?? null,
  );
  const hostId = hostOf(remote);
  const batches = useMemo(() => {
    const ids = live.rows
      .filter((row) => row.hostId === hostId && row.id !== chat.id)
      .map((row) => row.id)
      .sort((a, b) => a.localeCompare(b));
    return Array.from(
      { length: Math.ceil(ids.length / GET_CHAT_RUN_SETTINGS_BATCH_MAX_IDS) },
      (_, index) =>
        ids.slice(
          index * GET_CHAT_RUN_SETTINGS_BATCH_MAX_IDS,
          (index + 1) * GET_CHAT_RUN_SETTINGS_BATCH_MAX_IDS,
        ),
    );
  }, [live.rows, hostId, chat.id]);
  const settings = useQueries(
    {
      queries: batches.map((chatIds) => {
        const params = { epicId: taskId, chatIds };
        return {
          queryKey: hostQueryKeys.method(hostId, BATCH, params),
          queryFn: ({ signal }: { signal: AbortSignal }) => {
            if (remote === null) throw new Error("The sample has no limits.");
            return call(remote, BATCH, params, signal);
          },
          enabled:
            remote !== null &&
            remote.unaryVersion(BATCH) !== null &&
            remote.unaryVersion("epic.updateChatProfile") !== null,
          staleTime: 60_000,
        };
      }),
      combine: settingsOf,
    },
    queryClient,
  );
  const others = useMemo(
    () =>
      settings.filter(
        ({ settings }) =>
          settings !== null &&
          settings.harnessId === harnessId &&
          settings.profileId === profileId &&
          settings.model === model,
      ),
    [settings, harnessId, profileId, model],
  );
  return {
    count: others.length,
    move: (next) => {
      if (remote === null) return;
      void Promise.allSettled(
        others.map(async ({ chatId, settings }) => {
          await call(
            remote,
            "epic.updateChatProfile",
            { epicId: taskId, chatId, profileId: next },
            null,
          );
          if (settings !== null)
            getChatSessionRegistry()
              .peek(taskId, chatId, hostId)
              ?.store.getState()
              .setCurrentComposerSettings({ ...settings, profileId: next });
        }),
      ).then((results) => {
        const failed = results.filter(
          (result) => result.status === "rejected",
        ).length;
        if (failed > 0)
          toast({
            message: `Couldn’t switch ${failed} other agent${failed === 1 ? "" : "s"}.`,
            tone: "error",
          });
        void queryClient.invalidateQueries({
          queryKey: hostQueryKeys.methodScope(hostId, BATCH),
        });
        void queryClient.invalidateQueries({
          queryKey: hostQueryKeys.methodScope(
            hostId,
            "epic.getChatRunSettings",
          ),
        });
      });
    },
  };
}

/** Nothing until every batch is in, so the count never grows under a finger. */
function settingsOf(
  results: readonly {
    readonly data: Answer<typeof BATCH> | undefined;
  }[],
) {
  const all = results.flatMap(({ data }) => (data === undefined ? [] : [data]));
  return all.length < results.length
    ? []
    : all.flatMap(({ entries }) => entries);
}
