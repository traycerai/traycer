import {
  confirmPendingSandboxSendEpic,
  handPendingSandboxSend,
  beginSetupSandboxMessageReturn,
  type PendingSandboxSendInput,
} from "@/lib/sandboxes/pending-sandbox-send";
import { useAuthStore } from "@/stores/auth/auth-store";
import { useLandingDraftStore } from "@/stores/home/landing-draft-store";
import { readStagedSandbox } from "@/stores/composer/staged-sandbox-store";
import type { BrowserAnnotationRecord } from "@/lib/browser-view/annotation/browser-annotation-record";
import {
  wholeDraftSubmissionIsSuppressed,
  wholeLandingDraft,
} from "@/lib/drafts/save-unsent-whole-draft";
import { submittedWholeDraftWitness } from "@/lib/drafts/landing-draft-retirement";
import {
  pendingSendSurfaceKey,
  pendingSandboxSetupMayApply,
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
  readonly isCurrent: () => boolean;
  readonly confirm: () => void;
  /** Returns the message; a setup that fails leaves no task to keep it. */
  readonly giveBack: () =>
    | LandingGiveBack
    | null
    | Promise<LandingGiveBack | null>;
}

/** Landing setup returns its destination with the message if create or attach fails. */
export function handLandingSandboxSend(
  input: Omit<PendingSandboxSendInput, "request" | "epicConfirmed"> & {
    readonly browserAnnotations?: ReadonlyArray<BrowserAnnotationRecord>;
    readonly sourceDraftId?: string | null;
  },
): LandingSandboxSendHandoff | null {
  if (wholeDraftSubmissionIsSuppressed(input.sourceDraftId)) return null;
  const source = wholeLandingDraft(input.sourceDraftId);
  const id = handPendingSandboxSend({
    ...input,
    request: {
      kind: "chat",
      parentId: null,
      placement: null,
      ...(source === undefined
        ? {}
        : {
            sourceWholeDraftId: source.id,
            sourceWholeDraftWitness: submittedWholeDraftWitness(source),
          }),
      ...(input.browserAnnotations?.length
        ? { browserAnnotations: input.browserAnnotations }
        : {}),
    },
    epicConfirmed: false,
  });
  if (id === null) return null;
  const userId = useAuthStore.getState().profile?.userId ?? null;
  const isCurrent = (): boolean =>
    (useAuthStore.getState().profile?.userId ?? null) === userId &&
    pendingSandboxSetupMayApply(id, userId);
  return {
    isCurrent,
    confirm: () => confirmPendingSandboxSendEpic(id),
    giveBack: async () => {
      if (!isCurrent()) return null;
      const send = usePendingSandboxSendStore.getState().sends[id];
      if (
        send.epicConfirmed ||
        readStagedSandbox(pendingSendSurfaceKey(id)) === null
      )
        return null;
      const saved = await beginSetupSandboxMessageReturn(id);
      if (saved.kind !== "landing-draft") return null;
      const row = useLandingDraftStore
        .getState()
        .drafts.find((draft) => draft.id === saved.draftId);
      const opensHere =
        row?.wholeDraftAnnotations === undefined &&
        readStagedSandbox(input.fromSurfaceKey) === null;
      return { kind: opensHere ? "opened" : "saved", draftId: saved.draftId };
    },
  };
}
