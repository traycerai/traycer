import { createContext, useContext, type ReactNode } from "react";
import type { DiffLineCounts } from "@/lib/file-change-diff-hunks";
import type { ChatDockPanel } from "@/lib/chat/chat-dock-sections";
import { cn } from "@/lib/utils";

/**
 * What a pill draws ahead of its number - what the section IS, never what it
 * is doing. Activity rides on top of this glyph (see `working`) rather than
 * replacing it: a pill whose icon is swapped out while busy stops saying which
 * section it stands for at exactly the moment someone is scanning for it, and
 * two busy pills side by side then read as the same thing twice.
 *
 * One member per section, and the Background one is deliberately not a
 * per-kind borrow any more. The pill used to take the icon of the one kind its
 * rows shared and a neutral stack when they differed, so the same pill was a
 * bot, a clock, a terminal or a pile of layers depending on what happened to
 * be in the panel - and a reader scanning the strip for "the background pill"
 * had to know the panel's contents to find it. The section's own mark, the
 * chat-with-a-clock the notification indicators use for background work, is
 * the one thing that says "background" wherever it appears. The panel's rows
 * keep their per-kind icons; that is where a kind is worth telling apart.
 */
export type ChatDockCompactChipGlyph = ChatDockPanel;

/**
 * One section of the dock's line as data: a segment of the pill, the phone's
 * single chip when it is the most urgent, and its tab in the phone's switcher.
 */
export interface ChatDockLineSection {
  readonly key: string;
  readonly testId: string;
  /** The DOM id of its segment's box, which a list it opens returns focus to. */
  readonly segmentId: string | null;
  readonly icon: ReactNode;
  /** The tab's word and the tooltip's first line. */
  readonly name: string;
  /** The count, as the segment prints it. */
  readonly text: string;
  /**
   * What its segment, or the phone's one chip while it stands for this
   * section, prints in place of the count while the pill has room for it on
   * the line (`ChatDockCompactStrip`); `null` for a section that only ever
   * prints its count.
   */
  readonly words: ReactNode;
  /** Its chip's caption (`ChatDockCompactChipModel.caption`), or `null`. */
  readonly caption: string | null;
  /** `attention` is the requests that wait on the person, in the warning role. */
  readonly tone: "default" | "failure" | "attention";
  readonly working: boolean;
  readonly lineDeltas: DiffLineCounts | null;
  readonly awake: boolean;
  /** The accessible sentence. */
  readonly label: string;
  /** The tooltip's second line. */
  readonly detail: string;
  /** Whether its list is the one open below the line. */
  readonly open: boolean;
  /** The open list's DOM id while it is open, else `null`. */
  readonly controls: string | null;
  /**
   * What makes its chip ring when it changes (a failure's carries the failure
   * prefix); `null` for a section that does not ring.
   */
  readonly pulseToken: string | null;
  /** Opens its list in place of whichever is open, or closes it when open. */
  readonly toggle: () => void;
}

/**
 * What the bots view adds to the dock's line, each part in its own place: the
 * status text at the line's left, its workers' sections at the head of the
 * pill, and the open worker list where a pill's list opens, between the line
 * and the box.
 */
export interface ChatDockRowLead {
  readonly status: ReactNode;
  /**
   * The worker lists with workers in them, working first as the pill draws
   * them; empty with none.
   */
  readonly workerSections: ReadonlyArray<ChatDockLineSection>;
  /** `null` while no worker list is open. */
  readonly list: ReactNode;
}

/** The bots view's part of the dock's line; `null` everywhere else. */
export const ChatDockRowLeadContext = createContext<ChatDockRowLead | null>(
  null,
);

/**
 * The chat's open requests as the line's first section, and their list, which
 * opens where a pill's list opens; `null` while none is open or the chat takes
 * no message from the person.
 */
export interface ChatDockRequestsLine {
  readonly section: ChatDockLineSection;
  /** `null` while the list is closed. */
  readonly list: ReactNode;
}

