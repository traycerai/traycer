import { useCallback, useRef, type RefObject } from "react";
import type { ComposerHostNoticeState } from "@/components/home/composer/composer-host-notice";
import type { ComposerHostNoticeControl } from "@/hooks/composer/use-composer-host-notice";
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
export function worktreeHintForPress() {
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

/** Whether anything has told the person about a press since it was made. */
export interface CountedHostNotice {
  readonly raise: (notice: ComposerHostNoticeState | null) => void;
  readonly raiseSendRefusal: () => void;
  /** For a toast: it tells the person too. */
  readonly noteSaid: () => void;
  readonly saidCount: RefObject<number>;
}

export function useCountedHostNotice(
  control: ComposerHostNoticeControl,
): CountedHostNotice {
  const { raise: raiseNotice, raiseSendRefusal: raiseRefusal } = control;
  const saidCount = useRef(0);
  const noteSaid = useCallback(() => {
    saidCount.current += 1;
  }, []);
  const raise = useCallback(
    (notice: ComposerHostNoticeState | null) => {
      if (notice !== null) noteSaid();
      raiseNotice(notice);
    },
    [noteSaid, raiseNotice],
  );
  const raiseSendRefusal = useCallback(() => {
    noteSaid();
    raiseRefusal();
  }, [noteSaid, raiseRefusal]);
  return { raise, raiseSendRefusal, noteSaid, saidCount };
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

interface TakeOverAnswerInput {
  readonly answeringRef: RefObject<object | null>;
  readonly surfaceKey: string;
  readonly ownerId: string | null;
  readonly currentDraftId: RefObject<string | null>;
  readonly createdDraftId: RefObject<string | null>;
  readonly mounted: RefObject<boolean>;
  /** A press waiting for the first account. */
  readonly waitingPress: RefObject<object | null>;
  readonly stagedAttempt: RefObject<symbol | null>;
  readonly creatingAdmission: RefObject<object | null>;
  readonly saidCount: RefObject<number>;
  readonly sayNotSent: () => void;
  readonly showChecking: (draftId: string) => void;
}

/** Only the press that replaced an earlier check can answer in its place. */
export function useTakeOverAnswer(input: TakeOverAnswerInput) {
  const {
    answeringRef,
    surfaceKey,
    ownerId,
    currentDraftId,
    createdDraftId,
    mounted,
    waitingPress,
    stagedAttempt,
    creatingAdmission,
    saidCount,
    sayNotSent,
    showChecking,
  } = input;

  return useCallback(
    (authority: object): SettlePress => {
      answeringRef.current = authority;
      const said = saidCount.current;
      const account = signedInUserId();
      const cancels = personCancelCount(surfaceKey);
      const pressedId = currentDraftId.current ?? createdDraftId.current;
      const wasOpen = draftOpen(pressedId);
      const viewBefore = draftRuntime(pressedId)?.pendingTask.view.getState();
      // The person's own Cancel, their leaving the draft, or another account.
      const nobodyToTell = (draftId: string | null): boolean =>
        !mounted.current ||
        personCancelCount(surfaceKey) !== cancels ||
        signedInUserId() !== account ||
        (wasOpen && !draftOpen(pressedId)) ||
        (draftId !== null &&
          (currentDraftId.current ?? createdDraftId.current) !== draftId);
      return (accepted: boolean): void => {
        if (answeringRef.current !== authority) return;
        answeringRef.current = null;
        const draftId = pressedId ?? createdDraftId.current;
        if (accepted || saidCount.current !== said || nobodyToTell(draftId))
          return;
        if (draftId !== null && landingDraftHeldBySend(draftId)) {
          showChecking(draftId);
          return;
        }
        // The message can still go: never call it unsent.
        const othersHold = [waitingPress, stagedAttempt, creatingAdmission];
        if (
          othersHold.some((held) => held.current !== null) ||
          messageStillGoing(draftId, surfaceKey, ownerId)
        )
          return;
        const task = draftRuntime(draftId)?.pendingTask;
        const view = task?.view.getState();
        if (view?.failed === true) {
          // The task on screen already says why.
          if (view !== viewBefore) return;
          // An earlier Send's failure would stand in front of this one's.
          task?.dismiss();
        }
        sayNotSent();
      };
    },
    [
      answeringRef,
      createdDraftId,
      creatingAdmission,
      currentDraftId,
      mounted,
      ownerId,
      saidCount,
      sayNotSent,
      showChecking,
      stagedAttempt,
      surfaceKey,
      waitingPress,
    ],
  );
}
