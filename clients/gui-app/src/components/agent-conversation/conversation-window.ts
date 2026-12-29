import { useEffect, useEffectEvent, useRef, useState } from "react";
import type {
  HostCommunicationGraphPairPageAnchor as Anchor,
  HostCommunicationGraphPairPageResponseV21,
} from "@traycer/protocol/host/epic/communication-graph";
import { HostRpcError } from "@traycer-clients/shared/host-transport/host-messenger";
import { isUnservedMethodCode } from "@traycer-clients/shared/host-client/host-rpc-routing";
import type { CommGraphFeedReads } from "@/lib/comm-graph/comm-graph-feed-reads";
import {
  isCursorAfter,
  normalizeCloudEvent,
} from "@/lib/comm-graph/comm-graph-cloud-subscription";
import type { CommGraphEvent } from "@/lib/comm-graph/comm-graph-events";
import { compareStretchPlaces } from "@/lib/comm-graph/held-stretch";
import {
  isReadBackTo,
  pairReachHolding,
} from "@/lib/comm-graph/comm-graph-pair-reach";
import type { PairPosition, PairState, PairStep } from "./conversation-source";

type Page = Extract<
  HostCommunicationGraphPairPageResponseV21,
  { result: "page" }
>;
type Edge = "before" | "newer";
type Ask = { readonly id: number; readonly anchor: Anchor };
type Part = {
  readonly before: PairPosition | null;
  readonly newer: PairPosition | null;
  readonly events: Page["events"];
};

export interface WindowReader {
  readonly id: string | null;
  readonly read: PairState;
  readonly client: Pick<CommGraphFeedReads, "pairPage" | "pairWindow"> | null;
}

type Probe = {
  readonly reader: WindowReader;
  readonly pages: ReadonlyMap<number, Page>;
};
type Stretch = {
  readonly reader: WindowReader;
  readonly parts: ReadonlyArray<Part>;
};
type Attempt =
  | { readonly ask: Ask; readonly kind: "probed"; readonly match: Probe }
  | { readonly ask: Ask; readonly kind: "shown"; readonly stretch: Stretch }
  | {
      readonly ask: Ask;
      readonly kind: "ended";
      readonly exit?: Stretch;
    };

const LIMITS = { maxRows: 50, maxBytes: 256 * 1024 };

function containsReceipt(
  sides: NonNullable<PairState["reads"][number]["sides"]>,
  anchor: Extract<Anchor, { kind: "receipt" }>,
): boolean {
  const { senderAgentId, receiverAgentId } = anchor;
  return (
    (sides.a.includes(senderAgentId) && sides.b.includes(receiverAgentId)) ||
    (sides.b.includes(senderAgentId) && sides.a.includes(receiverAgentId))
  );
}

function around(
  reader: WindowReader,
  index: number,
  anchor: Anchor,
  signal: AbortSignal,
) {
  const { sides } = reader.read.reads[index];
  if (!reader.client || !sides)
    throw new Error("Conversation page reader is unavailable");
  return reader.client.pairWindow({ ...LIMITS, sides, around: anchor }, signal);
}

async function probe(
  reader: WindowReader,
  anchor: Anchor,
  signal: AbortSignal,
): Promise<Probe> {
  const pages = new Map<number, Page>();
  await Promise.all(
    reader.read.reads.map(async ({ sides }, index) => {
      if (
        !sides ||
        (anchor.kind === "receipt" && !containsReceipt(sides, anchor))
      )
        return;
      const answer = await around(reader, index, anchor, signal);
      if (answer.result === "page") pages.set(index, answer);
      if (
        answer.result === "unavailable" &&
        answer.reason !== "server-unsupported"
      )
        throw new Error("Window read is unavailable");
    }),
  ).catch((error) => {
    if (!(error instanceof HostRpcError) || !isUnservedMethodCode(error.code))
      throw error;
  });
  return { reader, pages };
}

function sameReader(expected: WindowReader, current: WindowReader): boolean {
  return (
    expected.id === current.id &&
    expected.read.readId === current.read.readId &&
    expected.read.feed === current.read.feed &&
    expected.read.sidesKey === current.read.sidesKey &&
    expected.client === current.client
  );
}

