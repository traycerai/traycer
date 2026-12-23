import { useLayoutEditorStore } from "@/stores/layout/layout-editor-store";
import { cancelActiveDockPanelResize } from "@/components/chat/chat-dock-panel-resize";
import { useEpicDndStore } from "@/components/epic-canvas/dnd/dnd-store";
import { cn } from "@/lib/utils";
import {
  use,
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
  type RefObject,
} from "react";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import {
  chatDockKey,
  useChatDockOpenStore,
} from "@/stores/chats/chat-dock-open-store";
import * as m from "motion/react-m";
import {
  Bot,
  Box,
  FileDiff,
  GitPullRequest,
  ListChecks,
  Target,
  type LucideIcon,
} from "lucide-react";
import { MessageSquareClock } from "@/components/notifications/message-square-clock";
import {
  ChatDockChipArrival,
  ChatDockChipPulseMemory,
  ChatDockCompactChip,
} from "@/components/chat/chat-dock-compact-chip";
import {
  CHAT_DOCK_SECTION_NAME,
  type ChatDockPanel,
} from "@/lib/chat/chat-dock-sections";
import { LAYOUT_CLUSTER_ATTRIBUTE } from "@/components/layout-editor/canvas/region-drag";
import { LayoutClusterContextMenu } from "@/components/layout-editor/region-quick-verbs";
import { useMotionEnabled } from "@/lib/animation/use-motion-enabled";
import {
  STATUS_ANIMATION_PULSE_CADENCE_MS,
  useStatusAnimation,
} from "@/lib/animation/status-animation-clock";
import {
  ChatDockCompactStripContext,
  ChatDockPhoneLineContext,
  chatDockPillClass,
  CHIP_NOUN_ROW_CLASS,
  chipTextClass,
  useChatDockCompactStrip,
  type ChatDockPhoneLine,
  type ChatDockCompactChipGlyph,
  type ChatDockCompactChipModel,
  type ChatDockCompactStripValue,
  type ChatDockLineSection,
  type ChatDockPillJoin,
} from "@/components/chat/chat-dock-compact-context";

export type {
  ChatDockCompactChipGlyph,
  ChatDockCompactChipModel,
  ChatDockCompactStripValue,
} from "@/components/chat/chat-dock-compact-context";

export function ChatDockCompactStripProvider(props: {
  /** `null` is "no dock on this surface", the context's own resting value. */
  readonly value: ChatDockCompactStripValue | null;
  readonly children: ReactNode;
}): ReactNode {
  return (
    <ChatDockCompactStripContext.Provider value={props.value}>
      {props.children}
    </ChatDockCompactStripContext.Provider>
  );
}

const GLYPH_ICONS: Readonly<Record<ChatDockCompactChipGlyph, LucideIcon>> = {
  filesChanged: FileDiff,
  pullRequests: GitPullRequest,
  activeAgents: Bot,
  // The section's own mark, resting and working alike - the same
  // chat-with-a-clock `StatusGlyph` draws for background-only
  // activity elsewhere. Never a per-kind icon and never a pause: what the rows
  // are is the panel's to draw, and whether a shell is held is stated in this
  // chip's sentence.
  background: MessageSquareClock,
  // The box a sandbox is drawn as wherever the app lists hosts (`HostGlyph`).
  sandboxes: Box,
  // The todo's own mark, the one its full row's header already prints beside
  // the count: a pill and the row it folds have to be recognisable as the same
  // member.
  todo: ListChecks,
  // The mark the Goal row prints beside its name.
  goal: Target,
};

/**
 * One sweep a second - slow enough to read as breathing rather than blinking on
 * a 14px mark, and the cadence the rest of the window's live indicators keep.
 */
const GLYPH_SHIMMER_CYCLE_MS = 1000;

/**
 * The dimmest the glyph gets. Far enough down to read as motion at this size,
 * far enough from zero that the icon never blinks OUT - it is the only thing
 * saying which section the chip stands for, so it stays legible at every point
 * of the sweep.
 */
const GLYPH_SHIMMER_TROUGH_OPACITY = 0.35;

/**
 * The sweep: brightest at the top of the cycle, dimmest at its midpoint, on a
 * cosine so neither end is a corner.
 */
function glyphShimmerOpacity(elapsedMs: number): number {
  const phase = (elapsedMs / GLYPH_SHIMMER_CYCLE_MS) % 1;
  const dip = (1 - Math.cos(phase * 2 * Math.PI)) / 2;
  return 1 - (1 - GLYPH_SHIMMER_TROUGH_OPACITY) * dip;
}

/**
 * The lit glyph itself, shimmering on the shared status clock.
 *
 * The animated element is the lucide `<svg>` itself, with no wrapper of its
 * own: the sweep is the only thing drawn on top of the icon now, so there is
 * nothing for a box around it to hold. `useStatusAnimation` takes an SVG ref
 * for exactly this.
 *
 * Reduced motion needs no rule here. The hook never subscribes under the
 * preference and clears the inline `opacity` the moment it turns on, so the
 * glyph holds at the full `text-primary` its class gives it - tone intact,
 * sweep gone - and the chip still says "running" in the tone it shares with
 * its count.
 */
function ShimmeringGlyph(props: { readonly icon: LucideIcon }) {
  const write = useCallback((element: SVGSVGElement, elapsedMs: number) => {
    element.style.opacity = glyphShimmerOpacity(elapsedMs).toFixed(3);
  }, []);
  const clear = useCallback((element: SVGSVGElement) => {
    element.style.opacity = "";
  }, []);
  const ref = useStatusAnimation(
    write,
    clear,
    STATUS_ANIMATION_PULSE_CADENCE_MS,
  );
  const Icon = props.icon;
  return (
    <Icon
      ref={ref}
      data-chip-glyph-shimmer
      className="size-3.5 shrink-0 text-primary"
      aria-hidden
    />
  );
}

/**
 * The section's icon, lit while its section is busy.
 *
 * Activity is carried BY the icon rather than by a glyph that replaces it: the
 * icon is the only thing saying which section a chip stands for, and swapping
 * it for a spinner made two busy chips read as one repeated thing.
 *
 * The glyph says it twice over - `text-primary` displacing the chip's muted
 * inherit, and a shimmer sweeping that tone. The text beside it turns
 * `primary` too, in `ChatDockCompactChip`.
 * Nothing is drawn ON the glyph: at this size a mark over its corner hides
 * which section it is.
 *
 * The shimmer is clock-driven rather than a CSS `animation` - the always-on
 * indicator rule `status-animation-clock.ts` and `index.css` both record. It
 * does not subscribe under reduced motion, where the glyph simply holds its
 * full tone; the tones are unconditional, so the reduced-motion chip still
 * says "running" with no media query of its own.
 *
 * `data-chip-glyph-shimmer` on the glyph is the hook for the suites that pin
 * this; a resting chip renders the bare icon without it.
 */
function ChipGlyph(props: {
  readonly glyph: ChatDockCompactChipGlyph;
  readonly working: boolean;
}) {
  return (
    <ChatDockChipIcon icon={GLYPH_ICONS[props.glyph]} working={props.working} />
  );
}

