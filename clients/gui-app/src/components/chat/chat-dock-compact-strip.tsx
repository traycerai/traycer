import { useLayoutEditorStore } from "@/stores/layout/layout-editor-store";
import { cancelActiveDockPanelResize } from "@/components/chat/chat-dock-panel-resize";
import { useEpicDndStore } from "@/components/epic-canvas/dnd/dnd-store";
import { cn } from "@/lib/utils";
import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type ReactNode,
  type RefObject,
} from "react";
import * as m from "motion/react-m";
import { Bot, Box, FileDiff, ListChecks, type LucideIcon } from "lucide-react";
import { MessageSquareClock } from "@/components/notifications/message-square-clock";
import {
  ChatDockChipArrival,
  ChatDockCompactChip,
} from "@/components/chat/chat-dock-compact-chip";
import {
  CHAT_DOCK_SECTION_NAME,
  type ChatDockSection,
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
  chatDockPillClass,
  useChatDockCompactStrip,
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
 * And it is carried by the icon ALONE, now that the chip prints no word for it:
 * a chip is `[icon] N` at every width. The glyph says it twice over -
 * `text-primary` displacing the chip's muted inherit, and a shimmer sweeping
 * that tone - and the count beside it turns `primary` too, in
 * `ChatDockCompactChip`, since it is text.
 *
 * It says it in those two channels and no more. A filled dot at the glyph's
 * top-right corner, throwing the app's ping ring, was the third; at this size
 * it landed ON the icon rather than beside it, so a terminal running under a
 * mark obscuring its own corner read as neither. One mark, one meaning: the
 * icon is the section AND the state, and nothing overlaps it.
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
 * that is not a dock section (the bots view's workers chip).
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
  readonly editing: boolean;
  readonly expanded: boolean;
  readonly controls: string | null;
  readonly onToggle: () => void;
}): ReactNode {
  // Destructured before it reaches a `ref=`: `react-hooks/refs` reads a ref
  // callback taken off a props BAG as a ref access during render.
  const { hotspotRef } = props.chip;
  return (
    <span
      // `contents` at rest, a real box while a session is live: the hotspot
      // ref lands here, and a `display: contents` node has no rect for the
      // hover outline or the travelling ring to measure.
      className={cn(props.editing ? "inline-flex" : "contents")}
      ref={hotspotRef}
    >
      <ChatDockCompactChip
        tone="default"
        variant="segment"
        more={0}
        icon={
          <ChipGlyph glyph={props.chip.glyph} working={props.chip.working} />
        }
        text={props.chip.text}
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
  readonly editing: boolean;
  readonly expanded: boolean;
  readonly controls: string | null;
  readonly motionEnabled: boolean;
  readonly settled: boolean;
  readonly onToggle: (section: ChatDockSection) => void;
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
      className="pointer-events-auto inline-flex shrink-0"
      initial={props.motionEnabled && props.settled ? PILL_HIDDEN : false}
      animate={PILL_SHOWN}
      transition={PILL_ENTER_TRANSITION}
    >
      <ChatDockCompactPill
        chip={chip}
        editing={props.editing}
        expanded={expanded}
        controls={props.controls}
        onToggle={close}
      />
    </m.span>
  );
}

/**
 * One section of the line drawn as a segment of the pill: the bots view's
 * worker lists here, and the same where the dock is not drawn, in a pill of
 * their own beside the working line.
 */
export function ChatDockLineSegment(props: {
  readonly section: ChatDockLineSection;
}): ReactNode {
  const { section } = props;
  const ref = useRef<HTMLSpanElement | null>(null);
  useEscapeClosesOpen(ref, section.open, section.toggle);
  return (
    <span
      ref={ref}
      id={section.segmentId ?? undefined}
      className="pointer-events-auto inline-flex shrink-0"
    >
      {lineSectionChip(section, {
        label: section.label,
        expanded: section.open,
        controls: section.controls,
        more: 0,
        onClick: section.toggle,
      })}
    </span>
  );
}

/** A line section as a segment-shaped chip. */
function lineSectionChip(
  section: ChatDockLineSection,
  state: {
    readonly label: string;
    readonly expanded: boolean;
    readonly controls: string | null;
    readonly more: number;
    readonly onClick: () => void;
  },
): ReactNode {
  return (
    <ChatDockCompactChip
      variant="segment"
      icon={section.icon}
      text={section.text}
      working={section.working}
      tone={section.tone}
      lineDeltas={section.lineDeltas}
      awake={section.awake}
      label={state.label}
      tooltipLines={{ name: section.name, detail: section.detail }}
      pulseToken={null}
      expanded={state.expanded}
      controls={state.controls}
      more={state.more}
      testId={section.testId}
      onClick={state.onClick}
    />
  );
}

/**
 * Most urgent first, for the phone's one chip and its switcher: failed
 * workers, then working ones (or a chat's own agents), then changed files,
 * background work, sandboxes and the todo.
 */
const PHONE_SECTION_ORDER: ReadonlyArray<string> = [
  "failed",
  "working",
  "activeAgents",
  "filesChanged",
  "background",
  "sandboxes",
  "todo",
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
    tone: "default",
    working: chip.working,
    lineDeltas: chip.lineDeltas,
    awake: chip.awake,
    label: chip.label,
    detail: chip.detail,
    open,
    controls: open ? value.panelId : null,
    toggle: () => {
      value.onToggle(chip.section);
    },
  };
}

/**
 * Every section the line holds, most urgent first: the bots view's worker
 * lists and the folded dock members.
 */