async function settle(
  match: Probe,
  reader: WindowReader,
  ask: Ask,
  signal: AbortSignal,
): Promise<Stretch | null> {
  const first = match.pages.values().next().value?.anchor;
  if (!first) return null;
  const anchor = { kind: "position" as const, ...first };
  const floor = reader.read.opening?.cursor ?? null;
  const parts = await Promise.all(
    reader.read.reads.map(async (_, index): Promise<Part | null> => {
      const previous = match.pages.get(index);
      const refresh =
        previous !== undefined &&
        floor !== null &&
        isCursorAfter(floor, previous.resumeCursor);
      const page =
        previous && !refresh
          ? previous
          : await around(
              reader,
              index,
              refresh && ask.anchor.kind === "receipt" ? ask.anchor : anchor,
              signal,
            );
      return page.result === "page" &&
        (floor === null || !isCursorAfter(floor, page.resumeCursor))
        ? { before: page.next, newer: page.newer, events: page.events }
        : null;
    }),
  );
  if (!parts.every((part) => part !== null)) return null;
  const targetExists = parts.some(({ events }) =>
    events.some(
      (event) =>
        event.eventId === first.eventId &&
        event.ingestVersion >= reader.read.deletedBelow,
    ),
  );
  return targetExists ? { reader, parts } : null;
}

function shownRows(stretch: Stretch, read: PairState) {
  const before = pairReachHolding(stretch.parts)?.before ?? null;
  const newer = newerEdge(stretch.parts, read)?.newer ?? null;
  const rows = new Map(read.events);
  for (const { events } of stretch.parts) {
    for (const event of events) {
      if (event.ingestVersion >= read.deletedBelow && !rows.has(event.eventId))
        rows.set(event.eventId, normalizeCloudEvent(event));
    }
  }
  return {
    before,
    newer,
    events: [...rows]
      .filter(([eventId, row]) => {
        const place = { capturedAt: row.timestamp, eventId };
        return (
          isReadBackTo(before, place) &&
          (newer === null || compareStretchPlaces(place, newer) <= 0)
        );
      })
      .map(([, row]) => row),
  };
}

function newerEdge(
  parts: ReadonlyArray<Part>,
  read: PairState,
): Part | undefined {
  return parts.reduce<Part | undefined>((holding, part, index) => {
    if (
      part.newer === null ||
      isReadBackTo(read.reads[index].before, part.newer)
    )
      return holding;
    return !holding?.newer ||
      compareStretchPlaces(part.newer, holding.newer) < 0
      ? part
      : holding;
  }, undefined);
}

export interface ConversationWindowView {
  readonly exit: boolean;
  readonly rows: {
    readonly before: PairPosition | null;
    readonly newer: PairPosition | null;
    readonly events: ReadonlyArray<CommGraphEvent>;
  } | null;
  readonly showing: boolean;
  readonly kept: ReadonlyArray<CommGraphEvent> | null;
  readonly pause: boolean;
  readonly loadingOlder: boolean;
  readonly older: () => void;
  readonly newer: () => void;
  readonly drop: () => void;
}

function attemptFor(ask: Ask | null, attempt: Attempt | null): Attempt | null {
  const askedReceipt = ask?.anchor.kind === "receipt" ? ask.anchor : null;
  return ask !== null &&
    attempt?.ask.id !== ask.id &&
    !(
      attempt?.kind === "shown" &&
      askedReceipt !== null &&
      attempt.stretch.parts.some(({ events }) =>
        events.some(
          (event) =>
            event.originRefId === askedReceipt.messageId &&
            event.senderAgentId === askedReceipt.senderAgentId &&
            event.receiverAgentId === askedReceipt.receiverAgentId,
        ),
      )
    )
    ? null
    : attempt;
}

function ownerOf(attempt: Attempt | null): WindowReader | null {
  switch (attempt?.kind) {
    case "probed":
      return attempt.match.reader;
    case "shown":
      return attempt.stretch.reader;
    case "ended":
      return attempt.exit?.reader ?? null;
    default:
      return null;
  }
}

function advancedBound(
  page: Page | Omit<Page, "newer" | "anchor">,
  edge: Edge,
): PairPosition | null {
  if (edge === "before") return page.next;
  return "newer" in page ? page.newer : null;
}

function inspectReaders(
  readers: ReadonlyArray<WindowReader>,
  winning: WindowReader | null,
  pending: boolean,
  failed: boolean,
) {
  const reader =
    winning === null
      ? undefined
      : readers.find((current) => sameReader(winning, current));
  const competing =
    winning !== null &&
    readers.some(({ id, read }) => id !== winning.id && read.events.size > 0);
  const valid =
    !failed && !competing && (winning === null || reader !== undefined);
  const opened = readers.every(({ read }) => read.opening !== null);
  const otherEmpty = readers.every(
    ({ id, read }) =>
      id === winning?.id ||
      (read.events.size === 0 &&
        read.reads.every(({ before }) => before === null)),
  );
  const ready =
    !pending &&
    readers.length > 0 &&
    readers.every(({ client }) => client !== null);
  const invalid = !valid || (opened && winning !== null && !otherEmpty);
  return { reader, invalid, canPlace: opened && otherEmpty && !pending, ready };
}

