import {
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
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
import { NonAdvancingPairPageError } from "@traycer-clients/shared/host-client/communication-graph-reads";
import { compareStretchPlaces } from "@/lib/comm-graph/held-stretch";
import {
  isReadBackTo,
  pairReachHolding,
} from "@/lib/comm-graph/comm-graph-pair-reach";
import type { PairPosition, PairState, PairStep } from "./conversation-source";
import { readFailureOf } from "./use-pair-conversation";

type Page = Extract<
  HostCommunicationGraphPairPageResponseV21,
  { result: "page" }
>;
type Edge = "before" | "newer";
type Ask = { readonly id: number; readonly anchor: Anchor };
type WindowIntent =
  | Ask
  | {
      readonly id: number;
      readonly anchor: null;
      readonly messageId: string;
    };
type Part = {
  readonly before: PairPosition | null;
  readonly newer: PairPosition | null;
  readonly events: Page["events"];
};

export interface WindowReader {
  readonly id: string | null;
  readonly read: PairState;
  readonly ended?: AbortSignal;
  readonly turn?: object | null;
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
  | { readonly kind: "ended"; readonly exit?: Stretch | null }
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
    expected.read.identity === current.read.identity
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
  readonly asking: boolean;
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
  readonly turn: object | null;
  readonly edgeRecheck: number;
  readonly older: () => void;
  readonly newer: () => void;
  readonly retryOnScroll: (edge: Edge) => void;
  readonly drop: () => void;
}

function nextWindowState(
  ask: WindowIntent | null,
  current: Attempt | null,
  readers: ReadonlyArray<WindowReader>,
): WindowState {
  const shown = current?.kind === "shown" ? current : null;
  if (ask === null) return { seen: undefined, active: shown };
  if (shown && isTargetDrawn(ask, shown.stretch, readers))
    return { seen: ask.id, active: shown };
  // Without both chat IDs only ordinary history can locate an unseen message.
  if (ask.anchor === null) return { seen: ask.id, active: null };
  return {
    seen: ask.id,
    active: { ask, kind: "opening", controller: new AbortController() },
  };
}

function isTargetDrawn(
  ask: WindowIntent,
  stretch: Stretch,
  readers: ReadonlyArray<WindowReader>,
): boolean {
  if (ask.anchor?.kind === "position") return false;
  const reader = readers.find((item) => sameReader(stretch.reader, item));
  if (reader === undefined) return false;
  const events = shownRows(stretch, reader.read).events;
  if (ask.anchor === null)
    return events.some((event) => event.originRefId === ask.messageId);
  const { anchor } = ask;
  return events.some(
    (event) =>
      event.originRefId === anchor.messageId &&
      event.senderAgentId === anchor.senderAgentId &&
      event.receiverAgentId === anchor.receiverAgentId,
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
  readonly ask: WindowIntent | null;
  readonly readers: ReadonlyArray<WindowReader>;
  readonly pending: boolean;
  readonly failed: boolean;
  readonly unavailable?: boolean;
  readonly onDenied?: (reader: WindowReader) => void;
  readonly join: (
    reader: WindowReader,
    step: Extract<PairStep, { type: "stretch" }>,
  ) => void;
}): ConversationWindowView {
  const { ask, readers, pending, failed, unavailable, join, onDenied } = args;
  const [olderFlight, setOlderFlight] = useState<EdgeFlight | null>(null);
  const [edgeRecheck, setEdgeRecheck] = useState(0);
  const edges = useRef(new Map<Edge, EdgeFlight>());
  const { active, update, retire, drop } = useOwnedAttempt(ask, readers);
  const { reader, invalid, canPlace, ready } = inspectReaders(
    readers,
    ownerOf(active),
    pending,
    failed || (unavailable === true && active?.kind !== "shown"),
  );
  retire(invalid, !failed && reader !== undefined);
  const { kind, controller } = active ?? {};
  const terminal = kind === "ended";
  useAttemptLifetime(controller, terminal);
  const deny = useWindowDenial(readers, active, onDenied);

  const reading = useWindowAdmission({
    active,
    readers,
    reader,
    ready,
    canPlace,
    invalid,
    update,
    deny,
  });
  const window = active?.kind === "shown" && !invalid ? active.stretch : null;
  const leaving = abandonedStretch(active, !invalid);
  const { read, turn, ended } = reader ?? {};
  const rows = useMemo(
    () => (window && read ? shownRows(window, read) : null),
    [window, read],
  );
  const kept = useMemo(
    () => (!failed && leaving && read ? shownRows(leaving, read).events : null),
    [failed, leaving, read],
  );
  useWindowJoin({ window, reader, active, join, update });

  const page = (edge: Edge) =>
    requestWindowEdge(
      {
        window,
        reader,
        owner: active,
        edges,
        setOlderFlight,
        setEdgeRecheck,
        update,
        deny,
      },
      edge,
    );
  return {
    asking: kind === "opening" || kind === "probed",
    showing: window !== null,
    exit: leaving !== undefined,
    rows,
    kept,
    turn: turn ?? ended ?? null,
    edgeRecheck,
    loadingOlder: olderFlight !== null && !olderFlight.signal.aborted,
    pause: reading || window !== null,
    older: () => page("before"),
    newer: () => page("newer"),
    retryOnScroll: (edge) => {
      if (edges.current.get(edge)?.failed) edges.current.delete(edge);
    },
    drop,
  };
}

function useWindowDenial(
  readers: ReadonlyArray<WindowReader>,
  active: Attempt | null,
  onDenied: ((reader: WindowReader) => void) | undefined,
) {
  const current = useRef({ readers, active, onDenied });
  useLayoutEffect(() => {
    current.current = { readers, active, onDenied };
  }, [readers, active, onDenied]);
  return (owner: Attempt, reader: WindowReader) => {
    const latest = current.current;
    if (
      latest.active?.controller !== owner.controller ||
      latest.active.kind === "ended"
    )
      return;
    const match = latest.readers.find((candidate) =>
      sameReader(reader, candidate),
    );
    if (match && match.client === reader.client && match.ended === reader.ended)
      latest.onDenied?.(match);
  };
}

function useAttemptLifetime(
  controller: AbortController | undefined,
  terminal: boolean,
): void {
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
  useEffect(() => {
    if (terminal) controller?.abort();
  }, [controller, terminal]);
}

function useWindowAdmission(args: {
  readonly active: Attempt | null;
  readonly readers: ReadonlyArray<WindowReader>;
  readonly reader: WindowReader | undefined;
  readonly ready: boolean;
  readonly canPlace: boolean;
  readonly invalid: boolean;
  readonly deny: (owner: Attempt, reader: WindowReader) => void;
  readonly update: (
    owner: Attempt,
    change: (current: Attempt) => Attempt,
  ) => void;
}): boolean {
  const { active, readers, reader, ready, canPlace, invalid, update, deny } =
    args;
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
    void Promise.all(
      readers.map((feed) =>
        probe(feed, ask.anchor, signal).catch((error: unknown) => {
          if (!signal.aborted && readFailureOf(error) === "denied")
            deny(owner, feed);
          throw error;
        }),
      ),
    )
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
        .then(
          (stretch) => {
            if (!signal.aborted)
              update(candidate, (current) =>
                stretch
                  ? { ...current, kind: "shown", stretch }
                  : { ...current, kind: "ended" },
              );
          },
          (error: unknown) => {
            if (!signal.aborted && readFailureOf(error) === "denied")
              deny(candidate, reader);
            end();
          },
        )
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
  useEffect(() => {
    if (active === null) started.current = null;
  }, [active]);

  return opening !== null || placing !== null;
}

function useOwnedAttempt(
  ask: WindowIntent | null,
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
  function retire(invalid: boolean, canKeep: boolean): void {
    const ended = endedAttempt(active, invalid, canKeep);
    if (ended) setState({ ...next, active: ended });
  }
  function drop(): void {
    if (active === null) return;
    setState((current) =>
      current.active?.controller === active.controller
        ? { ...current, active: null }
        : current,
    );
  }
  return { active, update, retire, drop };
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
  canKeep: boolean,
): Attempt | null {
  if (!active) return null;
  if (active.kind === "ended")
    return active.exit && !canKeep ? { ...active, exit: null } : null;
  if (!invalid) return null;
  if (active.kind === "shown")
    return { ...active, kind: "ended", exit: canKeep ? active.stretch : null };
  return { ...active, kind: "ended" };
}

function abandonedStretch(
  attempt: Attempt | null,
  valid: boolean,
): Stretch | null | undefined {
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
  readonly turn: object | null;
  failed: boolean;
  recheckOnSettlement: boolean;
}

function canAskEdge(
  previous: EdgeFlight | undefined,
  bound: PairPosition,
  turn: object | null,
  index: number,
): boolean {
  if (!previous || previous.signal.aborted) return true;
  if (!previous.failed && previous.turn !== turn) {
    previous.recheckOnSettlement = true;
  }
  return (
    previous.failed &&
    (previous.bound !== bound ||
      previous.turn !== turn ||
      previous.index !== index)
  );
}

function requestWindowEdge(
  args: {
    readonly window: Stretch | null;
    readonly reader: WindowReader | undefined;
    readonly owner: Attempt | null;
    readonly edges: { readonly current: Map<Edge, EdgeFlight> };
    readonly setOlderFlight: (flight: EdgeFlight | null) => void;
    readonly setEdgeRecheck: (increment: (count: number) => number) => void;
    readonly deny: (owner: Attempt, reader: WindowReader) => void;
    readonly update: (
      owner: Attempt,
      change: (current: Attempt) => Attempt,
    ) => void;
  },
  edge: Edge,
): void {
  const {
    window,
    reader,
    owner,
    edges,
    setOlderFlight,
    setEdgeRecheck,
    update,
    deny,
  } = args;
  if (!window || !reader?.client || !owner) return;
  const signal = AbortSignal.any([
    owner.controller.signal,
    ...readerSignals([reader]),
  ]);
  if (signal.aborted) return;
  const part =
    edge === "before"
      ? pairReachHolding(window.parts)
      : newerEdge(window.parts, reader.read);
  const bound = part?.[edge];
  if (!bound) return;
  const index = window.parts.indexOf(part);
  const turn = reader.turn ?? reader.ended ?? null;
  if (!canAskEdge(edges.current.get(edge), bound, turn, index)) return;
  const { sides } = reader.read.reads[index];
  if (!sides) return;

  const flight: EdgeFlight = {
    edge,
    index,
    bound,
    signal,
    turn,
    failed: false,
    recheckOnSettlement: false,
  };
  edges.current.set(edge, flight);
  if (edge === "before") setOlderFlight(flight);
  const release = () => {
    if (edges.current.get(edge) !== flight) return;
    // Keep the failed bound so layout changes alone cannot retry it.
    if (!flight.failed || signal.aborted) edges.current.delete(edge);
    if (edge === "before") setOlderFlight(null);
  };
  signal.addEventListener("abort", release, { once: true });
  const answer =
    edge === "before"
      ? reader.client.pairPage({ ...LIMITS, sides, before: bound }, signal)
      : reader.client.pairWindow({ ...LIMITS, sides, after: bound }, signal);
  void answer
    .then(
      (page) => {
        if (signal.aborted) return;
        const change = readEdge(reader.read, flight, page);
        if (change === "end") update(owner, leaveWindow);
        else if (change === null) flight.failed = true;
        else
          update(owner, (current) => applyWindowPage(current, flight, change));
      },
      (error: unknown) => {
        if (signal.aborted) return;
        const failure = readFailureOf(error);
        if (failure === "denied") {
          deny(owner, reader);
          update(owner, (current) => ({
            ...current,
            kind: "ended",
            exit: null,
          }));
        } else if (
          failure === "unserved" ||
          error instanceof NonAdvancingPairPageError ||
          (error instanceof HostRpcError &&
            error.code === "DOWNGRADE_UNSUPPORTED")
        ) {
          update(owner, leaveWindow);
        } else flight.failed = true;
      },
    )
    .finally(() => {
      signal.removeEventListener("abort", release);
      const recheck =
        !signal.aborted &&
        flight.recheckOnSettlement &&
        edges.current.get(edge) === flight;
      release();
      // A replacement team client can be ready before this flight lets go.
      if (recheck) setEdgeRecheck((count) => count + 1);
    });
}

function leaveWindow(current: Attempt): Attempt {
  return current.kind === "shown"
    ? { ...current, kind: "ended", exit: current.stretch }
    : current;
}

function readEdge(
  read: PairState,
  { edge, bound }: EdgeFlight,
  page:
    | HostCommunicationGraphPairPageResponseV21
    | Omit<Page, "newer" | "anchor">
    | null,
):
  | (Pick<Part, "events"> & { readonly bound: PairPosition | null })
  | "end"
  | null {
  if (page?.result !== "page") return "end";
  const floor = read.opening?.cursor ?? null;
  if (floor !== null && isCursorAfter(floor, page.resumeCursor)) return null;
  const next = advancedBound(page, edge);
  if (next !== null) {
    const delta = compareStretchPlaces(next, bound);
    if (edge === "before" ? delta >= 0 : delta <= 0) return "end";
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