/**
 * A chip's icon, lit and shimmering while what it counts is in flight: the
 * treatment {@link ChipGlyph} gives a section's glyph, for a chip in the row
 * that is not a dock section (a bot's chat's workers chip).
 */
export function ChatDockChipIcon(props: {
  readonly icon: LucideIcon;
  readonly working: boolean;
}) {
  const Icon = props.icon;
  if (!props.working) {
    return <Icon className="size-3.5 shrink-0" aria-hidden />;
  }
  return <ShimmeringGlyph icon={Icon} />;
}

/**
 * A pill arriving, in the values the rest of the window already keeps: the
 * leader badge's 140ms `easeOut`.
 *
 * `0.96` rather than `0` because a pill that grows from nothing reads as a
 * thing being BUILT beside the input; 4% is the smallest amount that still
 * says "this was not here a moment ago" while the pill stays the same object
 * throughout. Only `transform` and `opacity` move, so nothing here reflows the
 * composer underneath.
 *
 * Arrival only. A leaving pill goes in the frame it was removed in, and that
 * is deliberate (staging round 4): an exit animation needs `AnimatePresence`
 * to hold the element in the document, and a pill whose section came back
 * before every exit in its batch had finished was revived as that same node,
 * in flow, at the exit's `opacity: 0` - an invisible pill holding its width
 * and pushing the pills after it off the composer's left edge. A pill that
 * mounts fresh every time it arrives cannot be revived half-gone.
 */
const PILL_HIDDEN = { opacity: 0, scale: 0.96 } as const;
const PILL_SHOWN = { opacity: 1, scale: 1 } as const;
const PILL_ENTER_TRANSITION = { duration: 0.14, ease: "easeOut" } as const;

/**
 * One pill, and the element the Customize editor knows it by.
 *
 * The region marking is on the INNER span rather than on the animated one: the
 * drag's own transforms are written there, the arrival's on its parent, and
 * they compose rather than fight. Nothing arrives mid-drag anyway - a drag
 * reorders the members that are there - so the two never run on the same
 * element at the same time.
 */
function ChatDockCompactPill(props: {
  readonly chip: ChatDockCompactChipModel;
  readonly wordsShown: boolean;
  readonly editing: boolean;
  readonly expanded: boolean;
  readonly controls: string | null;
  readonly onToggle: () => void;
}): ReactNode {
  // Destructured before it reaches a `ref=`: `react-hooks/refs` reads a ref
  // callback taken off a props BAG as a ref access during render.
  const { hotspotRef, text, words } = props.chip;
  const name = CHAT_DOCK_SECTION_NAME[props.chip.section];
  const noun = props.wordsShown && words !== undefined ? name : null;
  return (
    <span
      // `contents` at rest, a real box while a session is live: the hotspot
      // ref lands here, and a `display: contents` node has no rect for the
      // hover outline or the travelling ring to measure.
      className={cn(props.editing ? "inline-flex" : "contents")}
      ref={hotspotRef}
    >
      <ChatDockCompactChip
        tone={props.chip.tone ?? "default"}
        variant="segment"
        more={0}
        icon={
          <ChipGlyph glyph={props.chip.glyph} working={props.chip.working} />
        }
        noun={noun}
        text={noun === null ? text : (words ?? text)}
        caption={props.chip.caption ?? null}
        working={props.chip.working}
        lineDeltas={props.chip.lineDeltas}
        awake={props.chip.awake}
        label={props.chip.label}
        // The tooltip's first line is the member's own name, read off the
        // dock's one name table rather than carried per chip (L-153): the
        // pill, the panel header and the layout form must all call a member
        // the same thing, and a model field would be a fourth place to say
        // so. The counts beside it are the model's, because only the tile
        // that built the chip knows them.
        tooltipLines={{
          name: CHAT_DOCK_SECTION_NAME[props.chip.section],
          detail: props.chip.detail,
        }}
        pulseToken={props.chip.pulseToken}
        expanded={props.expanded}
        controls={props.controls}
        testId={`chat-dock-chip-${props.chip.section}`}
        onClick={props.onToggle}
      />
      {words === undefined ? null : (
        <ChipTextTwin
          noun={noun === null ? name : null}
          text={noun === null ? words : text}
        />
      )}
    </span>
  );
}

/**
 * The form of a chip's text that is not drawn, laid out but never seen, so the
 * pill can tell what the chip would take in it (`chipWordsNeeded`). The text
 * is generated content: it is neither read out nor found in the page.
 */
function ChipTextTwin(props: {
  readonly noun: string | null;
  readonly text: string;
}): ReactNode {
  return (
    <span
      aria-hidden
      className="pointer-events-none invisible absolute size-0 overflow-hidden"
    >
      <span
        data-chip-text-twin={props.text}
        data-chip-noun-twin={props.noun ?? undefined}
        className={cn(
          props.noun === null
            ? cn(chipTextClass(props.text), "block")
            : cn(
                CHIP_NOUN_ROW_CLASS,
                "before:font-medium before:content-[attr(data-chip-noun-twin)] after:content-[attr(data-chip-text-twin)]",
              ),
          props.noun === null && "before:content-[attr(data-chip-text-twin)]",
          "w-max whitespace-nowrap",
        )}
      />
    </span>
  );
}

/**
 * Escape on an open segment closes its list and leaves focus where it is. A
 * resize drag in progress takes the key first, and a canvas drag keeps it.
 */
function useEscapeClosesOpen(
  ref: RefObject<HTMLSpanElement | null>,
  open: boolean,
  close: () => void,
): void {
  useEffect(() => {
    const node = ref.current;
    if (node === null || !open) return undefined;
    const onKeyDown = (event: globalThis.KeyboardEvent): void => {
      if (event.key !== "Escape") return;
      if (cancelActiveDockPanelResize()) {
        event.preventDefault();
        return;
      }
      if (useEpicDndStore.getState().activeSource !== null) return;
      event.preventDefault();
      close();
    };
    node.addEventListener("keydown", onKeyDown);
    return () => {
      node.removeEventListener("keydown", onKeyDown);
    };
  }, [ref, open, close]);
}

function ChatDockCompactPillItem(props: {
  readonly chip: ChatDockCompactChipModel;
  /** The section's "Stop all", a button of its own after the chip. */
  readonly stop: ReactNode;
  readonly stopShown: boolean;
  readonly wordsShown: boolean;
  readonly editing: boolean;
  readonly expanded: boolean;
  readonly controls: string | null;
  readonly motionEnabled: boolean;
  readonly settled: boolean;
  readonly onToggle: (section: ChatDockPanel) => void;
}): ReactNode {
  const { chip, expanded, onToggle } = props;
  const itemRef = useRef<HTMLSpanElement | null>(null);
  const close = useCallback(() => {
    onToggle(chip.section);
  }, [onToggle, chip.section]);
  useEscapeClosesOpen(itemRef, expanded, close);
  return (
    <m.span
      ref={itemRef}
      data-dock-focus-key={chip.section}
      // A pill with a caption is the one that gives up width, down to its
      // own icon and short form, so the line's other pills keep theirs.
      className={cn(
        "pointer-events-auto inline-flex",
        chip.caption === undefined ? "shrink-0" : "shrink",
      )}
      initial={props.motionEnabled && props.settled ? PILL_HIDDEN : false}
      animate={PILL_SHOWN}
      transition={PILL_ENTER_TRANSITION}
    >
      <ChatDockCompactPill
        chip={chip}
        wordsShown={props.wordsShown}
        editing={props.editing}
        expanded={expanded}
        controls={props.controls}
        onToggle={close}
      />
      <ChipStop stop={props.stop} shown={props.stopShown} />
    </m.span>
  );
}

