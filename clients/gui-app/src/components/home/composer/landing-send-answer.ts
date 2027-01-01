import { toast } from "sonner";
import { useAuthStore } from "@/stores/auth/auth-store";
import { useLandingDraftRetirements } from "@/lib/persist/landing-sends-port";
import { useLayoutEffect, useState, useCallback, type RefObject } from "react";
import type { SandboxAdvice } from "@/hooks/sandboxes/use-staged-send-sign-in-check";
import type { ComposerHostNoticeState } from "@/components/home/composer/composer-host-notice";
import { landingDraftHeldBySend } from "@/lib/sandboxes/pending-landing-source-ref";
import { signedInUserId } from "@/lib/sandboxes/sandbox-account-fence";
import {
  captureStageCancellation,
  readStagedSandbox,
} from "@/stores/composer/staged-sandbox-store";
import { usePendingSandboxSendStore } from "@/stores/sandboxes/pending-sandbox-send-store";
import { sameDraftEditorContent } from "@/stores/home/landing-draft-content";
import { draftRuntimeRegistry } from "@/stores/home/draft-runtime-registry";
import { landingSiblingPending } from "@/stores/home/landing-draft-store";
import {
  landingDraftOpen,
  watchLandingDraftOpen,
} from "@/stores/home/landing-draft-owner-watch";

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
  pending: true,
  role: "status" as const,
  action: null,
};

type Refusal =
  | (ComposerHostNoticeState & { readonly placement?: true })
  | "live"
  | null;

type Answer =
  | { readonly source: "send" | "host"; readonly reason: Refusal }
  | { readonly source: "retry" | "pack"; readonly blocked?: true }
  | { readonly source: "start" };

export interface NoticeInputs {
  readonly hostId: string | null;
  readonly accountId: string | null;
  readonly retryKey: object | string | null;
  readonly retry: ComposerHostNoticeState | null;
  readonly packKey: string | null;
  readonly runtime?: object | null;
  /** undefined means the check lacks evidence. null means it cleared. */
  readonly live: (ComposerHostNoticeState & SandboxAdvice) | null | undefined;
  readonly selection?: string;
  readonly restore?: (advice: SandboxAdvice) => ComposerHostNoticeState;
  readonly catalogue: ComposerHostNoticeState | null;
}

/** A refresh changes what a live reason says, never which press spoke last. */
function settledNotice(answer: Answer | null, input: NoticeInputs) {
  switch (answer?.source) {
    case "pack":
    case undefined:
      return null;
    case "retry":
      return answer.blocked && input.retry
        ? {
            ...input.retry,
            message: "Retry the previous task before sending another message.",
          }
        : input.retry;
    case "start":
      return input.live;
    case "host":
    case "send": {
      const reason = answer.reason === "live" ? input.live : answer.reason;
      return reason ?? MESSAGE_NOT_SENT_NOTICE;
    }
  }
}

type Sources = Pick<
  NoticeInputs,
  "hostId" | "accountId" | "retryKey" | "packKey" | "selection"
>;
function changed(seen: Sources, input: Sources) {
  return (
    seen.hostId !== input.hostId ||
    seen.accountId !== input.accountId ||
    seen.selection !== input.selection ||
    seen.retryKey !== input.retryKey ||
    seen.packKey !== input.packKey
  );
}

// Draft runtimes survive tab remounts but end with the draft. Keep one
// committed answer, never a stack of notices to reveal on dismissal.
const lastNotice = new WeakMap<
  object,
  {
    seen: Sources;
    answer: Answer | null;
    live: SandboxAdvice | null;
  }
>();

function currentAdvice(
  input: NoticeInputs,
  seen: Sources,
  previous: SandboxAdvice | null,
): (ComposerHostNoticeState & SandboxAdvice) | null {
  if (input.live !== undefined) return input.live;
  if (
    !previous ||
    seen.accountId !== input.accountId ||
    seen.selection !== input.selection
  )
    return null;
  return (
    input.restore?.(previous) ?? {
      ...previous,
      kind: "refused" as const,
      action: null,
    }
  );
}

