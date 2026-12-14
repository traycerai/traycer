import { use, useId, type ReactNode } from "react";
import {
  MoreHorizontal,
  Pause,
  Play,
  SkipBack,
  SkipForward,
  type LucideIcon,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { TooltipWrapper } from "@/components/ui/tooltip-wrapper";
import { useTabSurfaceActivity } from "@/components/layout/tab-surface-activity-hooks";
import { SoundtrackTitle } from "./soundtrack-title";
import { SoundtrackPageControlsContext } from "./soundtrack-page-controls-context";
import { StatusRowChromeBoundary } from "@/components/epic-canvas/panels/status-row-chrome-boundary";
import { useSettingsAvailabilityContext } from "@/hooks/settings/use-settings-availability-context";
import {
  nextTrack,
  pauseMusic,
  playMusic,
  previousTrack,
} from "@/lib/commands/actions/soundtrack";
import { isPlaybackControlsRowAvailable } from "@/lib/settings/settings-availability";
import { cn } from "@/lib/utils";
import { useSettingsStore } from "@/stores/settings/settings-store";
import { useSoundtrackStore } from "@/stores/soundtrack/soundtrack-store";

/**
 * Where the group is drawn. `title-strip` and `settings-modal` sit inside a
 * title strip the surface already has,
 * which names itself the `title-strip` container so the group gives way as
 * that strip narrows: the track first, then previous and next. There the
 * track is its title alone, one line, so the group is never taller than the
 * strip's own buttons. `surface` is a row of its own.
 */
type PlaybackPlacement = "title-strip" | "surface" | "settings-modal";

const GROUP_CLASS: Record<PlaybackPlacement, string> = {
  "title-strip": "shrink-0 max-md:hidden",
  "settings-modal": "shrink-0 max-md:hidden",
  surface: "@container h-10 w-full shrink-0 justify-end px-3 max-md:hidden",
};

const TRACK_CLASS: Record<PlaybackPlacement, string | null> = {
  "title-strip": "@max-[40rem]/title-strip:sr-only",
  "settings-modal": "@max-[40rem]/title-strip:sr-only",
  surface: null,
};

const KIND_CLASS: Record<PlaybackPlacement, string> = {
  "title-strip": "sr-only",
  "settings-modal": "sr-only",
  surface: "block truncate",
};

const SKIP_CLASS: Record<PlaybackPlacement, string | null> = {
  "title-strip": "@max-[24rem]/title-strip:hidden",
  "settings-modal": "@max-[24rem]/title-strip:hidden",
  surface: null,
};

/** Window-wide playback actions, wherever the current page presents them. */
export function SoundtrackPlaybackControls(props: {
  readonly placement: PlaybackPlacement;
}): ReactNode {
  return (
    <StatusRowChromeBoundary label="playback controls">
      <SoundtrackPlaybackControlsBody placement={props.placement} />
    </StatusRowChromeBoundary>
  );
}

function SoundtrackPlaybackControlsBody(props: {
  readonly placement: PlaybackPlacement;
}): ReactNode {
  const pageControlsVisible = use(SoundtrackPageControlsContext);
  const activity = useTabSurfaceActivity();
  const asked = usePlaybackControlsAsked();
  const ownsSlot =
    props.placement === "settings-modal" ||
    (pageControlsVisible && activity.visible && activity.focused);
  if (!asked || !ownsSlot) return null;
  return <PlaybackControlsContent placement={props.placement} />;
}

/**
 * The playback actions as rows of a menu the person has opened, offered while
 * the controls are on and no Settings overlay holds them.
 */
export function SoundtrackMenuItems(): ReactNode {
  return (
    <StatusRowChromeBoundary label="playback menu items">
      <SoundtrackMenuItemsBody />
    </StatusRowChromeBoundary>
  );
}

function SoundtrackMenuItemsBody(): ReactNode {
  if (!useSoundtrackMenuOffered()) return null;
  return (
    <DropdownMenuGroup data-testid="soundtrack-menu-items">
      <DropdownMenuSeparator />
      <SoundtrackMenuRows />
    </DropdownMenuGroup>
  );
}

interface SoundtrackMenuButtonProps {
  readonly side: "top" | "right" | "bottom" | "left";
  readonly align: "start" | "center" | "end";
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly onCloseAutoFocus: (event: Event) => void;
}

/**
 * The playback actions behind a "…" of their own, for a row whose other
 * entries stand on their own: drawn only while {@link SoundtrackMenuItems}
 * would offer them, and its menu opens `side` of it, aligned `align`. Its
 * caller holds whether the menu is open, so a row can close it.
 */
export function SoundtrackMenuButton(
  props: SoundtrackMenuButtonProps,
): ReactNode {
  return (
    <StatusRowChromeBoundary label="playback menu button">
      <SoundtrackMenuButtonBody {...props} />
    </StatusRowChromeBoundary>
  );
}

function SoundtrackMenuButtonBody(props: SoundtrackMenuButtonProps): ReactNode {
  if (!useSoundtrackMenuOffered()) return null;
  return (
    <DropdownMenu open={props.open} onOpenChange={props.onOpenChange}>
      <TooltipWrapper
        label="Music"
        side="bottom"
        sideOffset={undefined}
        align={undefined}
      >
        <DropdownMenuTrigger asChild>
          <Button
            type="button"
            variant="muted"
            size="icon-sm"
            aria-label="Music"
            data-testid="soundtrack-menu-button"
          >
            <MoreHorizontal />
          </Button>
        </DropdownMenuTrigger>
      </TooltipWrapper>
      <DropdownMenuContent
        side={props.side}
        align={props.align}
        sideOffset={8}
        className="w-max max-w-64"
        onCloseAutoFocus={props.onCloseAutoFocus}
      >
        <DropdownMenuGroup data-testid="soundtrack-menu-items">
          <SoundtrackMenuRows />
        </DropdownMenuGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

/** Whether {@link SoundtrackMenuItems} offers anything. */
function useSoundtrackMenuOffered(): boolean {
  const pageControlsVisible = use(SoundtrackPageControlsContext);
  const asked = usePlaybackControlsAsked();
  return asked && pageControlsVisible;
}

/** The music's label and its actions, as rows of a menu. */
function SoundtrackMenuRows(): ReactNode {
  const paused = useSettingsStore((state) => state.soundtrackPaused);
  return (
    <>
      <DropdownMenuLabel>Music</DropdownMenuLabel>
      <DropdownMenuItem onSelect={paused ? playMusic : pauseMusic}>
        {paused ? <Play /> : <Pause />}
        {paused ? "Play" : "Pause"}
      </DropdownMenuItem>
      <DropdownMenuItem onSelect={nextTrack}>
        <SkipForward />
        Next track
      </DropdownMenuItem>
      <DropdownMenuItem onSelect={previousTrack}>
        <SkipBack />
        Previous track
      </DropdownMenuItem>
    </>
  );
}

/** The person turned the controls on, and the music is not waiting its turn. */
function usePlaybackControlsAsked(): boolean {
  const availability = useSettingsAvailabilityContext();
  const asked = useSettingsStore((state) => state.soundtrackPlaybackControls);
  const waiting = useSoundtrackStore((state) => state.waitingForLock);
  return isPlaybackControlsRowAvailable(availability) && asked && !waiting;
}

function PlaybackControlsContent(props: {
  readonly placement: PlaybackPlacement;
}): ReactNode {
  const { placement } = props;
  const paused = useSettingsStore((state) => state.soundtrackPaused);
  const trackId = useId();
  const track = useSoundtrackStore((state) => state.soundingTrack);
  const trackTitle = track === null ? null : track.title.trim() || track.name;
  const trackKind =
    track?.kind === "composed" ? "Composed" : "Generative variant";
  const trackDescription =
    track === null ? null : `${trackTitle} · ${trackKind}`;
  const describedBy = trackDescription === null ? undefined : trackId;
  return (
    <div
      role="group"
      aria-label="Music playback"
      className={cn(
        "flex min-w-0 items-center gap-1.5",
        GROUP_CLASS[placement],
      )}
    >
      {trackDescription === null ? null : (
        <span
          id={trackId}
          data-testid="epic-playback-track"
          className={cn(
            "w-40 min-w-0 shrink text-xs leading-tight text-muted-foreground",
            TRACK_CLASS[placement],
          )}
        >
          <SoundtrackTitle
            key={track?.name}
            title={trackTitle ?? ""}
            paused={paused}
          />
          <span className="sr-only"> · </span>
          <span className={KIND_CLASS[placement]}>{trackKind}</span>
        </span>
      )}
      <PlaybackButton
        trackDescription={trackDescription}
        describedBy={describedBy}
        label="Previous track"
        testId="epic-playback-previous"
        icon={SkipBack}
        onClick={previousTrack}
        shortRowClassName={SKIP_CLASS[placement]}
      />
      <PlaybackButton
        trackDescription={trackDescription}
        describedBy={describedBy}
        label={paused ? "Play" : "Pause"}
        testId="epic-playback-toggle"
        icon={paused ? Play : Pause}
        onClick={paused ? playMusic : pauseMusic}
        // Play is the way back to the music, so it stays for as long as there is
        // a row.
        shortRowClassName={null}
      />
      <PlaybackButton
        trackDescription={trackDescription}
        describedBy={describedBy}
        label="Next track"
        testId="epic-playback-next"
        icon={SkipForward}
        onClick={nextTrack}
        shortRowClassName={SKIP_CLASS[placement]}
      />
    </div>
  );
}

function PlaybackButton(props: {
  readonly trackDescription: string | null;
  readonly describedBy: string | undefined;
  readonly label: string;
  readonly testId: string;
  readonly icon: LucideIcon;
  readonly onClick: () => void;
  /** Hides the button once its row is too short for it; `null` keeps it. */
  readonly shortRowClassName: string | null;
}): ReactNode {
  const { label, testId, icon: Icon, onClick } = props;
  return (
    <TooltipWrapper
      label={
        props.trackDescription === null
          ? label
          : `${label} · ${props.trackDescription}`
      }
      side="bottom"
      sideOffset={undefined}
      align="end"
    >
      <Button
        type="button"
        variant="muted"
        size="icon-xs"
        aria-label={label}
        aria-describedby={props.describedBy}
        data-testid={testId}
        onClick={onClick}
        className={props.shortRowClassName ?? undefined}
      >
        <Icon className="size-3.5" />
      </Button>
    </TooltipWrapper>
  );
}