/**
 * The line on a phone, where one chip stands for every section and the open
 * list carries a switcher over them; `null` elsewhere, where each section has
 * its own segment.
 */
export interface ChatDockPhoneLine {
  /** Every section the line holds, most urgent first. */
  readonly sections: ReadonlyArray<ChatDockLineSection>;
  /**
   * The DOM id of the switcher's tab for the open list, which that list is
   * labelled by; `null` while no switcher is drawn (nothing open, or one
   * section only).
   */
  readonly tab: string | null;
  /** The DOM id of the switcher's tab for a section. */
  readonly tabId: (key: string) => string;
}

export const ChatDockPhoneLineContext = createContext<ChatDockPhoneLine | null>(
  null,
);

export interface ChatDockCompactChipModel {
  readonly section: ChatDockPanel;
  readonly glyph: ChatDockCompactChipGlyph;
  readonly tone?: "default" | "failure";
  /**
   * Words after the short form that give up their width first: the Goal
   * pill's objective, cut to whatever room the line has left so the other
   * pills keep theirs. Absent on every other pill.
   */
  readonly caption?: string;
  /** This pill's Customize hotspot - it is the member's one anchor (L-142). */
  readonly hotspotRef: ((node: HTMLElement | null) => void) | null;
  /**
   * True while something in this section is in flight.
   *
   * The glyph goes `primary` and shimmers on the shared status clock, and the
   * text beside it goes `primary`. It never changes WHICH icon - the glyph is what says which section a pill stands for when
   * there is no room for `words`.
   */
  readonly working: boolean;
  /** The short form the pill prints: `+395 −12`, `3`, `2 · 1`, `2/5`. */
  readonly text: string;
  /**
   * What the pill prints after its section's name, in place of `text` alone,
   * while the line has room for every pill's name (`Workers 1`,
   * `Sandboxes 1 awake`). Absent on a pill that never prints its name.
   */
  readonly words?: string;
  /**
   * Line counts to draw after the number, in the tones the panel uses - the
   * Files changed pill, and nothing else so far. `null` is a pill with no
   * second measurement to show, not a pill whose counts are zero: zero counts
   * are a `DiffLineCounts` that simply prints nothing, so a summary still in
   * flight collapses to the file count on its own.
   */
  readonly lineDeltas: DiffLineCounts | null;
  /**
   * The running dot: workers, background commands and awake sandboxes, which
   * run and use something up. A todo or a goal in progress has none. It is not
   * `working`: an awake sandbox is a state that lasts, and a glyph that
   * shimmered for as long as one stayed up would stop meaning that something
   * is in flight.
   */
  readonly awake: boolean;
  /** The whole sentence it stands for - the pill's accessible name. */
  readonly label: string;
  /**
   * The pill's counts, worded for the SECOND line of its tooltip (L-153):
   * "3 files, +47 \u22129" in shape, never a sentence and never the member's own
   * name, which the first line already carries and which this model already
   * knows from `section`.
   *
   * A field of its own rather than a slice of `label`, because the two are
   * worded for different readers and already differ: the accessible sentence
   * spells "47 lines added, 4 removed" because a screen reader cannot hear a
   * `+` or a tone, while the tooltip prints the same pair of signs the pill
   * itself prints, beside the pill that prints them.
   */
  readonly detail: string;
  readonly pulseToken: string | null;
}

export interface ChatDockCompactStripValue {
  readonly chips: ReadonlyArray<ChatDockCompactChipModel>;
  /**
   * The one section whose panel is attached above the composer, or `null` for
   * a closed strip (L-142).
   *
   * One value, not a set: the pills are a switcher, so clicking another pill
   * REPLACES what is open rather than stacking a second panel on the composer.
   */
  readonly openSection: ChatDockPanel | null;
  /** The DOM id of the attached panel, for the open pill's `aria-controls`. */
  readonly panelId: string;
  readonly onToggle: (section: ChatDockPanel) => void;
  /** The "Stop all" a running section's chip carries at its end, as an icon. */
  readonly stops?: Partial<Record<ChatDockPanel, ReactNode>>;
}