function useNoticeSnapshot(input: NoticeInputs) {
  const { hostId, accountId, runtime, selection } = input;
  const [saved] = useState(() =>
    runtime ? lastNotice.get(runtime) : undefined,
  );
  const [seen, setSeen] = useState<Sources>(
    saved?.seen ?? {
      hostId,
      accountId,
      selection,
      retryKey: null,
      packKey: null,
    },
  );
  const [answer, setAnswer] = useState<Answer | null>(saved?.answer ?? null);
  const [previous, setPrevious] = useState(saved?.live ?? null);
  const live = currentAdvice(input, seen, previous);
  if (live?.message !== previous?.message || live?.credit !== previous?.credit)
    setPrevious(live ? { message: live.message, credit: live.credit } : null);
  useLayoutEffect(() => {
    if (runtime) lastNotice.set(runtime, { seen, answer, live: previous });
  }, [runtime, seen, answer, previous]);
  return { seen, setSeen, answer, setAnswer, live };
}

export function useNoticeOrder(input: NoticeInputs, checking: boolean) {
  const { hostId, accountId, retryKey, packKey } = input;
  const { seen, setSeen, answer, setAnswer, live } = useNoticeSnapshot(input);
  if (changed(seen, input)) {
    setSeen({
      hostId,
      accountId,
      retryKey,
      packKey,
      selection: input.selection,
    });
    if (retryKey !== null && seen.retryKey !== retryKey)
      setAnswer({ source: "retry" });
    else if (packKey !== null && seen.packKey !== packKey)
      setAnswer({ source: "pack" });
    else if (expired(answer, seen, input, checking)) setAnswer(null);
  } else if (answer?.source === "start" && input.live === null) setAnswer(null);
  const dismiss = useCallback(
    () => setAnswer((last) => (last === answer ? null : last)),
    [answer, setAnswer],
  );
  const recover = useCallback(
    (source: "retry" | "pack") => setAnswer({ source, blocked: true }),
    [setAnswer],
  );
  const retire = useCallback(
    () => setAnswer((last) => (last?.source === "send" ? null : last)),
    [setAnswer],
  );
  const raise = useCallback(
    (reason: ComposerHostNoticeState | null) => {
      if (reason) setAnswer({ source: "host", reason });
      else
        setAnswer((last) =>
          last?.source === "retry" || last?.source === "pack" ? last : null,
        );
    },
    [setAnswer],
  );
  const raiseSendRefusal = useCallback(
    () => setAnswer({ source: "start" }),
    [setAnswer],
  );
  const refuse = useCallback(
    (reason: Refusal) => setAnswer({ source: "send", reason }),
    [setAnswer],
  );
  const wait = checking ? CHECKING_SEND_NOTICE : input.catalogue;
  return {
    notice: wait ?? settledNotice(answer, { ...input, live }),
    recover,
    source: wait ? "waiting" : answer?.source,
    dismiss,
    retire,
    raise,
    raiseSendRefusal,
    refuse,
  };
}

function expired(
  answer: Answer | null,
  seen: Sources,
  input: NoticeInputs,
  checking: boolean,
) {
  if (!answer) return false;
  if (answer.source === "retry") return input.retryKey === null;
  if (answer.source === "pack") return input.packKey === null;
  if (seen.accountId !== input.accountId) return true;
  if (seen.hostId === input.hostId || checking) return false;
  return (
    (answer.source === "host" && answer.reason !== MESSAGE_NOT_SENT_NOTICE) ||
    (answer.source === "send" &&
      answer.reason !== "live" &&
      answer.reason?.placement === true)
  );
}

/** Checking is a delivery guard, independent of which refusal settled last.
 * Release reveals only the most recent answer, without another read. */
