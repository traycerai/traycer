import { createStore } from "zustand/vanilla";
import {
  EPIC_INDEX_MAX_LEVELS,
  type EpicIndexArtifact,
  type EpicIndexLevelKey,
  type EpicIndexSort,
} from "@traycer/protocol/host/epic/index-shapes";
import type { EpicIndexPinGrade } from "@traycer/protocol/host/epic/index-subscribe";
import {
  canonicalIndexLevelKey,
  INITIAL_ARTIFACT_INDEX_STATE,
  indexPinOf,
  withoutAnswerContent,
  type ArtifactIndexState,
  type DrawnPinAnswer,
  type IndexPin,
  type IndexPinContentWithRefs,
} from "./artifact-index-store";
import {
  mergeArtifactPageDemands,
  planIndexLevelPages,
  planIndexVisibleRanges,
  STARTING_LEAD_ROWS,
  STARTING_PAGE_ROWS,
} from "./artifact-index-page-plan";
import {
  artifactPageIdIsReusable,
  artifactPagePinAnswer,
  artifactPageRevealIsReusable,
  coversRevision,
  type ArtifactPageCache,
  type ArtifactPageRevision,
  type ArtifactPageWindow,
  type HeldArtifactId,
  type HeldArtifactLevel,
} from "./artifact-page-cache";
import { pageTreeLevels } from "./artifact-page-layout";
import type {
  ArtifactIndexSession,
  ArtifactPinOutcome,
  IndexLevelHold,
  IndexLevelWindow,
  IndexLocateOutcome,
} from "./artifact-index-session";
import type {
  ArtifactPageSession,
  ArtifactPageState,
} from "./artifact-page-session";
import { artifactPinView } from "./artifact-index-pin";

interface RowHolders {
  row: number;
  content: number;
  interactive: number;
}

interface LevelHolder {
  readonly readOwner: symbol | null;
  window: IndexLevelWindow | null;
  anchors: readonly number[];
}

interface Locate {
  readonly purpose: string;
  readonly artifactId: string;
  readonly sort: EpicIndexSort;
  readonly reply: (answer: IndexLocateOutcome) => void;
}

type PagePoint = NonNullable<ArtifactPageWindow["points"]>[number];

interface PageLabel {
  readonly artifact: EpicIndexArtifact;
  readonly revision: ArtifactPageRevision;
  readonly generation: number;
}

const labelsByLevels = new WeakMap<
  ArtifactPageCache["levels"],
  ReadonlyMap<string, PageLabel>
>();

function pageLabelFor(
  cache: ArtifactPageCache,
  id: string,
): PageLabel | undefined {
  let labels = labelsByLevels.get(cache.levels);
  if (labels === undefined) {
    const byId = new Map<string, PageLabel>();
    const pages = [...cache.levels.values()].flatMap((level) => level.pages);
    for (const page of pages) {
      for (const row of page.rows) {
        if (row.row !== "artifact") continue;
        const previous = byId.get(row.artifact.id);
        if (
          previous !== undefined &&
          !coversRevision(page.revision, previous.revision)
        )
          continue;
        byId.set(row.artifact.id, {
          artifact: row.artifact,
          revision: page.revision,
          generation: page.refreshGeneration,
        });
      }
    }
    labels = byId;
    labelsByLevels.set(cache.levels, labels);
  }
  return labels.get(id);
}

function labelNeedsRead(cache: ArtifactPageCache, id: string): boolean {
  const loaded = pageLabelFor(cache, id);
  return (
    loaded === undefined ||
    loaded.generation < cache.refreshGeneration ||
    !coversRevision(loaded.revision, cache.revision) ||
    !coversRevision(loaded.revision, cache.noticedRevision)
  );
}

