import { useLiveFlag } from "@/components/settings/environment/configuration-source";
import { X } from "lucide-react";
import { createStore, useStore } from "zustand";
import type { AccountContext } from "@traycer/protocol/common/schemas";
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";
import type { StagedSandboxSend } from "@/components/composer/use-staged-sandbox-send";
import { AgentSpinningDots } from "@/components/ui/agent-spinning-dots";
import { Button } from "@/components/ui/button";
import { signedInUserId, useAuthStore } from "@/stores/auth/auth-store";
import { useSandboxShapeMemoryStore } from "@/stores/composer/sandbox-shape-memory-store";
import {
  nextCreateAccount,
  pressedCreateAccount,
  readStagedSandbox,
  stagedSandboxMoveInFlight,
  useStagedSandbox,
  useStagedSandboxStore,
  cancelStagedSandboxByPerson,
  type StagedSandbox,
  type StagedSandboxTarget,
} from "@/stores/composer/staged-sandbox-store";

import type { StagedSendSignInCheck } from "@/hooks/sandboxes/use-staged-send-sign-in-check";
import { useAccountCredits } from "@/hooks/sandboxes/use-account-credits";
import { useDefaultTraycerAccount } from "@/hooks/traycer-accounts/use-traycer-accounts";
import type { StageConfiguration } from "@/lib/sandboxes/sandbox-stage-model";
import { teamPossessive } from "@/lib/sandboxes/sandbox-strings";

export function canPrepareDraftSandbox(input: {
  readonly active: boolean;
  readonly canMutate: boolean;
  readonly isSubmitting: boolean;
  readonly hostStarting: boolean;
}): boolean {
  return (
    input.active &&
    input.canMutate &&
    !input.isSubmitting &&
    !input.hostStarting
  );
}

interface DraftInput {
  readonly surfaceKey: string | null;
  readonly ownerId: string | null;
  readonly eligible: boolean;
  /** Covering the same draft can keep a refusal, never permission to start. */
  readonly covered?: boolean;
  readonly signIn: StagedSendSignInCheck;
  readonly refused: () => void;
  readonly hasDraft: boolean;
  readonly preparation: StagedSandboxSend["preparation"];
}

interface DraftChoice {
  readonly target: StagedSandboxTarget;
  readonly userId: string;
  /** Who was shown to pay for it ({@link payerKey}). */
  readonly payer: string;
  readonly mode: "ask" | "automatic" | "manual";
}

/**
 * Who pays for a new sandbox in the target: its team, or for one of the
 * person's own the account its create names.
 */
function payerKey(
  target: Extract<StagedSandboxTarget, { kind: "new" }>,
  account: AccountContext,
): string {
  const { configuration } = target;
  if (configuration.kind === "team") return `team:${configuration.teamId}`;
  return account.type === "TEAM" ? `paid-by:${account.teamId}` : "personal";
}

function draftOffer(
  input: DraftInput,
  stage: StagedSandbox | null,
  userId: string | null,
  account: AccountContext,
) {
  const { surfaceKey, ownerId } = input;
  if (
    surfaceKey === null ||
    userId === null ||
    stage === null ||
    stage.target.kind !== "new" ||
    stage.sendTaken ||
    stage.openTerminal ||
    stage.phase === "handoff" ||
    (stage.ownerId !== null && stage.ownerId !== ownerId)
  )
    return null;
  const preparation =
    stage.phase === "staged" &&
    stage.failure === null &&
    input.signIn.check(stage) === null
      ? input.preparation
      : null;
  return {
    stage,
    target: stage.target,
    surfaceKey,
    userId,
    account,
    payer: payerKey(stage.target, account),
    configuration: stage.target.configuration,
    preparation,
    first:
      preparation !== null &&
      stage.clientRequestId === null &&
      stage.draftStart !== true,
    waiting: stage.phase === "creating" && stage.failure === null,
  };
}

function selectedMode(
  choice: DraftChoice | null,
  stage: StagedSandbox | null,
  userId: string | null,
  account: AccountContext,
) {
  return choice !== null &&
    stage?.target.kind === "new" &&
    choice.target === stage.target &&
    choice.payer === payerKey(stage.target, account) &&
    choice.userId === userId
    ? choice.mode
    : null;
}

/**
 * Consent to start as the person types, for one payer. A bare user id is
 * consent to use the person's own credits, and nothing else.
 */
function preferenceKey(
  userId: string | null,
  stage: StagedSandbox | null,
  choice: DraftChoice | null,
  account: AccountContext,
): string | null {
  const target =
    stage?.target ?? (choice?.userId === userId ? choice.target : undefined);
  if (userId === null || target?.kind !== "new") return null;
  const { configuration } = target;
  if (configuration.kind === "team")
    return JSON.stringify([userId, configuration.teamId]);
  return account.type === "TEAM"
    ? JSON.stringify([userId, "personal", account.teamId])
    : userId;
}

