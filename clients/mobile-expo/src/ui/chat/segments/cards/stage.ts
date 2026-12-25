import { useQuery } from "@tanstack/react-query";
import type { ChatRunSettings } from "@traycer/protocol/host/agent/gui/subscribe";
import { useEffect, useMemo, useRef, useState } from "react";
import { useStore } from "zustand";
import { createStore } from "zustand/vanilla";
import { DEFAULT_PERMISSION } from "@/components/home/data/landing-options";
import { chatOpencodeLine } from "@/lib/chat/opencode-line";
import { queryClient } from "@/lib/query-client";
import {
  createComposerToolbarStore,
  settingsFromDerived,
  type ComposerToolbarValues,
} from "@/stores/composer/composer-toolbar-store";
import {
  harnessesQuery,
  modelsOf,
  type ModelSource,
  providersQuery,
} from "../../pickers/catalog";
import type { Run } from "../../pickers/run";
import { useTranscript } from "../context";
import { useChatState, useSession } from "./session";

/**
 * A run for the model sheet that is only a draft: a pick is not sent, not
 * remembered and not the chat's. It follows `seed` until the person picks.
 */
export function useStagedRun(seed: ChatRunSettings): Run {
  const { computer, taskId, chat } = useTranscript();
  const { remote } = computer;
  const line = useChatState(
    useSession(),
    (state) => (state.chat === null ? null : chatOpencodeLine(state.chat)),
    null,
  );
  const models = useMemo<ModelSource>(
    () => ({ remote, line, cloud: null }),
    [line, remote],
  );
  const [run] = useState<Run>(() => {
    const store = createComposerToolbarStore({
      purpose: "setting",
      reasoningFallback: "model-default",
      seedKey: "0",
      values: valuesOf(seed),
      onSettingsChange: null,
      chatLineCarriesAutoMode: null,
      ultracodeCarried: false,
      // Without a computer, the store writes no remembered choice.
      hostId: null,
    });
    return {
      store,
      scope: createStore(() => ({
        remote,
        target: {
          kind: "chat" as const,
          epicId: taskId,
          chatId: chat.id,
          line: null,
        },
        pending: false,
        authoritative: true,
        models,
        awaitsSandbox: false,
      })),
      read: () => settingsFromDerived(store.getState()),
    };
  });
  const { store, scope } = run;
  useEffect(() => scope.setState({ models }), [models, scope]);
  const seeded = useRef({ seed, count: 0, values: store.getState().values });
  useEffect(() => {
    const last = seeded.current;
    if (last.seed === seed || store.getState().values !== last.values) return;
    const count = last.count + 1;
    store.getState().applySeed(String(count), valuesOf(seed));
    seeded.current = { seed, count, values: store.getState().values };
  }, [seed, store]);

  const harnessId = useStore(store, (state) => state.selection.harnessId);
  const profileId = useStore(store, (state) => state.selection.profileId);
  const harnesses = useQuery(harnessesQuery(remote), queryClient).data
    ?.harnesses;
  useQuery(providersQuery(remote), queryClient);
  const { data, isError } = useQuery(
    {
      ...modelsOf(models, harnessId, profileId),
      enabled:
        harnesses?.some((row) => row.id === harnessId && row.available) ===
        true,
    },
    queryClient,
  );
  const listed = data?.models;
  useEffect(() => {
    store.getState().setCatalog({
      hostId: null,
      chatLineCarriesAutoMode: null,
      ultracodeCarried: false,
      harnesses,
      modelsHarnessId: harnessId,
      modelsProfileId: profileId,
      models: listed ?? [],
      modelsLoaded: listed !== undefined,
      modelsFailed: isError && listed === undefined,
      keepsUnavailablePick: false,
    });
  }, [store, harnesses, harnessId, profileId, listed, isError]);
  return run;
}

/** The sheet shows no permission, and a switch keeps the failed run's own. */
function valuesOf(seed: ChatRunSettings): ComposerToolbarValues {
  return {
    permission: DEFAULT_PERMISSION,
    selection: {
      harnessId: seed.harnessId,
      modelSlug: seed.model,
      profileId: seed.profileId,
    },
    reasoning: seed.reasoningEffort ?? "",
    serviceTier: seed.serviceTier ?? "",
    ultracode: seed.ultracode,
  };
}
