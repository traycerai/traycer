import {
  Fragment,
  memo,
  useCallback,
  useEffect,
  useRef,
  useState,
  type CSSProperties,
  type ReactNode,
  type RefObject,
} from "react";
import { useReducedMotion, type MotionValue } from "motion/react";
import * as m from "motion/react-m";
import {
  ArrowLeft,
  ArrowRight,
  ArrowUp,
  Bell,
  Bot,
  Check,
  ChevronDown,
  ChevronsUpDown,
  FileText,
  GitBranch,
  GitPullRequest,
  Globe,
  Globe2,
  History,
  ImagePlus,
  List,
  ListFilter,
  Menu,
  Mic,
  MoreHorizontal,
  MousePointer2,
  PanelLeft,
  Plus,
  RefreshCw,
  Search,
  Settings,
  ShieldOff,
  Split,
  SplitSquareHorizontal,
  SquareStack,
  StretchHorizontal,
  Terminal,
  UserCircle,
  UserPlus,
  X,
  type LucideIcon,
} from "lucide-react";
import { HarnessIcon } from "@/components/home/pickers/harness-icon";
import { BotMascot } from "@/components/task-bots/bot-mascot";
import { APP_HEADER_HEIGHT_CLASS } from "@/components/layout/header/app-header-height";
import { OnboardingBrowserPreview } from "@/components/onboarding/onboarding-browser-preview";
import { useIsMobileViewport } from "@/hooks/ui/use-mobile-viewport";
import { cn } from "@/lib/utils";
import {
  isDocumentVisible,
  subscribeDocumentVisibility,
} from "@/lib/dom/document-visibility";
import { useOnboardingHorizontalDrag } from "@/components/onboarding/use-onboarding-swipe";
import {
  DIORAMA_CHAPTERS,
  PHONE_SCENES,
  dioramaBeatAt,
  dioramaElapsedMs,
  phoneTurnReached,
  setDioramaPaused,
  stepDioramaChapter,
  type DioramaBeat,
  type DioramaChapter,
  type DioramaClock,
  type DioramaPanelId,
  type DioramaRegionId,
  type PhoneSceneBeat,
  type PhoneSpotlightId,
  type PhoneTurnStage,
} from "@/components/onboarding/onboarding-diorama-chapters";
import "./onboarding-diorama.css";

export function OnboardingWorkspaceIllustration(props: {
  /**
   * A forward throw on the last scene: the pager has nowhere left to go, so the
   * gesture belongs to the act above it.
   */
  readonly onPassLastScene: () => void;
}) {
  // Two different pictures, not one picture at two sizes. The phone shows the
  // real mobile app full-bleed at 1:1; the desktop shows its window on a stage.
  // VIEWPORT, not the installed app: a narrow window is a phone layout.
  const phone = useIsMobileViewport();
  if (phone)
    return <PhoneWalkthrough onPassLastScene={props.onPassLastScene} />;
  return <WorkspaceDiorama />;
}

/**
 * The clock both walkthroughs run on: one chapter at a time, advanced by a rAF
 * loop that reads elapsed time off `DioramaClock` rather than counting frames.
 * Typed to the two fields a chapter needs to be played, so the desktop
 * diorama's chapters and the phone's share it.
 */
interface DioramaTimeline {
  readonly durationMs: number;
  readonly beats: readonly { readonly atMs: number }[];
}

interface DioramaPlayback {
  /** The chapter's position, and the run counter that replays a re-pick. */
  readonly chapter: { readonly index: number; readonly run: number };
  readonly beatIndex: number;
  /** The viewer's preference: while it is on, nothing advances on its own. */
  readonly reducedMotion: boolean;
  readonly select: (index: number) => void;
  /** The strip's per-segment fill and button nodes, written by the loop. */
  readonly fills: RefObject<(HTMLSpanElement | null)[]>;
  readonly segments: RefObject<(HTMLButtonElement | null)[]>;
}

function useDioramaPlayback(
  chapters: readonly DioramaTimeline[],
): DioramaPlayback {
  const reducedMotion = useReducedMotion() === true;
  // One value so a segment click restarts the timer even when it names the
  // chapter that is already playing (a new object is a new dependency).
  const [chapter, setChapter] = useState({ index: 0, run: 0 });
  // A chapter is a timeline: "Open" moves its spotlight when the cursor stops
  // dragging and starts clicking, "Panels" moves it five more times.
  // The beat belongs to one chapter run, so storing the chapter beside it
  // derives the reset instead of writing state from the effect below.
  const [playhead, setPlayhead] = useState({ chapter, beat: 0 });
  const beatIndex = playhead.chapter === chapter ? playhead.beat : 0;
  const beatRef = useRef(0);
  const active = chapters[chapter.index] ?? chapters[0];
  const clock = useRef<DioramaClock>({ startedAt: 0, pausedAt: null });
  const fills = useRef<(HTMLSpanElement | null)[]>([]);
  const segments = useRef<(HTMLButtonElement | null)[]>([]);

  // The fills are written straight to the DOM: a state update per frame would
  // re-render the whole window tree to move one clip-path edge.
  const paint = useCallback((index: number, ratio: number) => {
    fills.current.forEach((fill, position) => {
      if (!fill) return;
      let remaining = 100;
      if (position < index) remaining = 0;
      else if (position === index) remaining = (1 - ratio) * 100;
      fill.style.clipPath = `inset(0 ${remaining}% 0 0)`;
    });
  }, []);

  const select = useCallback((index: number) => {
    setChapter((current) => ({ index, run: current.run + 1 }));
  }, []);

  // One rAF loop per chapter, reading elapsed time off the clock rather than
  // counting frames, so a pause is exact and a resume loses nothing.
  //
  // A desktop window a WebRTC video plane keeps rendering unseen still fires
  // rAF while minimised. Pause the clock AND cancel the pending frame on hide;
  // restart on show. Hover and focus do not pause.
  useEffect(() => {
    beatRef.current = 0;
    if (reducedMotion) {
      paint(chapter.index, 1);
      return;
    }
    const started = performance.now();
    clock.current = {
      startedAt: started,
      pausedAt: isDocumentVisible() ? null : started,
    };
    let frame = 0;
    const stopFrame = (): void => {
      if (frame === 0) return;
      cancelAnimationFrame(frame);
      frame = 0;
    };
    const tick = () => {
      if (!isDocumentVisible()) {
        frame = 0;
        return;
      }
      const elapsed = dioramaElapsedMs(clock.current, performance.now());
      const ratio = Math.min(1, elapsed / active.durationMs);
      paint(chapter.index, ratio);
      const nextBeat = dioramaBeatAt(active, elapsed);
      if (nextBeat !== beatRef.current) {
        beatRef.current = nextBeat;
        setPlayhead({ chapter, beat: nextBeat });
      }
      if (ratio === 1) {
        setChapter((current) => ({
          index: stepDioramaChapter(current.index, 1, chapters.length),
          run: current.run,
        }));
        return;
      }
      frame = requestAnimationFrame(tick);
    };
    const onVisibilityChange = (): void => {
      const hidden = !isDocumentVisible();
      clock.current = setDioramaPaused(
        clock.current,
        hidden,
        performance.now(),
      );
      if (hidden) {
        stopFrame();
        return;
      }
      if (frame === 0) {
        frame = requestAnimationFrame(tick);
      }
    };
    const stopVisibility = subscribeDocumentVisibility(onVisibilityChange);
    if (isDocumentVisible()) {
      frame = requestAnimationFrame(tick);
    }
    return () => {
      stopVisibility();
      stopFrame();
    };
  }, [chapter, active, chapters, reducedMotion, paint]);

  return { chapter, beatIndex, reducedMotion, select, fills, segments };
}