/** A chip's "Stop all" after it, drawn quieter than the panel's own. */
function ChipStop(props: {
  readonly stop: ReactNode;
  /** Whether there is room for it; laid out unseen without, to be measured. */
  readonly shown: boolean;
}): ReactNode {
  if (props.stop === null) return null;
  return (
    <span
      className={cn(
        props.shown
          ? "contents"
          : "pointer-events-none invisible absolute size-0 overflow-hidden",
      )}
    >
      {/* Narrower than the button, which reaches into the chip's own side
          padding: the square sits as far from the dot as from the edge. */}
      <span
        data-chip-stop=""
        className="flex w-5 shrink-0 items-center justify-end [&_button:not(:hover)]:text-muted-foreground [&_svg]:size-2.5 [&_svg]:fill-current"
      >
        {props.stop}
      </span>
    </span>
  );
}

/**
 * One section of the line drawn as a segment of the pill: the open requests
 * and a bot's chat's worker lists here, and the same where the dock is not
 * drawn, in a pill of their own beside the working line. It prints its words
 * in place of its count while `wordsShown`.
 */
export function ChatDockLineSegment(props: {
  readonly section: ChatDockLineSection;
  readonly wordsShown: boolean;
  /** Its "Stop all", after the chip; none when omitted. */
  readonly stop?: ReactNode;
}): ReactNode {
  const { section } = props;
  const ref = useRef<HTMLSpanElement | null>(null);
  useEscapeClosesOpen(ref, section.open, section.toggle);
  return (
    <span
      ref={ref}
      id={section.segmentId ?? undefined}
      data-dock-focus-key={section.key}
      className="pointer-events-auto inline-flex shrink-0"
    >
      {lineSectionChip(section, {
        label: section.label,
        wordsShown: props.wordsShown,
        expanded: section.open,
        controls: section.controls,
        more: 0,
        onClick: section.toggle,
      })}
      {props.stop}
    </span>
  );
}

/** A line section as a segment-shaped chip. */
function lineSectionChip(
  section: ChatDockLineSection,
  state: {
    readonly label: string;
    /** Whether the section's words, where it has any, stand for its count. */
    readonly wordsShown: boolean;
    readonly expanded: boolean;
    readonly controls: string | null;
    readonly more: number;
    readonly onClick: () => void;
  },
): ReactNode {
  const { words } = section;
  const shown = state.wordsShown && words !== null;
  return (
    <ChatDockCompactChip
      variant="segment"
      icon={
        words === null ? (
          section.icon
        ) : (
          <>
            {section.icon}
            {shown ? (
              <span data-segment-words="" className="inline-flex">
                {words}
              </span>
            ) : (
              // The words, laid out but never seen, so the pill can tell what
              // they would take without drawing them (`useWordsFit`).
              <span
                aria-hidden
                className="pointer-events-none invisible absolute size-0 overflow-hidden"
              >
                <span data-words-twin="" className="inline-flex w-max">
                  {words}
                </span>
              </span>
            )}
          </>
        )
      }
      noun={null}
      text={shown ? "" : section.text}
      caption={shown ? null : section.caption}
      working={section.working}
      tone={section.tone}
      lineDeltas={section.lineDeltas}
      awake={section.awake}
      label={state.label}
      tooltipLines={{ name: section.name, detail: section.detail }}
      pulseToken={section.pulseToken}
      expanded={state.expanded}
      controls={state.controls}
      more={state.more}
      testId={section.testId}
      onClick={state.onClick}
    />
  );
}

/**
 * Most urgent first, for the phone's one chip and its switcher: the requests
 * that wait on the person, failed workers, then working ones (or a chat's own
 * agents), then changed files, pull requests, background work, sandboxes, the
 * todo and the goal.
 */
const PHONE_SECTION_ORDER: ReadonlyArray<string> = [
  "requests",
  "failed",
  "working",
  "activeAgents",
  "filesChanged",
  "pullRequests",
  "background",
  "sandboxes",
  "todo",
  "goal",
];

function phoneRank(section: ChatDockLineSection): number {
  const rank = PHONE_SECTION_ORDER.indexOf(section.key);
  return rank === -1 ? PHONE_SECTION_ORDER.length : rank;
}

/** A folded dock member as a section of the line. */
function chipLineSection(
  chip: ChatDockCompactChipModel,
  value: ChatDockCompactStripValue,
): ChatDockLineSection {
  const open = value.openSection === chip.section;
  return {
    key: chip.section,
    testId: `chat-dock-chip-${chip.section}`,
    segmentId: null,
    icon: <ChipGlyph glyph={chip.glyph} working={chip.working} />,
    name: CHAT_DOCK_SECTION_NAME[chip.section],
    text: chip.text,
    words: null,
    caption: chip.caption ?? null,
    tone: chip.tone ?? "default",
    working: chip.working,
    lineDeltas: chip.lineDeltas,
    awake: chip.awake,
    label: chip.label,
    detail: chip.detail,
    open,
    controls: open ? value.panelId : null,
    pulseToken: chip.pulseToken,
    toggle: () => {
      value.onToggle(chip.section);
    },
  };
}

/** The sections, most urgent first. */
function byUrgency(
  sections: ReadonlyArray<ChatDockLineSection>,
): ReadonlyArray<ChatDockLineSection> {
  return [...sections].sort((a, b) => phoneRank(a) - phoneRank(b));
}

/**
 * Every section the line holds, most urgent first: the open requests, a bot's
 * chat's worker lists and the folded dock members.
 */
function phoneLineSections(
  workerSections: ReadonlyArray<ChatDockLineSection>,
  strip: ChatDockCompactStripValue | null,
): ReadonlyArray<ChatDockLineSection> {
  const chips =
    strip === null
      ? []
      : strip.chips.map((chip) => chipLineSection(chip, strip));
  return byUrgency([...workerSections, ...chips]);
}

/**
 * The phone's chip's accessible name: the most urgent section's own
 * sentence, then the other sections by name, once.
 */
function phoneChipLabel(
  top: ChatDockLineSection,
  others: ReadonlyArray<ChatDockLineSection>,
): string {
  if (others.length === 0) return top.label;
  const names = others.map((section) => section.name).join(", ");
  return `${top.label.replace(/\.$/u, "")}; also ${names}`;
}

/**
 * The phone's ONE chip: the most urgent section's icon, number and colour
 * (its words in place of the number while `wordsShown`), with a quiet `+N`
 * for the others that also have something. Pressed, it
 * opens that section's list with the switcher above it; pressed while any
 * list is open, or Escape, closes that list. Where the dock is not drawn it
 * stands for the worker lists alone.
 */