function autoStartEnabled(
  key: string | null,
  choices: Readonly<Record<string, unknown>>,
): boolean {
  return key !== null && choices[key] === true;
}

/** The account a create of `stage` would name now. */
function useNextCreateAccount(stage: StagedSandbox | null): AccountContext {
  const account = useDefaultTraycerAccount();
  return (stage === null ? null : nextCreateAccount(stage)) ?? account;
}

/** `your credits` / `Acme's credits`; `null` is a team the app cannot name. */
function creditsInSentence(payer: StageConfiguration | null): string {
  if (payer === null) return "a team's credits";
  return payer.kind === "personal"
    ? "your credits"
    : `${teamPossessive(payer.teamName)} credits`;
}

/**
 * A first edit can move the window suggestion to the draft's own surface.
 * Only the same target and account may carry that edit across the move.
 */
export function useDraftSandboxStart(input: DraftInput): {
  readonly noteEdit: () => void;
  readonly beforeSubmit: () => void;
  readonly line: ReactNode;
  readonly picker: ReactNode;
} {
  const { surfaceKey, ownerId, hasDraft } = input;
  const stage = useStagedSandbox(surfaceKey ?? "");
  const accountCredits = useAccountCredits(null);
  const account = useNextCreateAccount(stage);
  const userId = useAuthStore((state) => {
    const verified = signedInUserId(state);
    return state.profile === null || state.profile.userId === verified
      ? verified
      : null;
  });
  const [choice, setChoice] = useState<DraftChoice | null>(null);
  const key = preferenceKey(userId, stage, choice, account);
  const automatic = useSandboxShapeMemoryStore((s) =>
    autoStartEnabled(key, s.autoStartByUser),
  );
  const offer = input.eligible
    ? draftOffer(input, stage, userId, account)
    : null;
  const mode = selectedMode(choice, stage, userId, account);
  const noteEdit = useCallback(() => {
    if (!offer?.first || mode === "manual" || mode === "ask") return;
    setChoice({
      target: offer.stage.target,
      userId: offer.userId,
      payer: offer.payer,
      mode: automatic ? "automatic" : "ask",
    });
  }, [automatic, mode, offer]);

  // Send takes precedence over a balance check that has not issued a create.
  const [pending] = useState(() =>
    createStore<{ token: symbol; canStart: boolean } | null>(() => null),
  );
  const checking = useStore(pending)?.canStart === true;
  const beforeSubmit = useCallback(() => {
    pending.setState(null, true);
  }, [pending]);
  const { signIn, refused, eligible, covered } = input;
  const stillAllowed = useLiveFlag(
    offer !== null && offer.preparation !== null,
  );
  useLayoutEffect(
    () => beforeSubmit,
    [beforeSubmit, ownerId, stage, surfaceKey, userId],
  );
  useLayoutEffect(() => {
    if (eligible) return;
    if (covered) {
      pending.setState((read) => read && { ...read, canStart: false }, true);
    } else beforeSubmit();
  }, [beforeSubmit, covered, eligible, pending]);

  const start = useCallback(
    async (press: "once" | "always" | "typing") => {
      if (!offer?.preparation || key === null || pending.getState()?.canStart)
        return;
      const current = () =>
        readStagedSandbox(offer.surfaceKey) === offer.stage &&
        !stagedSandboxMoveInFlight(offer.surfaceKey) &&
        signedInUserId(useAuthStore.getState()) === offer.userId &&
        // Typing goes ahead only on the payer the person agreed to. A press
        // names the one it was shown, and the server refuses it if it cannot.
        (press !== "typing" ||
          offer.payer ===
            payerKey(offer.target, pressedCreateAccount(offer.stage)));
      if (!current()) return;
      const token = Symbol();
      pending.setState({ token, canStart: true }, true);
      // Send can supersede this start without undoing the preference.
      if (press === "always")
        useSandboxShapeMemoryStore.getState().setAutoStart(key, true);
      const reason = await signIn
        .beforeSend(offer.stage)
        .catch(() => undefined);
      const read = pending.getState();
      if (read?.token !== token) return;
      beforeSubmit();
      if (!current()) return;
      if (reason !== null) {
        refused();
        return;
      }
      if (!read.canStart || !stillAllowed()) return;
      useStagedSandboxStore.getState().report(offer.surfaceKey, {
        ownerId,
        draftStart: true,
        pressedAccount: offer.account,
      });
      offer.preparation.run(false);
    },
    [beforeSubmit, key, offer, ownerId, pending, refused, signIn, stillAllowed],
  );

  // Consume the edit even when it emptied the draft. A later restore or a
  // catalogue refresh cannot spend that gesture. A changed key gets its
  // own render after the layout effect that moved the target.
  const consumed = useRef<DraftChoice | null>(null);
  useEffect(() => {
    if (mode !== "automatic" || consumed.current === choice) return;
    if (offer !== null && readStagedSandbox(offer.surfaceKey) !== offer.stage)
      return;
    consumed.current = choice;
    if (
      hasDraft &&
      offer?.first &&
      autoStartEnabled(
        key,
        useSandboxShapeMemoryStore.getState().autoStartByUser,
      )
    )
      void start("typing");
  }, [choice, hasDraft, key, mode, offer, start]);

  const dismiss = () => {
    beforeSubmit();
    if (offer === null) return;
    setChoice({
      target: offer.stage.target,
      userId: offer.userId,
      payer: offer.payer,
      mode: "manual",
    });
  };
  const turnOff =
    automatic && key !== null ? (
      <Button
        type="button"
        variant="link"
        size="inline-xs"
        onClick={() => {
          useSandboxShapeMemoryStore.getState().setAutoStart(key, false);
          dismiss();
        }}
      >
        Turn off automatic startup
      </Button>
    ) : null;
  if (offer === null)
    return { noteEdit, beforeSubmit, line: turnOff, picker: null };
  const cancel = () => {
    const current = readStagedSandbox(offer.surfaceKey);
    if (current !== offer.stage) return;
    dismiss();
    cancelStagedSandboxByPerson(offer.surfaceKey);
  };
  const cancelButton = (
    <Button type="button" variant="outline" size="sm" onClick={cancel}>
      Cancel
    </Button>
  );
  const spinner = checking ? (
    <AgentSpinningDots
      className={undefined}
      variant={undefined}
      testId="draft-start-check"
    />
  ) : null;
  const startButton = (
    <Button
      type="button"
      size="sm"
      disabled={checking}
      onClick={() => void start("once")}
    >
      {spinner}
      Start sandbox
    </Button>
  );
  function controls(): ReactNode {
    if (offer === null) return null;
    const { configuration } = offer;
    const payer = accountCredits(
      configuration,
      offer.stage.createdAccount ?? offer.account,
    );
    const credits = creditsInSentence(payer);
    if (offer.waiting)
      return (
        <>
          <span className="min-w-40 flex-1 wrap-anywhere">
            Starting the sandbox with {credits}. You can keep typing.
          </span>
          {cancelButton}
        </>
      );
    if (offer.preparation === null) return null;
    if (mode === "manual" || !offer.first) return startButton;
    if (automatic && !(checking && mode === "ask"))
      return (
        <span>
          {configuration.kind === "team"
            ? `Typing starts a sandbox and uses ${credits}.`
            : `Typing starts a personal sandbox and uses ${credits}.`}
        </span>
      );
    if (mode !== "ask" || !hasDraft) return null;
    return (
      <>
        <span className="min-w-40 flex-1 wrap-anywhere">
          Start the sandbox now? Uses {credits}.
        </span>
        <Button
          type="button"
          size="sm"
          disabled={checking}
          onClick={() => void start("once")}
        >
          {spinner}
          Start once
        </Button>
        <Button
          type="button"
          size="sm"
          variant="outline"
          disabled={checking}
          onClick={() => void start("always")}
        >
          {spinner}
          Always start when I type
        </Button>
        <Button
          type="button"
          variant="ghost"
          size="icon-xs"
          aria-label="Keep drafting without starting a sandbox"
          onClick={dismiss}
        >
          <X aria-hidden />
        </Button>
      </>
    );
  }
  const content = controls();
  return {
    noteEdit,
    beforeSubmit,
    line:
      content === null && turnOff === null ? null : (
        <div className="mt-2 flex w-full min-w-0 flex-wrap items-center gap-2 rounded-lg border bg-card p-2 text-ui-sm">
          {content}
          {turnOff}
        </div>
      ),
    picker: (
      <div className="flex flex-col items-start gap-2 p-4 text-ui-sm">
        {offer.preparation !== null ? (
          <>
            <span>Start a sandbox to see its models</span>
            <span className="text-ui-xs text-muted-foreground">
              {offer.preparation.costLine}
            </span>
            {startButton}
          </>
        ) : null}
        {offer.waiting ? (
          <>
            <span role="status">
              Starting sandbox… Models will appear here when it’s ready.
            </span>
            {cancelButton}
          </>
        ) : null}
        {!offer.waiting && offer.preparation === null ? (
          <span>Check the sandbox setup in the composer to continue.</span>
        ) : null}
      </div>
    ),
  };
}