export function useSendNotice(
  input: NoticeInputs & { readonly heldAtMount: string | null },
) {
  const [waitFor, setWaitFor] = useState(input.heldAtMount);
  const waiting = usePendingSandboxSendStore(
    (state) =>
      waitFor !== null &&
      Object.values(state.sends).some(
        (send) => send.landingSource?.draftId === waitFor,
      ),
  );
  if (waitFor !== null && !waiting) setWaitFor(null);
  const order = useNoticeOrder(input, waiting);
  const { refuse, retire } = order;
  const showRefusal = useCallback(
    (reason: Refusal, id: string | null) => {
      setWaitFor(id);
      refuse(reason);
    },
    [refuse],
  );
  const showFor = useCallback((id: string) => {
    setWaitFor(id);
  }, []);
  const begin = useCallback(() => {
    setWaitFor(null);
    retire();
  }, [retire]);
  return { ...order, showFor, showRefusal, retire: begin };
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
  readonly cancelled: () => boolean;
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
    readonly creating: boolean;
    readonly placing: boolean;
  },
): boolean {
  return (
    attempt !== null &&
    attempt.answer === answer &&
    attempt.lineage === current.lineage &&
    !attempt.cancelled() &&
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

// Editors can leave and return while the same draft still has a read in
// flight. A close ends that ownership even when the row immediately reopens.
const outstanding = new Map<string, () => void>();

export interface UnsentToast {
  readonly current: () => boolean;
  readonly done: () => void;
}

function claimAnswer(account: string | null, draftId: string | null) {
  const key = JSON.stringify([account, draftId]);
  let current = true;
  // Sonner assigns a fresh ID. A previous toast for this key can still
  // be animating out when the next press reports its own refusal.
  let toastId: string | number | undefined;
  const stops: Array<() => void> = [];
  const done = () => {
    if (!current) return;
    current = false;
    if (draftId !== null) outstanding.delete(key);
    for (const stop of stops.splice(0)) stop();
  };
  const release = () => {
    if (!current) return;
    done();
    if (toastId !== undefined) toast.dismiss(toastId);
  };
  if (draftId !== null) {
    outstanding.get(key)?.();
    outstanding.set(key, release);
    // An unbound composer may have reserved its ID before the row exists.
    if (landingDraftOpen(draftId))
      stops.push(watchLandingDraftOpen(draftId)(release));
    const lifetime = draftRuntimeRegistry.operationLifetime();
    lifetime.addEventListener("abort", release);
    stops.push(
      () => lifetime.removeEventListener("abort", release),
      useAuthStore.subscribe(() => {
        if (signedInUserId() !== account) release();
      }),
      useLandingDraftRetirements.subscribe(({ retiredIds, pendingIds }) => {
        if (
          retiredIds?.has(draftId) ||
          (toastId !== undefined && pendingIds.has(draftId))
        )
          release();
      }),
    );
  }
  const claim: UnsentToast = { current: () => current, done };
  return {
    current: claim.current,
    settle: () => {
      if (toastId === undefined) done();
    },
    show: (
      target: string,
      notify: (draftId: string, claim: UnsentToast) => string | number,
    ) => {
      if (!current) return;
      stops.push(
        usePendingSandboxSendStore.subscribe(() => {
          if (landingDraftHeldBySend(target)) release();
        }),
      );
      toastId = notify(target, claim);
    },
  };
}

interface SendAnswerInput {
  readonly answeringRef: RefObject<PressAnswer | null>;
  readonly surfaceKey: string;
  readonly ownerId: string | null;
  readonly currentDraftId: RefObject<string | null>;
  readonly createdDraftId: RefObject<string | null>;
  readonly mounted: RefObject<boolean>;
  readonly showRefusal: (reason: Refusal, waitFor: string | null) => void;
  readonly toastUnsent: (
    draftId: string,
    claim: UnsentToast,
  ) => string | number;
  readonly showChecking: (draftId: string, startup: boolean) => void;
}

/** Each Send answers unless a newer admitted press has taken over. */
export function useSendAnswer(input: SendAnswerInput) {
  const {
    answeringRef,
    surfaceKey,
    ownerId,
    currentDraftId,
    createdDraftId,
    mounted,
    showRefusal,
    showChecking,
    toastUnsent,
  } = input;

  return useCallback(
    (route: "startup" | "staged" | "host", retry: boolean) => {
      let reason: ComposerHostNoticeState | "live" | null = null;
      let told = false;
      const hint = worktreeHintForPress();
      const account = signedInUserId();
      const cancelled = captureStageCancellation(readStagedSandbox(surfaceKey));
      const pressedId = currentDraftId.current ?? createdDraftId.current;
      const claim = claimAnswer(account, pressedId ?? ownerId);
      const wasOpen = landingDraftOpen(pressedId);
      const earlier =
        pressedId !== null && landingDraftHeldBySend(pressedId)
          ? earlierRecords(pressedId)
          : null;
      const viewBefore = draftRuntime(pressedId)?.pendingTask.view.getState();
      // The person's own Cancel, their leaving the draft, or another account.
      const nobodyToTell = (draftId: string | null): boolean =>
        (!mounted.current && !landingDraftOpen(draftId)) ||
        cancelled() ||
        signedInUserId() !== account ||
        (wasOpen && !landingDraftOpen(pressedId)) ||
        (draftId !== null &&
          (currentDraftId.current ?? createdDraftId.current) !== draftId);
      // An ordinary host refusal and a returned desktop stage are known
      // immediately. A startup transfer can still be unwinding at this point.
      const sayNow = () => {
        if (
          route === "startup" ||
          told ||
          retry ||
          !claim.current() ||
          !mounted.current ||
          answeringRef.current !== answer
        )
          return;
        const id = pressedId ?? createdDraftId.current;
        if (nobodyToTell(id) || (id !== null && landingDraftHeldBySend(id)))
          return;
        told = true;
        showRefusal(reason, null);
      };
      const answer: PressAnswer = {
        withdrawn: sayNow,
        refuse: (notice) => {
          reason = notice;
          if (route === "host") sayNow();
        },
        said: () => {
          told = true;
        },
        worktreeWait: hint.requested,
      };
      answeringRef.current = answer;
      // A new failure explains this press. Only the one already visible at
      // Send should retire, or its Retry would cover even a pending delivery.
      const currentFailure = (draftId: string | null): boolean => {
        const task = draftRuntime(draftId)?.pendingTask;
        const view = task?.view.getState();
        if (view?.failed !== true) return false;
        // Only a blocked Retry already explained by its own hint can keep
        // the unchanged failure. A fresh check or launch replaces it.
        if (view !== viewBefore || (retry && told)) return true;
        task?.dismiss();
        return false;
      };
      const report = (draftId: string | null, waitFor: string | null) => {
        if (mounted.current) showRefusal(reason, waitFor);
        else if (waitFor === null && draftId !== null)
          claim.show(draftId, toastUnsent);
      };
      const finish = (draftId: string | null, accepted: boolean): void => {
        if (accepted && !retry) return;
        const failed = currentFailure(draftId);
        if (accepted) return;
        let waitFor = null;
        if (draftId !== null && landingDraftHeldBySend(draftId)) {
          const held = earlier?.() ?? "new";
          if (held === "new") {
            if (mounted.current) showChecking(draftId, route === "startup");
            return;
          }
          if (held === "same") waitFor = draftId;
        }
        if (told || failed) return;
        // Another press can silence this one only by owning its answer above.
        // A stale read alone is never evidence of a send.
        if (messageStillGoing(draftId, surfaceKey, ownerId)) return;
        report(draftId, waitFor);
      };
      const complete = (accepted: boolean) => {
        if (answeringRef.current === answer) {
          answeringRef.current = null;
          const id = pressedId ?? createdDraftId.current;
          if (claim.current() && !nobodyToTell(id)) finish(id, accepted);
        }
        // Only an outstanding toast retains the listeners across settlement.
        claim.settle();
      };
      const settle: SettlePress = (accepted) => {
        if (accepted) complete(true);
        else
          hint.settle((opened) => {
            if (opened) answer.said();
            complete(false);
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
      toastUnsent,
      surfaceKey,
    ],
  );
}