/**
 * The labelled strip under the scene: one segment per chapter, click to jump,
 * arrow keys to walk. The fill is written per frame by the playback loop.
 */
function DioramaChapterStrip(props: {
  readonly chapters: readonly {
    readonly id: string;
    readonly label: string;
    readonly caption: string;
  }[];
  readonly activeIndex: number;
  readonly playback: DioramaPlayback;
  /** The group's accessible name. */
  readonly label: string;
}) {
  const { chapters, activeIndex, playback, label } = props;
  return (
    <div className="diorama-chapters" role="group" aria-label={label}>
      {chapters.map((entry, index) => {
        const current = index === activeIndex;
        return (
          <button
            key={entry.id}
            ref={(node) => {
              playback.segments.current[index] = node;
            }}
            type="button"
            className="diorama-chapter"
            data-active={current}
            aria-pressed={current}
            aria-current={current ? "step" : undefined}
            tabIndex={current ? 0 : -1}
            onClick={() => {
              playback.select(index);
            }}
            onKeyDown={(event) => {
              if (event.key !== "ArrowLeft" && event.key !== "ArrowRight")
                return;
              event.preventDefault();
              const next = stepDioramaChapter(
                index,
                event.key === "ArrowRight" ? 1 : -1,
                chapters.length,
              );
              playback.select(next);
              playback.segments.current[next]?.focus();
            }}
          >
            <span className="diorama-chapter-track">
              <span
                ref={(node) => {
                  playback.fills.current[index] = node;
                }}
                className="diorama-chapter-fill"
              />
            </span>
            <span className="diorama-chapter-label">{entry.label}</span>
            <span className="diorama-chapter-caption">{entry.caption}</span>
          </button>
        );
      })}
    </div>
  );
}

function WorkspaceDiorama() {
  const playback = useDioramaPlayback(DIORAMA_CHAPTERS);
  const chapter = playback.chapter;
  const active = DIORAMA_CHAPTERS[chapter.index] ?? DIORAMA_CHAPTERS[0];
  const beat = active.beats[playback.beatIndex] ?? active.beats[0];

  return (
    <figure className="onboarding-workspace">
      <div
        className="diorama-scene"
        data-chapter={active.id}
        data-stage={beat.stage}
      >
        <div className="diorama-stage">
          <div className="diorama-frame">
            <DioramaWindow beat={beat} run={chapter.run} />
            {DIORAMA_CHAPTERS.map((entry, index) => (
              <DioramaCallout
                key={entry.id}
                chapter={entry}
                number={index + 1}
                active={index === chapter.index}
              />
            ))}
          </div>
        </div>
        <DioramaChapterStrip
          chapters={DIORAMA_CHAPTERS.map((entry) => ({
            id: entry.id,
            label: entry.label,
            caption: entry.title,
          }))}
          activeIndex={chapter.index}
          playback={playback}
          label="Workspace chapters"
        />
      </div>
      <figcaption className="sr-only">
        Switch between tasks in the list at the left. Drag sidebar items onto
        the canvas to tile them. Click a sidebar item to open it. Agents can
        work on the same browser page.
      </figcaption>
    </figure>
  );
}

function DioramaCallout(props: {
  readonly chapter: DioramaChapter;
  readonly number: number;
  readonly active: boolean;
}) {
  return (
    <div
      className="diorama-callout"
      data-place={props.chapter.place}
      data-active={props.active}
      aria-hidden="true"
      style={
        {
          "--diorama-pin-x": props.chapter.x,
          "--diorama-pin-y": props.chapter.y,
        } as CSSProperties
      }
    >
      <span className="diorama-connector" />
      <span className="diorama-pin">{props.number}</span>
      <span className="diorama-label">
        <span className="diorama-label-title">{props.chapter.title}</span>
        <span className="diorama-label-line">{props.chapter.line}</span>
      </span>
    </div>
  );
}

/** Regions outside the beat's spotlight fade back to .6. */
function dimOf(beat: DioramaBeat, id: DioramaRegionId): "true" | undefined {
  return beat.lit.includes(id) ? undefined : "true";
}

function ringOf(beat: DioramaBeat, id: DioramaRegionId): "true" | undefined {
  return beat.ring === id ? "true" : undefined;
}

/** The rail, in the real app's order, with the real app's icons. */
const DIORAMA_RAIL: readonly {
  readonly panel: DioramaPanelId;
  readonly icon: LucideIcon;
}[] = [
  { panel: "chats", icon: Bot },
  { panel: "terminals", icon: Terminal },
  { panel: "browsers", icon: Globe2 },
  { panel: "git", icon: GitBranch },
  { panel: "sharing", icon: UserPlus },
];

/** Names the mock's one bot, and so which mascot it wears. */
const DIORAMA_BOT_ID = "tour-bot";

/** The tab list's rows. The first is the task the window shows. */
const DIORAMA_TASKS: readonly string[] = [
  "Launch website",
  "Mobile app",
  "API cleanup",
];

