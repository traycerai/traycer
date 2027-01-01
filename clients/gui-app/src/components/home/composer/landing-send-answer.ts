import { useCallback, type RefObject } from "react";
import type { ComposerHostNoticeState } from "@/components/home/composer/composer-host-notice";
import { landingDraftHeldBySend } from "@/lib/sandboxes/pending-landing-source-ref";
import { signedInUserId } from "@/lib/sandboxes/sandbox-account-fence";
import {
  personCancelCount,
  readStagedSandbox,
} from "@/stores/composer/staged-sandbox-store";
import { draftRuntimeRegistry } from "@/stores/home/draft-runtime-registry";
import {
  isOpenLandingDraft,
  landingSiblingPending,
  useLandingDraftStore,
} from "@/stores/home/landing-draft-store";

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

interface StagedSendAnswerInput {
  readonly answeringRef: RefObject<PressAnswer | null>;
  readonly surfaceKey: string;
  readonly ownerId: string | null;
  readonly currentDraftId: RefObject<string | null>;
  readonly createdDraftId: RefObject<string | null>;
  readonly mounted: RefObject<boolean>;
  readonly showRefusal: (
    reason: ComposerHostNoticeState | "live" | null,
  ) => void;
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
      const viewBefore = draftRuntime(pressedId)?.pendingTask.view.getState();
      const answer: PressAnswer = {
        // A desktop refusal that returned the stage is known immediately.
        // A startup transfer may still be unwinding, so wait for settlement.
        withdrawn: () => {
          if (startup || told || answeringRef.current !== answer) return;
          const id = pressedId ?? createdDraftId.current;
          if (id !== null && landingDraftHeldBySend(id)) return;
          told = true;
          showRefusal(null);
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
        if (draftId !== null && landingDraftHeldBySend(draftId)) {
          showChecking(draftId, startup);
          return;
        }
        if (told || failed) return;
        // Another press can silence this one only by owning its answer above.
        // A stale read alone is never evidence of a send.
        if (messageStillGoing(draftId, surfaceKey, ownerId)) return;
        showRefusal(reason);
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
