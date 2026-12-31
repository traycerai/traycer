import {
  use,
  useLayoutEffect,
  type ButtonHTMLAttributes,
  type ReactNode,
  type Ref,
} from "react";
import { Captions, Mic, MicOff, Phone } from "lucide-react";
import { useShallow } from "zustand/react/shallow";
import { useCourierChatSkin } from "@/components/courier/use-courier-chat";
import { ComposerFocusLayoutContext } from "@/components/home/composer/composer-focus-layout-context";
import { useComposerTileId } from "@/components/home/composer/composer-tile-hooks";
import { useTabBodySelected } from "@/components/epic-canvas/canvas/tab-body-selected-context";
import { usePaneVisible } from "@/components/epic-tabs/pane-visibility-context";
import { ToolbarIconButton } from "@/components/home/toolbar/toolbar-buttons";
import { useLayoutRegion } from "@/components/layout-editor/use-layout-region";
import { CallLevelDot } from "@/components/layout/voice/call-level-dot";
import { CallVoiceNotice } from "@/components/layout/voice/call-voice-notice";
import {
  ComposerCallContext,
  LandingComposerCallContext,
  OpeningBotBoxContext,
} from "@/components/layout/voice/composer-call-context";
import {
  useCalledBotName,
  useCallAvailability,
} from "@/components/layout/voice/use-composer-call";
import { VoiceOutcomeLine } from "@/components/layout/voice/voice-ended-line";
import { Button } from "@/components/ui/button";
import { TooltipWrapper } from "@/components/ui/tooltip-wrapper";
import { useRegionShown } from "@/lib/layout-overrides";
import { cn } from "@/lib/utils";
import { captionSpeaker } from "@/lib/voice/call";
import { callStateWord } from "@/lib/voice/call-state-word";
import { useReportCallInBox } from "@/stores/voice/call-bar-on-screen-store";
import {
  DEFAULT_CALLED_BOT,
  useVoiceSessionStore,
  type CallTarget,
} from "@/stores/voice/voice-session-store";

/**
 * A call from a message box: Call is in the toolbar of a bot's or a thread's
 * box, and while the call placed from it runs, the box's toolbar row is the
 * call bar. The field above stays, so the person can still type.
 */

/** Call's button, as every message box and the layout editor draw it. */
export function ComposerCallTrigger(
  props: ButtonHTMLAttributes<HTMLButtonElement> & {
    readonly ref?: Ref<HTMLButtonElement>;
  },
): ReactNode {
  return (
    <ToolbarIconButton aria-label="Call" {...props}>
      <Phone className="size-4" aria-hidden="true" />
    </ToolbarIconButton>
  );
}

/**
 * The `call` region of this message box. Hidden in the layout, it is drawn only
 * while the editor points at it.
 */
function useCallRegion(): {
  readonly ref: Ref<HTMLButtonElement>;
  readonly drawn: boolean;
} {
  const tileId = useComposerTileId();
  const { ref, ghost } = useLayoutRegion({
    regionId: "call",
    instanceId: tileId,
  });
  const shown = useRegionShown("call");
  return { ref, drawn: shown || ghost };
}

/** Call in the layout editor's sample scene, which has no chat to call. */
export function SampleCallButton(): ReactNode {
  const { ref, drawn } = useCallRegion();
  return drawn ? <ComposerCallTrigger ref={ref} /> : null;
}

/** A new box holds the same place beside Send while its chat opens. */
export function ComposerCallButton(): ReactNode {
  const target = use(ComposerCallContext);
  const opening = use(OpeningBotBoxContext);
  const landing = use(LandingComposerCallContext);
  const oneRow = use(ComposerFocusLayoutContext);
  const voice = useVoiceSessionStore(
    (state) => state.availability === "live" && state.driver !== null,
  );
  const candidate = target ?? opening;
  if (oneRow || !voice) return null;
  if (landing !== null)
    return (
      <CallButton
        botName={DEFAULT_CALLED_BOT}
        press={landing.enabled ? landing.press : null}
      />
    );
  if (candidate === null) return null;
  return candidate === "draft" ? (
    <CallButton botName={null} press={null} />
  ) : (
    <TargetCallButton target={candidate} />
  );
}

function TargetCallButton(props: { readonly target: CallTarget }): ReactNode {
  const target = use(ComposerCallContext);
  const opening = use(OpeningBotBoxContext);
  const availability = useCallAvailability(props.target);
  const botName = useCalledBotName(props.target.chatId);
  if (target !== null && availability === "ready")
    return (
      <CallButton
        botName={botName}
        press={() =>
          useVoiceSessionStore.getState().driver?.start(target, botName)
        }
      />
    );
  if (target !== null && availability === "reconnecting")
    return <CallButton botName={botName} press={null} />;
  return opening !== null && availability !== "hidden" ? (
    <CallButton botName={null} press={null} />
  ) : null;
}

function CallButton({
  botName,
  press,
}: {
  readonly botName: string | null;
  readonly press: (() => void) | null;
}): ReactNode {
  const { ref, drawn } = useCallRegion();
  if (!drawn) return null;
  return (
    <TooltipWrapper
      label={
        botName === null ? "Call" : `Call ${botName}. Costs credits while on.`
      }
      side="top"
      sideOffset={undefined}
      align={undefined}
    >
      <ComposerCallTrigger
        ref={ref}
        aria-label={botName === null ? "Call" : `Call ${botName}`}
        data-testid="composer-call"
        className="disabled:pointer-events-none"
        disabled={press === null}
        onClick={press ?? undefined}
      />
    </TooltipWrapper>
  );
}