export function useConversationWindow(args: {
  readonly ask: Ask | null;
  readonly readers: ReadonlyArray<WindowReader>;
  readonly pending: boolean;
  readonly failed: boolean;
  readonly join: (
    reader: WindowReader,
    step: Extract<PairStep, { type: "stretch" }>,
  ) => void;
}): ConversationWindowView {
  const { ask, readers, pending, failed, join } = args;
  const [attempt, setAttempt] = useState<Attempt | null>(null);
  const [olderFlight, setOlderFlight] = useState<EdgeFlight | null>(null);
  const edges = useRef(new Map<Edge, EdgeFlight>());
  const abort = useRef<AbortController | null>(null);
  const placement = useRef<number | null>(null);
  const active = attemptFor(ask, attempt);
  const winning = ownerOf(active);
  const { reader, invalid, canPlace, ready } = inspectReaders(
    readers,
    winning,
    pending,
    failed,
  );
  const currentAsk = active?.ask ?? ask;
  function finish(owner: Ask, next: Attempt): void {
    setAttempt((current) => (current?.ask.id === owner.id ? next : current));
  }
  const launch = useEffectEvent((owner: Ask, signal: AbortSignal) => {
    const anchor = owner.anchor;
    void Promise.all(
      readers.map((feed) => probe(feed, owner.anchor, signal)),
    ).then(
      (answers) => {
        if (signal.aborted) return;
        const matches = answers.filter(({ pages }) =>
          [...pages.values()].some(
            (page) =>
              anchor.kind === "receipt" ||
              page.events.some(({ eventId }) => eventId === anchor.eventId),
          ),
        );
        setAttempt(
          matches.length === 1
            ? { ask: owner, kind: "probed", match: matches[0] }
            : { ask: owner, kind: "ended" },
        );
      },
      () => {
        if (!signal.aborted) setAttempt({ ask: owner, kind: "ended" });
      },
    );
  });
  const launchAsk = active === null && ready && !invalid ? ask : null;
  useEffect(() => {
    if (launchAsk === null) return;
    abort.current?.abort();
    const controller = new AbortController();
    abort.current = controller;
    launch(launchAsk, controller.signal);
  }, [launchAsk]);

  const place = useEffectEvent(
    (candidate: Extract<Attempt, { kind: "probed" }>, owner: WindowReader) => {
      const controller = abort.current;
      if (
        !controller ||
        controller.signal.aborted ||
        placement.current === candidate.ask.id
      )
        return;
      placement.current = candidate.ask.id;
      void settle(candidate.match, owner, candidate.ask, controller.signal)
        .catch(() => null)
        .then((stretch) => {
          if (!controller.signal.aborted)
            finish(
              candidate.ask,
              stretch === null
                ? { ask: candidate.ask, kind: "ended" }
                : { ask: candidate.ask, kind: "shown", stretch },
            );
        });
    },
  );
  const ended = endedAttempt(active, currentAsk, invalid);
  if (ended !== null) setAttempt(ended);
  const terminal = active?.kind === "ended";
  useEffect(() => {
    if (terminal) abort.current?.abort();
    else if (active?.kind === "probed" && canPlace && reader)
      place(active, reader);
  }, [active, canPlace, terminal, reader]);

  const window = active?.kind === "shown" && !invalid ? active.stretch : null;
  const leaving = abandonedStretch(active, !invalid);
  const projected = windowProjection({
    reader,
    window,
    leaving,
    failed,
    olderFlight,
  });
  useWindowJoin({ window, reader, ask: currentAsk, join, finish });

  const askId = currentAsk?.id;
  useEffect(() => () => abort.current?.abort(), [askId]);

  const page = (edge: Edge) =>
    requestWindowEdge(
      {
        window,
        reader,
        owner: currentAsk,
        abort,
        edges,
        setOlderFlight,
        setAttempt,
      },
      edge,
    );
  return {
    showing: window !== null,
    exit: leaving !== undefined,
    ...projected,
    pause: currentAsk !== null && !invalid && !terminal,
    older: () => page("before"),
    newer: () => page("newer"),
    drop: () => {
      abort.current?.abort();
      if (currentAsk) setAttempt({ ask: currentAsk, kind: "ended" });
    },
  };
}

function endedAttempt(
  active: Attempt | null,
  ask: Ask | null,
  invalid: boolean,
): Attempt | null {
  if (!invalid || !ask || active?.kind === "ended") return null;
  const exit = abandonedStretch(active, false);
  return { ask, kind: "ended", ...(exit === undefined ? {} : { exit }) };
}