export function ChatDockPhoneChip(props: {
  readonly sections: ReadonlyArray<ChatDockLineSection>;
  readonly wordsShown: boolean;
}): ReactNode {
  const ref = useRef<HTMLSpanElement | null>(null);
  const open = props.sections.find((section) => section.open) ?? null;
  const close = useCallback(() => {
    open?.toggle();
  }, [open]);
  useEscapeClosesOpen(ref, open !== null, close);
  const sections = byUrgency(props.sections);
  const top = sections.at(0);
  if (top === undefined) return null;
  const others = sections.slice(1);
  return (
    <span
      ref={ref}
      data-dock-phone-chip={top.key}
      data-dock-focus-key={(open ?? top).key}
      className={cn(
        "pointer-events-auto inline-flex",
        top.caption === null ? "shrink-0" : "shrink",
      )}
    >
      {lineSectionChip(top, {
        label: phoneChipLabel(top, others),
        wordsShown: props.wordsShown,
        expanded: open !== null,
        controls: open === null ? null : open.controls,
        more: others.length,
        onClick: () => {
          (open ?? top).toggle();
        },
      })}
    </span>
  );
}

/**
 * The line on a phone, built once for the chip, the switcher and the open
 * list (`ChatDockPhoneLineContext`); nothing elsewhere, where each section
 * draws its own segment. It also holds what the phone does with the open
 * list: an emptied list gives way to the next, a tap outside closes it, each
 * list keeps its place while the switcher swaps them, and focus stays on its
 * section when the layout switches between the phone's and the desktop's.
 */
export function ChatDockPhoneLineProvider(props: {
  readonly phone: boolean;
  readonly epicId: string;
  readonly chatId: string;
  readonly workerSections: ReadonlyArray<ChatDockLineSection>;
  readonly snapshotLoaded: boolean;
  /** The dock's own box: what is outside it, and where its controls are. */
  readonly dock: HTMLDivElement | null;
  readonly children: ReactNode;
}): ReactNode {
  const { dock } = props;
  const strip = useChatDockCompactStrip();
  const tabIdBase = useId();
  const sections = props.phone
    ? phoneLineSections(props.workerSections, strip)
    : null;
  const open = sections?.find((section) => section.open) ?? null;
  const storedOpen = useChatDockOpenStore((state) =>
    state.openByChat.has(chatDockKey(props.epicId, props.chatId)),
  );
  useEmptiedListMovesOn(dock, sections, open, {
    storedOpen,
    ready: props.snapshotLoaded,
  });
  useOutsideTapCloses(dock, open);
  useListPlaceKept(dock, openListKey(props.workerSections, strip), props.phone);
  useFocusKeptAcrossLayouts(dock, props.phone);
  return (
    // One memory of what the chips have rung, kept while the dock stands, so
    // a failure rings once whichever chip or layout shows it next.
    <ChatDockChipPulseMemory>
      <ChatDockPhoneLineContext
        value={sections === null ? null : phoneLineOf(sections, tabIdBase)}
      >
        {props.children}
      </ChatDockPhoneLineContext>
    </ChatDockChipPulseMemory>
  );
}

/**
 * The phone's line over sections already in urgency order: the switcher's
 * tab ids, and the tab that labels the open list while two sections or more
 * make a switcher.
 */
function phoneLineOf(
  sections: ReadonlyArray<ChatDockLineSection>,
  tabIdBase: string,
): ChatDockPhoneLine {
  const open = sections.find((section) => section.open) ?? null;
  const tabId = (key: string): string => `${tabIdBase}-${key}`;
  return {
    sections,
    tab: open !== null && sections.length > 1 ? tabId(open.key) : null,
    tabId,
  };
}

/**
 * The phone's line for the row drawn above the box where the dock is not
 * (the keyboard's one row): its worker lists alone, so the list its one chip
 * opens carries the switcher over both. None of the dock's own behaviours.
 */
export function ChatDockPhoneRowLine(props: {
  readonly sections: ReadonlyArray<ChatDockLineSection>;
  readonly children: ReactNode;
}): ReactNode {
  const tabIdBase = useId();
  return (
    <ChatDockPhoneLineContext
      value={phoneLineOf(byUrgency(props.sections), tabIdBase)}
    >
      {props.children}
    </ChatDockPhoneLineContext>
  );
}

/** Where an open list was, and the order of the sections around it then. */
interface OpenListPlace {
  readonly key: string;
  readonly order: ReadonlyArray<string>;
}

/**
 * The surviving section nearest to the one that emptied, counted in places
 * on either side of it; on a tie, the one after it.
 */
function sectionAfter(
  was: OpenListPlace,
  sections: ReadonlyArray<ChatDockLineSection>,
): ChatDockLineSection | null {
  const at = was.order.indexOf(was.key);
  const surviving = (key: string | undefined): ChatDockLineSection | null =>
    sections.find((candidate) => candidate.key === key) ?? null;
  for (let distance = 1; distance < was.order.length; distance += 1) {
    const found =
      surviving(was.order[at + distance]) ??
      surviving(was.order[at - distance]);
    if (found !== null) return found;
  }
  return sections.at(0) ?? null;
}

/**
 * On a phone, a list that empties while it is open gives way to the nearest
 * section that still has something, rather than taking the switcher away
 * with it; only when none is left does the list close. A list closed on
 * purpose stays closed: its section is still there. It waits for the close
 * the emptied list's own owner makes (the worker lists' and the dock's), so
 * that close cannot undo the move, and does nothing before the chat's
 * snapshot has landed. Focus the emptied list left on nothing goes to the new
 * list's tab.
 */
function useEmptiedListMovesOn(
  dock: HTMLDivElement | null,
  sections: ReadonlyArray<ChatDockLineSection> | null,
  open: ChatDockLineSection | null,
  store: {
    /** Whether the open store still holds a list for this chat. */
    readonly storedOpen: boolean;
    /** Whether the chat's snapshot has landed. */
    readonly ready: boolean;
  },
): void {
  const { storedOpen, ready } = store;
  const last = useRef<OpenListPlace | null>(null);
  const focusOn = useRef<string | null>(null);
  useEffect(() => {
    // Nothing moves on while the dock is hidden under the keyboard's one-row
    // layout: its worker lists are the row's then, and a list closed there
    // on purpose must not read as one that emptied.
    if (sections === null || dock === null || isHidden(dock)) {
      last.current = null;
      return;
    }
    if (open !== null) {
      last.current = {
        key: open.key,
        order: sections.map((section) => section.key),
      };
      return;
    }
    const was = last.current;
    if (was === null || storedOpen) return;
    last.current = null;
    if (!ready || sections.some((section) => section.key === was.key)) return;
    const next = sectionAfter(was, sections);
    if (next === null) return;
    const active = dock.ownerDocument.activeElement;
    if (active === null || active === dock.ownerDocument.body)
      focusOn.current = next.key;
    next.toggle();
  }, [dock, sections, open, storedOpen, ready]);
  useLayoutEffect(() => {
    const key = focusOn.current;
    if (dock === null || key === null || open === null || open.key !== key)
      return;
    focusOn.current = null;
    focusDockControl(dock, key);
  });
}

