import { useQuery } from "@tanstack/react-query";
import type {
  GuiAgentModelOption,
  GuiHarnessOption,
} from "@traycer/protocol/host/index";
import type { ProvidersListResponse } from "@traycer/protocol/host/provider-schemas";
import { useEffect, useLayoutEffect, useState } from "react";
import { useStore } from "zustand";
import type { OpencodeLine } from "@traycer/protocol/common/opencode-line";
import { chatOpencodeLine } from "@/lib/chat/opencode-line";
import { queryClient } from "@/lib/query-client";
import { getChatSessionRegistry } from "@/lib/registries/chat-session-registry";
import { useComposerRunSettingsStore } from "@/stores/composer/composer-run-settings-store";
import { withoutDefaultAccount } from "@/stores/composer/composer-toolbar-store";
import { useChatState } from "../segments/cards/session";
import { providersQuery } from "./catalog";
import { createEngine, type Run, type RunInput } from "./engine";
import { useInherited } from "./inherited";

export type { Run, RunChange, RunInput, RunTarget } from "./engine";
export { useSendBlock } from "./account-gate";

export function useRun(input: RunInput): Run {
  const inherited = useInherited(input);
  const opencodeLine = useOpencodeLine(input);
  const next = {
    ...input,
    opencodeLine,
    inherited: inherited.settings,
    settingsPending: input.settingsPending || inherited.pending,
  };
  const [engine] = useState(() => createEngine(next));
  useLayoutEffect(() => engine.update(next));
  const { active, computer } = input;
  useEffect(
    () => (active ? engine.start() : undefined),
    [engine, active, computer],
  );
  return engine.run;
}

/** The version the open chat runs on. Null while it has run neither. */
function useOpencodeLine({ computer, target }: RunInput): OpencodeLine | null {
  const hostId = computer.remote?.hostId;
  const session =
    target.kind === "chat" && hostId !== undefined
      ? getChatSessionRegistry().peek(target.epicId, target.chatId, hostId)
      : null;
  return useChatState(
    session ?? null,
    ({ chat }) => (chat === null ? null : chatOpencodeLine(chat)),
    null,
  );
}

/** The picked agent's row on its computer. */
export function useHarnessOption(run: Run): GuiHarnessOption | null {
  return useStore(
    run.store,
    (state) =>
      state.catalog.harnesses?.find(
        (harness) => harness.id === state.selection.harnessId,
      ) ?? null,
  );
}

export function useModelOption(run: Run): GuiAgentModelOption | null {
  return useStore(run.store, (state) => state.selectedModel);
}

/** The provider list `useRun` keeps fresh. It never starts a read itself. */
export function useProviders(run: Run): ProvidersListResponse | undefined {
  const remote = useStore(run.scope, (scope) => scope.remote);
  return useQuery({ ...providersQuery(remote), enabled: false }, queryClient)
    .data;
}

/** The task's next new bot, and the next new task here, start like this one. */
export function rememberSent(run: Run, epicId: string): void {
  const hostId = run.scope.getState().remote?.hostId ?? null;
  const settings = run.read();
  if (settings === null) return;
  const kept = withoutDefaultAccount(settings, run.store.getState());
  const memory = useComposerRunSettingsStore.getState();
  memory.setEpicRunSettings(epicId, hostId, kept, Date.now());
  memory.setGlobalRunSettings(hostId, kept, Date.now());
}
