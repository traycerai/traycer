import { use, type ReactNode } from "react";
import { useStore } from "zustand";
import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import { usePaneVisible } from "@/components/epic-tabs/pane-visibility-context";
import { ListsAskedApartContext } from "@/components/home/composer/surface-activity-context-internal";
import {
  useDeferredStart,
  useSurfaceActivity,
} from "@/components/home/composer/surface-activity-hooks";
import type { HarnessModelSelection } from "@/components/home/data/landing-options";
import { useModelRouteRequest } from "@/components/chat/composer/use-profile-routed-models";
import {
  useAgentSkillsQuery,
  type AgentSkillsScope,
} from "@/hooks/harnesses/use-agent-skills-query";
import type { RunFolder } from "@/components/home/composer/run-folder-context";
import {
  useGuiHarnessCommandsQuery,
  useGuiHarnessesQueryForClient,
  useGuiHarnessModelsQueryForClient,
} from "@/hooks/harnesses/use-gui-harness-catalog";
import { useProvidersListForClient } from "@/hooks/providers/use-providers-list-query";
import { useProvidersReadModelRoutesQuery } from "@/hooks/providers/use-providers-read-model-routes-query";
import { useSandboxTraycerModels } from "@/hooks/sandboxes/use-sandbox-traycer-models-query";
import type { HostRpcRegistry } from "@/lib/host";
import type { GuiHarnessOption } from "@traycer/protocol/host/index";
import { isClaudeDefaultModel } from "@traycer/protocol/host/agent/gui/model-slug-resolution";
import { providerCliIdForHarness } from "@/lib/provider-ordering";
import { discoveringPackLine } from "@/components/providers/provider-pack-readiness";
import {
  currentNewBotPack,
  type ComposerToolbarStore,
} from "@/stores/composer/composer-toolbar-store";

const NO_PROFILES = [] as const;

interface ChatComposerListReadsProps {
  readonly toolbarStore: ComposerToolbarStore;
  /** Whether the box owns its tile's work, on screen or not. */
  readonly focused: boolean;
  /** The tab's host, and the client of it. */
  readonly hostId: string;
  readonly hostClient: HostClient<HostRpcRegistry> | null;
  /** The next turn runs on a sandbox that rests, not on the tab's host. */
  readonly resting: boolean;
  /** The chat's host still asks whether the reader may open it. */
  readonly awaitsAccess: boolean;
  readonly runWorkingDirectory: string | null;
  readonly runFolder: RunFolder;
  readonly mentionRoots: ReadonlyArray<string>;
  readonly agentSkills: AgentSkillsScope | null;
}

/**
 * Asks the hosts for the lists a chat's message box shows, while the chat is
 * on screen. The box itself only follows them (`useListActivity`), so it is
 * not drawn when its task leaves or returns; this draws nothing, and starts
 * at a lower priority than the switch (`useDeferredStart`). Every list the box
 * follows is asked for here, by the same client and key, except the model
 * picker's, which brings its own (`HarnessModelPicker`).
 *
 * Drawn after the box: a read the box starts itself must be under way when
 * this one asks, which then joins it. The other way round it would be
 * cancelled and asked again.
 */
export function ChatComposerListReads(
  props: ChatComposerListReadsProps,
): ReactNode {
  const askedApart = use(ListsAskedApartContext);
  return askedApart ? <AskForLists {...props} /> : null;
}

function AskForLists(props: ChatComposerListReadsProps): ReactNode {
  const { toolbarStore, hostClient, resting } = props;
  // An agent's own commands are read by starting it, which waits for the yes.
  const commandsClient = props.awaitsAccess ? null : hostClient;
  const runClient = resting ? null : commandsClient;
  const visible = usePaneVisible();
  const toolbarAsks = useDeferredStart(useSurfaceActivity() && visible);
  const boxAsks = useDeferredStart(props.focused && visible);
  const toolbar = { enabled: toolbarAsks, subscribed: toolbarAsks };
  const box = { enabled: boxAsks, subscribed: boxAsks };
  const selection = useStore(toolbarStore, (state) => state.selection);
  const selectedModel = useStore(toolbarStore, (state) => state.selectedModel);
  const cloudModels = resting && selection.harnessId === "traycer";
  useProvidersListForClient(hostClient, toolbar);
  const harnesses = useGuiHarnessesQueryForClient(hostClient, toolbar);
  // This reader must wake the same model slot the retained box follows.
  const pack = useStore(toolbarStore, (state) =>
    currentNewBotPack(state, props.hostId),
  );
  const discovering = discoveringPackLine(pack, selection.harnessId);
  const asksHostModels = toolbarAsks && !cloudModels && !discovering;
  useGuiHarnessModelsQueryForClient(hostClient, selection.harnessId, null, {
    profileId: selection.profileId,
    line: pack?.line ?? null,
    enabled: asksHostModels,
    subscribed: asksHostModels,
  });
  useAskForRunFolderModels({
    client: runClient,
    selection,
    folder: props.runFolder,
    harnesses: harnesses.data?.harnesses,
    asks: asksHostModels,
  });
  useSandboxTraycerModels(toolbarAsks && cloudModels);
  useGuiHarnessCommandsQuery(
    commandsClient,
    selection.harnessId,
    props.mentionRoots,
    { profileId: selection.profileId, ...box },
  );
  useAgentSkillsQuery(
    commandsClient,
    selection.harnessId,
    props.agentSkills,
    box,
  );
  const providers = useProvidersListForClient(runClient, box);
  const providerId = providerCliIdForHarness(selection.harnessId);
  const request = useModelRouteRequest({
    hostId: props.hostId,
    providerId,
    profiles:
      providers.data?.providers.find((row) => row.providerId === providerId)
        ?.profiles ?? NO_PROFILES,
    selectedModel,
    workingDirectory: props.runWorkingDirectory,
    active: boxAsks,
  });
  useProvidersReadModelRoutesQuery({
    client: runClient,
    request,
    asks: boxAsks,
  });
  return null;
}

/** The list the model picker names Claude's `default` from. */
function useAskForRunFolderModels(input: {
  readonly client: HostClient<HostRpcRegistry> | null;
  readonly selection: HarnessModelSelection;
  readonly folder: RunFolder;
  readonly harnesses: ReadonlyArray<GuiHarnessOption> | undefined;
  readonly asks: boolean;
}): void {
  const { selection, folder } = input;
  const asks =
    input.asks &&
    folder !== undefined &&
    isClaudeDefaultModel(selection.harnessId, selection.modelSlug) &&
    input.harnesses?.find((harness) => harness.id === selection.harnessId)
      ?.available !== false;
  useGuiHarnessModelsQueryForClient(
    input.client,
    selection.harnessId,
    asks ? folder : null,
    {
      profileId: selection.profileId,
      rereadsWhenDue: true,
      enabled: asks,
      subscribed: asks,
    },
  );
}