/**
 * Whether the dock is out of reach: hidden under the keyboard's one-row
 * layout, whose wrapper is inert while it is, or in a tile that is not shown.
 */
function isHidden(dock: HTMLElement): boolean {
  return dock.closest("[inert]") !== null;
}

/** What draws over the chat and keeps its own taps. */
const LAYERED_SURFACES =
  '[role="dialog"], [role="alertdialog"], [role="menu"], [role="listbox"], [data-radix-popper-content-wrapper]';

/**
 * On a phone, a tap outside the dock closes its open list; one in a menu, a
 * dialog or a popover drawn over the chat is theirs. Focus the tap left on
 * nothing returns to the chip. A scroll is not a tap and leaves it open.
 *
 * Where the press STARTED decides it: choosing a tab swaps the list and moves
 * the switcher before the press ends, and a click whose press and release
 * land on different elements goes to their common ancestor, which is
 * outside the dock.
 */
function useOutsideTapCloses(
  dock: HTMLDivElement | null,
  open: ChatDockLineSection | null,
): void {
  const pressedOutside = useRef(false);
  useEffect(() => {
    if (dock === null || open === null) return undefined;
    const doc = dock.ownerDocument;
    const onPointerDown = (event: PointerEvent): void => {
      const target = event.target;
      pressedOutside.current =
        // A dock hidden under the keyboard's one-row layout keeps its open
        // list for when it is back; a tap then is not a dismissal.
        !isHidden(dock) &&
        target instanceof Element &&
        !dock.contains(target) &&
        target.closest(LAYERED_SURFACES) === null;
    };
    // A scroll that started outside ends here, not in a click.
    const onPointerCancel = (): void => {
      pressedOutside.current = false;
    };
    const onClick = (): void => {
      if (!pressedOutside.current) return;
      pressedOutside.current = false;
      open.toggle();
      if (doc.activeElement === null || doc.activeElement === doc.body) {
        dock
          .querySelector<HTMLElement>("[data-dock-phone-chip] button")
          ?.focus();
      }
    };
    doc.addEventListener("pointerdown", onPointerDown, true);
    doc.addEventListener("pointercancel", onPointerCancel, true);
    doc.addEventListener("click", onClick);
    return () => {
      doc.removeEventListener("pointerdown", onPointerDown, true);
      doc.removeEventListener("pointercancel", onPointerCancel, true);
      doc.removeEventListener("click", onClick);
    };
  }, [dock, open]);
}

/**
 * The open list's scrolling box: a dock panel's body, a worker list or the
 * open requests.
 */
const OPEN_LIST_SCROLLER =
  '[data-testid="chat-dock-attached-panel"] > [data-dock-panel-body], [data-worker-list], [data-requests-list]';

/** The section whose list is open below the line, in either layout. */
function openListKey(
  workerSections: ReadonlyArray<ChatDockLineSection>,
  strip: ChatDockCompactStripValue | null,
): string | null {
  const worker = workerSections.find((section) => section.open);
  if (worker !== undefined) return worker.key;
  return strip === null ? null : strip.openSection;
}

/**
 * Each list keeps its place while it stays open: a list the switcher shows
 * again is where it was left, and so is the open list when the layout
 * switches between the phone's and the desktop's. Closing forgets them all.
 */
function useListPlaceKept(
  dock: HTMLDivElement | null,
  openKey: string | null,
  phone: boolean,
): void {
  const places = useRef(new Map<string, number>());
  useEffect(() => {
    if (dock === null || openKey === null) {
      places.current.clear();
      return undefined;
    }
    const onScroll = (event: Event): void => {
      const target = event.target;
      if (target instanceof HTMLElement && target.matches(OPEN_LIST_SCROLLER))
        places.current.set(openKey, target.scrollTop);
    };
    dock.addEventListener("scroll", onScroll, true);
    return () => {
      dock.removeEventListener("scroll", onScroll, true);
    };
  }, [dock, openKey]);
  useLayoutEffect(() => {
    if (dock === null || openKey === null) return;
    const scroller = dock.querySelector<HTMLElement>(OPEN_LIST_SCROLLER);
    if (scroller !== null)
      scroller.scrollTop = places.current.get(openKey) ?? 0;
  }, [dock, openKey, phone]);
}

/** The line section a control in the dock stands for. */
function focusKeyOf(target: EventTarget | null): string | null {
  if (!(target instanceof Element)) return null;
  const holder = target.closest<HTMLElement>("[data-dock-focus-key]");
  return holder === null ? null : (holder.dataset.dockFocusKey ?? null);
}

/**
 * Focuses the control for a section: its switcher tab, else its segment,
 * else the phone's chip.
 */
function focusDockControl(dock: HTMLElement, key: string): void {
  const marked = [
    ...dock.querySelectorAll<HTMLElement>("[data-dock-focus-key]"),
  ].filter((node) => node.dataset.dockFocusKey === key);
  const holder =
    marked.find((node) => node.getAttribute("role") === "tab") ??
    marked.at(0) ??
    dock.querySelector<HTMLElement>("[data-dock-phone-chip]");
  if (holder === null) return;
  const control = holder.matches("button")
    ? holder
    : holder.querySelector<HTMLElement>("button");
  control?.focus();
}

/**
 * Focus stays on its section when the layout switches between the phone's
 * chip and the desktop's segments: the control it was on is gone, so the one
 * for the same section takes it. Focus that left the dock on purpose is let
 * go.
 */
function useFocusKeptAcrossLayouts(
  dock: HTMLDivElement | null,
  phone: boolean,
): void {
  const lastKey = useRef<string | null>(null);
  useEffect(() => {
    if (dock === null) return undefined;
    const onFocusIn = (event: FocusEvent): void => {
      lastKey.current = focusKeyOf(event.target);
    };
    const onFocusOut = (event: FocusEvent): void => {
      const target = event.target;
      if (event.relatedTarget !== null || !(target instanceof Node)) {
        lastKey.current = null;
        return;
      }
      // Kept only while the control it left is gone from the page: that is
      // a layout switch, which the effect below answers.
      queueMicrotask(() => {
        if (target.isConnected) lastKey.current = null;
      });
    };
    dock.addEventListener("focusin", onFocusIn);
    dock.addEventListener("focusout", onFocusOut);
    return () => {
      dock.removeEventListener("focusin", onFocusIn);
      dock.removeEventListener("focusout", onFocusOut);
    };
  }, [dock]);
  useLayoutEffect(() => {
    const key = lastKey.current;
    if (dock === null || key === null) return;
    const doc = dock.ownerDocument;
    if (doc.activeElement !== null && doc.activeElement !== doc.body) return;
    focusDockControl(dock, key);
    // Kept as the section the person was on: the control that took focus
    // may be the phone's chip, which stands for another section.
    lastKey.current = key;
  }, [dock, phone]);
}

/**
 * Escape in the switcher: a resize of the list in progress takes it first,
 * and a canvas drag keeps it; otherwise the list closes and the phone's chip
 * takes focus.
 */
