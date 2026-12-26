/**
 * What the floor's signals mean.
 *
 * COLLAPSED BY DEFAULT, and deliberately so: the office exists to be readable
 * at a glance, and a key permanently covering a corner of it would be an
 * admission that it is not. It is here for the first look and for the two
 * signals that are genuinely arbitrary - which envelope colour is a reply, and
 * which bubble means a person is needed.
 *
 * It stands in the canvas where it finds room there, and opens as a popover
 * elsewhere, from its own button or from the menu that has the button's place.
 */
import { useRef, type CSSProperties } from "react";
import { Info } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  Popover,
  PopoverAnchor,
  PopoverContent,
} from "@/components/ui/popover";
import { cn } from "@/lib/utils";
import type { CommGraphLegendProps } from "@/components/epic-canvas/comm-graph/comm-graph-canvas-controls";
import {
  focusInGraph,
  graphTileOf,
} from "@/components/epic-canvas/comm-graph/comm-graph-focus";
import { useIsDisplayed } from "@/components/epic-canvas/comm-graph/use-is-displayed";
import { OFFICE_ENVELOPE_TINTS } from "@/components/epic-canvas/comm-graph/office/office-envelope-tints";

interface LegendEntry {
  readonly signal: string;
  readonly meaning: string;
}

interface LegendSection {
  readonly title: string;
  readonly entries: ReadonlyArray<LegendEntry>;
}

/**
 * Every representation the floor uses, grouped by WHERE you look for it.
 * A key that documents only the newest additions is worse than none: the
 * reader cannot tell which of the things they are looking at are in it.
 */
const SECTIONS: ReadonlyArray<LegendSection> = [
  {
    title: "People",
    entries: [
      { signal: "Typing", meaning: "working" },
      { signal: "…", meaning: "waiting for a reply" },
      { signal: "!", meaning: "needs you" },
      { signal: "At reception", meaning: "queued for you" },
      {
        signal:
          "Cafeteria, cooler, window, sofa, paper toss, watering plants, peeking, strolling",
        meaning: "idle",
      },
      { signal: "Ghosted", meaning: "archived" },
    ],
  },
  {
    title: "Desks",
    entries: [
      { signal: "Lit screen", meaning: "working" },
      { signal: "Dim screen", meaning: "idle" },
      { signal: "Cracked screen", meaning: "a turn failed" },
      { signal: "Screen size", meaning: "model size" },
      { signal: "Nameplate logo", meaning: "harness" },
      { signal: "Envelope pile", meaning: "unanswered requests" },
      { signal: "Dust sheet, boxes", meaning: "archived" },
    ],
  },
  {
    title: "Room",
    entries: [
      { signal: "Cabin", meaning: "one per root agent" },
      {
        signal: "Pods",
        meaning:
          "a sub-team inside its lead's cabin; outline style and floor tint change per level",
      },
      { signal: "Floor", meaning: "one per host" },
      { signal: "Wall clock", meaning: "the time being shown" },
      {
        signal: "Cafeteria",
        meaning: "break room; agents chat at the cooler and tables",
      },
      {
        signal: "Game room",
        meaning:
          "ping-pong, arcade, foosball, darts, chess and a console TV for idle agents",
      },
      {
        signal: "Nap room, library, garden, gym",
        meaning:
          "more places for idle agents; rooms and fixtures grow with the team",
      },
    ],
  },
];

/**
 * The four envelope colours. A swatch rather than a colour name: the name
 * would only be checkable against the floor by eye anyway, and these come from
 * the same constants the renderer tints with.
 */
const ENVELOPE_ENTRIES: ReadonlyArray<{
  readonly tint: string;
  readonly meaning: string;
}> = [
  { tint: OFFICE_ENVELOPE_TINTS.request, meaning: "request" },
  { tint: OFFICE_ENVELOPE_TINTS.reply, meaning: "reply" },
  { tint: OFFICE_ENVELOPE_TINTS.notice, meaning: "notice" },
  { tint: OFFICE_ENVELOPE_TINTS.created, meaning: "created" },
];

