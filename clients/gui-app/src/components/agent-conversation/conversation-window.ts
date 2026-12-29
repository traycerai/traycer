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
import {
  compareCommGraphEvents,
  type CommGraphEvent,
} from "@/lib/comm-graph/comm-graph-events";
import { DEFAULT_TRANSPORT_RETRY_POLICY } from "@traycer-clients/shared/host-transport/retrying-messenger";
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
  readonly ended?: AbortSignal;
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
type Attempt = { readonly ask: Ask; readonly controller: AbortController } & (
  | { readonly kind: "opening" }
  | { readonly kind: "probed"; readonly match: Probe }
  | { readonly kind: "shown"; readonly stretch: Stretch }
  | { readonly kind: "ended"; readonly exit?: Stretch }
);
type WindowState = {
  readonly seen: number | undefined;
  readonly active: Attempt | null;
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
    if (
      !(error instanceof HostRpcError) ||
      !(
        isUnservedMethodCode(error.code) ||
        error.code === "DOWNGRADE_UNSUPPORTED"
      )
    )
      throw error;
  });
  return { reader, pages };
}

function sameReader(expected: WindowReader, current: WindowReader): boolean {
  return (
    expected.id === current.id &&
    expected.read.readId === current.read.readId &&
    expected.read.feed === current.read.feed &&
    expected.read.sidesKey === current.read.sidesKey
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
      .map(([, row]) => row)
      .sort(compareCommGraphEvents),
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

function nextWindowState(
  ask: Ask | null,
  current: Attempt | null,
  readers: ReadonlyArray<WindowReader>,
): WindowState {
  const shown = current?.kind === "shown" ? current : null;
  if (ask === null) return { seen: undefined, active: shown };
  if (shown && isReceiptDrawn(ask.anchor, shown.stretch, readers))
    return { seen: ask.id, active: shown };
  return {
    seen: ask.id,
    active: { ask, kind: "opening", controller: new AbortController() },
  };
}

function isReceiptDrawn(
  anchor: Anchor,
  stretch: Stretch,
  readers: ReadonlyArray<WindowReader>,
): boolean {
  if (anchor.kind !== "receipt") return false;
  const reader = readers.find((item) => sameReader(stretch.reader, item));
  return (
    reader !== undefined &&
    shownRows(stretch, reader.read).events.some(
      (event) =>
        event.originRefId === anchor.messageId &&
        event.senderAgentId === anchor.senderAgentId &&
        event.receiverAgentId === anchor.receiverAgentId,
    )
  );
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
  readonly unavailable?: boolean;
  readonly join: (
    reader: WindowReader,
    step: Extract<PairStep, { type: "stretch" }>,
  ) => void;
}): ConversationWindowView {
  const { ask, readers, pending, failed, unavailable, join } = args;
  const [olderFlight, setOlderFlight] = useState<{
    readonly flight: EdgeFlight | null;
  }>({ flight: null });
  const edges = useRef(new Map<Edge, EdgeFlight>());
  const { active, update, retire } = useOwnedAttempt(ask, readers);
  const { reader, invalid, canPlace, ready } = inspectReaders(
    readers,
    ownerOf(active),
    pending,
    failed || (unavailable === true && active?.kind !== "shown"),
  );
  retire(invalid);
  const terminal = active?.kind === "ended";
  const controller = active?.controller;
  useAttemptLifetime(controller);
  useEffect(() => {
    if (terminal) controller?.abort();
  }, [controller, terminal]);

  const reading = useWindowAdmission({
    active,
    readers,
    reader,
    ready,
    canPlace,
    invalid,
    update,
  });
  const window = active?.kind === "shown" && !invalid ? active.stretch : null;
  const leaving = abandonedStretch(active, !invalid);
  const projected = windowProjection({
    reader,
    window,
    leaving,
    failed,
    olderFlight: olderFlight.flight,
  });
  useWindowJoin({ window, reader, active, join, update });

  const page = (edge: Edge) =>
    requestWindowEdge(
      {
        window,
        reader,
        owner: active,
        edges,
        refresh: (flight) => setOlderFlight({ flight }),
        update,
      },
      edge,
    );
  return {
    showing: window !== null,
    exit: leaving !== undefined,
    ...projected,
    pause: reading || window !== null,
    older: () => page("before"),
    newer: () => page("newer"),
    drop: () => {
      if (active) update(active, (current) => ({ ...current, kind: "ended" }));
    },
  };
}

function useAttemptLifetime(controller: AbortController | undefined): void {
  const lifetime = useRef<{ controller: AbortController | undefined } | null>(
    null,
  );
  useEffect(() => {
    if (lifetime.current?.controller !== controller)
      lifetime.current?.controller?.abort();
    const current = { controller };
    lifetime.current = current;
    return () => {
      // Strict Mode sets this effect up again for the same attempt.
      queueMicrotask(() => {
        if (lifetime.current === current) controller?.abort();
      });
    };
  }, [controller]);
}

function useWindowAdmission(args: {
  readonly active: Attempt | null;
  readonly readers: ReadonlyArray<WindowReader>;
  readonly reader: WindowReader | undefined;
  readonly ready: boolean;
  readonly canPlace: boolean;
  readonly invalid: boolean;
  readonly update: (
    owner: Attempt,
    change: (current: Attempt) => Attempt,
  ) => void;
}): boolean {
  const { active, readers, reader, ready, canPlace, invalid, update } = args;
  const started = useRef<Attempt | null>(null);
  const launch = useEffectEvent((owner: Attempt) => {
    if (started.current === owner) return;
    started.current = owner;
    const { controller, ask } = owner;
    const signal = AbortSignal.any([
      controller.signal,
      ...readerSignals(readers),
    ]);
    const end = () =>
      update(owner, (current) => ({ ...current, kind: "ended" }));
    if (signal.aborted) {
      end();
      return;
    }
    signal.addEventListener("abort", end, { once: true });
    void Promise.all(readers.map((feed) => probe(feed, ask.anchor, signal)))
      .then((answers) => {
        if (signal.aborted) return;
        const matches = matchingProbes(answers, ask.anchor);
        update(owner, (current) =>
          matches.length === 1
            ? { ...current, kind: "probed", match: matches[0] }
            : { ...current, kind: "ended" },
        );
      }, end)
      .finally(() => signal.removeEventListener("abort", end));
  });
  const opening =
    active?.kind === "opening" && ready && !invalid ? active : null;
  useEffect(() => {
    if (opening) launch(opening);
  }, [opening]);

  const place = useEffectEvent(
    (candidate: Extract<Attempt, { kind: "probed" }>) => {
      if (!reader?.client || started.current === candidate) return;
      started.current = candidate;
      const signal = AbortSignal.any([
        candidate.controller.signal,
        ...readerSignals([reader]),
      ]);
      const end = () =>
        update(candidate, (current) => ({ ...current, kind: "ended" }));
      if (signal.aborted) {
        end();
        return;
      }
      signal.addEventListener("abort", end, { once: true });
      void settle(candidate.match, reader, candidate.ask, signal)
        .then((stretch) => {
          if (!signal.aborted)
            update(candidate, (current) =>
              stretch
                ? { ...current, kind: "shown", stretch }
                : { ...current, kind: "ended" },
            );
        }, end)
        .finally(() => signal.removeEventListener("abort", end));
    },
  );
  const placing =
    active?.kind === "probed" && canPlace && !invalid && reader?.client
      ? active
      : null;
  useEffect(() => {
    if (placing) place(placing);
  }, [placing]);

  return opening !== null || placing !== null;
}

function useOwnedAttempt(
  ask: Ask | null,
  readers: ReadonlyArray<WindowReader>,
) {
  const [state, setState] = useState(() => nextWindowState(ask, null, readers));
  const next =
    state.seen === ask?.id
      ? state
      : nextWindowState(ask, state.active, readers);
  if (next !== state) setState(next);
  const { active } = next;
  function update(owner: Attempt, change: (current: Attempt) => Attempt): void {
    setState((current) => {
      if (
        current.active?.controller !== owner.controller ||
        current.active.kind === "ended"
      )
        return current;
      return { ...current, active: change(current.active) };
    });
  }
  function retire(invalid: boolean): void {
    const ended = endedAttempt(active, invalid);
    if (ended) setState({ ...next, active: ended });
  }
  return { active, update, retire };
}

function readerSignals(readers: ReadonlyArray<WindowReader>): AbortSignal[] {
  return readers.flatMap(({ ended }) => (ended === undefined ? [] : [ended]));
}

function matchingProbes(
  answers: ReadonlyArray<Probe>,
  anchor: Anchor,
): Probe[] {
  return answers.filter(({ pages }) =>
    [...pages.values()].some(
      (page) =>
        anchor.kind === "receipt" ||
        page.events.some(({ eventId }) => eventId === anchor.eventId),
    ),
  );
}

function endedAttempt(
  active: Attempt | null,
  invalid: boolean,
): Attempt | null {
  if (!invalid || !active || active.kind === "ended") return null;
  const exit = abandonedStretch(active, false);
  return { ...active, kind: "ended", ...(exit === undefined ? {} : { exit }) };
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
  readonly active: Attempt | null;
  readonly join: (
    reader: WindowReader,
    step: Extract<PairStep, { type: "stretch" }>,
  ) => void;
  readonly update: (
    owner: Attempt,
    change: (current: Attempt) => Attempt,
  ) => void;
}): void {
  const { window, reader, active, join, update } = args;
  const apply = useEffectEvent(
    (owner: WindowReader, stretch: Stretch, target: Attempt) => {
      join(owner, {
        type: "stretch",
        before: stretch.parts.map(({ before }) => before),
        events: stretch.parts.flatMap(({ events }) => events),
      });
      update(target, (current) => ({ ...current, kind: "ended" }));
    },
  );
  useEffect(() => {
    if (
      !reader ||
      !window ||
      !active ||
      reader.read.unreplayed !== null ||
      newerEdge(window.parts, reader.read)
    )
      return;
    apply(reader, window, active);
  }, [active, reader, window]);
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
    readonly owner: Attempt | null;
    readonly edges: { readonly current: Map<Edge, EdgeFlight> };
    readonly refresh: (flight: EdgeFlight | null) => void;
    readonly update: (
      owner: Attempt,
      change: (current: Attempt) => Attempt,
    ) => void;
  },
  edge: Edge,
): void {
  const { window, reader, owner, edges, refresh, update } = args;
  if (!window || !reader?.client || !owner) return;
  const signal = AbortSignal.any([
    owner.controller.signal,
    ...readerSignals([reader]),
  ]);
  if (signal.aborted || edges.current.get(edge)?.signal.aborted === false)
    return;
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
  if (edge === "before") refresh(flight);
  const release = () => {
    if (edges.current.get(edge) !== flight) return;
    edges.current.delete(edge);
    refresh(edges.current.get("before") ?? null);
  };
  signal.addEventListener("abort", release, { once: true });
  const answer =
    edge === "before"
      ? reader.client.pairPage({ ...LIMITS, sides, before: bound }, signal)
      : reader.client.pairWindow({ ...LIMITS, sides, after: bound }, signal);
  void answer
    .catch(() => null)
    .then((page) => {
      if (signal.aborted) return;
      const change = readEdge(reader.read, flight, page);
      if (change === null) {
        refresh(
          edge === "newer" ? (edges.current.get("before") ?? null) : null,
        );
        const timer = setTimeout(
          release,
          DEFAULT_TRANSPORT_RETRY_POLICY.maxDelayMs,
        );
        signal.addEventListener("abort", () => clearTimeout(timer), {
          once: true,
        });
        return;
      }
      release();
      update(owner, (current) => applyWindowPage(current, flight, change));
    });
}

function readEdge(
  read: PairState,
  { edge, bound }: EdgeFlight,
  page:
    | HostCommunicationGraphPairPageResponseV21
    | Omit<Page, "newer" | "anchor">
    | null,
): (Pick<Part, "events"> & { readonly bound: PairPosition | null }) | null {
  if (page?.result !== "page") return null;
  const floor = read.opening?.cursor ?? null;
  if (floor !== null && isCursorAfter(floor, page.resumeCursor)) return null;
  const next = advancedBound(page, edge);
  if (next !== null) {
    const delta = compareStretchPlaces(next, bound);
    if (edge === "before" ? delta >= 0 : delta <= 0) return null;
  }
  return { bound: next, events: page.events };
}

function applyWindowPage(
  current: Attempt,
  { edge, index, bound }: EdgeFlight,
  change: Pick<Part, "events"> & { readonly bound: PairPosition | null },
): Attempt {
  if (current.kind !== "shown") return current;
  const parts = current.stretch.parts.slice();
  const part = parts[index];
  if (part[edge] !== bound) return current;
  parts[index] = {
    ...part,
    [edge]: change.bound,
    events: [...part.events, ...change.events],
  };
  return { ...current, stretch: { ...current.stretch, parts } };
}