function DioramaWindow(props: {
  readonly beat: DioramaBeat;
  readonly run: number;
}) {
  // `will-change: transform` is a rasterisation hint, not a style: it stays on
  // only for the entrance so Chromium re-rasters the text sharp afterwards.
  const [entered, setEntered] = useState(false);
  const beat = props.beat;
  const browsing = beat.stage === "browsing";
  const railSlot = Math.max(
    0,
    DIORAMA_RAIL.findIndex((item) => item.panel === beat.panel),
  );
  return (
    <div
      className="diorama-window font-sans text-foreground"
      data-entered={entered}
      aria-hidden="true"
      onAnimationEnd={(event) => {
        if (event.target === event.currentTarget) setEntered(true);
      }}
    >
      {/* Keyed so a jump replays the chapter from its first frame. The window
          itself stays mounted: its entrance belongs to the page's arrival, not
          to every segment click. */}
      <Fragment key={props.run}>
        <div className="relative grid min-h-0 flex-1 grid-cols-[17%_61%_22%]">
          <DioramaTabList beat={beat} />
          <div className="flex min-h-0 flex-col">
            {/* The canvas is inset from the window edge and pads its tiles, the
              way the real app gutters them - which is also what gives both
              spotlight rings room to draw outside the region they ring. */}
            <div
              className="relative m-1.5 min-h-0 flex-1 overflow-hidden rounded-lg border border-canvas-border bg-canvas p-1.5"
              data-region="canvas"
              data-dim={dimOf(beat, "canvas")}
              data-ring={ringOf(beat, "canvas")}
            >
              <div className="diorama-tiled grid h-full grid-cols-2 gap-1.5">
                <DioramaPane kind="chat" />
                {/* The drop puts "Launch plan" here; the click adds a second
                    tab beside it rather than replacing the tile. */}
                <div
                  className="diorama-tiled-drop relative min-h-0 rounded-md"
                  data-region="browser"
                  data-dim={dimOf(beat, "browser")}
                  data-ring={ringOf(beat, "browser")}
                >
                  <DioramaPaneChrome
                    tabs={
                      <>
                        <DioramaPaneTab
                          icon={
                            <FileText className="size-3.5 shrink-0 text-success-foreground" />
                          }
                          label="Launch plan"
                          active={!browsing}
                        />
                        {browsing ? (
                          <DioramaPaneTab
                            icon={<Globe className="size-3.5 shrink-0" />}
                            label="Website preview"
                            active
                          />
                        ) : null}
                      </>
                    }
                  >
                    <div className="diorama-face-stack min-h-0 flex-1">
                      <div
                        className="diorama-face bg-background"
                        data-active={!browsing}
                      >
                        <DioramaArtifactBody />
                      </div>
                      <div
                        className="diorama-face bg-background"
                        data-active={browsing}
                      >
                        <OnboardingBrowserPreview />
                      </div>
                    </div>
                  </DioramaPaneChrome>
                </div>
              </div>
              <div className="diorama-unsplit absolute inset-1.5">
                <DioramaPane kind="chat" />
              </div>
              <div className="diorama-drop-target pointer-events-none absolute inset-y-1.5 right-1.5 w-[48%] rounded-md border border-primary/50 bg-primary/10" />
            </div>
          </div>
          <aside className="flex min-h-0 flex-col border-l border-border bg-background">
            <div className="flex h-10 shrink-0 items-center gap-2 px-3 text-ui-sm">
              <span className="inline-flex size-5 shrink-0 items-center justify-center rounded bg-foreground/8 text-micro font-medium">
                LW
              </span>
              <span className="min-w-0 flex-1 truncate font-medium">
                {DIORAMA_TASKS[0]}
              </span>
              <MoreHorizontal className="size-4 shrink-0 text-muted-foreground" />
            </div>
            <div
              className="relative mx-1.5 flex h-10 shrink-0 items-stretch justify-around rounded-md px-3 py-0.75"
              data-region="rail"
              data-dim={dimOf(beat, "rail")}
              data-ring={ringOf(beat, "rail")}
            >
              {DIORAMA_RAIL.map(({ panel, icon: Icon }) => (
                <span
                  key={panel}
                  className="diorama-rail-item flex w-9 items-center justify-center"
                  data-active={panel === beat.panel}
                >
                  <Icon className="size-4" />
                </span>
              ))}
              {/* One underline for the whole rail, so it slides between tabs
                  instead of blinking out of one and into the next. */}
              <span className="pointer-events-none absolute inset-x-3 bottom-0.75 flex">
                <span
                  className="diorama-rail-underline flex w-1/5 justify-center"
                  style={{ "--diorama-rail-slot": railSlot } as CSSProperties}
                >
                  <span className="h-0.5 w-5 rounded-t bg-primary" />
                </span>
              </span>
              {/* The slot is a fifth of the rail, so one 100% step is one icon
                  at any window width. */}
              <span className="pointer-events-none absolute inset-x-3 top-1/2 flex">
                <span className="diorama-cursor diorama-rail-cursor flex w-1/5 justify-center">
                  <MousePointer2 className="ml-1 size-4 fill-foreground text-background drop-shadow-sm" />
                </span>
              </span>
            </div>
            <div className="diorama-face-stack min-h-0 flex-1">
              <div
                className="diorama-face bg-background"
                data-active={beat.panel === "chats"}
              >
                <SidebarSection
                  title="Bots"
                  icon={<Bot className="size-3.5" />}
                  beat={beat}
                  regionId="agents"
                >
                  <div className="mb-1 flex h-7 items-center gap-1.5 rounded-md px-2 text-ui-xs text-muted-foreground ring-1 ring-inset ring-border">
                    <Search className="size-3 shrink-0" />
                    <span className="min-w-0 truncate">
                      Search bots and messages…
                    </span>
                  </div>
                  <div className="diorama-sidebar-row bg-foreground/8">
                    <BotMascot
                      chatId={DIORAMA_BOT_ID}
                      appearance={null}
                      taskId={null}
                      size="xs"
                    />
                    <span className="min-w-0 truncate">Build the page</span>
                    <span className="ml-auto shrink-0 text-ui-xs text-muted-foreground">
                      2m
                    </span>
                  </div>
                </SidebarSection>
                <SidebarSection
                  title="Artifacts"
                  icon={<FileText className="size-3.5" />}
                  beat={beat}
                  regionId="artifacts"
                >
                  <div className="diorama-sidebar-row diorama-source-row">
                    <FileText className="size-3.5 text-success-foreground" />
                    <span>Launch plan</span>
                  </div>
                  <div className="diorama-sidebar-row">
                    <FileText className="size-3.5 text-muted-foreground" />
                    <span>Design notes</span>
                  </div>
                </SidebarSection>
              </div>
              <DioramaPanel
                id="terminals"
                beat={beat}
                title="Terminals"
                icon={<Terminal className="size-3.5" />}
                actions={<Plus className="size-3.5" />}
              >
                <div className="diorama-sidebar-row">
                  <Terminal className="size-3.5 text-muted-foreground/70" />
                  <span className="min-w-0 truncate">zsh · website</span>
                </div>
                <div className="diorama-sidebar-row bg-foreground/8">
                  <Terminal className="size-3.5 text-muted-foreground/70" />
                  <span className="min-w-0 truncate">bun dev</span>
                  <span className="ml-auto size-1.5 shrink-0 rounded-full bg-success" />
                </div>
              </DioramaPanel>
              <div
                className="diorama-face bg-background"
                data-active={beat.panel === "browsers"}
              >
                <SidebarSection
                  title="Browsers"
                  icon={<Globe2 className="size-3.5" />}
                  beat={beat}
                  regionId="browsers"
                >
                  <div className="diorama-sidebar-row diorama-browser-row">
                    <Globe className="size-3.5 text-muted-foreground" />
                    <span>Website preview</span>
                  </div>
                </SidebarSection>
              </div>
              <DioramaPanel
                id="git"
                beat={beat}
                title="Git Diff"
                icon={<GitBranch className="size-3.5" />}
                actions={
                  <>
                    <List className="size-3.5" />
                    <MoreHorizontal className="size-3.5" />
                  </>
                }
              >
                <div className="flex items-center gap-1.5 px-1 pb-1 text-ui-xs text-muted-foreground">
                  <span className="font-medium uppercase tracking-wide text-foreground/90">
                    Changes
                  </span>
                  <span className="tabular-nums">3 files</span>
                  <span className="ml-auto flex shrink-0 items-center gap-1 font-medium tabular-nums">
                    <span className="text-success-foreground">+128</span>
                    <span className="text-destructive">-34</span>
                  </span>
                </div>
                <DioramaGitRow
                  letter="M"
                  tone="warning"
                  name="page.tsx"
                  added="+42"
                  removed="-12"
                />
                <DioramaGitRow
                  letter="A"
                  tone="success"
                  name="hero.tsx"
                  added="+64"
                  removed={null}
                />
                <DioramaGitRow
                  letter="D"
                  tone="destructive"
                  name="legacy.css"
                  added={null}
                  removed="-18"
                />
                <div className="mt-2 border-t border-border/60 pt-2">
                  <DioramaPanelHeader
                    title="Pull Requests"
                    icon={<GitPullRequest className="size-3.5" />}
                    actions={null}
                  />
                </div>
                <div className="flex flex-col gap-1.5 rounded-md px-1.5 py-2">
                  <div className="flex min-w-0 items-center gap-1.5 text-ui-xs">
                    <span className="inline-flex shrink-0 items-center gap-1 rounded-full bg-success/10 px-1.5 py-0.5 tabular-nums">
                      <GitPullRequest className="size-3 text-success-foreground" />
                      #42
                    </span>
                    <span className="inline-flex min-w-0 items-center gap-1 rounded-full bg-success/10 px-1.5 py-0.5 tabular-nums">
                      <Check className="size-3 shrink-0 text-success-foreground" />
                      <span className="truncate">3 passed</span>
                    </span>
                  </div>
                  <span className="min-w-0 truncate text-ui-sm font-medium">
                    Launch page
                  </span>
                  <span className="flex min-w-0 items-center gap-1 font-mono text-ui-xs text-muted-foreground/80">
                    <GitBranch className="size-3 shrink-0" />
                    <span className="truncate">main ← launch-page</span>
                  </span>
                </div>
              </DioramaPanel>
              <DioramaPanel
                id="sharing"
                beat={beat}
                title="Sharing"
                icon={<UserPlus className="size-3.5" />}
                actions={<RefreshCw className="size-3.5" />}
              >
                <div className="diorama-sidebar-row">
                  <UserCircle className="size-3.5 text-muted-foreground" />
                  <span className="min-w-0 truncate">You</span>
                  <span className="ml-auto text-ui-xs text-muted-foreground">
                    Owner
                  </span>
                </div>
                <div className="diorama-sidebar-row text-muted-foreground">
                  <UserPlus className="size-3.5" />
                  <span className="min-w-0 truncate">Invite people</span>
                </div>
              </DioramaPanel>
            </div>
          </aside>
          <div className="diorama-cursor diorama-cursor--open pointer-events-none absolute">
            <MousePointer2 className="size-4 fill-foreground text-background drop-shadow-sm" />
          </div>
          <div className="diorama-drag pointer-events-none absolute">
            <span className="diorama-drag-card flex items-center gap-2 rounded-md bg-popover px-3 py-2 text-ui-sm text-popover-foreground shadow-lg ring-1 ring-border">
              <FileText className="size-4 text-success-foreground" />
              Launch plan
            </span>
            <MousePointer2 className="absolute -bottom-3 left-8 size-4 fill-foreground text-background drop-shadow-sm" />
          </div>
        </div>
        <div className="flex h-6 shrink-0 items-center gap-3 border-t border-border bg-background px-3 text-ui-xs text-muted-foreground">
          <HarnessIcon harnessId="claude" className="size-3" />
          <span>Claude Code</span>
          <span className="opacity-50">12% used</span>
          <span className="ml-auto">cpu 1% · procs 4</span>
        </div>
      </Fragment>
    </div>
  );
}

