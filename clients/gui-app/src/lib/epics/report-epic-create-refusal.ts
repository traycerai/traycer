import {
  isEpicCreateIntentPreChatPending,
  type EpicCreateIntentPreChatPendingStep,
  type EpicCreateIntentStep,
  type EpicCreateRefusal,
  type CreateChatInitialMessageV15,
  type CreateEpicResponseV17,
} from "@traycer/protocol/host/epic/unary-schemas";
import { reportableErrorToast } from "@/lib/reportable-error-toast";
import { retainUnsentOpening } from "@/stores/composer/composer-draft-store";
import { useAuthStore } from "@/stores/auth/auth-store";
import { toast } from "sonner";

import { openLocalStoreRepair } from "@/stores/local-store/local-store-repair-store";

/**
 * Surface a refused create, with the host's own words.
 *
 * `message` and `remedy` are rendered VERBATIM. That is the whole point of the
 * typed arm: before it, the host flattened both into a thrown `RPC_ERROR`
 * string with the epic id and no delimiter, so this side could recover neither
 * and showed "Couldn't create epic." - which reads as a network or account
 * problem and sends people chasing the wrong thing. The schema constrains both
 * to non-empty strings a host wrote for a person, so passing them through is
 * now the honest rendering rather than the lossy one.
 *
 * `hostId` is the client the create was DISPATCHED on, captured in `onMutate`.
 * It is the machine whose store refused, and on a pinned composer it is not the
 * window's effective host - repairing the latter would rebind a healthy store,
 * report success, and leave the refusing one untouched.
 *
 * No `hostId` means no action, not a guessed one. The remedy still renders, and
 * it is a sentence the user can act on at the machine itself; an affordance
 * pointed at an unknown host is the one outcome worse than no affordance.
 *
 * SHARED BY BOTH CREATE METHODS. `epic.createChat@1.2` gained the same
 * `refusal` key over the same `@1.2` kind enum, so the two now share a failure
 * mode and therefore its rendering; a second copy of this would let the same
 * refusal be spelled two ways on two surfaces. It lives in `lib/` rather than
 * beside either mutation for that reason.
 */
export function reportEpicCreateRefusal(
  refusal: NonNullable<CreateEpicResponseV17["refusal"]>,
  hostId: string | null,
): void {
  // The Repair affordance is keyed on the KIND, not on having a host.
  // `@1.2` widened this enum (`missing-attachment-bytes`), and the repair
  // dialog rebinds a LOCAL STORE - an action that would do nothing about bytes
  // the host could not find, while telling the user it might. Anything but
  // `local-store-unavailable` renders the host's own two sentences and stops
  // there, which is the honest rendering for a refusal whose remedy is the
  // client's to perform - and for `missing-attachment-bytes` the client has
  // already performed it once, from inside the create's own dispatch, before
  // this refusal was allowed to reach a user at all.
  if (hostId === null || refusal.kind !== "local-store-unavailable") {
    toast.error(refusal.message, { description: refusal.remedy });
    return;
  }
  // Re-stated rather than spread: narrowing `refusal.kind` above narrows the
  // PROPERTY, not the object, so the repair store's one-kind refusal type has
  // to be constructed. That is also the seam that keeps it one-kind - a future
  // kind cannot reach the dialog by accident.
  const localStoreRefusal: EpicCreateRefusal = {
    kind: "local-store-unavailable",
    message: refusal.message,
    remedy: refusal.remedy,
  };
  toast.error(refusal.message, {
    description: refusal.remedy,
    action: {
      label: "Repair",
      onClick: () => {
        openLocalStoreRepair({ hostId, refusal: localStoreRefusal });
      },
    },
  });
}

/** The submitting surface keeps its own draft on refusal. Only an authorized
 * destination with a free slot can also take the unsent opening. */
export function reportOpeningMismatch(
  refusal: Extract<
    NonNullable<CreateEpicResponseV17["refusal"]>,
    { kind: "mismatch" }
  >,
  opening: CreateChatInitialMessageV15 | null | undefined,
  submittedHost: string | null,
  currentHost: string | null,
): void {
  if (
    opening?.sender.type !== "user" ||
    opening.sender.userId !== useAuthStore.getState().profile?.userId
  )
    return;
  const saved =
    refusal.destination !== null &&
    currentHost !== null &&
    currentHost === submittedHost &&
    retainUnsentOpening(
      refusal.destination,
      opening.content,
      opening.browserAnnotations ?? [],
    );
  toast.error(refusal.message, {
    description: saved
      ? "Review the unsent draft in the original conversation."
      : "The original conversation couldn’t take this draft. Your edit is still unsent.",
  });
}

export type EpicCreatePendingIntentStep = EpicCreateIntentPreChatPendingStep;

export type EpicCreateTerminalPreChatStep = Extract<
  EpicCreateIntentStep,
  { readonly kind: "task-refused" | "abandoned" }
>;

export function isEpicCreatePendingIntentStep(
  step: EpicCreateIntentStep,
): step is EpicCreatePendingIntentStep {
  return isEpicCreateIntentPreChatPending(step);
}

export function isEpicCreateTerminalPreChatStep(
  step: EpicCreateIntentStep,
): step is EpicCreateTerminalPreChatStep {
  return step.kind === "task-refused" || step.kind === "abandoned";
}

export function epicCreatePendingIntentMessage(
  step: EpicCreatePendingIntentStep,
): string {
  if (step.kind === "awaiting-sign-in") {
    return "Sign back in with the original account to finish creating this task.";
  }
  return (
    step.retry?.message ??
    "Couldn’t finish creating the task yet. Retry to continue."
  );
}

export function reportEpicCreateIntentPreChatOutcome(
  step: EpicCreatePendingIntentStep | EpicCreateTerminalPreChatStep,
  hostId: string | null,
): void {
  if (isEpicCreatePendingIntentStep(step)) {
    toast.error(epicCreatePendingIntentMessage(step));
    return;
  }
  if (step.kind === "abandoned") {
    toast.error(step.message);
    return;
  }
  if (step.code === "local-store-unavailable" && step.remedy !== null) {
    reportEpicCreateRefusal(
      {
        kind: "local-store-unavailable",
        message: step.message,
        remedy: step.remedy,
      },
      hostId,
    );
    return;
  }
  if (step.reportable) {
    reportableErrorToast(
      step.message,
      step.remedy === null ? {} : { description: step.remedy },
      {
        title: "Could not create task",
        message: step.message,
        code: step.code,
        source: "Task creation",
      },
    );
    return;
  }
  toast.error(
    step.message,
    step.remedy === null ? undefined : { description: step.remedy },
  );
}