function windowProjection(args: {
  readonly reader: WindowReader | undefined;
  readonly window: Stretch | null;
  readonly leaving: Stretch | undefined;
  readonly failed: boolean;
  readonly olderFlight: EdgeFlight | null;
}) {
  const { reader, window, leaving, failed, olderFlight } = args;
  return {
    loadingOlder: olderFlight !== null && !olderFlight.signal.aborted,
    rows: window && reader ? shownRows(window, reader.read) : null,
    kept:
      !failed && leaving && reader
        ? shownRows(leaving, reader.read).events
        : null,
  };
}

function abandonedStretch(
  attempt: Attempt | null,
  valid: boolean,
): Stretch | undefined {
  if (attempt?.kind === "ended") return attempt.exit;
  return attempt?.kind === "shown" && !valid ? attempt.stretch : undefined;
}

function useWindowJoin(args: {
  readonly window: Stretch | null;
  readonly reader: WindowReader | undefined;
  readonly ask: Ask | null;
  readonly join: (
    reader: WindowReader,
    step: Extract<PairStep, { type: "stretch" }>,
  ) => void;
  readonly finish: (ask: Ask, state: Attempt) => void;
}): void {
  const { window, reader, ask, join, finish } = args;
  const apply = useEffectEvent(
    (owner: WindowReader, stretch: Stretch, target: Ask) => {
      join(owner, {
        type: "stretch",
        before: stretch.parts.map(({ before }) => before),
        events: stretch.parts.flatMap(({ events }) => events),
      });
      finish(target, { ask: target, kind: "ended" });
    },
  );
  useEffect(() => {
    if (!reader || !window || !ask || newerEdge(window.parts, reader.read))
      return;
    apply(reader, window, ask);
  }, [ask, reader, window]);
}

interface EdgeFlight {
  readonly edge: Edge;
  readonly index: number;
  readonly bound: PairPosition;
  readonly signal: AbortSignal;
}

function requestWindowEdge(
  args: {
    readonly window: Stretch | null;
    readonly reader: WindowReader | undefined;
    readonly owner: Ask | null;
    readonly abort: { readonly current: AbortController | null };
    readonly edges: { readonly current: Map<Edge, EdgeFlight> };
    readonly setOlderFlight: (flight: EdgeFlight | null) => void;
    readonly setAttempt: (
      update: (state: Attempt | null) => Attempt | null,
    ) => void;
  },
  edge: Edge,
): void {
  const { window, reader, owner, abort, edges, setOlderFlight, setAttempt } =
    args;
  const signal = abort.current?.signal;
  if (!window || !reader?.client || !owner || !signal || signal.aborted) return;
  if (edges.current.get(edge)?.signal === signal) return;
  const part =
    edge === "before"
      ? pairReachHolding(window.parts)
      : newerEdge(window.parts, reader.read);
  const bound = part?.[edge];
  if (!bound) return;
  const index = window.parts.indexOf(part);
  const { sides } = reader.read.reads[index];
  if (!sides) return;
  const flight = { edge, index, bound, signal };
  edges.current.set(edge, flight);
  if (edge === "before") setOlderFlight(flight);
  const answer =
    edge === "before"
      ? reader.client.pairPage({ ...LIMITS, sides, before: bound }, signal)
      : reader.client.pairWindow({ ...LIMITS, sides, after: bound }, signal);
  void answer
    .catch(() => null)
    .then((result) => {
      if (edges.current.get(edge) !== flight) return;
      edges.current.delete(edge);
      if (edge === "before") setOlderFlight(null);
      if (!signal.aborted)
        setAttempt((state) => applyWindowPage(state, owner, flight, result));
    });
}

function applyWindowPage(
  state: Attempt | null,
  ask: Ask,
  { edge, index, bound }: EdgeFlight,
  page:
    | Page
    | Omit<Page, "newer" | "anchor">
    | { readonly result: "unavailable" | "not-found" }
    | null,
): Attempt | null {
  if (state?.kind !== "shown" || state.ask.id !== ask.id) return state;
  const part = state.stretch.parts[index];
  if (part[edge] !== bound) return state;
  if (page?.result !== "page") return { ask, kind: "ended" };
  const next = advancedBound(page, edge);
  const delta = next === null ? 0 : compareStretchPlaces(next, bound);
  if (next !== null && (edge === "before" ? delta >= 0 : delta <= 0))
    return { ask, kind: "ended" };
  const parts = state.stretch.parts.slice();
  parts[index] = {
    ...part,
    [edge]: next,
    events: [...part.events, ...page.events],
  };
  return { ...state, stretch: { ...state.stretch, parts } };
}
