import { logLandingSendStop } from "@/lib/sandboxes/landing-send-log";
import {
  confirmPendingSandboxSendEpic,
  dropLeftMarkedSendsForDraft,
  handPendingSandboxSend,
  returnPendingSandboxSend,
  returnPendingSandboxSendToDraft,
  stagedSandboxDestination,
  type PendingSandboxSendInput,
} from "@/lib/sandboxes/pending-sandbox-send";
import { useAuthStore } from "@/stores/auth/auth-store";
import {
  captureDesktopStagedLandingRemovalCapability,
  desktopPendingLandingReturn,
  desktopLandingSourceConflict,
  type PendingLandingReturnPort,
} from "@/lib/persist/undelivered-sends-port";
import type { DesktopPerWindowLandingDraft } from "@/lib/windows/types";
import {
  createDesktopLandingHandoff,
  pendingSendAt,
  preflightDesktopLandingSource,
  type DesktopLandingHandoff,
  type PreparedDesktopLandingSource,
} from "./desktop-landing-handoff";
import {
  readStagedSandbox,
  type StagedSandbox,
} from "@/stores/composer/staged-sandbox-store";
import { useLandingDraftStore } from "@/stores/home/landing-draft-store";
import {
  pendingSendSurfaceKey,
  usePendingSandboxSendStore,
  type PendingSandboxSend,
} from "@/stores/sandboxes/pending-sandbox-send-store";

/**
 * Where a given-back message went: `opened`, back in its composer on its
 * sandbox; `saved`, put away in Drafts with its sandbox, because the
 * composer holds a newer choice.
 */
export type LandingGiveBack =
  | { readonly kind: "opened"; readonly draftId: string }
  | { readonly kind: "saved"; readonly draftId: string };

export interface LandingSandboxSendHandoff {
  /** The held send's id, which the opening recorded for it carries too. */
  readonly sendId: string;
  readonly desktop?: DesktopLandingHandoff;
  readonly isCurrent: () => boolean;
  readonly confirm: () => void;
  /** Returns the message; a setup that fails leaves no task to keep it. */
  readonly giveBack: () => LandingGiveBack | null;
}

interface DesktopLandingPorts {
  readonly bridgeCurrent: () => boolean;
  readonly port: PendingLandingReturnPort;
}

function captureDesktopLandingPorts(): DesktopLandingPorts | null {
  const bridgeCurrent = captureDesktopStagedLandingRemovalCapability();
  const port = desktopPendingLandingReturn();
  if (bridgeCurrent === null || port === null || !bridgeCurrent()) return null;
  return { bridgeCurrent, port };
}

/**
 * The projection a desktop handoff will persist, while it and the bridge
 * still hold. Two records never name one draft: a send the draft left goes
 * first, and the press is refused while one stays.
 */
function preflightDesktopHandoff(
  source: PreparedDesktopLandingSource,
  input: PendingSandboxSendInput,
  ports: DesktopLandingPorts | null,
): DesktopPerWindowLandingDraft | string | null {
  const expected = preflightDesktopLandingSource(source, input);
  if (expected === null || ports?.bridgeCurrent() !== true) return null;
  if (input.expectedStage?.target.kind === "new") {
    const conflict = desktopLandingSourceConflict({
      kind: "source-conflict",
      accountId: source.accountId,
      clearRevision: source.source.clearRevision,
      writeAdmissionId: source.writeAdmissionId,
      expectedSource: expected,
    });
    if (conflict === "different-content")
      return "Another window has different text for this draft. Review both copies before sending.";
    if (conflict === "same-content")
      return "Another window has a copy of this draft. Review both copies before sending.";
  }
  return dropLeftMarkedSendsForDraft(source.source.draftId) ? expected : null;
}

function landingSourceFields(
  source: PreparedDesktopLandingSource | null,
): Pick<PendingSandboxSendInput, "landingSource" | "landingSourceCurrent"> {
  return source === null
    ? {}
    : { landingSource: source.source, landingSourceCurrent: source.current };
}

/** The host copy of the draft main removes, which goes with it; none for a browser Send. */
function sourceMirrorField(
  expected: DesktopPerWindowLandingDraft | null,
): Pick<PendingSandboxSendInput, "sourceMirrorHostId"> {
  return expected === null
    ? {}
    : { sourceMirrorHostId: expected.mirrorHostId ?? null };
}

interface IssuedPendingSend {
  readonly id: string;
  readonly send: PendingSandboxSend;
  readonly stage: StagedSandbox;
}

/** The issued send and its stage, while both are still in their stores. */
function issuedPendingSend(id: string | null): IssuedPendingSend | null {
  if (id === null) return null;
  const send = pendingSendAt(id);
  const stage = readStagedSandbox(pendingSendSurfaceKey(id));
  if (send === undefined || stage === null) return null;
  return { id, send, stage };
}

