import { useLayoutEffect, useMemo, useRef, type ReactNode } from "react";
import {
  COMPOSER_COLUMN_CLASS,
  composerFrame,
} from "@/components/chat/composer/composer-frame";
import { SandboxDeliveringLine } from "@/components/composer/sandbox-setup-line";
import {
  OpeningChatView,
  type NextMessageBox,
} from "@/components/epic-canvas/renderers/opening-chat-view";
import { StartPageHostRow } from "@/components/sandboxes/opening-send-host-row";
import { useSandboxOperation } from "@/hooks/sandboxes/use-sandbox-operation";
import {
  useStartPageStagedSandbox,
  type SentStartPage,
} from "@/hooks/sandboxes/use-start-page-opening";
import { UNKNOWN_HOST_PLACEHOLDER } from "@/lib/host/constants";
import { useReadingWidthStyle } from "@/lib/layout-overrides";
import { cn } from "@/lib/utils";
import { useAuthStore } from "@/stores/auth/auth-store";
import {
  holdStartPageText,
  readStartPageOpening,
  type StartPagePhase,
} from "@/stores/sandboxes/opening-send-store";

/**
 * A first message sent with no computer on, drawn as the chat it will start:
 * no task exists for a tile to draw it in until its sandbox takes it.
 */
function StartPageChat(props: StartPageChatProps): ReactNode {
  const userId = useAuthStore((state) => state.profile?.userId ?? null);
  return userId === null ? null : (
    <SignedInStartPageChat {...props} userId={userId} />
  );
}

interface StartPageChatProps {
  readonly opening: SentStartPage;
  readonly surfaceKey: string;
  readonly isActive: boolean;
  /** The start's own line, while nothing went out. */
  readonly line: ReactNode;
  /** What the composer says above its box: it is hidden meanwhile. */
  readonly notices: ReactNode;
}

function SignedInStartPageChat(
  props: StartPageChatProps & { readonly userId: string },
): ReactNode {
  const { opening, surfaceKey, isActive, line, notices, userId } = props;
  const { draftId, content, settings, createdAt, phase } = opening;
  // It has no chat yet: the draft stands for it, as it does for the box.
  const chat = useMemo(
    () => ({
      userId,
      hostId: UNKNOWN_HOST_PLACEHOLDER,
      epicId: draftId,
      chatId: draftId,
    }),
    [draftId, userId],
  );
  const message = useMemo(
    () => ({
      messageId: draftId,
      content,
      annotations: [],
      settings,
      createdAt,
    }),
    [content, createdAt, draftId, settings],
  );
  const nextMessage = useMemo<NextMessageBox>(
    () => ({
      read: () => readStartPageOpening(draftId),
      hold: (typed) => holdStartPageText(draftId, { typed }),
      holdSelection: (selection) => holdStartPageText(draftId, { selection }),
    }),
    [draftId],
  );
  const stopping = useStageStopping(surfaceKey, draftId);
  const hostId =
    phase.kind === "sending" || phase.kind === "unanswered"
      ? phase.task.hostId
      : null;
  const computer = useMemo(
    () => (
      <StartPageHostRow
        surfaceKey={surfaceKey}
        draftId={draftId}
        hostId={hostId}
        stopRequested={stopping}
      />
    ),
    [draftId, hostId, stopping, surfaceKey],
  );
  return (
    <div className="min-h-0 flex-1">
      <OpeningChatView
        chat={chat}
        viewTabId={draftId}
        instanceId={draftId}
        isActive={isActive}
        message={message}
        status={
          <div className="flex flex-col gap-3">
            {phase.kind === "starting" ? line : null}
            {phase.kind === "sending" ? <SandboxDeliveringLine /> : null}
            {notices}
          </div>
        }
        computer={computer}
        nextMessage={nextMessage}
        stillGoesOut={!stopping}
        testId="start-page-chat"
      />
    </div>
  );
}

function useStageStopping(surfaceKey: string, draftId: string): boolean {
  const stage = useStartPageStagedSandbox(surfaceKey, draftId);
  const operation = useSandboxOperation(stage?.createdSandboxId ?? "");
  return operation?.kind === "pending" && operation.verb === "stop";
}

/**
 * Where the landing composer stands: in the Start page's own layout, hidden
 * behind the chat it sent, or at the foot of that chat once its message came
 * back. One element tree for all three, or its editor would be made anew.
 */
export function LandingComposerPlace(props: {
  readonly opening: SentStartPage | null;
  readonly surfaceKey: string;
  readonly isActive: boolean;
  readonly line: ReactNode;
  readonly notices: ReactNode;
  readonly children: ReactNode;
}): ReactNode {
  const { opening, children, ...chat } = props;
  const readingWidth = useReadingWidthStyle();
  const frame = composerFrame(false, "normal", null);
  const phase = opening?.phase ?? null;
  const place = placeAt(phase);
  const line = phase?.kind === "ended" ? phase.line : null;
  const foot = place === "foot";
  const placeRef = useRef<HTMLDivElement | null>(null);
  // The chat's box takes the caret only once nothing on the page has it, and
  // the hidden box keeps it until the next paint.
  useLayoutEffect(() => {
    const focused = document.activeElement;
    if (
      place === "hidden" &&
      focused instanceof HTMLElement &&
      placeRef.current?.contains(focused)
    )
      focused.blur();
  }, [place]);
  return (
    <>
      {opening !== null && place === "hidden" ? (
        <StartPageChat {...chat} opening={opening} />
      ) : null}
      <div
        ref={placeRef}
        className={cn(
          place === "start-page" && "contents",
          place === "hidden" && "hidden",
          foot &&
            "flex min-h-0 flex-1 flex-col overflow-y-auto [scrollbar-gutter:stable]",
        )}
        data-testid="landing-composer-place"
        data-place={place}
      >
        <div
          className={foot ? cn("mt-auto shrink-0", frame.gutter) : "contents"}
        >
          <div
            className={
              foot
                ? cn(
                    COMPOSER_COLUMN_CLASS,
                    readingWidth.className,
                    frame.block,
                    "flex flex-col gap-3",
                  )
                : "contents"
            }
            style={{ maxWidth: foot ? readingWidth.maxWidth : undefined }}
          >
            {line === null ? null : <ReturnedMessageLine said={line} />}
            {children}
          </div>
        </div>
      </div>
    </>
  );
}

function placeAt(
  phase: StartPagePhase | null,
): "start-page" | "hidden" | "foot" {
  if (phase === null) return "start-page";
  return phase.kind === "ended" ? "foot" : "hidden";
}

/** What became of the message, above the box it came back to. */
function ReturnedMessageLine(props: { readonly said: string }): ReactNode {
  return (
    <div
      role="status"
      className="flex w-full min-w-0 items-center gap-3 text-ui-xs"
      data-testid="start-page-returned-line"
    >
      <span aria-hidden className="h-px min-w-0 flex-1 bg-border/60" />
      <span className="min-w-0 text-center text-foreground/85 wrap-anywhere">
        {props.said}
      </span>
      <span aria-hidden className="h-px min-w-0 flex-1 bg-border/60" />
    </div>
  );
}