/**
 * The column at the window's left edge: the window's own controls, the fixed
 * rows, then one flat list of tabs, the first of them the task on screen.
 */
function DioramaTabList(props: { readonly beat: DioramaBeat }) {
  return (
    <div className="flex min-h-0 flex-col border-r border-border bg-canvas text-canvas-foreground">
      <div className="flex h-10 shrink-0 items-center justify-end gap-3 px-3 text-muted-foreground">
        <ArrowLeft className="size-4" />
        <ArrowRight className="size-4" />
        <Bell className="size-4" />
        <History className="size-4" />
        <PanelLeft className="size-4" />
      </div>
      <div className="mx-1.5 flex h-8 items-center gap-2 px-2 text-ui-sm">
        <Settings className="size-4 shrink-0 text-muted-foreground" />
        <span className="min-w-0 truncate">Settings</span>
      </div>
      <div className="mx-1.5 flex h-8 items-center gap-2 px-2 text-ui-sm">
        <History className="size-4 shrink-0 text-muted-foreground" />
        <span className="min-w-0 truncate">History</span>
      </div>
      {/* `ml-1.5` is the ring's room: this column's left edge is the window's
          own edge, which clips anything drawn outside it. */}
      <div
        className="diorama-task-tabs ml-1.5 mr-1 flex flex-col gap-0.5 rounded-md p-0.75"
        data-region="tabs"
        data-dim={dimOf(props.beat, "tabs")}
        data-ring={ringOf(props.beat, "tabs")}
      >
        <div className="flex h-7 items-center gap-1.5 px-2 text-ui-xs text-muted-foreground">
          <span className="truncate uppercase tracking-wide">Tabs</span>
          <span className="tabular-nums">{DIORAMA_TASKS.length}</span>
          <StretchHorizontal className="ml-auto size-3.5 shrink-0" />
          <Plus className="size-3.5 shrink-0" />
        </div>
        {DIORAMA_TASKS.map((label, index) => (
          <div
            key={label}
            className={cn(
              "flex h-8 min-w-0 items-center gap-2 rounded-lg px-2 text-ui-sm font-medium",
              index === 0
                ? "diorama-active-tab bg-foreground/16"
                : "text-muted-foreground",
            )}
          >
            <span className="min-w-0 flex-1 truncate">{label}</span>
            {index === 0 ? (
              <span className="shrink-0 text-ui-xs font-normal text-muted-foreground">
                2m
              </span>
            ) : null}
          </div>
        ))}
      </div>
      <div className="mt-auto flex h-11 shrink-0 items-center gap-2 px-3">
        <UserCircle className="size-5 shrink-0 text-muted-foreground" />
        <span className="flex min-w-0 flex-col leading-tight">
          <span className="truncate text-ui-sm">You</span>
          <span className="truncate text-ui-xs text-muted-foreground">
            My Mac
          </span>
        </span>
        <ChevronsUpDown className="ml-auto size-3.5 shrink-0 text-muted-foreground" />
      </div>
    </div>
  );
}

