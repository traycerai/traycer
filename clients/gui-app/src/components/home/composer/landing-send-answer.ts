import { useState, useCallback, type RefObject } from "react";
import type { ComposerHostNoticeState } from "@/components/home/composer/composer-host-notice";
import { landingDraftHeldBySend } from "@/lib/sandboxes/pending-landing-source-ref";
import { signedInUserId } from "@/lib/sandboxes/sandbox-account-fence";
import {
  personCancelCount,
  readStagedSandbox,
} from "@/stores/composer/staged-sandbox-store";
import { usePendingSandboxSendStore } from "@/stores/sandboxes/pending-sandbox-send-store";
import { sameDraftEditorContent } from "@/stores/home/landing-draft-content";
import { draftRuntimeRegistry } from "@/stores/home/draft-runtime-registry";
import {
  isOpenLandingDraft,
  landingSiblingPending,
  useLandingDraftStore,
} from "@/stores/home/landing-draft-store";

/** A Send that went nowhere; the draft keeps its message. */
export const MESSAGE_NOT_SENT_NOTICE = {
  kind: "refused" as const,
  message: "Message not sent. Try again.",
  action: null,
};

/** Shown while a send that may have taken the message is still on record. */
const CHECKING_SEND_NOTICE = {
  kind: "refused" as const,
  message: "Checking whether your message was sent. Please wait.",
  // A wait, not a refusal: announced politely.
  role: "status" as const,
  action: null,
};

type Refusal = ComposerHostNoticeState | "live" | null;

interface PressNotice {
  readonly waitFor: string | null;
  readonly refusal: Refusal | undefined;
}

/** Only the press's own answer retires on the next admission. Other host
 * notices and task failures belong to their respective owners. */
export function useSendNotice(input: {
  readonly heldAtMount: string | null;
  readonly hostId: string | null;
  readonly hostNotice: {
    readonly notice: ComposerHostNoticeState | null;
    readonly dismiss: () => void;
  };
  readonly live: ComposerHostNoticeState | null;
}) {
  const { heldAtMount, hostId, hostNotice, live } = input;
  // The computer can change while the check waits. A refusal belongs
  // to the host on screen when it appears, until the next move.
  const [raisedFor, setRaisedFor] = useState(hostId);
  const [press, setPress] = useState<PressNotice | null>(() =>
    heldAtMount === null ? null : { waitFor: heldAtMount, refusal: undefined },
  );
  const waiting = usePendingSandboxSendStore(
    (state) =>
      press !== null &&
      press.waitFor !== null &&
      Object.values(state.sends).some(
        (send) => send.landingSource?.draftId === press.waitFor,
      ),
  );
  // The record belongs to a previous press if a newer refusal waits behind
  // it. On release, reveal that refusal without another read or another Send.
  if (raisedFor !== hostId) {
    setRaisedFor(hostId);
    if (press && !waiting) setPress(null);
  } else if (press && !waiting) {
    if (press.refusal === undefined) setPress(null);
    else if (press.waitFor !== null) setPress({ ...press, waitFor: null });
  }
  const retire = useCallback(() => setPress(null), []);
  const { dismiss: dismissHost } = hostNotice;
  const dismiss = useCallback(() => {
    if (press) retire();
    else dismissHost();
  }, [press, retire, dismissHost]);
  const showFor = useCallback((id: string) => {
    setPress((current) =>
      current?.waitFor === id ? current : { waitFor: id, refusal: undefined },
    );
  }, []);
  const showRefusal = useCallback(
    (refusal: Refusal, waitFor: string | null) => {
      setPress({ waitFor, refusal });
    },
    [],
  );
  let notice = hostNotice.notice;
  if (waiting) notice = CHECKING_SEND_NOTICE;
  else if (press?.refusal !== undefined) {
    const reason = press.refusal === "live" ? live : press.refusal;
    notice = reason ?? MESSAGE_NOT_SENT_NOTICE;
  }
  return { notice, showFor, showRefusal, retire, dismiss };
}

