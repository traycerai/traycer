import { useEffect, useRef } from "react";
import { Alert } from "react-native";
import { browserTabId } from "@/lib/browser-tab-identity";
import type { SandboxPageConfiguration } from "@/lib/sandboxes/sandbox-row-lines";
import {
  configurationStageShape,
  stageProviderForShape,
} from "@/lib/sandboxes/sandbox-stage-model";
import { wakeString } from "@/lib/sandboxes/sandbox-strings";
import { useLandingDraftStore } from "@/stores/home/landing-draft-store";
import {
  composerSurfaceKey,
  useSurfaceHostSelectionStore,
} from "@/stores/host/surface-host-selection-store";
import type { SandboxSummary } from "@traycer/protocol/host/sandbox-control";
import {
  keepNewSandbox,
  readNewSandbox,
} from "../../../create/computers/new-sandbox";
import { startNewTask } from "../../../create/drafts/open";
import { useNavigator } from "../../../shell/navigator";
import { openStartTerminals } from "../../../tools/terminal";
import { useSettings } from "../../frame";
import { useCell, useHeld } from "../cell";
import { failureReason } from "./failure";
import { environmentOf, useConfigurations, useSandboxService } from "./model";
import { automationKey } from "./service";

/** Aborted once the screen that asked is gone, so nothing opens over another. */
function useLeft() {
  const left = useRef(new AbortController());
  useEffect(() => {
    const asked = new AbortController();
    left.current = asked;
    return () => asked.abort();
  }, []);
  return left;
}

/** Leaves Settings for a new task that will run on this sandbox. */
export function useStartOn(): (hostId: string) => void {
  const { startTask } = useSettings();
  return (hostId) => {
    startTask();
    useSurfaceHostSelectionStore
      .getState()
      .setSelection(composerSurfaceKey(browserTabId()), hostId);
  };
}

/** Leaves Settings for a new task, letting go of this sandbox if it was picked. */
export function useStartElsewhere(): (hostId: string) => void {
  const { startTask } = useSettings();
  return (hostId) => {
    startTask();
    const key = composerSurfaceKey(browserTabId());
    const { selections, setSelection } =
      useSurfaceHostSelectionStore.getState();
    if (selections[key] === hostId) setSelection(key, null);
  };
}

/**
 * Leaves Settings for the new task, set to run on a new sandbox of these
 * credits in the size its environment starts with. Sending it creates one.
 */
export function useStartOnNew(
  configuration: SandboxPageConfiguration,
): () => void {
  const service = useSandboxService();
  const { remote, startTask } = useSettings();
  const environmentId =
    environmentOf(useConfigurations(), configuration)?.environmentId ?? null;
  const catalogue = useCell(service.catalogue).data;
  const saved = useCell(
    environmentId === null ? null : service.defaults.of(environmentId),
  ).data;
  const userId = remote?.userId ?? null;
  return () => {
    startNewTask(null);
    const draftId = useLandingDraftStore.getState().resumeDraftId;
    const shape =
      catalogue === null
        ? null
        : configurationStageShape(catalogue, saved?.defaults ?? null);
    if (
      catalogue !== null &&
      shape !== null &&
      userId !== null &&
      draftId !== null &&
      // One already being made for this draft goes on.
      (readNewSandbox(draftId)?.requestId ?? null) === null
    ) {
      const provider = stageProviderForShape(catalogue, shape);
      keepNewSandbox(draftId, {
        userId,
        choice: {
          kind: "new",
          configuration:
            configuration.kind === "personal"
              ? { kind: "personal" }
              : {
                  kind: "team",
                  teamId: configuration.teamId,
                  teamName: configuration.teamName,
                },
          shape,
          name: "",
          wakeString:
            provider === null ? null : wakeString(provider.suspendFidelity),
        },
        requestId: null,
        hostId: null,
      });
    }
    startTask();
  };
}

/** Opens a sandbox's own terminals, waking it first where it rests. */
export function useOpenTerminals(
  configuration: SandboxPageConfiguration | null,
): (row: SandboxSummary) => void {
  const service = useSandboxService();
  const { computer } = useSettings();
  const navigator = useNavigator();
  const left = useLeft();
  return (row) => {
    const { signal } = left.current;
    void service
      .wakeToOpen(row, row.state === "suspended" ? "resume" : "start", signal)
      .then(
        (hostId) => {
          if (hostId !== null && !signal.aborted)
            openStartTerminals(navigator, computer, { hostId, folders: [] });
        },
        (error: unknown) => {
          if (!signal.aborted)
            Alert.alert(
              "Couldn't open a terminal.",
              reasonOf(error, configuration),
            );
        },
      );
  };
}

export interface AutomationTerminal {
  /** Starts the Automations host where it is not awake, then its terminals. */
  readonly open: () => void;
  /** Starts it again after a failed start, and opens nothing. */
  readonly retry: () => void;
  readonly starting: boolean;
}

export function useAutomationTerminal(
  sandboxId: string | null,
  configuration: SandboxPageConfiguration | null,
): AutomationTerminal {
  const service = useSandboxService();
  const { computer } = useSettings();
  const navigator = useNavigator();
  const left = useLeft();
  const environmentId =
    configuration?.kind === "team" ? configuration.environmentId : null;
  const starting = useHeld(service.opening).has(
    automationKey(sandboxId, environmentId),
  );
  const start = (then: (hostId: string) => void) => {
    if (starting) return;
    const { signal } = left.current;
    void service.wakeAutomation(sandboxId, environmentId, signal).then(
      (hostId) => {
        if (!signal.aborted) then(hostId);
      },
      (error: unknown) => {
        if (!signal.aborted)
          Alert.alert(
            "Couldn't start Automations.",
            reasonOf(error, configuration),
          );
      },
    );
  };
  return {
    starting,
    open: () =>
      start((hostId) =>
        openStartTerminals(navigator, computer, { hostId, folders: [] }),
      ),
    retry: () => start(() => undefined),
  };
}

const reasonOf = (
  error: unknown,
  configuration: SandboxPageConfiguration | null,
): string | undefined =>
  error instanceof Error
    ? (failureReason(error, configuration, false) ?? undefined)
    : undefined;