function useSwitcherEscape(
  list: HTMLDivElement | null,
  open: ChatDockLineSection | null,
): void {
  useEffect(() => {
    if (list === null || open === null) return undefined;
    const onKeyDown = (event: globalThis.KeyboardEvent): void => {
      if (event.key !== "Escape") return;
      if (cancelActiveDockPanelResize()) {
        event.preventDefault();
        return;
      }
      if (useEpicDndStore.getState().activeSource !== null) return;
      event.preventDefault();
      open.toggle();
      list
        .closest(
          '[data-testid="chat-lower-dock"], [data-testid="courier-working-line"]',
        )
        ?.querySelector<HTMLButtonElement>("[data-dock-phone-chip] button")
        ?.focus();
    };
    list.addEventListener("keydown", onKeyDown);
    return () => {
      list.removeEventListener("keydown", onKeyDown);
    };
  }, [list, open]);
}

/**
 * Keeps the selected tab in view: when the switcher opens, when another tab
 * is chosen, when sections come or go, and when its width changes.
 */
function useSelectedTabInView(
  list: HTMLDivElement | null,
  selected: string | null,
  count: number,
): void {
  useLayoutEffect(() => {
    if (list === null || selected === null || count === 0) return undefined;
    const reveal = (): void => {
      const tab = list.querySelector<HTMLElement>('[aria-selected="true"]');
      if (tab === null) return;
      const box = list.getBoundingClientRect();
      const edge = tab.getBoundingClientRect();
      if (edge.left < box.left) list.scrollBy({ left: edge.left - box.left });
      else if (edge.right > box.right)
        list.scrollBy({ left: edge.right - box.right });
    };
    reveal();
    const observer = new ResizeObserver(reveal);
    observer.observe(list);
    return () => {
      observer.disconnect();
    };
  }, [list, selected, count]);
}

/**
 * The phone's switcher, at the top of the open list: a tab per section the
 * line holds, most urgent first, the open one selected and labelling the
 * list. Choosing a tab (a press, Enter or Space) swaps the list in place;
 * there is still one list at a time. The arrows, Home and End move between
 * the tabs without swapping. Not drawn for one section alone.
 */
export function ChatDockPhoneSwitcher(): ReactNode {
  const line = use(ChatDockPhoneLineContext);
  // The box the tabs scroll sideways in when they do not fit.
  const [scroller, setScroller] = useState<HTMLDivElement | null>(null);
  const sections = line === null ? [] : line.sections;
  const open = sections.find((section) => section.open) ?? null;
  useSwitcherEscape(scroller, open);
  useSelectedTabInView(
    scroller,
    open === null ? null : open.key,
    sections.length,
  );
  if (line === null || line.tab === null || open === null) return null;
  return (
    <Tabs
      value={open.key}
      // Chosen, not followed by focus: a press selects on its pointer-down
      // and would select again on the focus that follows it, and opening a
      // section is a toggle.
      activationMode="manual"
      onValueChange={(key) => {
        sections.find((section) => section.key === key)?.toggle();
      }}
      className="gap-0"
    >
      <div
        ref={setScroller}
        // On touch each tab gets a finger-sized hit area.
        data-mobile-shell-touch-scope=""
        className="shrink-0 overflow-x-auto px-1.5 pt-1.5 no-scrollbar"
      >
        <TabsList
          variant="line"
          size="sm"
          aria-label="Lists"
          data-testid="chat-dock-switcher"
          className="min-w-full justify-start"
        >
          {sections.map((section) => (
            <TabsTrigger
              key={section.key}
              value={section.key}
              id={line.tabId(section.key)}
              aria-controls={
                section.open ? (section.controls ?? undefined) : undefined
              }
              data-testid={`chat-dock-switcher-${section.key}`}
              data-dock-focus-key={section.key}
              className="flex-none"
            >
              {section.icon}
              <span>{section.name}</span>
              <span
                className={cn(
                  "font-mono text-code-xs tabular-nums",
                  section.tone === "failure" && "text-destructive",
                  section.tone === "attention" && "text-warning-foreground",
                )}
              >
                {section.text}
              </span>
            </TabsTrigger>
          ))}
        </TabsList>
      </div>
    </Tabs>
  );
}

/**
 * The room the line leaves the pill: its width less the status text's own
 * minimum and the gap between them, read off the page.
 */
function pillRoom(line: HTMLElement): number {
  const status = line.querySelector<HTMLElement>(
    '[data-testid="chat-dock-line-status"]',
  );
  if (status === null) return line.clientWidth;
  const view = line.ownerDocument.defaultView;
  if (view === null) return line.clientWidth;
  const px = (value: string): number => {
    const parsed = Number.parseFloat(value);
    return Number.isFinite(parsed) ? parsed : 0;
  };
  return (
    line.clientWidth -
    px(view.getComputedStyle(status).minWidth) -
    px(view.getComputedStyle(line).columnGap)
  );
}

/** An element's border widths, left and right together. */
function borderWidth(element: HTMLElement): number {
  return element.offsetWidth - element.clientWidth;
}

/** What the chips' stop buttons take together, drawn or only laid out. */
function chipStopsWidth(pill: HTMLElement): number {
  let width = 0;
  for (const stop of pill.querySelectorAll<HTMLElement>("[data-chip-stop]")) {
    width += stop.offsetWidth;
  }
  return width;
}

/**
 * The width the pill would take if nothing in it were clipped or scrolled:
 * its own frame, the pinned chip (or the phone's one chip) as drawn, and the
 * run of other segments at its full content width. The chips' stop buttons do
 * not count: they are the first to go (`chipStopsNeeded`).
 */
function pillNaturalWidth(pill: HTMLElement): number {
  let width = borderWidth(pill);
  if (pill.matches("[data-chip-stops-shown]")) width -= chipStopsWidth(pill);
  for (const child of pill.children) {
    if (!(child instanceof HTMLElement)) continue;
    width += child.matches("[data-pill-run]")
      ? child.scrollWidth + borderWidth(child)
      : child.getBoundingClientRect().width;
  }
  return width;
}

/**
 * What drawing the other form of the folded members' text would add to the
 * pill: their words over their counts, or, while the words are drawn, the
 * (negative) other way round.
 */
function chipTextSwapWidth(pill: HTMLElement): number {
  let width = 0;
  for (const twin of pill.querySelectorAll<HTMLElement>(
    "[data-chip-text-twin]",
  )) {
    const drawn = twin
      .closest<HTMLElement>("[data-dock-focus-key]")
      ?.querySelector<HTMLElement>("[data-chip-count]");
    width += twin.offsetWidth - (drawn?.offsetWidth ?? 0);
  }
  return width;
}

/** Whether the folded members' words are drawn rather than their counts. */
function chipWordsDrawn(pill: HTMLElement): boolean {
  return pill.matches("[data-chip-words-shown]");
}

/**
 * The least of a caption, in ems of its own text, that the folded members'
 * words leave it: past that the words go before the caption shrinks further.
 */
const CAPTION_FLOOR_EM = 6;

/**
 * The width the pill needs with every folded member's words in place of its
 * count, from what is drawn now, whichever form that is. A caption counts for
 * its floor, since it shrinks to whatever the line leaves it.
 */