/** Called when a press ends, with whether it was accepted. */
export type SettlePress = (accepted: boolean) => void;

/**
 * A late worktree refusal can settle the press before the tooltip mounts,
 * or afterwards. Only this press waits for its own tooltip's answer.
 */
function worktreeHintForPress() {
  let opened: boolean | null = false;
  let waiting: SettlePress | undefined;
  return {
    requested: () => {
      opened = null;
      return (shown: boolean) => {
        opened = shown;
        waiting?.(shown);
        waiting = undefined;
      };
    },
    settle(answer: SettlePress) {
      if (opened === null) waiting = answer;
      else answer(opened);
    },
  };
}

/** Keep a refusal with the press until it is safe to display it. */
export interface PressAnswer {
  readonly withdrawn: () => void;
  readonly refuse: (reason: ComposerHostNoticeState | "live") => void;
  readonly said: () => void;
  readonly worktreeWait: () => (shown: boolean) => void;
}

function draftOpen(draftId: string | null): boolean {
  if (draftId === null) return false;
  const draft = useLandingDraftStore
    .getState()
    .drafts.find((candidate) => candidate.id === draftId);
  return draft !== undefined && isOpenLandingDraft(draft);
}

function draftRuntime(draftId: string | null) {
  return draftId === null ? null : draftRuntimeRegistry.getOrHydrate(draftId);
}

/** Whether the draft runtime or the staged sandbox still holds the message. */
function messageStillGoing(
  draftId: string | null,
  surfaceKey: string,
  ownerId: string | null,
): boolean {
  const runtime = draftRuntime(draftId);
  if (runtime?.pendingTask.view.getState()?.failed === false) return true;
  if (runtime?.store.getState().isSubmitting === true) return true;
  const stage = readStagedSandbox(surfaceKey);
  return (
    landingSiblingPending(draftId) ||
    (stage !== null &&
      stage.sendTaken &&
      stage.ownerId === ownerId &&
      stage.failure === null &&
      (stage.chatLaunch ?? null) !== null)
  );
}

/** The stage and press that can still answer after a balance or owner read. */
export interface StagedAttempt {
  readonly answer: PressAnswer | undefined;
  readonly lineage: object;
  readonly cancels: number;
  readonly samePicks: () => boolean;
}

/** An edit invalidates delivery but leaves this press responsible for the notice.
 * A changed pick can start its own admission. A creating check can be replaced
 * up to placement, including by another Send with the same settings.
 */
export function keepStagedAttempt(
  attempt: StagedAttempt | null,
  answer: PressAnswer | null,
  current: {
    readonly lineage: object | null;
    readonly cancels: number;
    readonly creating: boolean;
    readonly placing: boolean;
  },
): boolean {
  return (
    attempt !== null &&
    attempt.answer === answer &&
    attempt.lineage === current.lineage &&
    attempt.cancels === current.cancels &&
    (current.placing || (!current.creating && attempt.samePicks()))
  );
}

/** Snapshot only records that predate this press. A new transfer must
 * always keep its own Checking, including after an edit. */
function earlierRecords(id: string) {
  const content = draftRuntime(id)?.store.getState().content;
  const records = Object.values(
    usePendingSandboxSendStore.getState().sends,
  ).filter((send) => send.landingSource?.draftId === id);
  return () => {
    const current = Object.values(
      usePendingSandboxSendStore.getState().sends,
    ).filter((send) => send.landingSource?.draftId === id);
    if (
      !current.length ||
      current.some((send) => !records.some((old) => old.id === send.id))
    )
      return "new";
    return !content ||
      current.some((send) =>
        sameDraftEditorContent(send.restoreContent ?? send.content, content),
      )
      ? "same"
      : "edited";
  };
}

