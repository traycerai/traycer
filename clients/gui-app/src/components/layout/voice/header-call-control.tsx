import type { ReactNode } from "react";
import { useNavigate } from "@tanstack/react-router";
import { Mic, MicOff, Phone } from "lucide-react";
import { useShallow } from "zustand/react/shallow";
import { useColumnOverlayPlacement } from "@/components/layout/column-edge-context";
import { SWIPE_NAV_EXCLUDE_PROPS } from "@/components/layout/shell/screen-snapshot";
import { CallLevelDot } from "@/components/layout/voice/call-level-dot";
import { Button } from "@/components/ui/button";
import { TooltipWrapper } from "@/components/ui/tooltip-wrapper";
import { useEffectiveHostId } from "@/hooks/host/use-effective-host-id";
import { routeNotificationForHost } from "@/lib/notifications";
import { yieldFullscreen } from "@/lib/sandbox/overlay-owner";
import { cn } from "@/lib/utils";
import { callStateWord } from "@/lib/voice/call-state-word";
import {
  useCallEndOffScreen,
  useCallOffScreen,
  useCallRunning,
} from "@/stores/voice/call-bar-on-screen-store";
import { useVoiceSessionStore } from "@/stores/voice/voice-session-store";

/**
 * Where the app's chrome draws the control: the desktop header, the side
 * strip's foot, that strip collapsed to its rail, the phone header's row, or a
 * row of its own under a header with no room for it: an upright phone's, and a
 * small Windows or Linux window's.
 */
export type HeaderCallPlace = "header" | "strip" | "rail" | "phone" | "row";

type CallPlace = HeaderCallPlace | "raised";

/**
 * The running call, in the app's chrome while no message box on screen draws
 * its bar: who it is with and what it is doing, which returns to the
 * conversation on a press, then Mute and End.
 */
export function HeaderCallControl(props: {
  readonly place: HeaderCallPlace;
}): ReactNode {
  const offScreen = useCallOffScreen();
  if (!offScreen) return null;
  return props.place === "row" ? (
    <CallRow className="md:border-b-0 md:bg-transparent" />
  ) : (
    <CallControl place={props.place} />
  );
}

/**
 * The running call where a phone's header has made way, for a tile that fills
 * the screen or for the keyboard. A message box on screen that shows End spares
 * them the row's height.
 */
export function HeaderlessCallRow(): ReactNode {
  return useCallEndOffScreen() ? <CallRow className={undefined} /> : null;
}

/**
 * The running call in the title row of a surface raised over the whole window,
 * which covers the header and every message box.
 */
export function RaisedSurfaceCallControl(): ReactNode {
  return useCallRunning() ? <CallControl place="raised" /> : null;
}

/** On the phone header's ground; a desktop window's header has none of its own. */
function CallRow(props: { readonly className: string | undefined }): ReactNode {
  return (
    <div
      data-mobile-shell-touch-scope=""
      // The row keeps its height in a swipe's picture, which leaves the control
      // out: what is under it does not jump.
      className={cn(
        "relative z-20 min-h-10 shrink-0 border-b border-border bg-background px-2 py-0.5",
        props.className,
      )}
    >
      <CallControl place="row" />
    </div>
  );
}