/** The phone's spotlight, on the same attribute contract as the diorama's. */
function phoneRingOf(
  beat: PhoneSceneBeat,
  id: PhoneSpotlightId,
): "true" | undefined {
  return beat.spotlight === id ? "true" : undefined;
}

/** A revealed block's attribute, so the CSS selector stays one flat rule. */
function shownAt(
  turn: PhoneTurnStage,
  stage: PhoneTurnStage,
): "true" | "false" {
  return phoneTurnReached(turn, stage) ? "true" : "false";
}

/** The reply, one clause per streamed block. */
const PHONE_REPLY_CLAUSES: readonly string[] = [
  "I read the plan first,",
  "then build the page",
  "section by section.",
];

/**
 * Act 1 on a phone: three full-bleed scenes of the real mobile app at 1:1.
 *
 * NOT A PHONE INSIDE THE PHONE. The version this replaced drew a 222pt-wide
 * bezel in the middle of a 393pt screen, so a quarter of the act was a picture
 * of the device the viewer was already holding and the app inside it was too
 * small to read. Here the scene IS the app's own geometry - a real 40pt header,
 * real 44pt rows, real 16pt type - cropped by the region it has rather than
 * scaled down to fit it.
 *
 * All three surfaces stay mounted and the beat says which is on top, so a scene
 * change is a surface travelling rather than a subtree mounting. Nothing is
 * keyed on the scene either: every reveal is an attribute transition, which is
 * what lets a dot tapped mid-reply retarget instead of restarting from frame
 * one.
 */
function PhoneWalkthrough(props: { readonly onPassLastScene: () => void }) {
  const playback = useDioramaPlayback(PHONE_SCENES);
  const chapter = playback.chapter;
  const scene = PHONE_SCENES[chapter.index] ?? PHONE_SCENES[0];
  // A still frame shows the scene's LAST beat: nothing advances under reduced
  // motion, and two of the three scenes open on the control being pressed
  // rather than on what pressing it does - a Menu scene frozen on its first
  // beat would never show the drawer at all.
  const beatIndex = playback.reducedMotion
    ? scene.beats.length - 1
    : playback.beatIndex;
  const beat = scene.beats[beatIndex] ?? scene.beats[0];
  const pagerRef = useRef<HTMLDivElement | null>(null);
  const sceneOffset = useOnboardingHorizontalDrag(pagerRef, {
    enabled: true,
    canCommit: (direction) =>
      direction === "forward"
        ? chapter.index < PHONE_SCENES.length - 1
        : chapter.index > 0,
    onCommit: (direction) => {
      playback.select(
        stepDioramaChapter(
          chapter.index,
          direction === "forward" ? 1 : -1,
          PHONE_SCENES.length,
        ),
      );
    },
    // Thrown forward off the last scene: the pager is done, the act is not.
    onRefused: (direction) => {
      if (direction === "forward") props.onPassLastScene();
    },
    respectsEdgeZones: false,
    yieldsToNestedPager: false,
  });

  return (
    <figure className="onboarding-workspace onboarding-workspace--phone">
      {/* The gesture surface is the whole act, the moving part is the scene:
          a caption that slid with the finger would be chrome pretending to be
          content. `data-onboarding-pager` is what makes the act layer above
          stand aside for this one. */}
      <div
        ref={pagerRef}
        data-onboarding-pager="scenes"
        className="diorama-phone-pager"
      >
        <PhoneScene beat={beat} offset={sceneOffset} />
      </div>
      <figcaption className="diorama-phone-caption">
        <p key={scene.id} className="diorama-phone-caption-line">
          {scene.caption}
        </p>
        <div
          className="diorama-phone-dots"
          role="group"
          aria-label="Phone walkthrough scenes"
        >
          {PHONE_SCENES.map((entry, index) => {
            const current = index === chapter.index;
            return (
              <button
                key={entry.id}
                ref={(node) => {
                  playback.segments.current[index] = node;
                }}
                type="button"
                className="diorama-phone-dot"
                data-active={current}
                aria-current={current ? "true" : undefined}
                aria-label={`${entry.label}, scene ${index + 1} of ${PHONE_SCENES.length}`}
                onClick={() => {
                  playback.select(index);
                }}
                onKeyDown={(event) => {
                  if (event.key !== "ArrowLeft" && event.key !== "ArrowRight")
                    return;
                  event.preventDefault();
                  const next = stepDioramaChapter(
                    index,
                    event.key === "ArrowRight" ? 1 : -1,
                    PHONE_SCENES.length,
                  );
                  playback.select(next);
                  playback.segments.current[next]?.focus();
                }}
              >
                <span aria-hidden="true" className="diorama-phone-dot-mark" />
              </button>
            );
          })}
        </div>
      </figcaption>
    </figure>
  );
}