function issuedLandingHandoff(
  id: string,
  desktop: DesktopLandingHandoff | null,
  userId: string | null,
  fromSurfaceKey: string,
): LandingSandboxSendHandoff {
  const isCurrent = (): boolean =>
    (useAuthStore.getState().profile?.userId ?? null) === userId &&
    usePendingSandboxSendStore.getState().sends[id]?.delivery === null;
  return {
    sendId: id,
    ...(desktop === null ? {} : { desktop }),
    isCurrent,
    confirm: () => confirmPendingSandboxSendEpic(id),
    giveBack: () => {
      if (!isCurrent()) return null;
      const send = usePendingSandboxSendStore.getState().sends[id];
      const stage = readStagedSandbox(pendingSendSurfaceKey(id));
      if (send.epicConfirmed || stage === null) return null;
      const returnedSandbox = stagedSandboxDestination(stage);
      // A reused composer belongs to the newer choice. Keep this send's
      // only message and destination together in Drafts.
      if (readStagedSandbox(fromSurfaceKey) !== null) {
        const saved = returnPendingSandboxSendToDraft(id);
        if (saved.kind !== "landing-draft") return null;
        useLandingDraftStore
          .getState()
          .setDraftReturnedSandbox(saved.draftId, returnedSandbox);
        return { kind: "saved", draftId: saved.draftId };
      }
      const returned = returnPendingSandboxSend(id);
      if (returned.kind !== "landing-draft") return null;
      // The draft keeps where its message was going: the composer showing
      // it stages a fresh stage on that sandbox with the create's key only,
      // never the send's progress, failure or timing.
      useLandingDraftStore
        .getState()
        .setDraftReturnedSandbox(returned.draftId, returnedSandbox);
      return { kind: "opened", draftId: returned.draftId };
    },
  };
}

/** Landing setup returns its destination with the message if create or attach fails. */
export function handLandingSandboxSend(
  input: Omit<
    PendingSandboxSendInput,
    | "request"
    | "epicConfirmed"
    | "capturePreConsumeUnwind"
    | "captureIssueOwnership"
    | "landingMode"
    | "landingSource"
    | "landingSourceCurrent"
  > & {
    readonly landingMode: "desktop" | "browser";
    readonly desktopSource: PreparedDesktopLandingSource | null;
    /** Told when a desktop Send that began is refused; the draft keeps its message. */
    readonly refused: (message: string | null) => void;
  },
): LandingSandboxSendHandoff | null {
  const { desktopSource, landingMode, refused, ...handoffInput } = input;
  const refuseHand = (pendingId: string | null, check: number): null => {
    logLandingSendStop("hand-refused", { pendingId, check });
    if (landingMode === "desktop") refused(null);
    return null;
  };
  if ((landingMode === "desktop") !== (desktopSource !== null))
    return refuseHand(null, 1);
  const ports = landingMode === "desktop" ? captureDesktopLandingPorts() : null;
  if (landingMode === "desktop" && ports === null) return refuseHand(null, 2);
  const pendingInput: PendingSandboxSendInput = {
    ...handoffInput,
    landingMode,
    ...landingSourceFields(desktopSource),
    request: { kind: "chat", parentId: null, placement: null },
    epicConfirmed: false,
  };
  const expected =
    desktopSource === null
      ? null
      : preflightDesktopHandoff(desktopSource, pendingInput, ports);
  if (desktopSource !== null && expected === null) return refuseHand(null, 3);
  if (typeof expected === "string") {
    refused(expected);
    return null;
  }
  let unwind = (): boolean => false;
  // Written by the issue's capture callback, which control flow cannot see.
  const preConsume: { text: string | null; revision: number | null } = {
    text: null,
    revision: null,
  };
  let ownershipCurrent = (): boolean => false;
  const unwindDesktop = (): void => {
    if (desktopSource === null) return;
    try {
      unwind();
    } catch {
      /* The exact handoff remains held on uncertainty. */
    }
  };
  /** A browser Send rethrows; a desktop Send unwinds and is refused. */
  const refuseDesktop = (error: unknown): null => {
    if (desktopSource === null) throw error;
    unwindDesktop();
    return refuseHand(null, 4);
  };
  let id: string | null;
  try {
    id = handPendingSandboxSend({
      ...pendingInput,
      ...sourceMirrorField(expected),
      captureIssueOwnership: (owns) => {
        ownershipCurrent = owns;
      },
      capturePreConsumeUnwind: (next, text, revision) => {
        unwind = next;
        preConsume.text = text;
        preConsume.revision = revision;
      },
    });
  } catch (error) {
    return refuseDesktop(error);
  }
  const issued = issuedPendingSend(id);
  if (issued === null) {
    unwindDesktop();
    return refuseHand(id, 5);
  }
  const { send: originalSend, stage: originalStage } = issued;
  const createDesktop = (issuedId: string): DesktopLandingHandoff | null =>
    desktopSource !== null &&
    expected !== null &&
    ports !== null &&
    preConsume.text !== null &&
    preConsume.revision !== null
      ? createDesktopLandingHandoff({
          source: desktopSource,
          expected,
          id: issuedId,
          epicId: input.epicId,
          raw: preConsume.text,
          revision: preConsume.revision,
          send: originalSend,
          stage: originalStage,
          reservationCurrent: ownershipCurrent,
          bridgeCurrent: ports.bridgeCurrent,
          port: ports.port,
          unwind: () => unwind(),
        })
      : null;
  let desktop: DesktopLandingHandoff | null;
  try {
    desktop = createDesktop(issued.id);
  } catch {
    unwindDesktop();
    return refuseHand(issued.id, 6);
  }
  if (desktopSource !== null && desktop === null) {
    unwindDesktop();
    return refuseHand(issued.id, 7);
  }
  if (desktop !== null && !desktop.current()) {
    unwindDesktop();
    return refuseHand(issued.id, 8);
  }
  return issuedLandingHandoff(
    issued.id,
    desktop,
    originalSend.userId,
    input.fromSurfaceKey,
  );
}
