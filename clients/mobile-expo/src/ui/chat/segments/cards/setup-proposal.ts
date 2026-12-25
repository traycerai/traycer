import type { SandboxSetupBuild } from "@traycer-clients/shared/platform/sandbox-setup-builds";
import type {
  SandboxSetupOs,
  SandboxSetupSettings,
  SandboxSetupVersionStatus,
} from "@/components/sandbox-setup/sandbox-setup-account";
import {
  type SandboxSetupCheck,
  setupFixPrompt,
  setupUpdatePrompt,
} from "@/components/sandbox-setup/sandbox-setup-card-model";
import {
  setupErrorText,
  setupNotDoneText,
  setupRefusalReason,
} from "@/components/sandbox-setup/sandbox-setup-error-text";
import {
  type SandboxSetupImageStatus,
  sandboxSetupStageWords,
} from "@/components/sandbox-setup/sandbox-setup-image-status";
import type { Press } from "../../../settings/machine/sandboxes/setup/store";

/**
 * This person's part where one member sends a setup and another saves it.
 * `null` where one person does both, or the service does not send.
 */
export type SendingPart = "sends" | "waits" | "receives" | null;

export function sendingPart(
  settings: SandboxSetupSettings,
  version: SandboxSetupVersionStatus,
): SendingPart {
  if (version.state === "sent" && version.sentAt !== undefined)
    return settings.canEdit ? "receives" : "waits";
  return version.state === "ready" && settings.savers !== undefined
    ? "sends"
    : null;
}

/** What one button of an open proposal does. */
export type SetupAction =
  | { readonly kind: "ask"; readonly label: string; readonly prompt: string }
  | {
      readonly kind: "decide";
      readonly label: string;
      readonly decision: "approve" | "send" | "discard";
    }
  | {
      readonly kind: "write";
      readonly label: string;
      readonly message: "send" | "decline-version";
    }
  | { readonly kind: "open"; readonly label: string };

export interface SetupActions {
  readonly primary: SetupAction | null;
  readonly secondary: SetupAction | null;
  readonly discard: SetupAction | null;
}

export const noSetupActions: SetupActions = {
  primary: null,
  secondary: null,
  discard: null,
};

export function setupActions(input: {
  readonly editable: boolean;
  readonly ready: boolean;
  readonly part: SendingPart;
  readonly mayDiscard: boolean;
  /** The settings and the version were read on the same turn-on. */
  readonly decidable: boolean;
  readonly changed: boolean;
  readonly failing: readonly SandboxSetupCheck[];
  readonly canAsk: boolean;
  readonly savedByViewer: boolean;
}): SetupActions {
  const { changed, decidable, editable, failing, part } = input;
  const ask = (label: string, prompt: string): SetupAction | null =>
    input.canAsk ? { kind: "ask", label, prompt } : null;
  const turnDown: SetupAction =
    part === "receives"
      ? { kind: "write", label: "Decline", message: "decline-version" }
      : { kind: "decide", label: "Discard", decision: "discard" };
  const discard = input.mayDiscard && decidable ? turnDown : null;
  if (changed)
    return {
      primary: ask("Ask the bot to update", setupUpdatePrompt),
      secondary: {
        kind: "open",
        label: input.savedByViewer
          ? "See what you saved"
          : "See what they saved",
      },
      discard,
    };
  if (!decidable || !(editable || input.ready))
    return { primary: null, secondary: null, discard };
  const send: SetupAction =
    part === "sends"
      ? { kind: "write", label: "Send for saving", message: "send" }
      : { kind: "decide", label: "Send", decision: "send" };
  if (failing.length === 0)
    return {
      primary: editable
        ? { kind: "decide", label: "Save", decision: "approve" }
        : send,
      secondary: null,
      discard,
    };
  return {
    primary: ask("Ask the bot to fix", setupFixPrompt(failing)),
    secondary: editable
      ? { kind: "decide", label: "Save anyway", decision: "approve" }
      : send,
    discard,
  };
}

/** Why the last press changed nothing, or `null`. */
export function pressFailure(
  press: Press | null,
  operation: keyof typeof setupErrorText,
): string | null {
  if (press === null || press.running) return null;
  if (press.refusal !== null)
    return [
      setupNotDoneText[press.action],
      setupRefusalReason(press.refusal),
      "Nothing changed.",
    ]
      .filter((part) => part !== null)
      .join(" ");
  return press.failed ? setupErrorText[operation] : null;
}

/** How a saved setup's image stands, in one line. */
export function imageLine(
  image: SandboxSetupImageStatus,
  inUse: boolean,
): string | null {
  switch (image.kind) {
    case "queued":
      return "Image: queued";
    case "building":
      return `Image: ${image.stage === null ? "building" : sandboxSetupStageWords[image.stage]}`;
    case "ready":
      return "Image ready";
    case "failed":
      return image.stage === null
        ? "Image did not build"
        : `Image failed while ${sandboxSetupStageWords[image.stage]}`;
    case "cancelled":
      return inUse
        ? "Image: not built · the last one is still in use"
        : "Image: not built · nothing uses this setup yet";
    case "replaced":
      return null;
  }
}

/** What cancelling the build of the saved setup `name` leaves in place. */
export function cancelEffect(
  name: string,
  inUse: boolean,
  canGoBack: boolean,
): string {
  const kept = inUse
    ? `Cancel build keeps the last image of ${name} in use.`
    : `Cancel build keeps ${name} saved but not in use.`;
  return canGoBack
    ? `${kept} Going back to the previous setup also cancels it.`
    : kept;
}

/** The newest image of an earlier setup, which "Go back" returns to. */
export function previousSetupBuild(
  builds: readonly SandboxSetupBuild[],
  os: SandboxSetupOs,
  approved: NonNullable<SandboxSetupSettings["approved"]>,
): SandboxSetupBuild | null {
  return (
    builds.find(
      (build) =>
        build.os === os &&
        build.state === "built" &&
        build.buildNumber !== null &&
        build.versionId !== approved.versionId &&
        build.approvalNumber < approved.approvalNumber,
    ) ?? null
  );
}