export function OfficeLegend(props: CommGraphLegendProps) {
  const { hasButton, isOpen, label, moreRef, onOpenChange } = props;
  const [roomRef, hasRoomForCard] = useIsDisplayed();
  const toggleRef = useRef<HTMLButtonElement | null>(null);
  const openerRef = hasButton ? toggleRef : moreRef;
  const isInCanvas = isOpen && hasRoomForCard;
  const isApart = isOpen && !hasRoomForCard;
  return (
    <>
      {/* Only there to be measured: the style sheet knows of the room. */}
      <span
        ref={roomRef}
        className="invisible absolute inset-0 comm-graph-legend-apart:hidden"
      />
      <div className="absolute right-2 bottom-2 flex max-h-[calc(100%-0.5rem)] max-w-[calc(100%-4rem)] flex-col items-end gap-1">
        {!isInCanvas ? null : (
          <div
            className={cn(
              // Capped against the TILE and the viewport, never a fixed width:
              // the key floats over a floor that is itself resizable.
              "max-h-80 min-h-0 max-w-[min(100%,30vw)] overflow-y-auto overscroll-contain",
              "rounded-md border border-border",
              "bg-popover p-2",
              "text-popover-foreground shadow-md",
            )}
            data-slot="office-legend-popover"
            data-testid="comm-graph-office-legend-card"
            data-comm-graph-own-wheel=""
          >
            <OfficeLegendEntries />
          </div>
        )}
        {!hasButton ? null : (
          <Button
            ref={toggleRef}
            type="button"
            size="icon-sm"
            variant="outline"
            aria-expanded={isOpen}
            aria-label={label}
            data-testid="comm-graph-office-legend-toggle"
            onClick={() => onOpenChange(!isOpen)}
          >
            <Info aria-hidden />
          </Button>
        )}
      </div>
      <Popover open={isApart} onOpenChange={onOpenChange}>
        <PopoverAnchor virtualRef={openerRef} />
        <PopoverContent
          align="end"
          aria-label={label}
          className="w-fit max-w-[min(90vw,24rem)]"
          data-testid="comm-graph-office-legend-card"
          onInteractOutside={(event) => {
            // A press on its own button closes it by itself.
            const { target } = event;
            if (!(target instanceof Node)) return;
            if (toggleRef.current?.contains(target) === true)
              event.preventDefault();
          }}
          onOpenAutoFocus={(event) => {
            // It also comes out of a canvas that gets too small for it, and must
            // not take the focus from where a person is by then.
            const { activeElement, body } = document;
            if (activeElement === body || activeElement === openerRef.current) {
              return;
            }
            event.preventDefault();
          }}
          onCloseAutoFocus={(event) => {
            event.preventDefault();
            const opener = openerRef.current;
            if (opener === null || document.activeElement !== document.body) {
              return;
            }
            focusInGraph(graphTileOf(opener), [opener]);
          }}
        >
          <OfficeLegendEntries />
        </PopoverContent>
      </Popover>
    </>
  );
}

function OfficeLegendEntries() {
  return (
    <div>
      {SECTIONS.map((section) => (
        <div key={section.title} className="mb-1.5 last:mb-0">
          <p className="text-ui-xs font-medium text-muted-foreground">
            {section.title}
          </p>
          <ul className="flex flex-col gap-0.5 text-ui-xs">
            {section.entries.map((entry) => (
              <li key={entry.signal} className="flex items-baseline gap-1.5">
                <span className="font-medium">{entry.signal}</span>
                <span className="text-muted-foreground">{entry.meaning}</span>
              </li>
            ))}
          </ul>
        </div>
      ))}
      <ul className="flex flex-col gap-0.5 border-t border-border pt-1.5 text-ui-xs">
        {ENVELOPE_ENTRIES.map((entry) => (
          <li key={entry.meaning} className="flex items-center gap-1.5">
            {/* The swatch IS the legend entry - naming the colour in words
                would only be checkable against the floor by eye anyway. */}
            <span
              aria-hidden
              className="size-2.5 shrink-0 rounded-xs bg-[var(--swatch)]"
              style={{ "--swatch": entry.tint } as CSSProperties}
            />
            <span className="text-muted-foreground">
              Envelope: {entry.meaning}
            </span>
          </li>
        ))}
      </ul>
    </div>
  );
}