/**
 * The app, life-size. One page element carries both the surface and the turn,
 * so every reveal below is a transition off an attribute this element already
 * has - no keyframe chain to rewind, nothing to remount.
 */
function PhoneScene(props: {
  readonly beat: PhoneSceneBeat;
  readonly offset: MotionValue<number>;
}) {
  const beat = props.beat;
  return (
    <m.div
      aria-hidden="true"
      className="diorama-phone"
      style={{ x: props.offset }}
    >
      <div
        className="diorama-phone-page font-sans text-foreground"
        data-surface={beat.surface}
      >
        <header
          className={cn(
            APP_HEADER_HEIGHT_CLASS,
            "flex shrink-0 items-center gap-0.5 border-b border-border bg-background px-1.5",
          )}
        >
          <span
            className="diorama-phone-glyph"
            data-ring={phoneRingOf(beat, "menu-trigger")}
          >
            <Menu className="size-5" />
          </span>
          <span className="min-w-0 flex-1 truncate px-1 text-ui-sm font-medium">
            Launch website
          </span>
          <span className="diorama-phone-glyph">
            <Bell className="size-5 text-muted-foreground" />
          </span>
          <span
            className="diorama-phone-glyph"
            data-ring={phoneRingOf(beat, "tab-trigger")}
          >
            <SquareStack className="size-5" />
          </span>
        </header>
        <PhoneThread turn={beat.turn} />
        <PhoneComposer />
        {/* One scrim for both surfaces: whichever is up dims the task behind
            it, exactly as the app's own drawer and sheet do. */}
        <span className="diorama-phone-scrim" />
        <div
          className="diorama-phone-drawer absolute inset-y-0 left-0 z-10 flex w-[78%] flex-col border-r border-border bg-popover text-popover-foreground shadow-2xl"
          data-ring={phoneRingOf(beat, "drawer")}
        >
          <div className="flex h-11 shrink-0 items-center px-4 text-ui-sm font-medium text-muted-foreground">
            Tasks
          </div>
          {DIORAMA_TASKS.map((task, index) => (
            <div
              key={task}
              className={cn(
                "mx-2 flex min-h-11 items-center gap-3 rounded-xl px-3 text-ui",
                index === 0 && "bg-foreground/8",
              )}
            >
              <span className="min-w-0 flex-1 truncate">{task}</span>
            </div>
          ))}
          <div className="mx-2 mt-1 flex min-h-11 items-center gap-3 px-3 text-ui text-muted-foreground">
            <Plus className="size-5 shrink-0" />
            New task
          </div>
        </div>
        <div
          className="diorama-phone-sheet absolute inset-x-0 bottom-0 z-10 rounded-t-2xl border-t border-border bg-popover pb-9 text-popover-foreground shadow-2xl"
          data-ring={phoneRingOf(beat, "switcher")}
        >
          <div className="mx-auto mb-3 mt-2.5 h-1 w-9 rounded-full bg-foreground/20" />
          <div className="mb-2 flex items-center gap-4 border-b border-border px-4 pb-2.5 text-ui-sm text-muted-foreground">
            <span className="font-medium text-foreground">Terminals</span>
            <span>Browsers</span>
            <span>Artifacts</span>
          </div>
          <div className="mx-2 flex min-h-11 items-center gap-3 rounded-xl bg-foreground/8 px-3 text-ui">
            <Terminal className="size-5 shrink-0 text-muted-foreground" />
            <span className="min-w-0 flex-1 truncate">bun dev</span>
          </div>
          <div className="mx-2 flex min-h-11 items-center gap-3 rounded-xl px-3 text-ui">
            <Terminal className="size-5 shrink-0 text-muted-foreground" />
            <span className="min-w-0 flex-1 truncate">zsh · website</span>
          </div>
        </div>
      </div>
    </m.div>
  );
}

/**
 * The turn. The ask is there from the first beat; the reply's clauses, the tool
 * row and the closing line each appear once the turn has reached their stage,
 * which is what makes the Task scene a sequence instead of a four-second hold
 * on a frame nothing happens in.
 */
function PhoneThread(props: { readonly turn: PhoneTurnStage }) {
  const turn = props.turn;
  return (
    <div className="flex min-h-0 flex-1 flex-col justify-end gap-3 px-4 pb-2 pt-4">
      <p className="ml-auto max-w-[82%] rounded-2xl rounded-br-md bg-foreground/8 px-3.5 py-2 text-ui">
        Build the page from the launch plan.
      </p>
      <div className="flex items-center gap-2 text-ui-sm">
        <HarnessIcon harnessId="claude" className="size-4" />
        <span className="font-medium">Claude Code</span>
      </div>
      <p className="text-ui leading-relaxed">
        {PHONE_REPLY_CLAUSES.map((clause, index) => (
          // Curated copy; a clause is unique within one reply.
          <Fragment key={clause}>
            {index === 0 ? null : " "}
            <span
              className="diorama-phone-reveal inline-block"
              data-shown={shownAt(turn, "answering")}
              data-stagger={index}
            >
              {clause}
            </span>
          </Fragment>
        ))}
      </p>
      <div
        className="diorama-phone-reveal flex items-center gap-2 self-start rounded-xl border border-border px-3 py-2 text-ui-sm text-muted-foreground"
        data-shown={shownAt(turn, "reading")}
      >
        <FileText className="size-4 shrink-0" />
        Read launch plan
        {phoneTurnReached(turn, "answered") ? (
          <Check className="size-4 shrink-0 text-success-foreground" />
        ) : null}
      </div>
      <p
        className="diorama-phone-reveal text-ui leading-relaxed"
        data-shown={shownAt(turn, "answered")}
      >
        The page is ready to preview.
      </p>
    </div>
  );
}