function expansionPoints(
  level: HeldArtifactLevel | undefined,
  offsets: ReadonlySet<number>,
): PagePoint[] {
  if (level === undefined) return [];
  const points: PagePoint[] = [];
  for (const offset of offsets) {
    const page = level.pages.find(
      ({ offset: start, rows }) =>
        start <= offset && offset < start + rows.length,
    );
    const row =
      page === undefined
        ? [...level.points.values()].find((point) => point.offset === offset)
            ?.row
        : page.rows[offset - page.offset];
    if (row?.row === "artifact")
      points.push({ row: "artifact", artifactId: row.artifact.id });
    else if (row?.row === "folder")
      points.push({ row: "folder", path: row.path });
    if (points.length === EPIC_INDEX_MAX_LEVELS) break;
  }
  return points;
}

function labelFrom(
  cache: ArtifactPageCache,
  id: string,
): EpicIndexArtifact | null {
  const held = cache.ids.get(id);
  if (held?.kind === "announced-deletion") return null;
  if (held?.answer.result === "deleted") return null;
  const loaded = pageLabelFor(cache, id);
  if (
    held?.answer.result === "live" &&
    (loaded === undefined || coversRevision(held.revision, loaded.revision))
  )
    return held.answer.row.artifact;
  return loaded?.artifact ?? null;
}

type LivePin = Extract<DrawnPinAnswer, { state: "live" }>;

function previousLivePin(previous: IndexPin | null): LivePin | null {
  if (previous?.answer?.state === "live") return previous.answer;
  if (previous?.previous?.state === "live") return previous.previous;
  return null;
}

function heldContent(
  answer: DrawnPinAnswer | null,
  previous: IndexPin | null,
  grade: EpicIndexPinGrade,
): IndexPinContentWithRefs | null {
  if (grade === "row" || answer?.state !== "live") return null;
  if (answer.content !== null && answer.content.coverage !== "unavailable")
    return answer.content;
  const last = previousLivePin(previous);
  if (
    last === null ||
    answer.row.artifact.createdAt !== last.row.artifact.createdAt ||
    answer.row.artifact.kind !== last.row.artifact.kind
  )
    return null;
  const content = last.content;
  if (content !== null && content.coverage !== "unavailable") return content;
  return previous?.retainedContent ?? null;
}

function pinFromPage(
  answer: DrawnPinAnswer | null,
  previous: IndexPin | null,
  confirmation: number | null,
  grade: EpicIndexPinGrade,
): IndexPin {
  const oldRow =
    answer?.state === "unknownId" ? previousLivePin(previous) : null;
  return {
    grade,
    answeredGrade: answer === null ? null : grade,
    acquiring: answer === null,
    answeredUnder: answer === null ? null : confirmation,
    // Published deletion remains evidence while its refresh is in flight.
    answer:
      confirmation !== null || answer?.state === "deleted" ? answer : null,
    previous: oldRow === null ? answer : withoutAnswerContent(oldRow),
    retainedContent: heldContent(answer, previous, grade),
  };
}

function pageDeletionEvidence(
  answer: DrawnPinAnswer | null,
  entry: HeldArtifactId | undefined,
  previous: IndexPin | null,
): Pick<IndexPin, "lastDeletedAt" | "lastDeletionPublication"> {
  const deletedAt =
    answer?.state === "deleted" ? answer.marker?.deletedAt : undefined;
  const lastDeletedAt = deletedAt ?? previous?.lastDeletedAt;
  const lastDeletionPublication =
    entry?.kind === "announced-deletion"
      ? entry.revision.published
      : previous?.lastDeletionPublication;
  return {
    ...(lastDeletedAt === undefined ? {} : { lastDeletedAt }),
    ...(lastDeletionPublication === undefined
      ? {}
      : { lastDeletionPublication }),
  };
}