function CallControl(props: { readonly place: CallPlace }): ReactNode {
  const { place } = props;
  const { phase, muted, callTitle, driver } = useVoiceSessionStore(
    useShallow((s) => ({
      phase: s.phase,
      muted: s.muted,
      callTitle: s.callTitle ?? "the bot",
      driver: s.driver,
    })),
  );
  const returnToCall = useReturnToCall();
  const overlay = useColumnOverlayPlacement("foot");
  const tooltip = {
    side: overlay?.side ?? "bottom",
    sideOffset: 6,
    align: overlay?.align,
  } as const;
  const rail = place === "rail";
  const size = CONTROL_SIZES[place];
  const state = callStateWord(phase, muted);
  return (
    <section
      aria-label="Call"
      data-testid="header-call-control"
      data-place={place}
      // Chrome the layout editor does not edit, dimmed while it is open.
      data-layout-passive
      {...SWIPE_NAV_EXCLUDE_PROPS}
      // No smaller than its dot and buttons: only the words give way.
      className={cn(
        "flex items-center gap-0.5 rounded-lg bg-foreground/5 p-0.5 [-webkit-app-region:no-drag]",
        rail && "flex-col",
      )}
    >
      <TooltipWrapper
        label={`${callTitle}, ${state}. Return to the conversation.`}
        {...tooltip}
      >
        <Button
          type="button"
          variant="ghost"
          size={rail ? size.icon : size.text}
          data-testid="header-call-return"
          aria-label={`Return to your call with ${callTitle}, ${state}`}
          onClick={returnToCall}
          className={cn(
            !rail && "flex-1 justify-start",
            (place === "header" || place === "raised") && "max-w-[24vw]",
            place === "phone" && "max-w-[32vw]",
          )}
        >
          {rail ? (
            <span className="relative">
              <Phone className="size-4" aria-hidden="true" />
              <CallLevelDot className="absolute -end-1 -top-1" />
            </span>
          ) : (
            // The zero track keeps the words out of the control's least width.
            // The state wraps out of the one line's height once the name beside
            // it would be too short to read.
            <span className="grid grid-cols-[auto_minmax(0,max-content)] items-center gap-1.5">
              <CallLevelDot className={undefined} />
              <span className="flex h-[1lh] flex-wrap gap-x-1.5 overflow-hidden">
                <span className="max-w-max grow basis-[5ch] truncate">
                  {callTitle}
                </span>
                <span className="shrink-0 font-normal text-muted-foreground">
                  {state}
                </span>
              </span>
            </span>
          )}
        </Button>
      </TooltipWrapper>
      <TooltipWrapper label={muted ? "Unmute" : "Mute"} {...tooltip}>
        <Button
          type="button"
          variant="muted"
          size={size.icon}
          aria-label="Mute"
          aria-pressed={muted}
          data-testid="header-call-mute"
          disabled={driver === null || phase !== "live"}
          onClick={() => driver?.setMuted(!muted)}
        >
          {muted ? <MicOff aria-hidden="true" /> : <Mic aria-hidden="true" />}
        </Button>
      </TooltipWrapper>
      <Button
        type="button"
        variant="outline"
        size={size.text}
        data-testid="header-call-end"
        disabled={driver === null}
        onClick={() => driver?.end()}
      >
        End
      </Button>
    </section>
  );
}

/** A finger's places are a step larger than a pointer's. */
const CONTROL_SIZES = {
  header: { text: "xs", icon: "icon-xs" },
  strip: { text: "sm", icon: "icon-sm" },
  rail: { text: "xs", icon: "icon-sm" },
  phone: { text: "default", icon: "icon" },
  row: { text: "default", icon: "icon" },
  raised: { text: "sm", icon: "icon-sm" },
} as const satisfies Record<CallPlace, object>;

/**
 * Opens the chat the call was placed from, on its own computer, as a
 * notification about that chat does: a tile already showing it takes the
 * focus, and its task opens when none does.
 */
function useReturnToCall(): () => void {
  const navigate = useNavigate();
  const effectiveHostId = useEffectiveHostId();
  return () => {
    const { placedFrom } = useVoiceSessionStore.getState();
    if (placedFrom === null) return;
    // A raised surface would stay over the conversation.
    yieldFullscreen();
    routeNotificationForHost(
      navigate,
      {
        kind: "chat",
        epicId: placedFrom.epicId,
        chatId: placedFrom.chatId,
        hostId: placedFrom.hostId,
        messageId: undefined,
        eventId: undefined,
      },
      Date.now(),
      { originHostId: placedFrom.hostId, effectiveHostId },
    );
  };
}
