import type {
  ComposerHostNoticeAction,
  ComposerHostNoticeState,
} from "@/components/home/composer/composer-host-notice";
import { openActiveModelPickerForHarness } from "@/lib/commands/active-model-picker-registry";
import {
  CANCEL_THE_MESSAGE,
  CHOOSE_ANOTHER_HOST,
  DETAILS,
  modelNotOnSandboxLine,
  OPEN_TERMINAL_INSTEAD,
} from "@/lib/sandboxes/sandbox-strings";
import type { StagedSandbox } from "@/stores/composer/staged-sandbox-store";

/** Only the catalogue's transient wait is shown before a person presses Send. */
export function stagedSandboxCheckingNotice(
  stage: StagedSandbox | null,
  check: (stage: StagedSandbox) => ComposerHostNoticeState | null,
): ComposerHostNoticeState | null {
  const notice = stage === null ? null : check(stage);
  return notice?.pending === true ? notice : null;
}

export interface SandboxAgentRemedies {
  readonly onChooseModel?: () => void;
  readonly onOpenTerminalInstead?: () => void;
  readonly onChooseAnotherHost?: () => void;
  /** Its label, where it does not open a host chooser. */
  readonly chooseAnotherHostLabel?: string;
  /** Closes the refusal: nothing is sent, and the text stays in the composer. */
  readonly onCancelMessage?: () => void;
  /** The sandbox's details, for a chat bound to one. */
  readonly onDetails?: () => void;
}

function sandboxAgentSecondaryActions(
  remedies: SandboxAgentRemedies,
): readonly ComposerHostNoticeAction[] {
  const actions: ComposerHostNoticeAction[] = [];
  if (remedies.onOpenTerminalInstead !== undefined) {
    actions.push({
      label: OPEN_TERMINAL_INSTEAD,
      onAction: remedies.onOpenTerminalInstead,
    });
  }
  if (remedies.onChooseAnotherHost !== undefined) {
    actions.push({
      label: remedies.chooseAnotherHostLabel ?? CHOOSE_ANOTHER_HOST,
      onAction: remedies.onChooseAnotherHost,
    });
  }
  if (remedies.onCancelMessage !== undefined) {
    actions.push({
      label: CANCEL_THE_MESSAGE,
      onAction: remedies.onCancelMessage,
    });
  }
  if (remedies.onDetails !== undefined) {
    actions.push({ label: DETAILS, onAction: remedies.onDetails });
  }
  return actions;
}

export function sandboxAgentRefusedNotice(
  message: string,
  remedies: SandboxAgentRemedies,
  extra: ComposerHostNoticeAction | null,
): ComposerHostNoticeState {
  const chooseModel =
    remedies.onChooseModel ??
    (() => {
      openActiveModelPickerForHarness("traycer", null);
    });
  const exits = sandboxAgentSecondaryActions(remedies);
  return {
    kind: "refused",
    message,
    action: {
      label: "Choose a model",
      onAction: chooseModel,
    },
    secondaryActions: extra === null ? exits : [...exits, extra],
  };
}

/** A Traycer model the sandbox's catalog does not list; the same remedies. */
export function sandboxModelNotOfferedNotice(
  modelName: string,
  remedies: SandboxAgentRemedies,
): ComposerHostNoticeState {
  return sandboxAgentRefusedNotice(
    modelNotOnSandboxLine(modelName),
    remedies,
    null,
  );
}
