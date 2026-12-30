import { act, screen } from "@testing-library/react";
import type { ReactNode } from "react";
import { expect } from "vitest";
import { TooltipProvider } from "@/components/ui/tooltip";
import {
  CommGraphPairSourceContext,
  type CommGraphPairSource,
} from "@/components/epic-canvas/comm-graph/comm-graph-details-context";
import type { CommGraphForeignEndOf } from "@/lib/comm-graph/comm-graph-model";
import { CommGraphThreadPanel } from "@/components/epic-canvas/comm-graph/comm-graph-thread-panel";
import type { CommGraphRowWatcher } from "@/lib/comm-graph/comm-graph-cloud-subscription";
import type { CommGraphPairReader } from "@/lib/comm-graph/comm-graph-pair-reader";
import {
  commGraphEventsAsOfCursor,
  type CommGraphTimeCursor,
} from "@/lib/comm-graph/comm-graph-timeline";
import type { StretchPlace, StretchRow } from "@/lib/comm-graph/held-stretch";
import {
  AGENT_NAMES,
  eventList,
  findEventList,
  findRowByTestId,
  FOREIGN_END_OF,
  HELD,
  heldAt,
  messageRows,
  numberedEvents,
  openerTo,
  scrollList,
} from "./comm-graph-thread-panel-test-support";

export const cloudId = (id: number): string =>
  `00000000-0000-7000-8000-${String(id).padStart(12, "0")}`;
export const placeOfRow = (id: number): StretchPlace => ({
  capturedAt: id,
  eventId: cloudId(id),
});
export const positionOn = (id: number): CommGraphTimeCursor => ({
  timestamp: id,
  hostId: "host-a",
  id,
  eventId: cloudId(id),
});

const cachedRows = new Map<number, StretchRow>();

function rowAt(id: number): StretchRow {
  const existing = cachedRows.get(id);
  if (existing !== undefined) return existing;
  const [base] = numberedEvents(id, id);
  const created: StretchRow = {
    ...base,
    eventId: cloudId(id),
    ingestVersion: id,
    environmentId: null,
    peerEnd: null,
  };
  cachedRows.set(id, created);
  return created;
}

/** The messages `a` sent `b`, numbered `from` to `to`. */
export function rowsAt(from: number, to: number): StretchRow[] {
  return Array.from({ length: Math.max(0, to - from + 1) }, (_unused, index) =>
    rowAt(from + index),
  );
}

/** Pages of `size` over messages numbered from 1. */
export function pagesOf(size: number): CommGraphPairReader {
  return (_pair, { before }) => {
    const from = Math.max(1, before.capturedAt - size);
    return Promise.resolve({
      rows: rowsAt(from, before.capturedAt - 1),
      next: from === 1 ? null : placeOfRow(from),
    });
  };
}
export const pageBefore = pagesOf(150);

export const PERSON: ReadonlyArray<null> = [null];

const nothingDeleted = (): boolean => false;
const watchNothing: CommGraphPairSource["watch"] = () => () => undefined;

/** What follows the live feeds, and a way to bring it rows. */
export function watchers(): {
  readonly watch: CommGraphPairSource["watch"];
  readonly tell: CommGraphRowWatcher;
  readonly count: () => number;
} {
  const watching = new Set<CommGraphRowWatcher>();
  return {
    watch: (watcher) => {
      watching.add(watcher);
      return () => watching.delete(watcher);
    },
    tell: (rows) =>
      act(() => {
        for (const watcher of Array.from(watching)) watcher(rows);
      }),
    count: () => watching.size,
  };
}

/** The graph holds the messages `from` to `to`, and older ones exist. */
export function graphOf(
  from: number,
  to: number,
  read: CommGraphPairReader | null,
): CommGraphPairSource {
  return {
    feeds: PERSON,
    read,
    watch: watchNothing,
    isDeleted: nothingDeleted,
    own: {
      rows: rowsAt(from, to),
      older: { kind: "more", from: placeOfRow(from) },
      newer: { kind: "end" },
    },
  };
}