/** The composer, pinned where it is pinned in the app. */
function PhoneComposer() {
  return (
    <div className="shrink-0 px-3 pb-3 pt-1">
      <div className="rounded-2xl bg-foreground/3 ring-1 ring-inset ring-border">
        <p className="px-4 pb-1 pt-3 text-ui text-muted-foreground">
          Ask anything
        </p>
        <div className="flex items-center gap-1 px-2 pb-2 text-muted-foreground">
          <span className="inline-flex size-9 shrink-0 items-center justify-center rounded-full">
            <ImagePlus className="size-5" />
          </span>
          <span className="inline-flex min-w-0 items-center gap-1.5 rounded-full px-2 py-1 text-ui-sm">
            <HarnessIcon harnessId="claude" className="size-4 shrink-0" />
            <span className="min-w-0 truncate">Sonnet 5.6</span>
          </span>
          <span className="ml-auto inline-flex size-9 shrink-0 items-center justify-center rounded-full">
            <Mic className="size-5" />
          </span>
          <span className="inline-flex size-9 shrink-0 items-center justify-center rounded-full bg-foreground/8">
            <ArrowUp className="size-5" />
          </span>
        </div>
      </div>
    </div>
  );
}

function SidebarSection(props: {
  readonly title: string;
  readonly icon: ReactNode;
  readonly beat: DioramaBeat;
  readonly regionId: DioramaRegionId;
  readonly children: ReactNode;
}) {
  // `mx-1.5` is the spotlight ring's room: without it this row's right edge is
  // the window's own edge, which clips anything drawn outside it.
  return (
    <div
      className="mx-1.5 min-h-0 flex-1 rounded-md border-b border-border/60 px-2 pt-2"
      data-region={props.regionId}
      data-dim={dimOf(props.beat, props.regionId)}
      data-ring={ringOf(props.beat, props.regionId)}
    >
      <DioramaPanelHeader
        title={props.title}
        icon={props.icon}
        actions={
          <>
            <Plus className="size-3.5" />
            <MoreHorizontal className="size-3.5" />
            <ListFilter className="size-3.5" />
          </>
        }
      />
      {props.children}
    </div>
  );
}

/** The one header row every panel wears: tiny, tracked, uppercase, muted. */
function DioramaPanelHeader(props: {
  readonly title: string;
  readonly icon: ReactNode;
  readonly actions: ReactNode;
}) {
  return (
    <div className="flex h-8 shrink-0 items-center gap-1.5 px-1 text-ui-xs text-muted-foreground">
      <ChevronDown className="size-3 shrink-0" />
      {props.icon}
      <span className="min-w-0 flex-1 truncate uppercase tracking-wide">
        {props.title}
      </span>
      {props.actions}
    </div>
  );
}

/**
 * A rail panel with one section of its own. Every panel shares one grid cell, so a switch is a
 * crossfade in place - nothing mounts, unmounts or moves.
 */
function DioramaPanel(props: {
  readonly id: DioramaPanelId;
  readonly beat: DioramaBeat;
  readonly title: string;
  readonly icon: ReactNode;
  readonly actions: ReactNode;
  readonly children: ReactNode;
}) {
  return (
    <div
      className="diorama-face mx-1.5 bg-background px-2 pt-2"
      data-active={props.id === props.beat.panel}
    >
      <DioramaPanelHeader
        title={props.title}
        icon={props.icon}
        actions={props.actions}
      />
      {props.children}
    </div>
  );
}

function DioramaGitRow(props: {
  readonly letter: string;
  readonly tone: "success" | "warning" | "destructive";
  readonly name: string;
  readonly added: string | null;
  readonly removed: string | null;
}) {
  return (
    <div className="flex min-h-6 items-center gap-1.5 rounded-md px-1 py-0.5 text-ui-sm">
      <span
        className={cn(
          "inline-flex h-4 min-w-4 shrink-0 items-center justify-center rounded px-1 text-micro font-bold",
          props.tone === "success" && "bg-success/10 text-success-foreground",
          props.tone === "warning" && "bg-warning/10 text-warning-foreground",
          // `destructive-foreground` is for text on a SOLID fill; on a tint
          // the red-text spelling is the one with verified contrast.
          props.tone === "destructive" && "bg-destructive/10 text-destructive",
        )}
      >
        {props.letter}
      </span>
      <FileText className="size-3.5 shrink-0 text-muted-foreground/70" />
      <span className="min-w-0 flex-1 truncate">{props.name}</span>
      {props.added ? (
        <span className="shrink-0 text-ui-xs font-medium tabular-nums text-success-foreground">
          {props.added}
        </span>
      ) : null}
      {props.removed ? (
        <span className="shrink-0 text-ui-xs font-medium tabular-nums text-destructive">
          {props.removed}
        </span>
      ) : null}
    </div>
  );
}

/** The pane shell: one tab strip, its trailing controls, and a body. */
function DioramaPaneChrome(props: {
  readonly tabs: ReactNode;
  readonly children: ReactNode;
}) {
  return (
    <div className="flex h-full min-w-0 flex-col overflow-hidden rounded-md bg-background">
      <div className="diorama-pane-tabs flex h-9 shrink-0 items-stretch border-b border-canvas-border/70 bg-canvas">
        {props.tabs}
        <div className="ml-auto flex items-center gap-3 px-2 text-muted-foreground">
          <SplitSquareHorizontal className="size-4" />
          <X className="size-4" />
        </div>
      </div>
      {props.children}
    </div>
  );
}

function DioramaPaneTab(props: {
  readonly icon: ReactNode;
  readonly label: string;
  readonly active: boolean;
}) {
  return (
    <div
      className="diorama-pane-tab relative flex min-w-0 items-center gap-1.5 border-r border-canvas-border/70 px-3 text-ui-sm"
      data-active={props.active}
    >
      <span className="diorama-pane-tab-bar absolute inset-x-0 top-0 h-0.5 bg-primary" />
      {props.icon}
      <span className="truncate">{props.label}</span>
      <X className="ml-2 size-3 shrink-0 text-muted-foreground" />
    </div>
  );
}