function useLineSectionsByUrgency(
  workerSections: ReadonlyArray<ChatDockLineSection>,
): ReadonlyArray<ChatDockLineSection> {
  const value = useChatDockCompactStrip();
  const chips =
    value === null
      ? []
      : value.chips.map((chip) => chipLineSection(chip, value));
  return [...workerSections, ...chips].sort(
    (a, b) => phoneRank(a) - phoneRank(b),
  );
}

/**
 * The phone's ONE chip: the most urgent section's icon, number and colour,
 * with a quiet `+N` for the others that also have something. Pressed, it
 * opens that section's list with the switcher above it; pressed while any
 * list is open, or Escape, closes that list.
 */
function ChatDockPhoneChip(props: {
  readonly sections: ReadonlyArray<ChatDockLineSection>;
}): ReactNode {
  const { sections } = props;
  const ref = useRef<HTMLSpanElement | null>(null);
  const top = sections.at(0);
  const open = sections.find((section) => section.open) ?? null;
  const close = useCallback(() => {
    open?.toggle();
  }, [open]);
  useEscapeClosesOpen(ref, open !== null, close);
  if (top === undefined) return null;
  const more = sections.length - 1;
  return (
    <span
      ref={ref}
      data-dock-phone-chip={top.key}
      className="pointer-events-auto inline-flex shrink-0"
    >
      {lineSectionChip(top, {
        label: more > 0 ? `${top.label}, and ${more} more` : top.label,
        expanded: open !== null,
        controls: open === null ? null : open.controls,
        more,
        onClick: () => {
          (open ?? top).toggle();
        },
      })}
    </span>
  );
}

/**
 * The phone's switcher, at the top of the open list: one tab per section the
 * line holds, most urgent first, the open one selected. A tab swaps the list
 * in place; there is still one list at a time. Escape in it closes the list
 * and returns focus to the phone's chip.
 */
export function ChatDockPhoneSwitcher(props: {
  /** The phone's layout; elsewhere every section has its own segment. */
  readonly phone: boolean;
  readonly workerSections: ReadonlyArray<ChatDockLineSection>;
}): ReactNode {
  const sections = useLineSectionsByUrgency(props.workerSections);
  const ref = useRef<HTMLDivElement | null>(null);
  const open = sections.find((section) => section.open) ?? null;
  useEffect(() => {
    const node = ref.current;
    if (node === null || open === null) return undefined;
    const onKeyDown = (event: globalThis.KeyboardEvent): void => {
      if (event.key !== "Escape") return;
      if (useEpicDndStore.getState().activeSource !== null) return;
      event.preventDefault();
      open.toggle();
      node
        .closest('[data-testid="chat-lower-dock"]')
        ?.querySelector<HTMLButtonElement>("[data-dock-phone-chip] button")
        ?.focus();
    };
    node.addEventListener("keydown", onKeyDown);
    return () => {
      node.removeEventListener("keydown", onKeyDown);
    };
  }, [open]);
  if (!props.phone || open === null) return null;
  return (
    <div
      ref={ref}
      role="group"
      aria-label="Lists"
      data-testid="chat-dock-switcher"
      className="flex shrink-0 gap-1 overflow-x-auto border-b border-border/50 p-1.5 no-scrollbar"
    >
      {sections.map((section) => (
        <button
          key={section.key}
          type="button"
          aria-pressed={section.open}
          data-testid={`chat-dock-switcher-${section.key}`}
          onClick={() => {
            if (!section.open) section.toggle();
          }}
          className={cn(
            "inline-flex h-8 shrink-0 items-center gap-1.5 rounded-md px-2.5 text-ui-xs whitespace-nowrap text-muted-foreground outline-none transition-colors duration-120 ease-out hover:bg-foreground/5 hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/60 motion-reduce:transition-none",
            section.open && "bg-foreground/8 text-foreground",
          )}
        >
          {section.icon}
          <span>{section.name}</span>
          <span
            className={cn(
              "font-mono text-code-xs tabular-nums text-foreground",
              section.tone === "failure" && "text-destructive",
            )}
          >
            {section.text}
          </span>
        </button>
      ))}
    </div>
  );
}

/**
 * The dock's ONE pill, at the right end of the line above the composer, with
 * every count the dock has standing as one of its segments (A12, L-97): the
 * bots view's worker counts first (`workerSections`), then each folded dock
 * row in dock order. A segment with nothing to show is absent, and a dock with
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
  /** The bots view's worker lists as sections; empty elsewhere. */
  readonly workerSections: ReadonlyArray<ChatDockLineSection>;
  readonly join: ChatDockPillJoin;
  /** The phone's layout: one chip in place of every segment. */
  readonly phone: boolean;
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
  const sections = useLineSectionsByUrgency(props.workerSections);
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
  if (sections.length === 0) return null;
  return (
    <LayoutClusterContextMenu>
      <div
        data-testid="chat-dock-compact-strip"
        data-dock-pill={props.join}
        {...{ [LAYOUT_CLUSTER_ATTRIBUTE]: "" }}
        // The pill takes the pointer, hairlines included, in the bots view
        // too, where the rest of the line lets it through to the
        // conversation: what is opaque answers the pointer, so a press on it
        // never reaches a message hidden behind it.
        className={cn(chatDockPillClass(props.join), "pointer-events-auto")}
      >
        {props.phone ? (
          <ChatDockPhoneChip sections={sections} />
        ) : (
          <>
            {props.workerSections.map((section) => (
              <ChatDockLineSegment key={section.key} section={section} />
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
                    editing={editing}
                    expanded={value.openSection === chip.section}
                    controls={
                      value.openSection === chip.section ? value.panelId : null
                    }
                    motionEnabled={motionEnabled}
                    settled={settled}
                    onToggle={value.onToggle}
                  />
                ))}
              </ChatDockChipArrival>
            )}
          </>
        )}
      </div>
    </LayoutClusterContextMenu>
  );
}