/**
 * Tells the call how Enter in its box places a message, which is how it places
 * what is said. The person can switch the chat's view while the call runs, and
 * the last answer holds when they leave the chat.
 */
function CallPlacement(props: { readonly target: CallTarget }): null {
  const steersByDefault = useCourierChatSkin(props.target.chatId);
  useLayoutEffect(() => {
    useVoiceSessionStore.getState().setSteersByDefault(steersByDefault);
  }, [steersByDefault]);
  return null;
}

/**
 * The toolbar row of a box whose call runs or has just ended, with the box's
 * own Send at its end. `compact` is the one row a phone draws the box on:
 * End of a running call, and nothing that needs room.
 */
export function ComposerCallRow(props: {
  readonly compact: boolean;
  readonly send: ReactNode;
}): ReactNode {
  const { compact, send } = props;
  const target = use(ComposerCallContext);
  const running = useVoiceSessionStore((state) => state.phase !== "idle");
  return (
    <div className="flex min-w-0 flex-col gap-1.5">
      {running && target !== null ? <CallPlacement target={target} /> : null}
      {compact ? null : (
        <>
          <CallVoiceNotice />
          <CallCaptions />
        </>
      )}
      <div className="flex min-w-0 items-center justify-end gap-2">
        {running ? <CallBar compact={compact} /> : <VoiceOutcomeLine />}
        {send}
      </div>
    </div>
  );
}

/**
 * How loud the person is heard, who the call is with and what it is doing,
 * then Mute, Captions and End. While it is on screen the header draws no
 * control of its own; the compact one says too little to stand in for it.
 */
function CallBar(props: { readonly compact: boolean }): ReactNode {
  const { compact } = props;
  const state = useVoiceSessionStore(
    useShallow((s) => ({
      phase: s.phase,
      callTitle: s.callTitle,
      muted: s.muted,
      captions: s.captions,
      driver: s.driver,
    })),
  );
  const setCaptions = useVoiceSessionStore((s) => s.setCaptions);
  const paneVisible = usePaneVisible();
  const tabSelected = useTabBodySelected();
  const shown = compact ? "end" : "bar";
  useReportCallInBox(paneVisible && tabSelected ? shown : null);
  const { driver } = state;
  const end = (
    <Button
      type="button"
      variant="outline"
      size="sm"
      data-call-bar-control=""
      data-testid="composer-call-end"
      disabled={driver === null}
      onClick={() => driver?.end("ended")}
    >
      End
    </Button>
  );
  if (compact) return end;
  return (
    <section
      aria-label="Call"
      data-testid="composer-call-bar"
      data-state={state.phase}
      className="flex min-w-0 flex-1 items-center gap-2 text-ui-xs text-muted-foreground"
    >
      <CallLevelDot className={undefined} />
      <div className="flex min-w-0 flex-1 flex-wrap items-baseline gap-x-2">
        <span className="max-w-full truncate text-ui-sm font-medium text-foreground">
          {state.callTitle}
        </span>
        <span role="status" data-testid="composer-call-state">
          {callStateWord(state.phase, state.muted)}
        </span>
      </div>
      <TooltipWrapper
        label={state.muted ? "Unmute" : "Mute"}
        side="top"
        sideOffset={undefined}
        align={undefined}
      >
        <ToolbarIconButton
          aria-label="Mute"
          aria-pressed={state.muted}
          data-call-bar-control=""
          data-testid="composer-call-mute"
          disabled={driver === null || state.phase !== "live"}
          onClick={() => driver?.setMuted(!state.muted)}
        >
          {state.muted ? (
            <MicOff className="size-4" aria-hidden="true" />
          ) : (
            <Mic className="size-4" aria-hidden="true" />
          )}
        </ToolbarIconButton>
      </TooltipWrapper>
      <TooltipWrapper
        label="Captions"
        side="top"
        sideOffset={undefined}
        align={undefined}
      >
        <ToolbarIconButton
          aria-label="Captions"
          aria-pressed={state.captions}
          data-call-bar-control=""
          data-testid="composer-call-captions"
          className={cn(state.captions && "bg-foreground/8 text-foreground")}
          onClick={() => setCaptions(!state.captions)}
        >
          <Captions className="size-4" aria-hidden="true" />
        </ToolbarIconButton>
      </TooltipWrapper>
      {end}
    </section>
  );
}

/**
 * The last few lines said and heard, the newest words of each in view, while
 * captions are on. Nothing is kept when they are off or the call ends.
 */
function CallCaptions(): ReactNode {
  const state = useVoiceSessionStore(
    useShallow((s) => ({
      shown: s.phase !== "idle" && s.captions,
      captionLines: s.captionLines,
      callTitle: s.callTitle,
    })),
  );
  if (!state.shown) return null;
  return (
    <ul
      data-testid="composer-call-caption-lines"
      aria-label="Captions"
      className="flex flex-col gap-0.5 px-1 text-ui-xs text-muted-foreground"
    >
      {state.captionLines.length === 0 ? (
        <li className="italic">Nothing said yet.</li>
      ) : (
        state.captionLines.map((line) => (
          <li
            key={line.id}
            data-direction={line.direction}
            className={cn(
              "flex min-w-0 gap-1",
              line.direction === "output" && "text-foreground",
            )}
          >
            <span className="max-w-[40%] shrink-0 truncate">
              {captionSpeaker(line.direction, state.callTitle ?? "The bot")}
            </span>
            {/* A line too long for the row keeps its newest words in it. */}
            <span className="flex min-w-0 flex-1 justify-end overflow-hidden">
              <span className="min-w-full shrink-0 whitespace-nowrap">
                {line.text}
              </span>
            </span>
          </li>
        ))
      )}
    </ul>
  );
}