/**
 * Memoised because a beat change re-renders the window: the panes read nothing
 * from the beat, and reconciling them six times a chapter buys nothing.
 */
const DioramaPane = memo(function DioramaPane(props: {
  readonly kind: "chat" | "artifact";
}) {
  const chat = props.kind === "chat";
  return (
    <DioramaPaneChrome
      tabs={
        <DioramaPaneTab
          icon={
            chat ? (
              <BotMascot
                chatId={DIORAMA_BOT_ID}
                appearance={null}
                taskId={null}
                size="xs"
              />
            ) : (
              <FileText className="size-3.5 shrink-0 text-success-foreground" />
            )
          }
          label={chat ? "Build the page" : "Launch plan"}
          active
        />
      }
    >
      {chat ? (
        <>
          <div className="flex min-h-0 flex-1 flex-col justify-end gap-3 overflow-hidden p-4 text-ui-sm leading-relaxed">
            <p className="diorama-chat-prompt ml-auto max-w-[90%] rounded-lg border border-border bg-foreground/5 px-3 py-1.5">
              Build the page from the launch plan.
            </p>
            <div className="flex items-center gap-2">
              <HarnessIcon harnessId="claude" className="size-4" />
              <span className="font-medium">Claude Code</span>
            </div>
            <p className="diorama-chat-reply">
              I’ll build the portfolio from the plan.
            </p>
            {/* The turn's supporting detail, dropped by the shortest panes
                (`@container diorama-window (height < 480px)`): a bottom-anchored
                pane pushes the user's own message out of the top before it
                drops anything else, and the message is half of what the chapter
                is showing. */}
            <div className="diorama-chat-aside flex items-center gap-2 rounded-md border border-border px-3 py-1.5 text-ui-xs text-muted-foreground">
              <ChevronDown className="size-3" />
              <FileText className="size-3" />
              Read Launch plan
            </div>
            <p className="diorama-chat-aside">The page is ready to preview.</p>
          </div>
          <DioramaComposer />
        </>
      ) : (
        <DioramaArtifactBody />
      )}
    </DioramaPaneChrome>
  );
});

const DioramaArtifactBody = memo(function DioramaArtifactBody() {
  return (
    <article className="min-h-0 flex-1 overflow-hidden p-6 text-ui-sm leading-relaxed">
      <h2 className="mb-6 text-xl font-semibold">Launch plan</h2>
      <h3 className="mb-2 font-medium">Portfolio website</h3>
      <p className="mb-6 text-muted-foreground">
        Selected projects and a way to get in touch.
      </p>
      <h3 className="mb-3 font-medium">Page sections</h3>
      <ul className="list-disc space-y-3 pl-4 text-muted-foreground">
        <li>Work</li>
        <li>About</li>
        <li>Contact</li>
      </ul>
    </article>
  );
});

function DioramaComposer() {
  return (
    <div className="mt-auto w-full shrink-0 bg-canvas px-4 pb-3 pt-3">
      <div className="@container mx-auto flex max-w-3xl flex-col gap-2">
        <div className="rounded-lg bg-foreground/3 ring-1 ring-inset ring-border">
          <div className="px-4 pt-3">
            <p className="min-h-9 text-ui leading-relaxed text-muted-foreground">
              <span className="@max-lg:hidden">
                Ask anything, @tag files/folder, or use / to show available
                commands
              </span>
              <span className="hidden @max-lg:inline">Ask anything…</span>
            </p>
          </div>
          <div className="grid min-w-0 grid-cols-[minmax(0,1fr)_minmax(0,1fr)] items-center gap-x-2 gap-y-1.5 px-2.5 pb-2 pt-0.5 text-ui-sm text-muted-foreground">
            <div className="flex min-w-0 items-center gap-1">
              <span className="inline-flex size-8 shrink-0 items-center justify-center rounded-full">
                <ImagePlus className="size-4" />
              </span>
              <span className="inline-flex min-w-0 items-center gap-2 rounded-md px-1.5 py-1">
                <ShieldOff className="size-4 shrink-0" />
                <span className="truncate whitespace-nowrap @max-lg:hidden">
                  Full access
                </span>
                <ChevronDown className="size-3.5 shrink-0 @max-lg:hidden" />
              </span>
            </div>
            <div className="flex min-w-0 items-center justify-end gap-1">
              <span className="inline-flex min-w-0 items-center gap-2 rounded-md px-1.5 py-1 @max-lg:size-8 @max-lg:justify-center @max-lg:px-0">
                <HarnessIcon harnessId="claude" />
                <span className="truncate whitespace-nowrap @max-lg:hidden">
                  Sonnet 5.6
                </span>
                <span className="text-muted-foreground/70 @max-lg:hidden">
                  ·
                </span>
                <span className="shrink-0 @max-lg:hidden">High</span>
                <ChevronDown className="size-3.5 shrink-0 @max-lg:hidden" />
              </span>
              <span className="inline-flex size-8 shrink-0 items-center justify-center rounded-full">
                <Mic className="size-4" />
              </span>
              <span className="inline-flex size-8 shrink-0 items-center justify-center rounded-full bg-foreground/8 opacity-50">
                <ArrowUp className="size-4" />
              </span>
            </div>
          </div>
        </div>
        <div className="flex min-w-0 items-center gap-2 overflow-hidden text-ui-sm text-muted-foreground">
          <span className="inline-flex h-6 max-w-[50%] shrink-0 items-center gap-1.5 rounded-lg px-1.5 font-medium">
            <span className="min-w-0 truncate">My Mac</span>
            <ChevronDown className="size-3.5 shrink-0" />
          </span>
          <span className="inline-flex min-w-0 items-center gap-2 rounded-md px-1.5 py-1 opacity-70">
            <Split className="size-3.5 shrink-0 rotate-90" />
            <span className="min-w-0 truncate">website</span>
            <span className="shrink-0 text-lg leading-none text-current/70">
              ·
            </span>
            <span className="min-w-0 truncate">launch-page</span>
            <ChevronDown className="size-3.5 shrink-0" />
          </span>
        </div>
      </div>
    </div>
  );
}