export interface PanelInput {
  readonly source: CommGraphPairSource;
  readonly position: CommGraphTimeCursor | null;
  /** The graph's rows of the pair, cut at `position` here. */
  readonly events: ReadonlyArray<StretchRow>;
  readonly foreignEndOf: CommGraphForeignEndOf;
}

const noJump = (): boolean => false;
const noOp = (): void => undefined;
const panelOpener = openerTo(noOp);

export function panelOn(input: PanelInput): ReactNode {
  const { events, foreignEndOf, position, source } = input;
  return (
    <TooltipProvider>
      <CommGraphPairSourceContext value={source}>
        <CommGraphThreadPanel
          pair={{
            id: "a-b",
            agentAId: "a",
            agentBId: "b",
            events: commGraphEventsAsOfCursor(events, position),
          }}
          endNames={AGENT_NAMES}
          epicId="epic-1"
          agentNames={AGENT_NAMES}
          foreignEndOf={foreignEndOf}
          held={position === null ? HELD : heldAt(position)}
          initialHistoryCaughtUp
          canJump={noJump}
          onJump={noOp}
          canJumpToSender={noJump}
          onJumpToSender={noOp}
          canJumpToCreated={noJump}
          onJumpToCreated={noOp}
          openerOf={panelOpener}
          onClose={noOp}
        />
      </CommGraphPairSourceContext>
    </TooltipProvider>
  );
}

/** Live, with every row of the graph the pair's. */
export const allOf = (source: CommGraphPairSource): PanelInput => ({
  source,
  position: null,
  events: source.own.rows,
  foreignEndOf: FOREIGN_END_OF,
});
export const panel = (source: CommGraphPairSource): ReactNode =>
  panelOn(allOf(source));
/** The pair has no message among the graph's. */
export const emptyPanel = (source: CommGraphPairSource): ReactNode =>
  panelOn({ ...allOf(source), events: [] });

export const rowNumbered = (id: number): HTMLElement => {
  const testId = `comm-graph-detail-row-${cloudId(id)}`;
  return findRowByTestId(testId) ?? screen.getByTestId(testId);
};

/** Asserts the drawn rows are exactly `from` to `to`, in that order. */
export function expectDrawn(from: number, to: number): void {
  expect(messageRows().map((row) => row.dataset.testid)).toEqual(
    rowsAt(from, to).map((row) => `comm-graph-detail-row-${row.eventId}`),
  );
}

/** Where the row numbered `id` starts, from the top of the view. */
export function placeOf(id: number): number {
  return (
    rowNumbered(id).getBoundingClientRect().top -
    eventList().getBoundingClientRect().top
  );
}

/** Puts the drawn row numbered `id` at the top of the view. */
export function readAt(id: number): void {
  scrollList(eventList().scrollTop + placeOf(id));
}

// By text: a role is looked for in every row, which takes long in a long list.
export const BUTTON = { selector: "button" };
function findOlderPagesButton(label: string): HTMLElement | null {
  const container =
    findEventList() ??
    document.querySelector<HTMLElement>(
      '[data-testid="comm-graph-thread-panel-empty"]',
    );
  if (container === null) return null;
  for (const child of Array.from(container.children)) {
    if (child.getAttribute("role") !== "status") continue;
    const button = child.querySelector("button");
    if (button instanceof HTMLElement && button.textContent.includes(label)) {
      return button;
    }
  }
  return null;
}
export const earlier = (): HTMLElement =>
  findOlderPagesButton("Earlier messages") ??
  screen.getByText("Earlier messages", BUTTON);
export const tryAgain = async (): Promise<HTMLElement> => {
  await act(async () => {});
  return (
    findOlderPagesButton("Try again") ?? screen.findByText("Try again", BUTTON)
  );
};