/**
 * Carries the folded dock rows down to the strip under the input.
 *
 * A context rather than a prop, because the two ends are a long way apart by
 * design: the rows live above the composer and the pills live inside it, in a
 * `workspaceControls` node the chat tile composes and hands over. Threading
 * counts through that would put a per-token-changing prop on the memoized
 * composer - the one thing `chat-tile-composer-rerender` exists to prevent -
 * and would bind the landing composer, which has no dock at all, to a shape it
 * has no use for.
 *
 * `null` is the no-dock case rather than an error: the landing composer and the
 * new-conversation modal build their own `workspaceControls` without a strip.
 */
export const ChatDockCompactStripContext =
  createContext<ChatDockCompactStripValue | null>(null);

export function useChatDockCompactStrip(): ChatDockCompactStripValue | null {
  return useContext(ChatDockCompactStripContext);
}

/**
 * True when this section is the one attached above the composer right now.
 *
 * The panels read it themselves rather than taking it as a prop, for the same
 * reason the pills do: the answer travels from the strip under the input up
 * into the dock above it, and every component in between would otherwise carry
 * a flag it has no use for. A member is EITHER a pill or a full row, never
 * both, so this is exact rather than a hint: an attached panel drops its
 * collapsible header entirely (the pill is its header) and sends its actions
 * to the pill row.
 */
export function useChatDockSectionAttached(section: ChatDockPanel): boolean {
  const value = useChatDockCompactStrip();
  return value !== null && value.openSection === section;
}

/**
 * What the dock's pill stands on: the box's top edge, the frame's top edge
 * when the frame holds something, or nothing (a pill on its own, where the
 * dock is not drawn).
 */
export type ChatDockPillJoin = "composer" | "frame" | "none";

/**
 * The pill's outline, which its segments share, with a hairline between each
 * two. Joined, it is a tab on the top-right corner of what it stands on, in
 * that surface's own fill: the box's canvas (`theme-surfaces.css` gives the
 * box `--canvas`), or the frame's canvas under its `bg-foreground/3` tint. Its
 * sides and top continue that surface's border, and it has no border of its
 * own at the bottom, where it overlaps that surface's top edge by the
 * border's one pixel and its opaque fill hides the edge. On the box itself its
 * border takes the tone the box's ring takes while the box holds focus, so
 * the two stay one outline. Alone, it is a round pill with a border all the
 * way round.
 */
export function chatDockPillClass(join: ChatDockPillJoin): string {
  return cn(
    // On a line too narrow for every segment beside the status text's
    // minimum, it keeps what is left and its segments scroll sideways rather
    // than leave the line.
    "relative z-1 flex max-w-full min-w-0 items-stretch divide-x divide-border/70 overflow-x-auto overflow-y-hidden border border-border bg-canvas no-scrollbar",
    join === "none" ? "rounded-full" : "-mb-px rounded-t-lg border-b-0",
    join === "composer" &&
      "group-has-[[data-composer-shell]:focus-within]/lower-surfaces:border-ring/30",
    // A background rather than a pseudo-element, so it stays under the
    // scrolled segments.
    join === "frame" && "bg-linear-to-b from-foreground/3 to-foreground/3",
  );
}

/**
 * The type a chip prints its text in: a bare count in the mono face, words in
 * the interface's own.
 */
export function chipTextClass(text: string): string {
  return /[a-z]/i.test(text)
    ? "text-ui-xs font-medium tabular-nums"
    : "font-mono text-code-xs tabular-nums";
}

/** A chip's section name and its count, side by side. */
export const CHIP_NOUN_ROW_CLASS =
  "inline-flex shrink-0 items-baseline gap-1.5 text-ui-xs text-muted-foreground tabular-nums";
