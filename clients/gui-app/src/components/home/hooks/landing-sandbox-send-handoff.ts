import type { BrowserAnnotationRecord } from "@/lib/browser-view/annotation/browser-annotation-record";
import {
  confirmPendingSandboxSendEpic,
  handPendingSandboxSend,
  pendingSandboxSendChatId,
  returnPendingSandboxSendWithDestination,
  stagedSandboxDestination,
  type PendingSandboxSendInput,
} from "@/lib/sandboxes/pending-sandbox-send";
import { useAuthStore } from "@/stores/auth/auth-store";
import {
  readNewBotsDetailedView,
  startNewBotInView,
} from "@/stores/courier/courier-detailed-view-store";
import { readStagedSandbox } from "@/stores/composer/staged-sandbox-store";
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
  readonly isCurrent: () => boolean;
  readonly confirm: () => void;
  /** Returns the message; a setup that fails leaves no task to keep it. */
  readonly giveBack: () => LandingGiveBack | null;
}

/** Landing setup returns its destination with the message if create or attach fails. */
export function handLandingSandboxSend(
  input: Omit<PendingSandboxSendInput, "request" | "epicConfirmed"> & {
    readonly browserAnnotations?:
      | readonly BrowserAnnotationRecord[]
      | undefined;
  },
): LandingSandboxSendHandoff | null {
  const { browserAnnotations, ...pending } = input;
  const id = handPendingSandboxSend({
    ...pending,
    request: {
      kind: "chat",
      parentId: null,
      placement: null,
      ...(browserAnnotations === undefined ? {} : { browserAnnotations }),
    },
    epicConfirmed: false,
  });
  if (id === null) return null;
  // The task's first bot is created later, on the sandbox, under this id: it
  // starts in the view picked at this Send.
  startNewBotInView(pendingSandboxSendChatId(id), readNewBotsDetailedView());
  const userId = useAuthStore.getState().profile?.userId ?? null;
  const isCurrent = (): boolean =>
    (useAuthStore.getState().profile?.userId ?? null) === userId &&
    usePendingSandboxSendStore.getState().sends[id]?.delivery === null;
  return {
    isCurrent,
    confirm: () => confirmPendingSandboxSendEpic(id),
    giveBack: () => {
      if (!isCurrent()) return null;
      const send = usePendingSandboxSendStore.getState().sends[id];
      const stage = readStagedSandbox(pendingSendSurfaceKey(id));
      if (send.epicConfirmed || stage === null) return null;
      // A reused composer belongs to the newer choice. Keep this send's
      // only message and destination together in Drafts.
      const saveInDrafts = readStagedSandbox(input.fromSurfaceKey) !== null;
      const returned = returnPendingSandboxSendWithDestination(
        id,
        saveInDrafts,
        stagedSandboxDestination(stage),
      );
      if (returned.kind !== "landing-draft") return null;
      return {
        kind: saveInDrafts ? "saved" : "opened",
        draftId: returned.draftId,
      };
    },
  };
}