function chipWordsNeeded(pill: HTMLElement): number {
  let needed = pillNaturalWidth(pill);
  if (!chipWordsDrawn(pill)) needed += chipTextSwapWidth(pill);
  const view = pill.ownerDocument.defaultView;
  for (const caption of pill.querySelectorAll<HTMLElement>(
    "[data-chip-caption]",
  )) {
    const em =
      view === null
        ? 0
        : Number.parseFloat(view.getComputedStyle(caption).fontSize);
    needed +=
      Math.min(caption.scrollWidth, em * CAPTION_FLOOR_EM) -
      caption.clientWidth;
  }
  return needed;
}

/** The width the pill needs with its words and the stop buttons after them. */
function chipStopsNeeded(pill: HTMLElement): number {
  return chipWordsNeeded(pill) + chipStopsWidth(pill);
}

/**
 * The width the pill needs with its words in place of its count, from what is
 * drawn now: its natural width, and, while the count is drawn, the words'
 * twin in place of the count. The same number whichever form is drawn, so the
 * choice it settles cannot unsettle it. The folded members count at their
 * short form, so their words give way to these. `null` while there is no chip
 * with words.
 */
function wordsNeeded(pill: HTMLElement): number | null {
  const chip = pill.querySelector<HTMLElement>(
    "[data-pill-pinned], [data-dock-phone-chip]",
  );
  if (chip === null) return null;
  const natural =
    pillNaturalWidth(pill) +
    (chipWordsDrawn(pill) ? chipTextSwapWidth(pill) : 0);
  if (chip.querySelector("[data-segment-words]") !== null) return natural;
  const twin = chip.querySelector<HTMLElement>("[data-words-twin]");
  const count = chip.querySelector<HTMLElement>("[data-chip-count]");
  if (twin === null || count === null) return null;
  return (
    natural -
    count.getBoundingClientRect().width +
    twin.getBoundingClientRect().width
  );
}

/**
 * A pill that shows its words keeps them up to this much past the room the
 * line has, for rounding; one that shows its count takes them only with this
 * much to spare, so the two never trade places at one width.
 */
const WORDS_KEEP_SLACK_PX = 1;
const WORDS_TAKE_SPARE_PX = 4;

/**
 * Whether the pill prints words in place of counts: while it fits on the line
 * with them, measured. The words go first when the pill would otherwise scroll
 * its segments or push the status text below its minimum, and come back once
 * there is room for them again. Both sides of the comparison are independent
 * of which form is drawn (`neededWidth`, `pillRoom`), and the spare it asks
 * for before taking the words back keeps a width from settling on both.
 * Measured after every commit, when the line resizes and when fonts load.
 *
 * "Measured against the line" is the one fact a render cannot compute, which
 * is why this sets state from a layout effect (see the latch below).
 */
function useWordsFit(
  pill: HTMLDivElement | null,
  hasWords: boolean,
  words: {
    /** The pill's width with these words drawn; `null` with none to draw. */
    readonly neededWidth: (pill: HTMLElement) => number | null;
    /** Which form the first commit draws, before anything is measured. */
    readonly shownFirst: boolean;
  },
): boolean {
  const { neededWidth, shownFirst } = words;
  const [shown, setShown] = useState(shownFirst);
  const line = pill === null ? null : pill.parentElement;
  const measure = useCallback(() => {
    if (pill === null || line === null) return;
    const needed = neededWidth(pill);
    if (needed === null) return;
    const room = pillRoom(line);
    setShown((was) =>
      was
        ? needed <= room + WORDS_KEEP_SLACK_PX
        : needed + WORDS_TAKE_SPARE_PX <= room,
    );
  }, [pill, line, neededWidth]);
  useLayoutEffect(() => {
    if (hasWords) measure();
  });
  useEffect(() => {
    if (line === null || !hasWords) return undefined;
    const observer = new ResizeObserver(measure);
    observer.observe(line);
    // Not every document has a font set (a test's DOM, an old web view); the
    // words are measured without it there, and nothing else depends on it.
    const doc = line.ownerDocument;
    const fonts = "fonts" in doc ? doc.fonts : null;
    if (fonts !== null) fonts.addEventListener("loadingdone", measure);
    return () => {
      observer.disconnect();
      if (fonts !== null) fonts.removeEventListener("loadingdone", measure);
    };
  }, [line, hasWords, measure]);
  return shown;
}

const SECTION_WORDS = { neededWidth: wordsNeeded, shownFirst: true };
const CHIP_WORDS = { neededWidth: chipWordsNeeded, shownFirst: false };
const CHIP_STOPS = { neededWidth: chipStopsNeeded, shownFirst: false };

/** A running section's "Stop all", or `null` for a chip that has none. */
function chipStop(
  value: ChatDockCompactStripValue,
  chip: ChatDockCompactChipModel,
): ReactNode {
  return (chip.awake ? value.stops?.[chip.section] : null) ?? null;
}

/** The same for a bot's chat's own Workers section, or `null`. */
function sectionStop(
  value: ChatDockCompactStripValue | null,
  section: ChatDockLineSection,
): ReactNode {
  if (section.key !== "working" || !section.awake) return null;
  return value?.stops?.activeAgents ?? null;
}

function hasChipStops(
  value: ChatDockCompactStripValue | null,
  sections: ReadonlyArray<ChatDockLineSection>,
): boolean {
  return (
    sections.some((section) => sectionStop(value, section) !== null) ||
    (value !== null &&
      value.chips.some((chip) => chipStop(value, chip) !== null))
  );
}

/** Which forms the pill draws, as the measuring functions read them back. */
function pillFormAttributes(form: {
  readonly wordsShown: boolean;
  readonly chipWordsShown: boolean;
  readonly stopsShown: boolean;
}) {
  return {
    "data-words-shown": form.wordsShown ? "" : undefined,
    "data-chip-words-shown": form.chipWordsShown ? "" : undefined,
    "data-chip-stops-shown": form.stopsShown ? "" : undefined,
  };
}

/**
 * The dock's ONE pill, at the right end of the line above the composer, with
 * every count the dock has standing as one of its segments (A12, L-97): the
 * open requests and the bot's worker counts first (`workerSections`), then
 * each folded dock row in dock order. A segment with nothing to show is absent, and a dock with
 * no segment draws no pill.
 *
 * It never wraps: the status text beside it shortens to a readable minimum,
 * and past that the segments scroll sideways. On a phone it holds one chip,
 * the most urgent section's (`ChatDockPhoneChip`), and the open list carries a
 * switcher over all of them (`ChatDockPhoneSwitcher`).
 *
 * The segments are a SWITCHER (L-142): at most one of them has its list open
 * between the line and the composer, pressing another replaces it, and
 * pressing the open one closes it.
 *
 * ONE quick-verb menu for the whole pill (L-115, L-144), naming whichever
 * segment the pointer was over. The section segments are regions like any
 * other piece of customizable chrome and the owner asked for them to answer a
 * right-click like one; a root per segment would be five roots per tile for a
 * gesture used a handful of times a session.
 */
