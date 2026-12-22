import { PersonalCreateReview } from "./personal-create-review";
import { X } from "lucide-react";
import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";
import type { StagedSandboxSend } from "@/components/composer/use-staged-sandbox-send";
import { Button } from "@/components/ui/button";
import { signedInUserId, useAuthStore } from "@/stores/auth/auth-store";
import { useSandboxShapeMemoryStore } from "@/stores/composer/sandbox-shape-memory-store";
import {
  readStagedSandbox,
  stagedSandboxMoveInFlight,
  useStagedSandbox,
  useStagedSandboxStore,
  type StagedSandbox,
  type StagedSandboxTarget,
} from "@/stores/composer/staged-sandbox-store";

export function canPrepareDraftSandbox(input: {
  readonly poolDefault: boolean;
  readonly canMutate: boolean;
  readonly isSubmitting: boolean;
}): boolean {
  return input.poolDefault && input.canMutate && !input.isSubmitting;
}

interface DraftInput {
  readonly landing?: boolean;
  readonly surfaceKey: string | null;
  readonly ownerId: string | null;
  readonly eligible: boolean;
  readonly hasDraft: boolean;
  readonly preparation: StagedSandboxSend["preparation"];
}

interface DraftChoice {
  readonly target: StagedSandboxTarget;
  readonly userId: string;
  readonly mode: "ask" | "automatic" | "manual";
}

function draftOffer(
  input: DraftInput,
  stage: StagedSandbox | null,
  userId: string | null,
) {
  const { surfaceKey, ownerId } = input;
  if (
    surfaceKey === null ||
    userId === null ||
    stage === null ||
    stage.target.kind !== "new" ||
    stage.target.configuration.kind !== "personal" ||
    stage.sendTaken ||
    stage.openTerminal ||
    stage.phase === "handoff" ||
    (stage.ownerId !== null && stage.ownerId !== ownerId)
  )
    return null;
  const preparation =
    stage.phase === "staged" && stage.failure === null
      ? input.preparation
      : null;
  return {
    stage,
    surfaceKey,
    userId,
    preparation,
    first:
      preparation !== null &&
      stage.clientRequestId === null &&
      stage.draftStart !== true,
    waiting: stage.phase === "creating" && stage.failure === null,
  };
}

function autoStartEnabled(
  userId: string | null,
  choices: Readonly<Record<string, unknown>>,
): boolean {
  return userId !== null && choices[userId] === true;
}

/**
 * A first edit can move the window suggestion to the draft's own surface.
 * Only the same target and account may carry that edit across the move.
 */
export function useDraftSandboxStart(input: DraftInput): {
  readonly noteEdit: () => void;
  readonly line: ReactNode;
  readonly picker: ReactNode;
} {
  const { surfaceKey, ownerId, hasDraft } = input;
  const stage = useStagedSandbox(surfaceKey ?? "");
  const userId = useAuthStore((state) => {
    const verified = signedInUserId(state);
    return state.profile === null || state.profile.userId === verified
      ? verified
      : null;
  });
  const automatic = useSandboxShapeMemoryStore((s) =>
    autoStartEnabled(userId, s.autoStartByUser),
  );
  const [choice, setChoice] = useState<DraftChoice | null>(null);
  const offer = input.eligible ? draftOffer(input, stage, userId) : null;
  const mode =
    choice !== null &&
    choice.target === stage?.target &&
    choice.userId === userId
      ? choice.mode
      : null;
  const noteEdit = useCallback(() => {
    if (!offer?.first || mode === "manual" || mode === "ask") return;
    setChoice({
      target: offer.stage.target,
      userId: offer.userId,
      mode: automatic ? "automatic" : "ask",
    });
  }, [automatic, mode, offer]);

  const start = useCallback(
    (remember: boolean) => {
      if (
        !offer?.preparation ||
        readStagedSandbox(offer.surfaceKey) !== offer.stage ||
        stagedSandboxMoveInFlight(offer.surfaceKey) ||
        signedInUserId(useAuthStore.getState()) !== offer.userId
      )
        return;
      if (remember)
        useSandboxShapeMemoryStore.getState().setAutoStart(offer.userId, true);
      useStagedSandboxStore
        .getState()
        .report(offer.surfaceKey, { ownerId, draftStart: true });
      offer.preparation.run(false);
    },
    [offer, ownerId],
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
        userId,
        useSandboxShapeMemoryStore.getState().autoStartByUser,
      )
    )
      start(false);
  }, [choice, hasDraft, mode, offer, start, userId]);

  const dismiss = () => {
    if (offer === null) return;
    setChoice({
      target: offer.stage.target,
      userId: offer.userId,
      mode: "manual",
    });
  };
  const turnOff =
    automatic && userId !== null ? (
      <Button
        type="button"
        variant="link"
        size="inline-xs"
        onClick={() => {
          useSandboxShapeMemoryStore.getState().setAutoStart(userId, false);
          dismiss();
        }}
      >
        Turn off automatic startup
      </Button>
    ) : null;
  if (offer === null) return { noteEdit, line: turnOff, picker: null };
  const cancel = () => {
    const current = readStagedSandbox(offer.surfaceKey);
    if (current !== offer.stage) return;
    dismiss();
    useStagedSandboxStore.getState().cancel(offer.surfaceKey);
  };
  const cancelButton = (
    <Button type="button" variant="outline" size="sm" onClick={cancel}>
      Cancel
    </Button>
  );
  const startButton = (
    <Button type="button" size="sm" onClick={() => start(false)}>
      Start sandbox
    </Button>
  );
  function controls(): ReactNode {
    if (offer === null) return null;
    if (offer.waiting)
      return (
        <>
          <span className="flex-1">
            You can keep typing while the sandbox starts.
          </span>
          {cancelButton}
        </>
      );
    if (offer.preparation === null) return null;
    if (mode === "manual" || !offer.first) return startButton;
    if (automatic)
      return (
        <span>Typing starts a personal sandbox and uses your credits.</span>
      );
    if (mode !== "ask" || !hasDraft) return null;
    return (
      <>
        <span className="flex-1">Start a sandbox for models and commands?</span>
        <Button type="button" size="sm" onClick={() => start(false)}>
          Start once
        </Button>
        <Button
          type="button"
          size="sm"
          variant="outline"
          onClick={() => start(true)}
        >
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
  function startChoice(): ReactNode {
    if (
      !offer?.preparation ||
      !input.landing ||
      !offer.first ||
      automatic ||
      hasDraft
    )
      return startButton;
    return (
      <PersonalCreateReview
        surfaceKey={offer.surfaceKey}
        stage={offer.stage}
        owner={offer.userId}
        quote={offer.preparation.costLine}
      >
        {startButton}
      </PersonalCreateReview>
    );
  }
  const content = controls();
  return {
    noteEdit,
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
            {startChoice()}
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
