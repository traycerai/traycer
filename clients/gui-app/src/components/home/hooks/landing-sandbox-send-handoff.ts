import {
  confirmPendingSandboxSendEpic,
  handPendingSandboxSend,
  pendingSandboxSendChatId,
  returnPendingSandboxSend,
  returnPendingSandboxSendToDraft,
  stagedSandboxDestination,
  type PendingSandboxSendInput,
} from "@/lib/sandboxes/pending-sandbox-send";
import { useAuthStore } from "@/stores/auth/auth-store";
import {
  captureDesktopStagedLandingRemovalCapability, desktopPendingLandingReturn,
} from "@/lib/persist/undelivered-sends-port";
import {
  createDesktopLandingHandoff, preflightDesktopLandingSource,
  type DesktopLandingHandoff, type PreparedDesktopLandingSource,
} from "./desktop-landing-handoff";
import {
  readNewBotsDetailedView,
  startNewBotInView,
} from "@/stores/courier/courier-detailed-view-store";
import { readStagedSandbox } from "@/stores/composer/staged-sandbox-store";
import { useLandingDraftStore } from "@/stores/home/landing-draft-store";
import {
  pendingSendSurfaceKey,
  usePendingSandboxSendStore,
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
  readonly desktop?: DesktopLandingHandoff;
  readonly isCurrent: () => boolean;
  readonly confirm: () => void;
  /** Returns the message; a setup that fails leaves no task to keep it. */
  readonly giveBack: () => LandingGiveBack | null;
}

/** Landing setup returns its destination with the message if create or attach fails. */
export function handLandingSandboxSend(
  input: Omit<PendingSandboxSendInput, "request" | "epicConfirmed" | "capturePreConsumeUnwind" | "captureIssueOwnership" | "landingMode" | "landingSource" | "landingSourceCurrent"> & {
    readonly landingMode: "desktop" | "browser";
    readonly desktopSource: PreparedDesktopLandingSource | null;
  },
): LandingSandboxSendHandoff | null {
  const { desktopSource, landingMode, ...handoffInput } = input;
  if ((landingMode === "desktop") !== (desktopSource !== null)) return null;
  const bridgeCurrent = landingMode === "desktop" ? captureDesktopStagedLandingRemovalCapability() : null;
  const port = landingMode === "desktop" ? desktopPendingLandingReturn() : null;
  if (landingMode === "desktop" && (bridgeCurrent === null || port === null || !bridgeCurrent())) return null;
  const pendingInput: PendingSandboxSendInput = {
    ...handoffInput, landingMode,
    ...(desktopSource === null ? {} : {
      landingSource: desktopSource.source, landingSourceCurrent: desktopSource.current,
    }),
    request: { kind: "chat", parentId: null, placement: null }, epicConfirmed: false,
  };
  const expected = desktopSource === null ? null : preflightDesktopLandingSource(desktopSource, pendingInput);
  if (desktopSource !== null && (expected === null || bridgeCurrent?.() !== true)) return null;
  const detailedView = readNewBotsDetailedView();
  let unwind = (): boolean => false;
  let originalText: string | null = null;
  let originalRevision: number | null = null;
  let ownershipCurrent = (): boolean => false;
  const unwindDesktop = (): void => {
    if (desktopSource === null) return;
    try { unwind(); } catch { /* The exact handoff remains held on uncertainty. */ }
  };
  let id: string | null;
  try {
    id = handPendingSandboxSend({
      ...pendingInput,
      captureIssueOwnership: (owns) => { ownershipCurrent = owns; },
      capturePreConsumeUnwind: (next, text, revision) => {
        unwind = next;
        originalText = text;
        originalRevision = revision;
      },
    });
  } catch (error) {
    if (desktopSource === null) throw error;
    unwindDesktop();
    return null;
  }
  if (id === null) {
    unwindDesktop();
    return null;
  }
  const originalSend = usePendingSandboxSendStore.getState().sends[id];
  const originalStage = readStagedSandbox(pendingSendSurfaceKey(id));
  if (originalSend === undefined || originalStage === null) {
    unwindDesktop();
    return null;
  }
  let desktop: DesktopLandingHandoff | null;
  try {
    desktop = desktopSource !== null && expected !== null && bridgeCurrent !== null && port !== null &&
      originalText !== null && originalRevision !== null
      ? createDesktopLandingHandoff({ source: desktopSource, expected, id, epicId: input.epicId,
          raw: originalText, revision: originalRevision, send: originalSend, stage: originalStage,
          reservationCurrent: ownershipCurrent, bridgeCurrent, port, unwind: () => unwind() })
      : null;
  } catch {
    unwindDesktop();
    return null;
  }
  if (desktopSource !== null && desktop === null) {
    unwindDesktop();
    return null;
  }
  // The task's first bot uses the view chosen at this Send.
  try {
    startNewBotInView(pendingSandboxSendChatId(id), detailedView);
  } catch (error) {
    if (desktopSource === null) throw error;
    unwindDesktop();
    return null;
  }
  if (desktop !== null && !desktop.current()) {
    unwindDesktop();
    return null;
  }
  const userId = originalSend.userId;
  const isCurrent = (): boolean =>
    (useAuthStore.getState().profile?.userId ?? null) === userId &&
    usePendingSandboxSendStore.getState().sends[id]?.delivery === null;
  return {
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
      if (readStagedSandbox(input.fromSurfaceKey) !== null) {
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
