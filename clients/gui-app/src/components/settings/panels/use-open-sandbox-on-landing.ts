import {
  sandboxWakeQuote,
  sameWakeRate,
} from "@/lib/sandboxes/sandbox-wake-quote";
import { useNavigate } from "@tanstack/react-router";
import type { SandboxSummary } from "@traycer/protocol/host/sandbox-control";
import { restingVerb } from "@/components/composer/use-sandbox-staging";
import {
  startStagedTerminal,
  useStagedSandboxRunner,
} from "@/components/composer/use-staged-sandbox-send";
import { useComposerSurfaceHostKey } from "@/hooks/host/use-composer-surface-host-pin";
import { openNewEpicIntent } from "@/lib/commands/actions/new-epic";
import type { SandboxPageConfiguration } from "@/lib/sandboxes/sandbox-row-lines";
import { activateTabIntent } from "@/lib/tab-navigation";
import {
  readStagedSandbox,
  useStagedSandboxStore,
} from "@/stores/composer/staged-sandbox-store";
import { useLandingPanelStore } from "@/stores/home/landing-panel-store";
import { useSurfaceHostSelectionStore } from "@/stores/host/surface-host-selection-store";
import { useSystemTabModalActions } from "@/stores/tabs/use-system-tab-modal";

/**
 * `Open a tab` and `Open terminal`: points the landing composer (and the
 * terminal panel beside it, which follows the composer's host) at this
 * sandbox and leaves Settings for a new task. A resting sandbox is staged to
 * resume or start, which replaces a New sandbox staged there before, so the
 * next send never creates one instead. `Open a tab` leaves the wake to the
 * first action there. `Open terminal` IS that first action: an awake
 * sandbox's folderless terminal opens at once, and a resting one wakes now,
 * opening its terminal on the handoff with no message sent.
 */
export function useOpenSandboxOnLanding(): (
  summary: SandboxSummary,
  configuration: SandboxPageConfiguration,
  intent: { readonly terminal: boolean },
) => void {
  const surfaceKey = useComposerSurfaceHostKey();
  const { close } = useSystemTabModalActions();
  const navigate = useNavigate();
  const runStaged = useStagedSandboxRunner();
  return (summary, configuration, intent) => {
    // Staged as the composer's picker stages it, so a dead lease's pin cannot
    // send to the fallback host; an awake one drops whatever was staged.
    const verb = summary.frozen ? null : restingVerb(summary.state);
    // This ask replaces one an earlier row press left unserved.
    useLandingPanelStore.getState().clearTerminalRequest();
    if (verb === null) {
      void useStagedSandboxStore
        .getState()
        .pick(surfaceKey, null, summary.hostId);
      if (intent.terminal) {
        useLandingPanelStore
          .getState()
          .requestTerminal(surfaceKey, summary.hostId);
      }
    } else {
      // A stage of this sandbox still on its way (a send waking it) is kept,
      // with the send it hands off; one that stopped short starts over.
      const quote = sandboxWakeQuote(
        summary,
        configuration.kind === "team" ? configuration.teamId : null,
      );
      const current = readStagedSandbox(surfaceKey);
      const live =
        current !== null &&
        current.target.kind === "existing" &&
        current.target.sandboxId === summary.id &&
        ((current.phase === "staged" &&
          current.target.wakeQuote?.teamId === quote.teamId &&
          sameWakeRate(current.target.wakeQuote, quote)) ||
          (current.phase === "creating" && current.failure === null));
      if (!live) {
        void useStagedSandboxStore.getState().pick(
          surfaceKey,
          {
            kind: "existing",
            hostId: summary.hostId,
            sandboxId: summary.id,
            wakeQuote: quote,
            name: summary.displayName,
            configuration:
              configuration.kind === "team"
                ? {
                    kind: "team",
                    teamId: configuration.teamId,
                    teamName: configuration.teamName,
                  }
                : { kind: "personal" },
            verb,
          },
          summary.hostId,
        );
      }
      if (intent.terminal) {
        // A live or fresh stage takes the ask (`startStagedTerminal`): it
        // starts the wake unless one is on its way.
        startStagedTerminal(surfaceKey, (fresh) =>
          runStaged(surfaceKey, fresh, {
            taskId: null,
            resume: false,
          }),
        );
      }
    }
    useSurfaceHostSelectionStore
      .getState()
      .setSelection(surfaceKey, summary.hostId);
    close();
    // A new task's tab, not only its route: Settings may be a tab of its own.
    activateTabIntent(navigate, openNewEpicIntent(), undefined);
  };
}