export function ChatDockCompactStrip(props: {
  /**
   * The sections ahead of the dock's own: the open requests and a bot's
   * chat's worker lists; empty when there are none.
   */
  readonly workerSections: ReadonlyArray<ChatDockLineSection>;
  readonly join: ChatDockPillJoin;
  /**
   * Whether this chat's snapshot has landed - the dock's hydration signal,
   * passed down rather than read here because the dock owns it already.
   */
  readonly snapshotLoaded: boolean;
  /**
   * Called once the latch below flips, so the dock can gate the attached
   * panel's grow on the same fact the pills gate their ring on (L-152).
   *
   * Reported rather than read: "this component has committed at least once"
   * is the one thing a render cannot compute, and this file is where that is
   * already reasoned about and where the lint rule for it is already
   * answered. Must be stable - it is an effect dependency.
   */
  readonly onSettled: () => void;
}): ReactNode {
  const editing = useLayoutEditorStore((state) => state.session !== null);
  const value = useChatDockCompactStrip();
  const motionEnabled = useMotionEnabled();
  // On a phone, one chip for every section (`ChatDockPhoneLineProvider`).
  const phoneLine = use(ChatDockPhoneLineContext);
  const hasChips = value !== null && value.chips.length > 0;
  // The strip arms itself one commit after it has drawn a pill over SETTLED
  // data, and suppresses the pulse of every pill until then. Opening a chat is
  // not an arrival: five pills reaching their first paint together rang five
  // rings at once beside the input, for nothing that had happened. A pill that
  // arrives after this has flipped still rings exactly as before, because the
  // chip reads it once in its own state initializer.
  //
  // Both halves of the condition are load-bearing, and each answers a hole the
  // other leaves. "This strip has COMMITTED" is not enough: the strip mounts
  // whenever the dock renders at all, including for a chat that has rows and
  // no pills, so an empty first commit would arm it and the next burst - every
  // pill a turn brings at once - would ring together, which is L-148's failure
  // through the other door. And "the snapshot has LOADED" is not enough
  // either, because the pills are built from independently arriving sources in
  // `chat-tile-lower-surfaces.tsx`: the background rows come from the host's
  // own stream, which does not wait for the snapshot, so a strip can hold a
  // pill before the snapshot lands and would then be armed for the burst the snapshot brings
  // with it (`changesPresent` and `todoHasContent` are both gated on it).
  // Requiring both means the arming commit is the first one in which this dock
  // has real data AND something to draw, and everything arriving in it is
  // hydration by construction.
  //
  // "Has committed once" is the one fact a render cannot compute, which is why
  // `react-hooks/set-state-in-effect` is turned off for this file in
  // `eslint.config.mjs` rather than worked around; the reasoning is there.
  const [settled, setSettled] = useState(false);
  const snapshotLoaded = props.snapshotLoaded;
  const onSettled = props.onSettled;
  useEffect(() => {
    if (!snapshotLoaded || !hasChips) return;
    setSettled(true);
    onSettled();
  }, [snapshotLoaded, hasChips, onSettled]);
  const [pill, setPill] = useState<HTMLDivElement | null>(null);
  // The open requests stand pinned at the pill's start, out of the run the
  // other segments scroll in, so a request that arrives is never scrolled out
  // of sight.
  const pinned = props.workerSections.filter(
    (section) => section.key === "requests",
  );
  const running = props.workerSections.filter(
    (section) => section.key !== "requests",
  );
  const runEmpty = running.length === 0 && !hasChips;
  // On a phone only the one chip's section, the most urgent, can print its
  // words; the rule for whether they fit is the same.
  const wordsShown = useWordsFit(
    pill,
    (phoneLine === null ? pinned : phoneLine.sections.slice(0, 1)).some(
      (section) => section.words !== null,
    ),
    SECTION_WORDS,
  );
  const chipWordsShown = useWordsFit(
    pill,
    phoneLine === null &&
      value !== null &&
      value.chips.some((chip) => chip.words !== undefined),
    CHIP_WORDS,
  );
  const stopsShown = useWordsFit(
    pill,
    phoneLine === null && hasChipStops(value, running),
    CHIP_STOPS,
  );
  const empty =
    phoneLine === null
      ? props.workerSections.length === 0 && !hasChips
      : phoneLine.sections.length === 0;
  if (empty) return null;
  return (
    <LayoutClusterContextMenu>
      <div
        ref={setPill}
        data-testid="chat-dock-compact-strip"
        {...pillFormAttributes({ wordsShown, chipWordsShown, stopsShown })}
        data-dock-pill={props.join}
        {...{ [LAYOUT_CLUSTER_ATTRIBUTE]: "" }}
        // The pill takes the pointer, hairlines included, in the bots view
        // too, where the rest of the line lets it through to the
        // conversation: what is opaque answers the pointer, so a press on it
        // never reaches a message hidden behind it.
        // The pill itself does not scroll: the requests stand pinned at its
        // start, and only the run of other segments scrolls beside them.
        className={cn(
          chatDockPillClass(props.join),
          "pointer-events-auto overflow-hidden",
        )}
      >
        {phoneLine !== null ? (
          // The chip rings for its section as a segment would, and not for
          // what a chat opens with.
          <ChatDockChipArrival suppressed={!settled}>
            <ChatDockPhoneChip
              sections={phoneLine.sections}
              wordsShown={wordsShown}
            />
          </ChatDockChipArrival>
        ) : (
          <>
            {pinned.length === 0 ? null : (
              <span data-pill-pinned="" className="flex shrink-0">
                {pinned.map((section) => (
                  <ChatDockLineSegment
                    key={section.key}
                    section={section}
                    wordsShown={wordsShown}
                  />
                ))}
              </span>
            )}
            {runEmpty ? null : (
              <div
                data-pill-run=""
                className="flex min-w-0 items-stretch divide-x divide-border/70 overflow-x-auto overflow-y-hidden no-scrollbar"
              >
                {running.map((section) => (
                  <ChatDockLineSegment
                    key={section.key}
                    section={section}
                    wordsShown={false}
                    stop={
                      <ChipStop
                        stop={sectionStop(value, section)}
                        shown={stopsShown}
                      />
                    }
                  />
                ))}
                {value === null ? null : (
                  <ChatDockChipArrival suppressed={!settled}>
                    {/* Gated on `settled` for the same reason the ring is:
                    without it a chat opening would animate every segment it
                    opens with, which is the same first-paint noise the pulse
                    suppression above removes. `initial` is read once, at
                    mount, so a segment already drawn never replays it. And no
                    `layout` prop anywhere here: this pill stands on the
                    composer, so a layout animation would move the input. */}
                    {value.chips.map((chip) => (
                      <ChatDockCompactPillItem
                        key={chip.section}
                        chip={chip}
                        stop={chipStop(value, chip)}
                        stopShown={stopsShown}
                        wordsShown={chipWordsShown}
                        editing={editing}
                        expanded={value.openSection === chip.section}
                        controls={
                          value.openSection === chip.section
                            ? value.panelId
                            : null
                        }
                        motionEnabled={motionEnabled}
                        settled={settled}
                        onToggle={value.onToggle}
                      />
                    ))}
                  </ChatDockChipArrival>
                )}
              </div>
            )}
          </>
        )}
      </div>
    </LayoutClusterContextMenu>
  );
}