/** Exposes the ordinary artifact readers over an open task's one page scheduler. */
export function createArtifactPageReaders(
  epicId: string,
  pages: ArtifactPageSession,
): ArtifactIndexSession {
  const store = createStore<ArtifactIndexState>()(
    () => INITIAL_ARTIFACT_INDEX_STATE,
  );
  const holders = new Map<string, RowHolders>();
  const labelHolders = new Map<string, number>();
  const levels = new Map<
    string,
    {
      readonly key: EpicIndexLevelKey;
      readonly holders: Set<LevelHolder>;
    }
  >();
  const waits = new Set<() => void>();
  const contentAnswers = new WeakMap<object, DrawnPinAnswer>();
  const rowAnswers = new WeakMap<object, DrawnPinAnswer>();
  const refused = new Set<string>();
  const refuseListeners = new Map<string, Set<() => void>>();
  const owner = Symbol();
  const locates = new Map<string, Locate>();
  let disposed = false;
  let held = false;
  let scheduled = false;
  let scope: ArtifactPageState["scope"] = null;

  function answerForEntry(
    entry: HeldArtifactId | undefined,
    grade: EpicIndexPinGrade,
  ): DrawnPinAnswer | null {
    if (entry === undefined) return null;
    const answers = grade === "content" ? contentAnswers : rowAnswers;
    const known = answers.get(entry);
    if (known !== undefined) return known;
    const answer = artifactPagePinAnswer(entry);
    const atGrade = grade === "row" ? withoutAnswerContent(answer) : answer;
    answers.set(entry, atGrade);
    return atGrade;
  }

  function projectPins(
    cache: ArtifactPageCache,
    before: ArtifactIndexState | null,
    confirmation: number | null,
  ): ArtifactIndexState["pins"] {
    const pins = new Map<string, IndexPin>();
    for (const [id, counts] of holders) {
      const grade = counts.content > 0 ? "content" : "row";
      const entry = cache.ids.get(id);
      const answer = answerForEntry(entry, grade);
      const confirmed =
        answer?.state === "deleted" || artifactPageIdIsReusable(cache, id);
      const under = confirmed ? confirmation : null;
      const previous = before === null ? null : indexPinOf(before, id);
      const sameAnswer =
        previous?.grade === grade &&
        previous.answeredUnder === under &&
        (previous.answer === answer || previous.previous === answer);
      pins.set(
        id,
        sameAnswer
          ? previous
          : {
              ...pinFromPage(answer, previous, under, grade),
              ...pageDeletionEvidence(answer, entry, previous),
            },
      );
    }
    return Object.fromEntries(pins);
  }

  function projectLevels(
    cache: ArtifactPageCache,
    confirmation: number | null,
  ): ArtifactIndexState["levels"] {
    if (cache.revision === null) return {};
    const drawn: Record<string, ArtifactIndexState["levels"][string]> = {};
    const bySort = new Map<string, ArtifactIndexState["levels"]>();
    for (const [key, { key: levelKey }] of levels) {
      const cached = cache.levels.get(key);
      if (cached === undefined) continue;
      const sortKey = JSON.stringify(levelKey.sort);
      let found = bySort.get(sortKey);
      if (found === undefined) {
        found = pageTreeLevels(cache, levelKey.sort).levels;
        bySort.set(sortKey, found);
      }
      const level = found[key];
      const current =
        cached.refreshGeneration === cache.refreshGeneration &&
        coversRevision(cached.revision, cache.noticedRevision);
      drawn[key] = {
        ...level,
        totalsCurrent: current && confirmation !== null,
        ranges: level.ranges.map((range) => ({
          ...range,
          answeredUnder:
            current &&
            range.revision === level.revision &&
            range.pageGeneration === cache.refreshGeneration
              ? confirmation
              : null,
        })),
      };
    }
    return drawn;
  }

  function publish(state: ArtifactPageState): void {
    const before = store.getState();
    const previous = state.scope === scope ? before : null;
    scope = state.scope;
    const displayScope = disposed ? null : scope;
    const attached = !held && displayScope?.current() === true;
    const confirmation =
      before.indexConfirmations + Number(attached && !previous?.indexConfirmed);
    const answeredUnder = attached ? confirmation : null;
    const connection = attached ? "open" : "connecting";
    store.setState({
      connection: disposed ? "closed" : connection,
      pageReadUnavailable: state.status === "unavailable",
      landingReadExhausted: state.landingReadExhausted,
      authorityEpoch: displayScope?.authorityEpoch ?? null,
      indexConfirmed: attached,
      indexConfirmations: confirmation,
      deletionsCue: state.deletions,
      levels:
        displayScope === null ? {} : projectLevels(state.cache, answeredUnder),
      pins:
        displayScope === null
          ? {}
          : projectPins(state.cache, previous, answeredUnder),
    });
  }

  function finishLocate(purpose: string, outcome: IndexLocateOutcome): void {
    const pending = locates.get(purpose);
    if (pending === undefined) return;
    locates.delete(purpose);
    pending.reply(outcome);
    schedule();
  }

  function cancelLocates(): void {
    for (const purpose of locates.keys())
      finishLocate(purpose, { kind: "cancelled" });
  }

  function refuseUnanswered(cache: ArtifactPageCache): void {
    for (const id of holders.keys()) {
      if (artifactPageIdIsReusable(cache, id)) continue;
      refused.add(id);
      const observers = refuseListeners.get(id);
      refuseListeners.delete(id);
      for (const notify of observers ?? []) notify();
    }
  }

  function answerLocate(state: ArtifactPageState, changedScope: boolean): void {
    if (changedScope || state.status === "unavailable") {
      cancelLocates();
      return;
    }
    const locate = locates.values().next().value;
    if (locate === undefined) return;
    const reply = state.cache.reveal;
    if (
      reply?.answer.artifactId !== locate.artifactId ||
      reply.sort.field !== locate.sort.field ||
      reply.sort.direction !== locate.sort.direction ||
      !artifactPageRevealIsReusable(state.cache)
    )
      return;
    const { answer, revision } = reply;
    const missing = answer.result === "unknown" ? "unknownId" : "deleted";
    finishLocate(locate.purpose, {
      kind: "answer",
      answer:
        answer.result === "found"
          ? {
              result: "found",
              steps: answer.steps.map((step) => ({
                ...step,
                revision: `${revision.published}:${revision.edits}`,
              })),
            }
          : { result: missing },
    });
  }

  function pageChanged(
    state: ArtifactPageState,
    previous: ArtifactPageState,
  ): void {
    const changedScope = state.scope !== previous.scope;
    if (changedScope) {
      if (previous.scope !== null) for (const cancel of [...waits]) cancel();
      refused.clear();
    }
    publish(state);
    if (labelHolders.size > 0 && state.cache !== previous.cache) schedule();
    if (state.status === "unavailable") refuseUnanswered(state.cache);
    answerLocate(state, changedScope);
  }

  function flush(): void {
    scheduled = false;
    if (disposed || held) return;
    const state = pages.store.getState();
    const levelPlans = [...levels].flatMap(([key, level]) => {
      const cached = state.cache.levels.get(key);
      const windows = [];
      const offsets = new Set<number>();
      let viewHolders = false;
      for (const holder of level.holders) {
        if (holder.readOwner !== null) continue;
        viewHolders = true;
        if (holder.window !== null)
          windows.push({
            window: holder.window,
            before: STARTING_LEAD_ROWS,
            after: STARTING_LEAD_ROWS,
          });
        for (const offset of holder.anchors) offsets.add(offset);
      }
      if (!viewHolders) return [];
      const planned =
        windows.length === 0
          ? [{ start: 0, count: 0 }]
          : planIndexLevelPages(
              windows,
              cached?.total ?? null,
              STARTING_PAGE_ROWS,
            );
      const points = expansionPoints(cached, offsets);
      const toWindow = (
        { start, count }: { start: number; count: number },
        index: number,
      ) => ({
        ...level.key,
        offset: start,
        limit: count,
        ...(index === 0 && points.length > 0 ? { points } : {}),
      });
      const grid =
        windows.length === 0
          ? planned
          : planIndexLevelPages(
              windows.map(({ window }) => ({ window, before: 0, after: 0 })),
              cached?.total ?? null,
              STARTING_PAGE_ROWS,
            );
      return [
        {
          ids: [],
          windows: planned.map(toWindow),
          withoutReadAhead: grid.map(toWindow),
          visible: planIndexVisibleRanges(
            windows.map(({ window }) => window),
            grid,
          ).map(toWindow),
        },
      ];
    });
    const ids = [...holders]
      .sort(
        ([, a], [, b]) =>
          Number(b.interactive > 0) - Number(a.interactive > 0) ||
          Number(b.content > 0) - Number(a.content > 0),
      )
      .map(([id]) => id);
    for (const id of labelHolders.keys()) {
      if (!holders.has(id) && labelNeedsRead(state.cache, id)) ids.push(id);
    }
    // The page request can carry just the oldest pending reveal.
    const locate = locates.values().next().value;
    const reveal =
      locate === undefined
        ? undefined
        : { artifactId: locate.artifactId, sort: locate.sort };
    const wanted =
      reveal === undefined
        ? ids
        : [reveal.artifactId, ...ids.filter((id) => id !== reveal.artifactId)];
    const ordinary = mergeArtifactPageDemands(
      [
        {
          windows: [],
          ids: wanted,
          ...(reveal === undefined ? {} : { reveal }),
        },
        ...levelPlans,
      ],
      [],
    );
    pages.setViewportDemand(owner, {
      ...ordinary,
      reducedWindows: {
        withoutReadAhead: mergeArtifactPageDemands(
          levelPlans.map(({ withoutReadAhead }) => ({
            windows: withoutReadAhead,
            ids: [],
          })),
          [],
        ).windows,
        visible: mergeArtifactPageDemands(
          levelPlans.map(({ visible }) => ({ windows: visible, ids: [] })),
          [],
        ).windows,
      },
    });
    if (pages.store.getState() === state) pageChanged(state, state);
  }

  function schedule(): void {
    if (disposed || scheduled) return;
    scheduled = true;
    queueMicrotask(() => {
      if (scheduled) flush();
    });
  }

  function acquire(
    id: string,
    grade: EpicIndexPinGrade,
    interactive: boolean,
  ): () => void {
    if (disposed) return () => undefined;
    const counts = holders.get(id) ?? { row: 0, content: 0, interactive: 0 };
    counts[grade] += 1;
    counts.interactive += Number(interactive);
    holders.set(id, counts);
    schedule();
    let released = false;
    return () => {
      if (released) return;
      released = true;
      counts[grade] -= 1;
      counts.interactive -= Number(interactive);
      if (counts.row + counts.content === 0) {
        refused.delete(id);
        holders.delete(id);
      }
      schedule();
    };
  }

  function holdLevel(
    key: EpicIndexLevelKey,
    readOwner: symbol | null,
  ): IndexLevelHold {
    const canonicalKey = canonicalIndexLevelKey(key);
    const level = levels.get(canonicalKey) ?? {
      key,
      holders: new Set<LevelHolder>(),
    };
    const holder: LevelHolder = { readOwner, window: null, anchors: [] };
    level.holders.add(holder);
    levels.set(canonicalKey, level);
    if (readOwner !== null) {
      pages.setReadDemand(readOwner, { ...key, offset: 0, limit: 0 });
      pages.retryMissing();
      publish(pages.store.getState());
    } else {
      schedule();
    }
    return {
      canonicalKey,
      setWindow(window) {
        if (
          window?.start === holder.window?.start &&
          window?.end === holder.window?.end
        )
          return;
        holder.window = window;
        if (!level.holders.has(holder)) return;
        if (readOwner === null) schedule();
        else
          pages.setReadDemand(readOwner, {
            ...key,
            offset: window?.start ?? 0,
            limit: window === null ? 0 : window.end - window.start,
          });
      },
      setAnchors(offsets) {
        if (
          offsets.length === holder.anchors.length &&
          offsets.every((offset, index) => offset === holder.anchors[index])
        )
          return;
        holder.anchors = offsets;
        if (level.holders.has(holder)) schedule();
      },
      release() {
        if (!level.holders.delete(holder)) return;
        if (level.holders.size === 0) levels.delete(canonicalKey);
        if (readOwner !== null) pages.setReadDemand(readOwner, null);
        schedule();
      },
    };
  }

  function pinAnswerConfirmed(artifactId: string): boolean {
    const state = store.getState();
    return (
      !held &&
      scope?.current() === true &&
      indexPinOf(state, artifactId)?.answeredUnder === state.indexConfirmations
    );
  }

  function awaitPinAnswer(
    id: string,
    grade: EpicIndexPinGrade,
    signal: AbortSignal | null,
  ): Promise<ArtifactPinOutcome> {
    if (disposed || signal?.aborted)
      return Promise.resolve({ state: "cancelled" });
    pages.retryMissing();
    return new Promise((resolve) => {
      const release = acquire(id, grade, true);
      const settle = (result: ArtifactPinOutcome): void => {
        if (!waits.delete(cancel)) return;
        unsubscribe();
        signal?.removeEventListener("abort", cancel);
        release();
        resolve(result);
      };
      const cancel = (): void => settle({ state: "cancelled" });
      const check = (): void => {
        if (pinAnswerConfirmed(id)) {
          const view = artifactPinView(indexPinOf(store.getState(), id), grade);
          if (view.state !== "pending") settle(view);
        } else if (pages.store.getState().status === "unavailable") {
          cancel();
        }
      };
      const unsubscribe = store.subscribe(check);
      waits.add(cancel);
      signal?.addEventListener("abort", cancel, { once: true });
      check();
    });
  }

  const unsubscribe = pages.store.subscribe(pageChanged);
  publish(pages.store.getState());
  return {
    epicId,
    pages,
    store,
    labels: {
      read(id) {
        const { scope: source, cache } = pages.store.getState();
        return disposed || source === null ? null : labelFrom(cache, id);
      },
      title(id) {
        const { scope: source, cache } = pages.store.getState();
        if (disposed || source === null) return null;
        const entry = cache.ids.get(id);
        if (entry?.kind === "answer" && entry.answer.result === "deleted")
          return entry.answer.marker;
        return labelFrom(cache, id);
      },
      hold(id) {
        labelHolders.set(id, (labelHolders.get(id) ?? 0) + 1);
        schedule();
        let heldLabel = true;
        return () => {
          if (!heldLabel) return;
          heldLabel = false;
          const count = labelHolders.get(id) ?? 0;
          if (count > 1) labelHolders.set(id, count - 1);
          else labelHolders.delete(id);
          schedule();
        };
      },
    },
    holdLevel: (key) => holdLevel(key, null),
    holdLevelForRead: (key) => holdLevel(key, Symbol()),
    acquirePin: (id, grade) => acquire(id, grade, false),
    pinAnswerConfirmed,
    awaitPinAnswer,
    reanswerPin(id) {
      if (!holders.has(id)) return;
      schedule();
      pages.retryMissing();
    },
    observePinCoverageLoss(id, onUncovered) {
      if (disposed || refused.has(id)) {
        onUncovered();
        return () => undefined;
      }
      const listeners = refuseListeners.get(id) ?? new Set<() => void>();
      listeners.add(onUncovered);
      refuseListeners.set(id, listeners);
      return () => {
        listeners.delete(onUncovered);
        if (listeners.size === 0) refuseListeners.delete(id);
      };
    },
    locate(purpose, artifactId, sort) {
      if (disposed) return Promise.resolve({ kind: "cancelled" });
      finishLocate(purpose, { kind: "cancelled" });
      return new Promise((reply) => {
        locates.set(purpose, { purpose, artifactId, sort, reply });
        schedule();
        pages.retryMissing();
      });
    },
    cancelLocate(purpose) {
      finishLocate(purpose, { kind: "cancelled" });
    },
    setTaskSelectionHeld(value) {
      if (value === held || disposed) return;
      held = value;
      publish(pages.store.getState());
      schedule();
    },
    flush,
    memory: () => pages.memory(),
    shedCache: (bytes) => pages.shedCache(bytes),
    subscribeMemory: (listener) => pages.store.subscribe(listener),
    dispose() {
      if (disposed) return;
      disposed = true;
      unsubscribe();
      for (const cancel of [...waits]) cancel();
      cancelLocates();
      holders.clear();
      labelHolders.clear();
      for (const level of levels.values()) {
        for (const holder of level.holders) {
          if (holder.readOwner !== null)
            pages.setReadDemand(holder.readOwner, null);
        }
      }
      levels.clear();
      refuseListeners.clear();
      refused.clear();
      pages.setViewportDemand(owner, null);
      publish(pages.store.getState());
    },
  };
}