interface StagedSendAnswerInput {
  readonly answeringRef: RefObject<PressAnswer | null>;
  readonly surfaceKey: string;
  readonly ownerId: string | null;
  readonly currentDraftId: RefObject<string | null>;
  readonly createdDraftId: RefObject<string | null>;
  readonly mounted: RefObject<boolean>;
  readonly showRefusal: (reason: Refusal, waitFor: string | null) => void;
  readonly showChecking: (draftId: string, startup: boolean) => void;
}

/** Each staged Send answers unless a newer admitted press has taken over. */
export function useStagedSendAnswer(input: StagedSendAnswerInput) {
  const {
    answeringRef,
    surfaceKey,
    ownerId,
    currentDraftId,
    createdDraftId,
    mounted,
    showRefusal,
    showChecking,
  } = input;

  return useCallback(
    (startup: boolean) => {
      let reason: ComposerHostNoticeState | "live" | null = null;
      let told = false;
      const hint = worktreeHintForPress();
      const account = signedInUserId();
      const cancels = personCancelCount(surfaceKey);
      const pressedId = currentDraftId.current ?? createdDraftId.current;
      const wasOpen = draftOpen(pressedId);
      const earlier =
        pressedId !== null && landingDraftHeldBySend(pressedId)
          ? earlierRecords(pressedId)
          : null;
      const viewBefore = draftRuntime(pressedId)?.pendingTask.view.getState();
      const answer: PressAnswer = {
        // A desktop refusal that returned the stage is known immediately.
        // A startup transfer may still be unwinding, so wait for settlement.
        withdrawn: () => {
          if (startup || told || answeringRef.current !== answer) return;
          const id = pressedId ?? createdDraftId.current;
          if (id !== null && landingDraftHeldBySend(id)) return;
          told = true;
          showRefusal(null, null);
        },
        refuse: (notice) => {
          reason = notice;
        },
        said: () => {
          told = true;
        },
        worktreeWait: hint.requested,
      };
      answeringRef.current = answer;
      // The person's own Cancel, their leaving the draft, or another account.
      const nobodyToTell = (draftId: string | null): boolean =>
        !mounted.current ||
        personCancelCount(surfaceKey) !== cancels ||
        signedInUserId() !== account ||
        (wasOpen && !draftOpen(pressedId)) ||
        (draftId !== null &&
          (currentDraftId.current ?? createdDraftId.current) !== draftId);
      // A new failure explains this press. Only the one already visible at
      // Send should retire, or its Retry would cover even a pending delivery.
      const currentFailure = (draftId: string | null): boolean => {
        const task = draftRuntime(draftId)?.pendingTask;
        const view = task?.view.getState();
        if (view?.failed !== true) return false;
        if (view !== viewBefore) return true;
        task?.dismiss();
        return false;
      };
      const finish = (accepted: boolean): void => {
        if (answeringRef.current !== answer) return;
        answeringRef.current = null;
        const draftId = pressedId ?? createdDraftId.current;
        if (accepted || nobodyToTell(draftId)) return;
        const failed = currentFailure(draftId);
        let waitFor = null;
        if (draftId !== null && landingDraftHeldBySend(draftId)) {
          const held = earlier?.() ?? "new";
          if (held === "new") {
            showChecking(draftId, startup);
            return;
          }
          if (held === "same") waitFor = draftId;
        }
        if (told || failed) return;
        // Another press can silence this one only by owning its answer above.
        // A stale read alone is never evidence of a send.
        if (messageStillGoing(draftId, surfaceKey, ownerId)) return;
        showRefusal(reason, waitFor);
      };
      const settle: SettlePress = (accepted) => {
        if (accepted) finish(true);
        else
          hint.settle((opened) => {
            if (opened) answer.said();
            finish(false);
          });
      };
      return { answer, settle };
    },
    [
      answeringRef,
      createdDraftId,
      currentDraftId,
      mounted,
      ownerId,
      showRefusal,
      showChecking,
      surfaceKey,
    ],
  );
}
