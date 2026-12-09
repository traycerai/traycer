import type {
  ReviewHeldEntry,
  UndoOutcome,
} from "@traycer-clients/shared/environment/environment-review";
import type {
  EnvironmentNotice,
  EnvironmentStatusResponse,
  LocalOverrideTarget,
} from "@traycer/protocol/host/environment-schemas";
import { heldCommandLine } from "@/components/settings/move/held-from-review";
import { providerIdSchema } from "@traycer/protocol/host/provider-schemas";
import { itemLabel } from "@/components/settings/personal/personal-page-status";

/*
 * The words and the state rules of a host's setup, its terminal sign-ins,
 * and the notices on Personal pages.
 * Pure, so the copy and the rules are tested without a host.
 *
 * Copy rule: the person's words only. The sentences say what happens to the
 * person and their computer, never how.
 */

// ── Setup ────────────────────────────────────────────────────────────────────

/** The stages a first start passes through, in order, with their names. */
export const SETUP_STEPS: ReadonlyArray<{
  readonly stage: string;
  readonly label: string;
}> = [
  { stage: "registering", label: "Registering this host" },
  {
    stage: "moving_settings",
    label: "Moving this host's settings to Personal",
  },
  { stage: "applying", label: "Applying your settings" },
];

export type SetupView =
  | {
      readonly kind: "running";
      /** The stage running now, an index into `SETUP_STEPS`; -1 for a stage this desktop does not know. */
      readonly stepIndex: number;
    }
  | {
      readonly kind: "stopped";
      readonly stepIndex: number;
      readonly text: string;
    };

/**
 * How far the host's `setup` got, or `null` once there is nothing to finish.
 * A stage or state newer than this desktop reads as running, with no step
 * named.
 *
 * `awaiting_consent` is `null` too: the computer runs its own settings until
 * the person moves it to Personal, which has no deadline, so nothing is being
 * set up. The move is offered where it is (the Local row, Getting started).
 */
export function setupView(
  setup: EnvironmentStatusResponse["setup"],
): SetupView | null {
  if (setup === null) return null;
  if (setup.state === "done" || setup.stage === "done") return null;
  if (setup.state === "awaiting_consent") return null;
  const stepIndex = SETUP_STEPS.findIndex((step) => step.stage === setup.stage);
  const step = stepIndex === -1 ? null : SETUP_STEPS[stepIndex];
  if (setup.state === "failed" && setup.stage === "moving_settings") {
    return {
      kind: "stopped",
      stepIndex,
      text: "Moving this host's settings to Personal failed.",
    };
  }
  if (setup.state === "stalled" || setup.state === "failed") {
    return {
      kind: "stopped",
      stepIndex,
      text:
        step === null
          ? "Setup stopped."
          : `Setup stopped while ${lowerFirst(step.label)}.`,
    };
  }
  return { kind: "running", stepIndex };
}

function lowerFirst(text: string): string {
  return text.charAt(0).toLowerCase() + text.slice(1);
}

// ── Team hosts ───────────────────────────────────────────────────────────────

export function teamOwnedText(teamName: string): string {
  if (teamName === "") return "These settings belong to your team.";
  return `These settings belong to ${teamName}.`;
}

// ── Terminal sign-ins ────────────────────────────────────────────────────────

/**
 * What a terminal sign-in is, named for the host it lives on: `null` for
 * this computer, else the host's name (`e2e-sbx-p1's own sign-in, which
 * stays on e2e-sbx-p1. …`).
 */
export function terminalAccountSentence(hostName: string | null): string {
  return hostName === null
    ? "This computer's own sign-in, which stays on this computer. Sign in on Providers to use one everywhere."
    : `${hostName}'s own sign-in, which stays on ${hostName}. Sign in on Providers to use one everywhere.`;
}

// ── Notices ──────────────────────────────────────────────────────────────────

/** A change no computer made came from a person's session, so it names no place. */
export function noticeText(notice: EnvironmentNotice): string {
  const { from } = notice;
  if (from.kind === "dashboard") {
    return `${itemLabel(notice)} now applies everywhere.`;
  }
  return `${itemLabel(notice)} from ${from.hostLabel ?? "another host"} now applies everywhere.`;
}

/** The only own value a computer in an environment keeps: a provider's variable. */
export type KeptProviderVariable = Extract<
  LocalOverrideTarget,
  { readonly kind: "env_override" }
>;

/**
 * The value the "Keep" action writes on this host, as a local override, or
 * `null` where it is not offered. Offered only for a provider's variable (a
 * variable uses the environment's value on every computer), only while undo
 * still is, and only on the host the change came from (the window's host).
 */
export function keepLocalTarget(
  notice: EnvironmentNotice,
  windowHostId: string | null,
): KeptProviderVariable | null {
  if (!notice.undoAvailable || windowHostId === null) return null;
  if (notice.from.kind !== "host" || notice.from.hostId !== windowHostId) {
    return null;
  }
  if (notice.kind !== "env_override") return null;
  // An env override's item key is `<providerId>:<variable>`.
  const separator = notice.key.indexOf(":");
  if (separator === -1) return null;
  const providerId = providerIdSchema.safeParse(notice.key.slice(0, separator));
  if (!providerId.success) return null;
  return {
    kind: "env_override",
    providerId: providerId.data,
    key: notice.key.slice(separator + 1),
  };
}

/** "Keep dev-box's value on dev-box". */
export function keepLocalText(hostName: string): string {
  return `Keep ${hostName}'s value on ${hostName}`;
}

/**
 * What an Undo that did not go through says, or `null` for one that did.
 * `kept` is the Keep action's Undo: the value stays on this host either way.
 */
export function undoRefusalText(
  outcome: UndoOutcome,
  label: string,
  kept: { readonly hostName: string } | null,
): string | null {
  const prefix =
    kept === null
      ? "Couldn't undo"
      : `Kept on ${kept.hostName}, but couldn't undo the change everywhere`;
  switch (outcome.outcome) {
    case "saved":
      return null;
    case "stale":
      return `${prefix}: ${label} was changed again since.`;
    case "needs_grant":
      return `${prefix}: it needs your confirmation. Sign in again and retry.`;
  }
}

/** The Keep action's Undo failed outright; the value stays on this host. */
export function keptUndoFailedText(hostName: string): string {
  return `Kept on ${hostName}, but couldn't undo the change everywhere.`;
}

// ── Needs you ────────────────────────────────────────────────────────────────

/**
 * A hold's row: "env-e2e-memory (MCP server) runs npx -y @mcp/memory and is on
 * hold until you choose", or without a command "env-e2e-memory (MCP server)
 * is on hold until you choose"; every other kind by its own line
 * (`heldCommandLine`). authn's holds carry no reason, so every hold reads
 * this way, whatever its kind.
 */
export function reviewText(entry: ReviewHeldEntry): string {
  const line = heldCommandLine(entry);
  return `${line.name} ${line.clause}${line.acts ? " and" : ""} is on hold until you choose`;
}

export const REVIEW_LINK_LABEL = "Review in the dashboard";
