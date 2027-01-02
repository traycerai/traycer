import { POOL_HOST_ID } from "@traycer-clients/shared/host-client/host-directory";
import { HostRpcError } from "@traycer-clients/shared/host-transport/host-messenger";
import { readSelectedArtifactLevel } from "@/components/epic-canvas/sidebar/read-selected-artifact-level";
import { isHeldArtifactLeaf } from "../artifact-index-record-rows";
import { indexArtifactRestoredAfter } from "../artifact-index-record-evidence";
import { FakeEpicIndexLane } from "@traycer-clients/shared/epic-lanes/__testing__/fake-epic-index-lane";
import { indexSessionOnLane } from "../test-support/index-session-on-lane";
import type { ArtifactIndexSession } from "../artifact-index-session";
import { createElement, type ReactNode } from "react";
import { useArtifactTabAnswer } from "@/components/epic-canvas/canvas/use-artifact-tab-answer";
import { ArtifactIndexSessionContext } from "../artifact-index-session-context";
import type { CommandRecord } from "@traycer-clients/shared/replica-runtime";
import { createArtifactRecordPort } from "@/lib/registries/artifact-record-port";
import { createLaneWriteOverlay } from "@/stores/epics/open-epic/lane-write-overlay";
import type {
  EpicWriteCommandIntent,
  LaneWriteIntent,
} from "@/stores/epics/open-epic/runtime/epic-write-command";
import { act, renderHook } from "@testing-library/react";
import { createArtifactPageReaders } from "../artifact-page-readers";
import { readArtifactPin } from "../use-artifact-pin";
import { awaitingLandingIndex } from "../use-artifact-index-root-total";
import { useArtifactPageTree } from "../use-artifact-page-tree";
import { pageTreeLevels } from "../artifact-page-layout";
import {
  artifactIndexFolderKey,
  artifactIndexTreeSelectionLayout,
  layoutArtifactIndexTree,
  TASK_ROOT,
} from "../artifact-index-tree";
import {
  drawnIndexArtifact,
  drawnIndexLevel,
  NO_INDEX_WRITES,
} from "../index-write-overlay";
import {
  EPIC_INDEX_READ_PREPARATION_WAIT_MS,
  epicIndexReadRequestSchema,
  epicIndexReadResultSchema,
  type EpicArtifactsChanged,
  type EpicIndexReadRequest,
  type EpicIndexReadResponse,
  type EpicIndexReadResult,
} from "@traycer/protocol/host/epic/index-read";
import {
  EPIC_INDEX_MAX_IDS,
  type EpicIndexLevelRow,
} from "@traycer/protocol/host/epic/index-shapes";
import {
  entryOf,
  markerOf,
  ROOT_LEVEL,
} from "@traycer-clients/shared/epic-lanes/__testing__/epic-index-fixtures";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  canonicalIndexLevelKey,
  confirmedLevelArtifacts,
  indexLevelOf,
  indexPinOf,
} from "../artifact-index-store";
import {
  type ArtifactPageRevision,
  type ArtifactPageWindow,
} from "../artifact-page-cache";
import {
  createArtifactPageSession,
  type ArtifactPageSession,
  type ArtifactPageSource,
  type ArtifactPageState,
} from "../artifact-page-session";

interface ReadCall {
  readonly request: EpicIndexReadRequest;
  readonly signal: AbortSignal;
  answer(response: EpicIndexReadResult): void;
  fail(error: Error | undefined): Promise<void>;
}

function simulatedHost(authorityEpoch: string) {
  const queued: ReadCall[] = [];
  let waiting: ((call: ReadCall) => void) | null = null;
  const read = vi.fn<ArtifactPageSource["read"]>((input, signal) => {
    const response = Promise.withResolvers<EpicIndexReadResult>();
    const call: ReadCall = {
      request: epicIndexReadRequestSchema.parse(input),
      signal,
      answer: (value) =>
        response.resolve(epicIndexReadResultSchema.parse(value)),
      fail: (error) => {
        response.reject(error ?? new Error("the simulated read failed"));
        return response.promise.then(
          () => undefined,
          () => undefined,
        );
      },
    };
    if (waiting === null) queued.push(call);
    else {
      const deliver = waiting;
      waiting = null;
      deliver(call);
    }
    return response.promise;
  });
  const source: ArtifactPageSource = {
    authorityEpoch,
    current: () => true,
    read,
  };
  return {
    source,
    read,
    nextRead() {
      const call = queued.shift();
      if (call !== undefined) return Promise.resolve(call);
      const next = Promise.withResolvers<ReadCall>();
      waiting = next.resolve;
      return next.promise;
    },
  };
}

function stateMatching(
  session: ArtifactPageSession,
  accepts: (state: ArtifactPageState) => boolean,
): Promise<ArtifactPageState> {
  const current = session.store.getState();
  if (accepts(current)) return Promise.resolve(current);
  const matching = Promise.withResolvers<ArtifactPageState>();
  const unsubscribe = session.store.subscribe((state) => {
    if (!accepts(state)) return;
    unsubscribe();
    matching.resolve(state);
  });
  return matching.promise;
}

function root(offset: number, limit: number): ArtifactPageWindow {
  return { ...ROOT_LEVEL, offset, limit };
}

function artifactRow(
  id: string,
  parentId: string | null,
): Extract<EpicIndexLevelRow, { row: "artifact" }> {
  return {
    row: "artifact",
    artifact: entryOf(id, { kind: "file", parentId }).artifact,
    childCount: 0,
  };
}

function idRow(
  artifactId: string,
  parentId: string | null,
  parent: number | null,
): EpicIndexReadResponse["ids"][number] {
  const { artifact, content } = entryOf(artifactId, { kind: "file", parentId });
  return {
    artifactId,
    result: "live",
    row: { artifact, childCount: 0, parent, refs: content },
  };
}

function answer(
  revision: ArtifactPageRevision,
  partial: Partial<Omit<EpicIndexReadResponse, "revision">>,
): EpicIndexReadResponse {
  return {
    authorityEpoch: "epoch-1",
    windows: [],
    ids: [],
    reveal: null,
    ancestors: [],
    ...partial,
    revision,
  };
}

function notice(
  revision: ArtifactPageRevision,
  deletedIds: string[],
  deletionsOverflowed: boolean,
): EpicArtifactsChanged {
  return {
    authorityEpoch: "epoch-1",
    kind: "artifactsChanged",
    hasBinaryPayload: false,
    revision,
    deletedIds,
    deletionsOverflowed,
  };
}

function rootRows(
  state: ArtifactPageState,
): readonly (EpicIndexLevelRow | null)[] {
  const level = state.cache.levels.get(canonicalIndexLevelKey(ROOT_LEVEL));
  return level?.pages.flatMap((page) => page.rows) ?? [];
}

afterEach(() => {
  vi.useRealTimers();
});

describe.each(["stream", "page"] as const)(
  "%s artifact record port",
  (mode) => {
    function reader(createdAt: number): {
      readonly session: ArtifactIndexSession;
      readonly answer: () => Promise<void>;
      readonly withhold: () => void;
    } {
      if (mode === "stream") {
        const lane = new FakeEpicIndexLane({ autoConnect: true, mode: "sync" });
        lane.upsert([entryOf("file", { kind: "file", createdAt })]);
        const session = indexSessionOnLane("epic", lane);
        return {
          session,
          answer: async () => {
            const outcome = await session.awaitPinAnswer("file", "row", null);
            expect(outcome.state).toBe("live");
          },
          withhold: () => lane.session.drop(),
        };
      }
      const computer = simulatedHost("epoch-1");
      const pages = createArtifactPageSession("epic", undefined);
      const attachment = pages.attach(computer.source);
      const session = createArtifactPageReaders("epic", pages);
      return {
        session,
        answer: async () => {
          const { artifact, content } = entryOf("file", {
            kind: "file",
            createdAt,
          });
          (await computer.nextRead()).answer(
            answer(
              { published: 1, edits: 0 },
              {
                ids: [
                  {
                    artifactId: "file",
                    result: "live",
                    row: {
                      artifact,
                      childCount: 0,
                      parent: null,
                      refs: content,
                    },
                  },
                ],
              },
            ),
          );
          await stateMatching(pages, ({ status }) => status === "ready");
        },
        withhold: () => {
          session.setTaskSelectionHeld(true);
          attachment.hold();
        },
      };
    }

    it("keeps a held row drawable and withdraws its proof before a replacement answers", async () => {
      const first = reader(1);
      const replacement = reader(2);
      let current = first.session;
      const listeners = new Set<() => void>();
      const records = createArtifactRecordPort({
        readsThroughLane: () => true,
        session: () => current,
        subscribe: (listener) => {
          listeners.add(listener);
          return () => listeners.delete(listener);
        },
      });
      const pressed = { kind: "file", createdAt: 1 } as const;
      const release = records.hold("file");
      try {
        await first.answer();
        expect(records.identityAnswer("file", pressed)).toMatchObject(pressed);

        first.withhold();
        expect(records.read("file")).toEqual({ state: "pending" });
        expect(records.identityAnswer("file", pressed)).toBeNull();
        expect(readArtifactPin(first.session, "file", "row")).toMatchObject({
          state: "pending",
          previous: { state: "live", row: { artifact: pressed } },
        });

        current = replacement.session;
        for (const listener of listeners) listener();
        expect(records.pinnedRow("file")).toBeNull();
        await replacement.answer();
        expect(records.identityAnswer("file", pressed)).toBe("refuted");
        expect(records.pinnedRow("file")?.artifact.createdAt).toBe(2);
      } finally {
        release();
        first.session.dispose();
        replacement.session.dispose();
      }
    });
  },
);

describe("a selected level read through pages", () => {
  it("retries an unavailable level once and reports a failed read before the action deadline", async () => {
    const computer = simulatedHost("epoch-1");
    const pages = createArtifactPageSession("epic", undefined);
    const attachment = pages.attach(computer.source);
    const readers = createArtifactPageReaders("epic", pages);
    const signal = new AbortController().signal;
    try {
      pages.setDemand({ windows: [root(0, 1)], ids: [] });
      await (await computer.nextRead()).fail(undefined);
      await stateMatching(pages, ({ status }) => status === "retrying");

      const selection = readSelectedArtifactLevel(
        readers,
        ROOT_LEVEL,
        signal,
        () => true,
      );
      const refuses = expect(selection).rejects.toMatchObject({
        method: "epic.deleteArtifact",
      });
      await (await computer.nextRead()).fail(undefined);
      await refuses;
    } finally {
      readers.dispose();
      attachment.close();
    }
  });

  it("waits for fresh totals after an empty level is invalidated", async () => {
    const computer = simulatedHost("epoch-1");
    const pages = createArtifactPageSession("epic", undefined);
    const attachment = pages.attach(computer.source);
    const readers = createArtifactPageReaders("epic", pages);
    try {
      pages.setViewportDemand(Symbol(), { windows: [root(0, 1)], ids: [] });
      (await computer.nextRead()).answer(
        answer(
          { published: 1, edits: 0 },
          {
            windows: [{ total: 0, folderCount: 0, rows: [], points: [] }],
          },
        ),
      );
      await stateMatching(pages, ({ status }) => status === "ready");
      attachment.notice(notice({ published: 2, edits: 0 }, [], false));
      const selection = readSelectedArtifactLevel(
        readers,
        ROOT_LEVEL,
        new AbortController().signal,
        () => true,
      );
      (await computer.nextRead()).answer(
        answer(
          { published: 2, edits: 0 },
          {
            windows: [
              {
                total: 1,
                folderCount: 0,
                rows: [artifactRow("created", null)],
                points: [],
              },
            ],
          },
        ),
      );
      expect(await selection).toMatchObject([{ id: "created" }]);
    } finally {
      readers.dispose();
      attachment.close();
    }
  });

  it("finishes a selected level read while two other views reserve ranges in that level", async () => {
    const computer = simulatedHost("epoch-1");
    const pages = createArtifactPageSession("epic", undefined);
    const attachment = pages.attach(computer.source);
    const readers = createArtifactPageReaders("epic", pages);
    const requiredOffsets = new Set<number>();
    const total = 1_000;
    const cancel = new AbortController();
    try {
      pages.setViewportDemand(Symbol(), {
        windows: [root(500, 100), root(600, 100)],
        ids: [],
      });
      pages.setViewportDemand(Symbol(), {
        windows: [root(800, 100), root(900, 100)],
        ids: [],
      });
      const selection = readSelectedArtifactLevel(
        readers,
        ROOT_LEVEL,
        cancel.signal,
        () => true,
      );
      for (;;) {
        const step = await Promise.race([
          selection.then((rows) => ({ rows })),
          computer.nextRead().then((request) => ({ request })),
        ]);
        if ("rows" in step) {
          expect(step.rows.map(({ id }) => id)).toEqual(
            Array.from({ length: total }, (_, offset) => "row-" + offset),
          );
          break;
        }
        const windows = step.request.request.windows;
        for (const window of windows) {
          if (window.limit === 200) requiredOffsets.add(window.offset);
        }
        step.request.answer(
          answer(
            { published: 1, edits: 0 },
            {
              windows: windows.map(({ offset, limit }) => ({
                total,
                folderCount: 0,
                points: [],
                rows: Array.from(
                  { length: Math.min(limit, total - offset) },
                  (_, index) => artifactRow("row-" + (offset + index), null),
                ),
              })),
            },
          ),
        );
      }
      expect(requiredOffsets.has(200)).toBe(true);
    } finally {
      cancel.abort();
      readers.dispose();
      attachment.close();
    }
  });
});

describe("artifact page readers", () => {
  it("keeps loading and repeats a prepared read within clock skew without a notice", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance"] });
    const host = simulatedHost("epoch-1");
    const pages = createArtifactPageSession("epic", undefined);
    const attached = pages.attach(host.source);
    const readers = createArtifactPageReaders("epic", pages);
    pages.setDemand({ windows: [root(0, 1)], ids: [] });
    try {
      const first = await host.nextRead();
      expect(awaitingLandingIndex(readers.store.getState())).toBe(true);
      await vi.advanceTimersByTimeAsync(
        EPIC_INDEX_READ_PREPARATION_WAIT_MS - 100,
      );
      first.answer({ kind: "preparing" });
      const repeated = await host.nextRead();
      expect(repeated.request).toEqual(first.request);
      expect(pages.store.getState().status).toBe("loading");
      expect(awaitingLandingIndex(readers.store.getState())).toBe(false);

      repeated.answer(
        answer(
          { published: 1, edits: 0 },
          {
            windows: [
              {
                total: 1,
                folderCount: 0,
                rows: [artifactRow("first", null)],
                points: [],
              },
            ],
          },
        ),
      );
      const ready = await stateMatching(
        pages,
        ({ status }) => status === "ready",
      );
      expect(rootRows(ready)).toMatchObject([{ artifact: { id: "first" } }]);
    } finally {
      readers.dispose();
      attached.close();
    }
  });

  it("backs off a premature preparing reply", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance"] });
    const host = simulatedHost("epoch-1");
    const pages = createArtifactPageSession("epic", undefined);
    const attached = pages.attach(host.source);
    pages.setDemand({ windows: [root(0, 1)], ids: [] });
    try {
      const first = await host.nextRead();
      first.answer({ kind: "preparing" });
      await stateMatching(pages, ({ status }) => status === "retrying");
      await vi.advanceTimersByTimeAsync(999);
      expect(host.read).toHaveBeenCalledTimes(1);
      await vi.advanceTimersByTimeAsync(1);
      expect(host.read).toHaveBeenCalledTimes(2);
    } finally {
      attached.close();
    }
  });

  it.each(["no notice", "a notice in flight"] as const)(
    "handles a repeated short window with %s",
    async (noticeTiming) => {
      vi.useFakeTimers();
      const computer = simulatedHost("epoch-1");
      const pages = createArtifactPageSession("epic", undefined);
      const attachment = pages.attach(computer.source);
      const window = root(0, 2);
      const oneRow = artifactRow("first", null);
      const revision = { published: 1, edits: 0 };
      const page = (rows: readonly EpicIndexLevelRow[]) =>
        answer(revision, {
          windows: [{ total: 2, folderCount: 0, rows: [...rows], points: [] }],
        });
      try {
        pages.setDemand({ windows: [window], ids: [] });
        (await computer.nextRead()).answer(page([oneRow]));
        const short = await computer.nextRead();
        expect(short.request.windows).toEqual([window]);
        if (noticeTiming === "a notice in flight")
          attachment.notice(notice(revision, [], false));
        short.answer(page([oneRow]));
        await vi.advanceTimersByTimeAsync(0);
        if (noticeTiming === "no notice") {
          expect(pages.store.getState().status).toBe("retrying");
          expect(computer.read).toHaveBeenCalledTimes(2);
          await vi.advanceTimersByTimeAsync(999);
          expect(computer.read).toHaveBeenCalledTimes(2);
          await vi.advanceTimersByTimeAsync(1);
        }
        expect(computer.read).toHaveBeenCalledTimes(3);
        expect(rootRows(pages.store.getState())).toEqual([oneRow]);
        const complete = [oneRow, artifactRow("second", null)];
        (await computer.nextRead()).answer(page(complete));
        const ready = await stateMatching(
          pages,
          ({ status }) => status === "ready",
        );
        expect(rootRows(ready)).toEqual(complete);
      } finally {
        attachment.close();
      }
    },
  );

  it("retries the first page at capped intervals and resets after an accepted reply", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance"] });
    const host = simulatedHost("epoch-1");
    const pages = createArtifactPageSession("epic", undefined);
    const attached = pages.attach(host.source);
    pages.setDemand({ windows: [root(0, 1)], ids: [] });
    const waits = [1_000, 2_000, 4_000, 8_000, 16_000, 30_000, 30_000];
    const page = (row: EpicIndexLevelRow, published: number) =>
      answer(
        { published, edits: 0 },
        {
          windows: [{ total: 1, folderCount: 0, rows: [row], points: [] }],
        },
      );
    try {
      for (const [index, delay] of waits.entries()) {
        await (await host.nextRead()).fail(undefined);
        expect(rootRows(pages.store.getState())).toEqual([]);
        await vi.advanceTimersByTimeAsync(delay - 1);
        expect(host.read).toHaveBeenCalledTimes(index + 1);
        await vi.advanceTimersByTimeAsync(1);
      }
      const original = artifactRow("file", null);
      (await host.nextRead()).answer(page(original, 1));
      await stateMatching(pages, ({ status }) => status === "ready");

      attached.notice(notice({ published: 2, edits: 0 }, [], false));
      await (await host.nextRead()).fail(undefined);
      expect(rootRows(pages.store.getState())).toEqual([original]);
      await vi.advanceTimersByTimeAsync(999);
      expect(host.read).toHaveBeenCalledTimes(waits.length + 2);
      await vi.advanceTimersByTimeAsync(1);
      const updated = artifactRow("replacement", null);
      (await host.nextRead()).answer(page(updated, 2));
      const ready = await stateMatching(
        pages,
        ({ status }) => status === "ready",
      );
      expect(rootRows(ready)).toEqual([updated]);
    } finally {
      attached.close();
    }
  });

  it.each(["hold", "close", "release window"] as const)(
    "cancels the retry when demand ends through %s",
    async (reason) => {
      vi.useFakeTimers({
        toFake: ["setTimeout", "clearTimeout", "performance"],
      });
      const host = simulatedHost("epoch-1");
      const pages = createArtifactPageSession("epic", undefined);
      const attached = pages.attach(host.source);
      pages.setDemand({ windows: [root(0, 1)], ids: [] });
      try {
        await (await host.nextRead()).fail(undefined);
        if (reason === "release window")
          pages.setDemand({ windows: [], ids: [] });
        else attached[reason]();
        await vi.advanceTimersByTimeAsync(30_000);
        expect(host.read).toHaveBeenCalledTimes(1);
      } finally {
        attached.close();
      }
    },
  );

  it.each(["notice", "scroll", "new attachment"] as const)(
    "asks immediately on %s while waiting to retry",
    async (change) => {
      vi.useFakeTimers({
        toFake: ["setTimeout", "clearTimeout", "performance"],
      });
      const host = simulatedHost("epoch-1");
      const pages = createArtifactPageSession("epic", undefined);
      let attached = pages.attach(host.source);
      pages.setDemand({ windows: [root(0, 1)], ids: [] });
      try {
        await (await host.nextRead()).fail(undefined);
        if (change === "notice")
          attached.notice(notice({ published: 1, edits: 0 }, [], false));
        else if (change === "scroll")
          pages.setDemand({ windows: [root(1, 1)], ids: [] });
        else attached = pages.attach(host.source);
        const retried = await host.nextRead();
        expect(retried.request.windows).toEqual([
          root(change === "scroll" ? 1 : 0, 1),
        ]);
        await vi.advanceTimersByTimeAsync(30_000);
        expect(host.read).toHaveBeenCalledTimes(2);
      } finally {
        attached.close();
      }
    },
  );

  it.each(["FORBIDDEN", "E_HOST_UNSUPPORTED"] as const)(
    "does not repeat the definite refusal %s",
    async (code) => {
      vi.useFakeTimers({
        toFake: ["setTimeout", "clearTimeout", "performance"],
      });
      const host = simulatedHost("epoch-1");
      const pages = createArtifactPageSession("epic", undefined);
      const attached = pages.attach(host.source);
      pages.setDemand({ windows: [root(0, 1)], ids: [] });
      try {
        await (
          await host.nextRead()
        ).fail(
          new HostRpcError({
            code,
            requestId: "read-1",
            method: "epic.index.read",
            message: "The computer refused the read.",
            fatalDetails: null,
          }),
        );
        await stateMatching(pages, ({ status }) => status === "unavailable");
        await vi.advanceTimersByTimeAsync(30_000);
        expect(host.read).toHaveBeenCalledTimes(1);
      } finally {
        attached.close();
      }
    },
  );

  it("answers an explicit open for a held artifact without waiting out a retry", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance"] });
    const host = simulatedHost("epoch-1");
    const pages = createArtifactPageSession("epic", undefined);
    const attachment = pages.attach(host.source);
    const readers = createArtifactPageReaders("epic", pages);
    const release = readers.acquirePin("file", "row");
    try {
      await (await host.nextRead()).fail(undefined);
      await stateMatching(pages, ({ status }) => status === "retrying");
      expect(host.read).toHaveBeenCalledTimes(1);

      const opening = readers.awaitPinAnswer("file", "row", null);
      await vi.advanceTimersByTimeAsync(0);
      expect(host.read).toHaveBeenCalledTimes(2);
      (await host.nextRead()).answer(
        answer(
          { published: 1, edits: 0 },
          { ids: [idRow("file", null, null)] },
        ),
      );
      expect(await opening).toMatchObject({
        state: "live",
        row: { artifact: { id: "file" } },
      });
    } finally {
      release();
      readers.dispose();
      attachment.close();
    }
  });

  it("shares one read for the viewport, a body and an explicit target", async () => {
    const computer = simulatedHost("epoch-1");
    const pages = createArtifactPageSession("epic", undefined);
    const attachment = pages.attach(computer.source);
    const readers = createArtifactPageReaders("epic", pages);
    const release = readers.acquirePin("visible", "row");
    const releaseBody = readers.acquirePin("body", "content");
    const target = readers.awaitPinAnswer("target", "row", null);
    const viewport = Symbol();
    pages.setViewportDemand(viewport, {
      windows: [root(0, 2)],
      ids: ["visible"],
    });
    try {
      const call = await computer.nextRead();
      expect(call.request.windows).toEqual([root(0, 2)]);
      const { ids } = call.request;
      expect(new Set(ids)).toEqual(new Set(["visible", "body", "target"]));
      expect(ids).toHaveLength(3);
      expect(ids.indexOf("target")).toBeLessThan(ids.indexOf("body"));
      expect(readArtifactPin(readers, "body", "content").state).toBe("pending");

      call.answer(
        answer(
          { published: 1, edits: 0 },
          {
            windows: [
              {
                total: 1,
                folderCount: 0,
                rows: [artifactRow("visible", null)],
                points: [],
              },
            ],
            ids: ids.map((id) => idRow(id, null, null)),
          },
        ),
      );
      expect(await target).toMatchObject({
        state: "live",
        row: { artifact: { id: "target" } },
      });
      expect(readArtifactPin(readers, "body", "content")).toMatchObject({
        state: "live",
        row: { artifact: { id: "body" } },
        content: { coverage: "local" },
      });
      expect(readers.pinAnswerConfirmed("body")).toBe(true);
      expect(computer.read).toHaveBeenCalledTimes(1);
    } finally {
      release();
      releaseBody();
      readers.dispose();
      attachment.close();
    }
  });

  it("says unconfirmed, not missing, for a new tab whose ID the computer does not know", async () => {
    const computer = simulatedHost("epoch-1");
    const pages = createArtifactPageSession("epic", undefined);
    const attachment = pages.attach(computer.source);
    const readers = createArtifactPageReaders("epic", pages);
    const mounted = renderHook(
      () =>
        useArtifactTabAnswer(
          { id: "file", instanceId: "page-file", type: "file" },
          { isPendingCreate: false, bodyHeld: false },
        ),
      {
        wrapper: ({ children }: { children: ReactNode }) =>
          createElement(
            ArtifactIndexSessionContext.Provider,
            { value: readers },
            children,
          ),
      },
    );
    try {
      expect(mounted.result.current).toBe("pending");
      const first = await computer.nextRead();
      await act(async () => {
        first.answer(
          answer(
            { published: 1, edits: 0 },
            { ids: [{ artifactId: "file", result: "unknown" }] },
          ),
        );
        await stateMatching(pages, ({ status }) => status === "ready");
      });
      expect(mounted.result.current).toBe("unconfirmed");
    } finally {
      mounted.unmount();
      readers.dispose();
      attachment.close();
    }
  });

  it("keeps a mounted tab open when its refreshed ID is unknown", async () => {
    const computer = simulatedHost("epoch-1");
    const pages = createArtifactPageSession("epic", undefined);
    const attachment = pages.attach(computer.source);
    const readers = createArtifactPageReaders("epic", pages);
    const mounted = renderHook(
      () =>
        useArtifactTabAnswer(
          { id: "file", instanceId: "page-file", type: "file" },
          { isPendingCreate: false, bodyHeld: false },
        ),
      {
        wrapper: ({ children }: { children: ReactNode }) =>
          createElement(
            ArtifactIndexSessionContext.Provider,
            { value: readers },
            children,
          ),
      },
    );
    try {
      const first = await computer.nextRead();
      await act(async () => {
        first.answer(
          answer(
            { published: 1, edits: 0 },
            {
              ids: [idRow("file", null, null)],
            },
          ),
        );
        await stateMatching(pages, ({ status }) => status === "ready");
      });
      expect(mounted.result.current).toBe("present");
      act(() =>
        attachment.notice(notice({ published: 2, edits: 0 }, [], false)),
      );
      const refresh = await computer.nextRead();
      await act(async () => {
        refresh.answer(
          answer(
            { published: 2, edits: 0 },
            {
              ids: [{ artifactId: "file", result: "unknown" }],
            },
          ),
        );
        await stateMatching(pages, ({ status }) => status === "ready");
      });
      expect(readers.pinAnswerConfirmed("file")).toBe(true);
      expect(readArtifactPin(readers, "file", "row").state).toBe("unknownId");
      expect(mounted.result.current).toBe("present");
    } finally {
      mounted.unmount();
      readers.dispose();
      attachment.close();
    }
  });

  it("keeps the last row but drops its content when an ID becomes unknown", async () => {
    const computer = simulatedHost("epoch-1");
    const pages = createArtifactPageSession("epic", undefined);
    const attachment = pages.attach(computer.source);
    const readers = createArtifactPageReaders("epic", pages);
    const release = readers.acquirePin("file", "content");
    const original = idRow("file", null, null);
    if (original.result !== "live") throw new Error("Expected a live file");
    try {
      (await computer.nextRead()).answer(
        answer({ published: 1, edits: 0 }, { ids: [original] }),
      );
      await stateMatching(pages, ({ status }) => status === "ready");
      expect(
        indexPinOf(readers.store.getState(), "file")?.retainedContent,
      ).toMatchObject({
        coverage: "local",
      });

      const unknown = { published: 2, edits: 0 };
      attachment.notice(notice(unknown, [], false));
      (await computer.nextRead()).answer(
        answer(unknown, { ids: [{ artifactId: "file", result: "unknown" }] }),
      );
      await stateMatching(pages, ({ status }) => status === "ready");
      expect(indexPinOf(readers.store.getState(), "file")).toMatchObject({
        answer: { state: "unknownId" },
        previous: {
          state: "live",
          row: { artifact: { id: "file" } },
          content: null,
        },
        retainedContent: null,
      });

      const restored = { published: 3, edits: 0 };
      attachment.notice(notice(restored, [], false));
      (await computer.nextRead()).answer(
        answer(restored, {
          ids: [{ ...original, row: { ...original.row, refs: null } }],
        }),
      );
      await stateMatching(pages, ({ status }) => status === "ready");
      expect(indexPinOf(readers.store.getState(), "file")).toMatchObject({
        answer: { state: "live", row: { artifact: { id: "file" } } },
        retainedContent: null,
      });
    } finally {
      release();
      readers.dispose();
      attachment.close();
    }
  });

  it("serves two sidebar locates in order and replaces only a matching purpose", async () => {
    const computer = simulatedHost("epoch-1");
    const pages = createArtifactPageSession("epic", undefined);
    const attachment = pages.attach(computer.source);
    const readers = createArtifactPageReaders("epic", pages);
    const { sort, position } = ROOT_LEVEL;
    const revision = { published: 1, edits: 0 };
    try {
      const first = readers.locate("tab-a", "a", sort);
      const readA = await computer.nextRead();
      const superseded = readers.locate("tab-b", "old-b", sort);
      const second = readers.locate("tab-b", "b", sort);
      expect(await superseded).toEqual({ kind: "cancelled" });
      readers.flush();
      expect(readA.signal.aborted).toBe(false);
      expect(readA.request.reveal).toEqual({ artifactId: "a", sort });
      const steps = [{ position, offset: 0, total: 2 }];
      readA.answer(
        answer(revision, {
          ids: [idRow("a", null, null)],
          reveal: { result: "found", artifactId: "a", steps },
        }),
      );
      expect(await first).toEqual({
        kind: "answer",
        answer: {
          result: "found",
          steps: [{ ...steps[0], revision: "1:0" }],
        },
      });
      const readB = await computer.nextRead();
      expect(readB.request.reveal).toEqual({ artifactId: "b", sort });
      readB.answer(
        answer(revision, {
          ids: [{ artifactId: "b", result: "unknown" }],
          reveal: { result: "unknown", artifactId: "b" },
        }),
      );
      expect(await second).toEqual({
        kind: "answer",
        answer: { result: "unknownId" },
      });
    } finally {
      readers.dispose();
      attachment.close();
    }
  });

  it.each(["scope", "refusal", "dispose"] as const)(
    "settles all queued sidebar locates on %s",
    async (reason) => {
      const computer = simulatedHost("epoch-1");
      const pages = createArtifactPageSession("epic", undefined);
      const attachment = pages.attach(computer.source);
      const readers = createArtifactPageReaders("epic", pages);
      try {
        const cancelled = readers.locate("tab-c", "c", ROOT_LEVEL.sort);
        const first = readers.locate("tab-a", "a", ROOT_LEVEL.sort);
        const second = readers.locate("tab-b", "b", ROOT_LEVEL.sort);
        readers.cancelLocate("tab-c");
        expect(await cancelled).toEqual({ kind: "cancelled" });
        const read = await computer.nextRead();
        expect(read.request.reveal?.artifactId).toBe("a");
        if (reason === "scope") attachment.close();
        else if (reason === "dispose") readers.dispose();
        else {
          await read.fail(
            new HostRpcError({
              code: "FORBIDDEN",
              requestId: "locate-denied",
              method: "epic.index.read",
              message: "No task access",
              fatalDetails: null,
            }),
          );
        }
        expect(await Promise.all([first, second])).toEqual([
          { kind: "cancelled" },
          { kind: "cancelled" },
        ]);
        expect(computer.read).toHaveBeenCalledTimes(1);
      } finally {
        readers.dispose();
        attachment.close();
      }
    },
  );

  it("keeps drawn pins during a hold but withdraws proof and stops the read", async () => {
    const computer = simulatedHost("epoch-1");
    const pages = createArtifactPageSession("epic", undefined);
    const attachment = pages.attach(computer.source);
    const readers = createArtifactPageReaders("epic", pages);
    const release = readers.acquirePin("file", "content");
    try {
      (await computer.nextRead()).answer(
        answer(
          { published: 1, edits: 0 },
          {
            ids: [idRow("file", null, null)],
          },
        ),
      );
      await stateMatching(pages, ({ status }) => status === "ready");
      const cue = readers.store.getState().deletionsCue;
      expect(cue).toBeGreaterThan(0);
      pages.refresh();
      const next = await computer.nextRead();
      readers.setTaskSelectionHeld(true);
      attachment.hold();
      expect(next.signal.aborted).toBe(true);
      expect(readers.store.getState()).toMatchObject({
        authorityEpoch: "epoch-1",
        indexConfirmed: false,
        deletionsCue: cue,
      });
      expect(readers.pinAnswerConfirmed("file")).toBe(false);
      expect(readArtifactPin(readers, "file", "content")).toMatchObject({
        state: "pending",
        previous: { state: "live", row: { artifact: { id: "file" } } },
      });
    } finally {
      release();
      readers.dispose();
      attachment.close();
    }
  });

  it("confirms only the page refreshed at an unchanged revision", async () => {
    const computer = simulatedHost("epoch-1");
    const pages = createArtifactPageSession("epic", undefined);
    const attachment = pages.attach(computer.source);
    const readers = createArtifactPageReaders("epic", pages);
    const level = readers.holdLevel(ROOT_LEVEL);
    const viewport = Symbol();
    const revision = { published: 1, edits: 0 };
    const rows = ["a", "b", "c", "d"].map((id) => artifactRow(id, null));
    const response = (start: number) => ({
      total: rows.length,
      folderCount: 0,
      rows: rows.slice(start, start + 2),
      points: [],
    });
    try {
      const total = await computer.nextRead();
      expect(total.request.windows).toEqual([root(0, 0)]);
      total.answer(
        answer(revision, {
          windows: [
            { total: rows.length, folderCount: 0, rows: [], points: [] },
          ],
        }),
      );
      await stateMatching(pages, ({ status }) => status === "ready");
      pages.setViewportDemand(viewport, {
        windows: [root(0, 2), root(2, 2)],
        ids: [],
      });
      (await computer.nextRead()).answer(
        answer(revision, { windows: [response(0), response(2)] }),
      );
      await stateMatching(pages, ({ status }) => status === "ready");
      expect(
        [...confirmedLevelArtifacts(readers.store.getState())].map(
          ({ id }) => id,
        ),
      ).toEqual(["a", "b", "c", "d"]);

      pages.setViewportDemand(viewport, { windows: [root(0, 2)], ids: [] });
      attachment.notice(notice(revision, [], false));
      const next = await computer.nextRead();
      expect(next.request.windows).toEqual([root(0, 2)]);
      next.answer(answer(revision, { windows: [response(0)] }));
      await stateMatching(pages, ({ status }) => status === "ready");
      expect(rootRows(pages.store.getState())).toEqual(rows);
      expect(
        [...confirmedLevelArtifacts(readers.store.getState())].map(
          ({ id }) => id,
        ),
      ).toEqual(["a", "b"]);
    } finally {
      level.release();
      readers.dispose();
      attachment.close();
    }
  });

  it("keeps the initial landing waiting while the first page is retrying", async () => {
    vi.useFakeTimers();
    const computer = simulatedHost("epoch-1");
    const pages = createArtifactPageSession("epic", undefined);
    const attachment = pages.attach(computer.source);
    const readers = createArtifactPageReaders("epic", pages);
    const level = readers.holdLevel({
      position: { kind: "root" },
      sort: { field: "updated", direction: "desc" },
    });
    try {
      const before = await computer.nextRead();
      const waiting = stateMatching(
        pages,
        ({ status }) => status === "retrying",
      );
      await before.fail(undefined);
      await waiting;
      expect(awaitingLandingIndex(readers.store.getState())).toBe(true);

      await vi.advanceTimersByTimeAsync(1_000);
      const retry = await computer.nextRead();
      retry.answer(
        answer(
          { published: 1, edits: 0 },
          {
            windows: [{ total: 1, folderCount: 0, rows: [], points: [] }],
          },
        ),
      );
      await stateMatching(pages, ({ status }) => status === "ready");
      expect(awaitingLandingIndex(readers.store.getState())).toBe(false);
    } finally {
      level.release();
      readers.dispose();
      attachment.close();
    }
  });

  it("releases task opening after a second failure while the page still retries", async () => {
    vi.useFakeTimers();
    const computer = simulatedHost("epoch-1");
    const pages = createArtifactPageSession("epic", undefined);
    const attachment = pages.attach(computer.source);
    const readers = createArtifactPageReaders("epic", pages);
    const level = readers.holdLevel(ROOT_LEVEL);
    try {
      await (await computer.nextRead()).fail(undefined);
      expect(awaitingLandingIndex(readers.store.getState())).toBe(true);
      await vi.advanceTimersByTimeAsync(1_000);
      await (await computer.nextRead()).fail(undefined);
      expect(awaitingLandingIndex(readers.store.getState())).toBe(false);

      await vi.advanceTimersByTimeAsync(2_000);
      const retry = await computer.nextRead();
      retry.answer(
        answer(
          { published: 1, edits: 0 },
          {
            windows: [{ total: 1, folderCount: 0, rows: [], points: [] }],
          },
        ),
      );
      await stateMatching(pages, ({ status }) => status === "ready");
      expect(
        indexLevelOf(readers.store.getState(), level.canonicalKey)?.total,
      ).toBe(1);
    } finally {
      level.release();
      readers.dispose();
      attachment.close();
    }
  });

  it("counts failures for task opening while notices keep queuing reads", async () => {
    const computer = simulatedHost("epoch-1");
    const pages = createArtifactPageSession("epic", undefined);
    const attachment = pages.attach(computer.source);
    const readers = createArtifactPageReaders("epic", pages);
    const level = readers.holdLevel(ROOT_LEVEL);
    const revision = { published: 1, edits: 0 };
    try {
      const first = await computer.nextRead();
      attachment.notice(notice(revision, [], false));
      await first.fail(undefined);
      expect(awaitingLandingIndex(readers.store.getState())).toBe(true);

      const second = await computer.nextRead();
      attachment.notice(notice(revision, [], false));
      await second.fail(undefined);
      expect(awaitingLandingIndex(readers.store.getState())).toBe(false);

      const third = await computer.nextRead();
      third.answer(
        answer(revision, {
          windows: [{ total: 1, folderCount: 0, rows: [], points: [] }],
        }),
      );
      await stateMatching(pages, ({ status }) => status === "ready");
      expect(readers.store.getState().landingReadExhausted).toBe(false);
    } finally {
      level.release();
      readers.dispose();
      attachment.close();
    }
  });

  it("keeps a deleted mention's title without a second row holder", async () => {
    const computer = simulatedHost("epoch-1");
    const pages = createArtifactPageSession("epic", undefined);
    const attachment = pages.attach(computer.source);
    const readers = createArtifactPageReaders("epic", pages);
    const labels = readers.labels;
    if (labels === undefined)
      throw new Error("Page readers must supply labels");
    const release = labels.hold("deleted-id");
    try {
      const read = await computer.nextRead();
      expect(read.request.ids).toEqual(["deleted-id"]);
      read.answer(
        answer(
          { published: 1, edits: 0 },
          {
            ids: [
              {
                artifactId: "deleted-id",
                result: "deleted",
                marker: { ...markerOf("deleted-id"), title: "Last name" },
              },
            ],
          },
        ),
      );
      await stateMatching(pages, ({ status }) => status === "ready");
      expect(labels.read("deleted-id")).toBeNull();
      expect(labels.title("deleted-id")).toMatchObject({ title: "Last name" });
    } finally {
      release();
      readers.dispose();
      attachment.close();
    }
  });

  it("keeps answered labels while reading the next batch of held labels", async () => {
    const computer = simulatedHost("epoch-1");
    const pages = createArtifactPageSession("epic", undefined);
    const attachment = pages.attach(computer.source);
    const readers = createArtifactPageReaders("epic", pages);
    const labels = readers.labels;
    if (labels === undefined)
      throw new Error("Page readers must supply labels");
    const ids = Array.from(
      { length: EPIC_INDEX_MAX_IDS + 1 },
      (_, i) => `label-${i}`,
    );
    const releases = ids.map((id) => labels.hold(id));
    function respond(read: ReadCall, published: number) {
      read.answer(
        answer(
          { published, edits: 0 },
          { ids: read.request.ids.map((id) => idRow(id, null, null)) },
        ),
      );
    }
    try {
      const first = await computer.nextRead();
      expect(first.request.ids).toEqual(ids.slice(0, EPIC_INDEX_MAX_IDS));
      expect(first.request.windows).toEqual([]);
      respond(first, 1);

      const last = await computer.nextRead();
      expect(last.request.ids).toEqual([ids[EPIC_INDEX_MAX_IDS]]);
      respond(last, 1);
      await stateMatching(pages, ({ status }) => status === "ready");
      expect(labels.read(ids[0])?.id).toBe(ids[0]);
      expect(labels.read(ids[EPIC_INDEX_MAX_IDS])?.id).toBe(
        ids[EPIC_INDEX_MAX_IDS],
      );

      attachment.notice(notice({ published: 2, edits: 0 }, [], false));
      respond(await computer.nextRead(), 2);
      const remaining = await computer.nextRead();
      expect(remaining.request.ids).toEqual([ids[EPIC_INDEX_MAX_IDS]]);
      respond(remaining, 2);
      const refreshed = await stateMatching(
        pages,
        ({ status }) => status === "ready",
      );
      expect(refreshed.cache.ids.size).toBe(ids.length);
    } finally {
      for (const release of releases) release();
      readers.dispose();
      attachment.close();
    }
  });

  it("uses a held row to name a visible label without a by-ID read", async () => {
    const computer = simulatedHost("epoch-1");
    const pages = createArtifactPageSession("epic", undefined);
    const attachment = pages.attach(computer.source);
    const readers = createArtifactPageReaders("epic", pages);
    const labels = readers.labels;
    if (labels === undefined)
      throw new Error("Page readers must supply labels");
    const viewport = Symbol();
    pages.setViewportDemand(viewport, { windows: [root(0, 1)], ids: [] });
    const first = await computer.nextRead();
    const row = artifactRow("named", null);
    first.answer(
      answer(
        { published: 1, edits: 0 },
        {
          windows: [{ total: 1, folderCount: 0, rows: [row], points: [] }],
        },
      ),
    );
    await stateMatching(pages, ({ status }) => status === "ready");

    const release = labels.hold("named");
    try {
      readers.flush();
      expect(labels.read("named")).toMatchObject({ id: "named", kind: "file" });
      expect(computer.read).toHaveBeenCalledTimes(1);
      attachment.notice(notice({ published: 2, edits: 0 }, ["named"], false));
      expect(labels.read("named")).toBeNull();
    } finally {
      release();
      readers.dispose();
      attachment.close();
    }
  });

  it("keeps leaf evidence from a drawn page without a pin during a hold", async () => {
    const computer = simulatedHost("epoch-1");
    const pages = createArtifactPageSession("epic", undefined);
    const attachment = pages.attach(computer.source);
    const readers = createArtifactPageReaders("epic", pages);
    try {
      pages.setViewportDemand(Symbol(), { windows: [root(0, 2)], ids: [] });
      (await computer.nextRead()).answer(
        answer(
          { published: 1, edits: 0 },
          {
            windows: [
              {
                total: 2,
                folderCount: 0,
                rows: [
                  artifactRow("leaf", null),
                  { ...artifactRow("parent", null), childCount: 1 },
                ],
                points: [],
              },
            ],
          },
        ),
      );
      await stateMatching(pages, ({ status }) => status === "ready");
      attachment.hold();
      expect(isHeldArtifactLeaf(readers, "leaf")).toBe(true);
      expect(isHeldArtifactLeaf(readers, "parent")).toBe(false);
      expect(isHeldArtifactLeaf(readers, "unseen")).toBe(false);
    } finally {
      readers.dispose();
      attachment.close();
    }
  });

  it.each(["named notice", "tombstone"] as const)(
    "keeps deletion evidence from a %s after the artifact is restored",
    async (evidence) => {
      const computer = simulatedHost("epoch-1");
      const pages = createArtifactPageSession("epic", undefined);
      const attachment = pages.attach(computer.source);
      const readers = createArtifactPageReaders("epic", pages);
      const release = readers.acquirePin("file", "row");
      try {
        (await computer.nextRead()).answer(
          answer(
            { published: 1, edits: 0 },
            { ids: [idRow("file", null, null)] },
          ),
        );
        await stateMatching(pages, ({ status }) => status === "ready");
        const before = readers.store.getState();
        const deleteReply = Promise.withResolvers<void>();
        const restoredAtReply = deleteReply.promise.then(() =>
          indexArtifactRestoredAfter(readers.store.getState(), before, "file"),
        );
        expect(indexPinOf(before, "file")?.answer?.state).toBe("live");

        if (evidence === "named notice") {
          attachment.notice(
            notice({ published: 2, edits: 0 }, ["file"], false),
          );
          expect(readArtifactPin(readers, "file", "row")).toEqual({
            state: "deleted",
            marker: null,
          });
        } else {
          attachment.notice(notice({ published: 2, edits: 0 }, [], false));
          (await computer.nextRead()).answer(
            answer(
              { published: 2, edits: 0 },
              {
                ids: [
                  {
                    artifactId: "file",
                    result: "deleted",
                    marker: { ...markerOf("file"), deletedAt: 60 },
                  },
                ],
              },
            ),
          );
          await stateMatching(
            pages,
            ({ cache }) => cache.revision?.published === 2,
          );
          pages.refresh();
        }
        (await computer.nextRead()).answer(
          answer(
            { published: 3, edits: 0 },
            { ids: [idRow("file", null, null)] },
          ),
        );
        await stateMatching(
          pages,
          ({ cache }) => cache.revision?.published === 3,
        );

        deleteReply.resolve();
        expect(await restoredAtReply).toBe(true);
        const restored = indexPinOf(readers.store.getState(), "file");
        expect(restored?.answer?.state).toBe("live");
        if (evidence === "named notice") {
          expect(restored?.lastDeletionPublication).toBe(2);
          expect(restored).not.toHaveProperty("lastDeletedAt");
        } else {
          expect(restored?.lastDeletedAt).toBe(60);
        }
      } finally {
        release();
        readers.dispose();
        attachment.close();
      }
    },
  );

  it("keeps a named deletion across an unknown reply and discards it on a new attachment", async () => {
    const computer = simulatedHost("epoch-1");
    const pages = createArtifactPageSession("epic", undefined);
    const attachment = pages.attach(computer.source);
    const readers = createArtifactPageReaders("epic", pages);
    const release = readers.acquirePin("file", "content");
    const first = await computer.nextRead();
    first.answer(
      answer({ published: 5, edits: 1 }, { ids: [idRow("file", null, null)] }),
    );
    await stateMatching(pages, ({ status }) => status === "ready");

    attachment.notice(notice({ published: 6, edits: 1 }, ["file"], false));
    expect(readArtifactPin(readers, "file", "row")).toEqual({
      state: "deleted",
      marker: null,
    });
    const next = await computer.nextRead();
    next.answer(
      answer(
        { published: 6, edits: 1 },
        {
          ids: [{ artifactId: "file", result: "unknown" }],
        },
      ),
    );
    await stateMatching(pages, ({ status }) => status === "ready");
    expect(readArtifactPin(readers, "file", "row").state).toBe("deleted");

    const replacement = simulatedHost("epoch-1");
    const active = pages.attach(replacement.source);
    try {
      expect(readArtifactPin(readers, "file", "content")).toEqual({
        state: "pending",
        previous: null,
        retained: null,
      });
      const call = await replacement.nextRead();
      call.answer(
        answer(
          { published: 1, edits: 0 },
          { ids: [idRow("file", null, null)] },
        ),
      );
      await stateMatching(pages, ({ status }) => status === "ready");
      expect(readers.pinAnswerConfirmed("file")).toBe(true);
      expect(readArtifactPin(readers, "file", "content").state).toBe("live");
    } finally {
      release();
      readers.dispose();
      active.close();
    }
  });
});

function pageWriteRig(pages: ArtifactPageSession) {
  const readers = createArtifactPageReaders("epic", pages);
  const port = createArtifactRecordPort({
    readsThroughLane: () => true,
    session: () => readers,
    subscribe: () => () => undefined,
  });
  const overlay = createLaneWriteOverlay({
    records: port,
    scheduler: {
      schedule(delay, run) {
        const timer = setTimeout(run, delay);
        return { cancel: () => clearTimeout(timer) };
      },
      scheduleMicrotask: queueMicrotask,
    },
    publish: () => undefined,
    scope: () => ({ authorityEpoch: "epoch-1", cycle: 1 }),
    observe: () => undefined,
  });
  return { readers, overlay };
}

describe("landed writes over page replies", () => {
  it("holds the last repeated title over a page showing the pre-write title", async () => {
    vi.useFakeTimers();
    const computer = simulatedHost("epoch-1");
    const pages = createArtifactPageSession("epic", undefined);
    const attachment = pages.attach(computer.source);
    const { overlay, readers } = pageWriteRig(pages);
    const view = Symbol();
    const viewport = { windows: [root(0, 1)], ids: [] };
    const release = readers.acquirePin("file", "row");
    const original = artifactRow("file", null);
    const base = { ...original.artifact, title: "A" };
    const fileAt = (title: string) => ({
      artifactId: "file",
      result: "live" as const,
      row: {
        artifact: { ...base, title },
        childCount: 0,
        parent: null,
        refs: null,
      },
    });
    const give = (read: ReadCall, published: number, title: string) => {
      const file = fileAt(title);
      read.answer(
        answer(
          { published, edits: 0 },
          {
            windows: read.request.windows.map(() => ({
              total: 1,
              folderCount: 0,
              rows: [{ ...original, artifact: file.row.artifact }],
              points: [],
            })),
            ids: read.request.ids.map(() => file),
          },
        ),
      );
    };
    try {
      pages.setViewportDemand(view, viewport);
      give(await computer.nextRead(), 1, "A");
      await stateMatching(pages, ({ status }) => status === "ready");
      for (const [index, title] of ["B", "C", "B"].entries()) {
        const intent: LaneWriteIntent = {
          kind: "rename-artifact",
          artifactId: "file",
          title,
        };
        const write = overlay.begin(intent);
        if (write === null)
          throw new Error("The pinned row must admit the rename");
        const commandId = `rename-${index}`;
        write.stamp(commandId);
        overlay.followCommands([
          {
            commandId,
            intent,
            state: "committed",
            delivery: "settled",
            issuedAtMs: 0,
            attempts: 1,
            expectedEntityVersion: null,
            resolution: null,
          },
        ]);
      }
      pages.setViewportDemand(view, null);
      attachment.notice(notice({ published: 2, edits: 0 }, [], false));
      const pin = await computer.nextRead();
      expect(pin.request.windows).toEqual([]);
      give(pin, 2, "B");
      await stateMatching(pages, ({ status }) => status === "ready");
      expect(readArtifactPin(readers, "file", "row")).toMatchObject({
        state: "live",
        row: { artifact: { title: "B" } },
      });

      vi.advanceTimersByTime(30_000);
      expect(drawnIndexArtifact(base, overlay.writes()).title).toBe("B");

      pages.setViewportDemand(view, viewport);
      give(await computer.nextRead(), 2, "B");
      await stateMatching(pages, ({ status }) => status === "ready");
      expect(overlay.writes().overlay.size).toBe(0);
    } finally {
      release();
      overlay.dispose();
      readers.dispose();
      attachment.close();
    }
  });

  it.each(["unknown outcome", "no observed echo"] as const)(
    "expires a landed rename with %s while a current ID still shows its baseline",
    async (outcome) => {
      vi.useFakeTimers();
      const computer = simulatedHost("epoch-1");
      const pages = createArtifactPageSession("epic", undefined);
      const attachment = pages.attach(computer.source);
      const { readers, overlay } = pageWriteRig(pages);
      const release = readers.acquirePin("file", "row");
      const firstRevision = { published: 1, edits: 0 };
      const nextRevision = { published: 2, edits: 0 };
      try {
        (await computer.nextRead()).answer(
          answer(firstRevision, {
            ids: [idRow("file", null, null)],
          }),
        );
        await stateMatching(pages, ({ status }) => status === "ready");
        const intent: LaneWriteIntent = {
          kind: "rename-artifact",
          artifactId: "file",
          title: "New name",
        };
        const write = overlay.begin(intent);
        if (write === null)
          throw new Error("The pinned row must admit the rename");
        const commandId = "uncertain-rename";
        write.stamp(commandId);
        const command: CommandRecord<EpicWriteCommandIntent> = {
          commandId,
          intent,
          state: outcome === "unknown outcome" ? "pending" : "committed",
          delivery:
            outcome === "unknown outcome" ? "unknown-outcome" : "settled",
          issuedAtMs: 0,
          attempts: 1,
          expectedEntityVersion: null,
          resolution: null,
        };
        overlay.followCommands([command]);
        expect(overlay.writes().overlay.size).toBe(1);

        attachment.notice(notice(nextRevision, [], false));
        (await computer.nextRead()).answer(
          answer(nextRevision, {
            ids: [idRow("file", null, null)],
          }),
        );
        await stateMatching(pages, ({ status }) => status === "ready");
        expect(readers.pinAnswerConfirmed("file")).toBe(true);
        vi.advanceTimersByTime(30_000);
        expect(overlay.writes().overlay.size).toBe(0);
      } finally {
        release();
        overlay.dispose();
        readers.dispose();
        attachment.close();
      }
    },
  );

  it.each(["rename", "move", "status"] as const)(
    "keeps a landed %s on an older window until that window answers",
    async (kind) => {
      vi.useFakeTimers();
      const computer = simulatedHost("epoch-1");
      const pages = createArtifactPageSession("epic", undefined);
      const attachment = pages.attach(computer.source);
      const { readers, overlay } = pageWriteRig(pages);
      const id = "ticket";
      const parentId = "destination";
      const parent = entryOf(parentId, { kind: "spec" }).artifact;
      const resident = artifactRow("resident", parentId);
      const before = entryOf(id, {
        kind: "ticket",
        title: "Original",
      }).artifact;
      if (before.kind !== "ticket")
        throw new Error("Expected a ticket fixture");
      const updated = {
        ...before,
        title: kind === "rename" ? "Renamed" : before.title,
        parentId: kind === "move" ? parentId : before.parentId,
        status: kind === "status" ? (2 as const) : before.status,
      };
      let intent: LaneWriteIntent;
      if (kind === "rename")
        intent = {
          kind: "rename-artifact",
          artifactId: id,
          title: updated.title,
        };
      else if (kind === "move")
        intent = { kind: "reparent-artifact", artifactId: id, parentId };
      else
        intent = {
          kind: "update-artifact-status",
          artifactId: id,
          artifactType: "ticket",
          status: 2,
        };
      const childWindow: ArtifactPageWindow = {
        ...root(0, 2),
        position: { kind: "artifact", artifactId: parentId },
      };
      const wanted = { windows: [root(0, 2), childWindow], ids: [] };
      const viewport = Symbol();
      const current = { published: 2, edits: 0 };
      const initial = { published: 1, edits: 0 };
      function respond(call: ReadCall, after: boolean): void {
        const ticket = after ? updated : before;
        const moved = after && kind === "move";
        const row = {
          row: "artifact" as const,
          artifact: ticket,
          childCount: 0,
        };
        const container = {
          row: "artifact" as const,
          artifact: parent,
          childCount: moved ? 2 : 1,
        };
        const rootRows = moved ? [container] : [container, row];
        const childRows = moved ? [resident, row] : [resident];
        call.answer(
          answer(after ? current : initial, {
            windows: call.request.windows.map((window) => {
              const rows =
                window.position.kind === "root" ? rootRows : childRows;
              return { total: rows.length, folderCount: 0, rows, points: [] };
            }),
            ids: call.request.ids.map((artifactId) => ({
              artifactId,
              result: "live",
              row:
                artifactId === id
                  ? {
                      artifact: ticket,
                      childCount: 0,
                      refs: null,
                      parent: moved ? 0 : null,
                    }
                  : {
                      artifact: parent,
                      childCount: moved ? 2 : 1,
                      refs: null,
                      parent: null,
                    },
            })),
            ancestors:
              moved && call.request.ids.includes(id)
                ? [
                    [
                      {
                        step: "artifact",
                        id: parentId,
                        kind: "spec",
                        title: parent.title,
                        folderName: parent.folderName,
                        relativePath: null,
                      },
                      null,
                    ],
                  ]
                : [],
          }),
        );
      }
      function drawnTicket() {
        const { levels } = pageTreeLevels(
          pages.store.getState().cache,
          ROOT_LEVEL.sort,
        );
        return Object.values(levels).flatMap((level) =>
          drawnIndexLevel(level, overlay.writes())
            .loadedRows()
            .flatMap(({ at }) =>
              at.row.row === "artifact" && at.row.artifact.id === id
                ? [{ position: level.key.position, artifact: at.row.artifact }]
                : [],
            ),
        );
      }
      const expected = [
        {
          position:
            kind === "move" ? childWindow.position : ROOT_LEVEL.position,
          artifact: updated,
        },
      ];
      try {
        pages.setViewportDemand(viewport, wanted);
        respond(await computer.nextRead(), false);
        await stateMatching(pages, ({ status }) => status === "ready");
        const write = overlay.begin(intent);
        if (write === null)
          throw new Error("The loaded row must admit the write");
        const commandId = "local-write";
        const command: CommandRecord<EpicWriteCommandIntent> = {
          commandId,
          intent,
          state: "committed",
          delivery: "settled",
          issuedAtMs: 0,
          attempts: 1,
          expectedEntityVersion: null,
          resolution: null,
        };
        write.stamp(commandId);
        respond(await computer.nextRead(), false);
        await stateMatching(pages, ({ status }) => status === "ready");
        overlay.followCommands([command]);
        expect(drawnTicket()).toEqual(expected);
        const byId = readArtifactPin(readers, id, "row");
        if (byId.state !== "live")
          throw new Error("Expected the held by-ID row");
        expect(drawnIndexArtifact(byId.row.artifact, overlay.writes())).toEqual(
          updated,
        );

        pages.setViewportDemand(viewport, null);
        attachment.notice(notice(current, [], false));
        const pinReply = await computer.nextRead();
        expect(pinReply.request.windows).toEqual([]);
        respond(pinReply, true);
        await stateMatching(pages, ({ status }) => status === "ready");
        expect(readArtifactPin(readers, id, "row")).toMatchObject({
          state: "live",
          row: { artifact: updated },
        });
        vi.advanceTimersByTime(30_000);
        expect(drawnTicket()).toEqual(expected);
        expect(overlay.writes().overlay.size).toBe(1);

        pages.setViewportDemand(viewport, wanted);
        respond(await computer.nextRead(), true);
        await stateMatching(pages, ({ status }) => status === "ready");
        expect(overlay.writes().overlay.size).toBe(0);
        expect(drawnTicket()).toEqual(expected);

        pages.refresh();
        respond(await computer.nextRead(), false);
        await stateMatching(pages, ({ status }) => status === "retrying");
        expect(drawnTicket()).toEqual(expected);
      } finally {
        overlay.dispose();
        readers.dispose();
        attachment.close();
      }
    },
  );
});

describe("artifact page store", () => {
  it("asks for an expanded artifact's position separately under each visible sort", async () => {
    const host = simulatedHost("epoch-1");
    const session = createArtifactPageSession("epic", undefined);
    const attachment = session.attach(host.source);
    const point = { row: "artifact", artifactId: "expanded" } as const;
    const byName = {
      ...root(0, 0),
      sort: { field: "name", direction: "asc" } as const,
      points: [point],
    };
    const byUpdated = {
      ...root(0, 0),
      sort: { field: "updated", direction: "desc" } as const,
      points: [point],
    };
    try {
      session.setViewportDemand(Symbol(), { windows: [byName], ids: [] });
      session.setViewportDemand(Symbol(), { windows: [byUpdated], ids: [] });
      session.setViewportDemand(Symbol(), { windows: [byName], ids: [] });
      const updatedCounts = { ...root(0, 0), sort: byUpdated.sort };
      for (const published of [1, 2]) {
        if (published === 2)
          attachment.notice(notice({ published, edits: 0 }, [], false));
        const first = await host.nextRead();
        expect(first.request.windows).toEqual([byName, updatedCounts]);
        first.answer(
          answer(
            { published, edits: 0 },
            {
              windows: [
                { total: 5, folderCount: 0, rows: [], points: [0] },
                { total: 5, folderCount: 0, rows: [], points: [] },
              ],
            },
          ),
        );
        const second = await host.nextRead();
        expect(second.request.windows).toEqual([byUpdated]);
        second.answer(
          answer(
            { published, edits: 0 },
            {
              windows: [{ total: 5, folderCount: 0, rows: [], points: [4] }],
            },
          ),
        );
        const ready = await stateMatching(
          session,
          ({ status }) => status === "ready",
        );
        for (const [window, offset] of [
          [byName, 0],
          [byUpdated, 4],
        ] as const) {
          const level = ready.cache.levels.get(canonicalIndexLevelKey(window));
          expect(
            [...(level?.points.values() ?? [])].map((point) => point.offset),
          ).toEqual([offset]);
        }
      }
    } finally {
      attachment.close();
    }
  });

  it("accepts a page that already covers every notice received during its read", async () => {
    const host = simulatedHost("epoch-1");
    const session = createArtifactPageSession("epic", undefined);
    const attachment = session.attach(host.source);
    try {
      session.setDemand({ windows: [root(0, 1)], ids: [] });
      const read = await host.nextRead();
      for (const published of [1, 2, 3])
        attachment.notice(notice({ published, edits: 0 }, [], false));
      const row = artifactRow("latest", null);
      expect(host.read).toHaveBeenCalledTimes(1);
      read.answer(
        answer(
          { published: 3, edits: 0 },
          {
            windows: [{ total: 1, folderCount: 0, rows: [row], points: [] }],
          },
        ),
      );
      const ready = await stateMatching(
        session,
        ({ status }) => status === "ready",
      );
      expect(rootRows(ready)).toEqual([row]);
      expect(host.read).toHaveBeenCalledTimes(1);
    } finally {
      attachment.close();
    }
  });

  it("rereads a file reference after a notice at the same revision", async () => {
    const computer = simulatedHost("epoch-1");
    const pages = createArtifactPageSession("epic", undefined);
    const attachment = pages.attach(computer.source);
    const readers = createArtifactPageReaders("epic", pages);
    const release = readers.acquirePin("file", "content");
    const revision = { published: 9, edits: 6 };
    const previous = idRow("file", null, null);
    if (previous.result !== "live" || previous.row.refs?.refs !== "object")
      throw new Error("Expected a file with an object reference");
    const sha256 = "b".repeat(64);
    try {
      const first = await computer.nextRead();
      attachment.notice(notice(revision, [], false));
      first.answer(answer(revision, { ids: [previous] }));

      const second = await computer.nextRead();
      expect(second.request.ids).toEqual(["file"]);
      expect(readArtifactPin(readers, "file", "content").state).toBe("pending");
      second.answer(
        answer(revision, {
          ids: [
            {
              ...previous,
              row: {
                ...previous.row,
                refs: {
                  refs: "object",
                  object: { ...previous.row.refs.object, sha256 },
                },
              },
            },
          ],
        }),
      );
      await stateMatching(pages, ({ status }) => status === "ready");
      expect(readArtifactPin(readers, "file", "content")).toMatchObject({
        state: "live",
        content: { refs: { object: { sha256 } } },
      });
    } finally {
      release();
      readers.dispose();
      attachment.close();
    }
  });

  it("starts the pending window before subscriber work after the first reply", async () => {
    const host = simulatedHost("epoch-1");
    const session = createArtifactPageSession("epic", undefined);
    const attachment = session.attach(host.source);
    const firstWindow = root(0, 1);
    const nextWindow = root(1, 1);
    session.setDemand({ windows: [firstWindow], ids: [] });
    const first = await host.nextRead();
    session.setDemand({ windows: [firstWindow, nextWindow], ids: [] });

    const observed = Promise.withResolvers<number>();
    const unsubscribe = session.store.subscribe((state, previous) => {
      if (state.cache.levels === previous.cache.levels) return;
      queueMicrotask(() => observed.resolve(host.read.mock.calls.length));
    });
    try {
      first.answer(
        answer(
          { published: 1, edits: 0 },
          {
            windows: [
              {
                total: 2,
                folderCount: 0,
                rows: [artifactRow("first-row", null)],
                points: [],
              },
            ],
          },
        ),
      );
      expect(await observed.promise).toBe(2);
      expect((await host.nextRead()).request.windows).toEqual([nextWindow]);
    } finally {
      unsubscribe();
      attachment.close();
    }
  });

  it("places an expanded parent at its newer point while its older page is held", async () => {
    const host = simulatedHost("epoch-1");
    const session = createArtifactPageSession("epic", undefined);
    const attachment = session.attach(host.source);
    const parent = { ...artifactRow("parent", null), childCount: 1 };
    session.setDemand({ windows: [root(0, 1)], ids: [] });
    (await host.nextRead()).answer(
      answer(
        { published: 1, edits: 0 },
        {
          windows: [{ total: 600, folderCount: 0, rows: [parent], points: [] }],
        },
      ),
    );
    await stateMatching(session, ({ status }) => status === "ready");
    session.setDemand({
      windows: [
        {
          ...root(0, 0),
          points: [{ row: "artifact", artifactId: "parent" }],
        },
      ],
      ids: [],
    });
    (await host.nextRead()).answer(
      answer(
        { published: 2, edits: 0 },
        {
          windows: [{ total: 600, folderCount: 0, rows: [], points: [500] }],
        },
      ),
    );
    await stateMatching(session, ({ status }) => status === "ready");
    const { levels } = pageTreeLevels(
      session.store.getState().cache,
      ROOT_LEVEL.sort,
    );
    const layout = layoutArtifactIndexTree(
      levels,
      {
        sort: ROOT_LEVEL.sort,
        expanded: new Set(["parent"]),
        writes: NO_INDEX_WRITES,
      },
      TASK_ROOT,
    );
    expect(layout.root.anchors.map(({ offset }) => offset)).toEqual([500]);
    expect(layout.rootTotal).toBe(600);
    attachment.close();
  });

  it.each(["prefix", "tail"] as const)(
    "keeps the whole level compact when a deletion and held reply use different pages (%s first)",
    async (held) => {
      const host = simulatedHost("epoch-1");
      const session = createArtifactPageSession("epic", undefined);
      const attachment = session.attach(host.source);
      const rows = Array.from({ length: 8 }, (_, n) =>
        artifactRow("row-" + n, null),
      );
      const oldRevision = { published: 1, edits: 0 };
      const initialOffset = held === "prefix" ? 0 : 4;
      const nextOffset = 4 - initialOffset;
      session.setDemand({ windows: [root(initialOffset, 4)], ids: [] });
      (await host.nextRead()).answer(
        answer(oldRevision, {
          windows: [
            {
              total: 8,
              folderCount: 0,
              rows: rows.slice(initialOffset, initialOffset + 4),
              points: [],
            },
          ],
        }),
      );
      await stateMatching(session, ({ status }) => status === "ready");
      session.setDemand({ windows: [root(nextOffset, 4)], ids: [] });
      const waiting = await host.nextRead();
      attachment.notice(notice({ published: 2, edits: 0 }, ["row-0"], false));
      waiting.answer(
        answer(oldRevision, {
          windows: [
            {
              total: 8,
              folderCount: 0,
              rows: rows.slice(nextOffset, nextOffset + 4),
              points: [],
            },
          ],
        }),
      );
      await host.nextRead();
      const level = session.store
        .getState()
        .cache.levels.get(canonicalIndexLevelKey(ROOT_LEVEL));
      expect(level?.total).toBe(7);
      expect(
        level?.pages.flatMap(({ offset, rows }) =>
          rows.map((row, index) => [offset + index, row]),
        ),
      ).toEqual(rows.slice(1).map((row, index) => [index, row]));
      attachment.close();
    },
  );

  it("compacts each revision at its own deleted rank when a held artifact moved", async () => {
    const host = simulatedHost("epoch-1");
    const session = createArtifactPageSession("epic", undefined);
    const attachment = session.attach(host.source);
    const rows = Array.from({ length: 9 }, (_, n) =>
      artifactRow("row-" + n, null),
    );
    session.setDemand({ windows: [root(6, 3)], ids: [] });
    (await host.nextRead()).answer(
      answer(
        { published: 1, edits: 0 },
        {
          windows: [
            { total: 9, folderCount: 0, rows: rows.slice(6), points: [] },
          ],
        },
      ),
    );
    await stateMatching(session, ({ status }) => status === "ready");
    session.setDemand({ windows: [root(0, 3), root(3, 3)], ids: [] });
    const ordered = [rows[6], ...rows.slice(0, 6), ...rows.slice(7)];
    (await host.nextRead()).answer(
      answer(
        { published: 2, edits: 0 },
        {
          windows: [
            { total: 9, folderCount: 0, rows: ordered.slice(0, 3), points: [] },
            { total: 9, folderCount: 0, rows: ordered.slice(3, 6), points: [] },
          ],
        },
      ),
    );
    await stateMatching(session, ({ status }) => status === "ready");
    attachment.notice(notice({ published: 3, edits: 0 }, ["row-6"], false));
    await host.nextRead();
    const level = session.store
      .getState()
      .cache.levels.get(canonicalIndexLevelKey(ROOT_LEVEL));
    expect(level?.total).toBe(8);
    expect(
      level?.pages
        .flatMap(({ offset, rows }) =>
          rows.map((row, index) => [offset + index, row]),
        )
        .slice(0, 5),
    ).toEqual(rows.slice(0, 5).map((row, index) => [index, row]));
    attachment.close();
  });

  it.each([[0], [4], [8], [0, 4, 8]].map((deleted) => ({ deleted })))(
    "compacts the held level before its refresh after deleting $deleted",
    async ({ deleted }) => {
      const host = simulatedHost("epoch-1");
      const session = createArtifactPageSession("epic", undefined);
      const attachment = session.attach(host.source);
      const rows = Array.from({ length: 9 }, (_, index) =>
        artifactRow("row-" + index, null),
      );
      const removed = new Set(deleted.map((index) => "row-" + index));
      const expected = rows.filter((_, index) => !deleted.includes(index));
      session.setDemand({
        windows: [root(0, 3), root(3, 3), root(6, 3)],
        ids: [],
      });
      const read = await host.nextRead();
      read.answer(
        answer(
          { published: 1, edits: 0 },
          {
            windows: read.request.windows.map(({ offset, limit }) => ({
              total: rows.length,
              folderCount: 0,
              rows: rows.slice(offset, offset + limit),
              points: [],
            })),
          },
        ),
      );
      await stateMatching(session, ({ status }) => status === "ready");
      attachment.notice(
        notice({ published: 2, edits: 0 }, [...removed], false),
      );
      const refresh = await host.nextRead();
      const level = session.store
        .getState()
        .cache.levels.get(canonicalIndexLevelKey(ROOT_LEVEL));
      expect(level?.total).toBe(expected.length);
      expect(
        level?.pages.flatMap(({ offset, rows }) =>
          rows.map((row, index) => [offset + index, row]),
        ),
      ).toEqual(expected.map((row, index) => [index, row]));
      refresh.answer(
        answer(
          { published: 2, edits: 0 },
          {
            windows: refresh.request.windows.map(({ offset, limit }) => ({
              total: expected.length,
              folderCount: 0,
              rows: expected.slice(offset, offset + limit),
              points: [],
            })),
          },
        ),
      );
      await stateMatching(session, ({ status }) => status === "ready");
      attachment.close();
    },
  );

  it("never invents a deleted ID answer beside a newer revived page row", async () => {
    const host = simulatedHost("epoch-1");
    const session = createArtifactPageSession("epic", undefined);
    const attachment = session.attach(host.source);
    const revived = artifactRow("revived", null);
    session.setDemand({ windows: [root(0, 1)], ids: [] });
    (await host.nextRead()).answer(
      answer(
        { published: 31, edits: 9 },
        {
          windows: [{ total: 1, folderCount: 0, rows: [revived], points: [] }],
        },
      ),
    );
    await stateMatching(session, ({ status }) => status === "ready");
    session.setDemand({ windows: [root(0, 1)], ids: ["revived"] });
    const pending = await host.nextRead();
    expect(pending.request.ids).toEqual(["revived"]);
    attachment.notice(notice({ published: 30, edits: 9 }, ["revived"], false));
    const state = session.store.getState();
    expect(rootRows(state)).toEqual([revived]);
    expect(state.cache.ids.has("revived")).toBe(false);
    attachment.close();
  });

  it("replaces all visible windows, points and IDs when a partial reply advances revision", async () => {
    const host = simulatedHost("epoch-1");
    const session = createArtifactPageSession("epic", undefined);
    const attachment = session.attach(host.source);
    const point = { row: "artifact", artifactId: "a" } as const;
    const first = { ...root(0, 1), points: [point] };
    session.setDemand({ windows: [first], ids: ["a"] });
    const a = artifactRow("a", null);
    (await host.nextRead()).answer(
      answer(
        { published: 1, edits: 1 },
        {
          windows: [{ total: 2, folderCount: 0, rows: [a], points: [0] }],
          ids: [idRow("a", null, null)],
        },
      ),
    );
    await stateMatching(session, ({ status }) => status === "ready");

    const full = { windows: [first, root(1, 1)], ids: ["a", "b"] };
    session.setDemand(full);
    const extension = await host.nextRead();
    expect(extension.request).toMatchObject({
      windows: [root(1, 1)],
      ids: ["b"],
    });
    const returned = artifactRow("a", null);
    const row = {
      ...returned,
      artifact: { ...returned.artifact, title: "z" },
    };
    const revision = { published: 2, edits: 1 };
    const visible = Promise.race([
      host.nextRead().then((call) => ({ kind: "whole" as const, call })),
      stateMatching(
        session,
        (state) => state.cache.revision?.published === 2,
      ).then((state) => ({
        kind: "mixed" as const,
        rows: rootRows(state),
      })),
    ]);
    extension.answer(
      answer(revision, {
        windows: [{ total: 2, folderCount: 0, rows: [row], points: [] }],
        ids: [idRow("b", null, null)],
      }),
    );
    const result = await visible;
    expect(result).toMatchObject({ kind: "whole" });
    if (result.kind !== "whole")
      throw new Error("A mixed revision was made visible");
    expect(rootRows(session.store.getState())).toEqual([a]);
    expect(result.call.request).toMatchObject(full);
    result.call.answer(
      answer(revision, {
        windows: [
          {
            total: 2,
            folderCount: 0,
            rows: [artifactRow("b", null)],
            points: [1],
          },
          { total: 2, folderCount: 0, rows: [row], points: [] },
        ],
        ids: [idRow("a", null, null), idRow("b", null, null)],
      }),
    );
    const corrected = await stateMatching(
      session,
      (state) => state.cache.revision?.published === 2,
    );
    expect(rootRows(corrected)).toEqual([artifactRow("b", null), row]);
    expect(
      Array.from(
        corrected.cache.levels.get(canonicalIndexLevelKey(ROOT_LEVEL))
          ?.points ?? [],
        ([key, point]) => [key, point.offset],
      ),
    ).toEqual([[JSON.stringify(["artifact", "a"]), 1]]);
    expect(corrected.cache.ids.get("a")?.revision).toEqual(revision);
    attachment.close();
  });

  it("forgets collapsed point demands that are outside all held pages", async () => {
    const host = simulatedHost("epoch-1");
    const session = createArtifactPageSession("epic", undefined);
    const attachment = session.attach(host.source);
    for (let turn = 1; turn <= 500; turn += 1) {
      const points = Array.from({ length: 64 }, (_, index) => ({
        row: "artifact" as const,
        artifactId: "missing-" + turn + "-" + index,
      }));
      session.setDemand({ windows: [{ ...root(0, 0), points }], ids: [] });
      (await host.nextRead()).answer(
        answer(
          { published: 1, edits: 1 },
          {
            windows: [
              {
                total: 0,
                folderCount: 0,
                rows: [],
                points: points.map(() => null),
              },
            ],
          },
        ),
      );
      await stateMatching(session, ({ cache }) => cache.received === turn);
    }
    const held = session.store
      .getState()
      .cache.levels.get(canonicalIndexLevelKey(ROOT_LEVEL));
    expect(held?.points.size).toBe(64);
    attachment.close();
  });

  it("keeps cached A ready when a read for the viewport it left fails", async () => {
    vi.useFakeTimers({ toFake: ["queueMicrotask"] });
    const host = simulatedHost("epoch-1");
    const session = createArtifactPageSession("epic", undefined);
    const attachment = session.attach(host.source);
    const a = artifactRow("a", null);
    const home = { windows: [root(0, 1)], ids: [] };
    session.setDemand(home);
    vi.runAllTicks();
    (await host.nextRead()).answer(
      answer(
        { published: 1, edits: 1 },
        {
          windows: [{ total: 2, folderCount: 0, rows: [a], points: [] }],
        },
      ),
    );
    await stateMatching(session, ({ status }) => status === "ready");
    session.setDemand({ windows: [root(1, 1)], ids: [] });
    vi.runAllTicks();
    const stale = await host.nextRead();
    session.setDemand(home);
    await stale.fail(undefined);
    vi.runAllTicks();
    const state = session.store.getState();
    expect(state.status).toBe("ready");
    expect(rootRows(state)).toEqual([a]);
    expect(host.read).toHaveBeenCalledTimes(2);
    attachment.close();
  });

  it("refreshes a still-wanted file when its equal-revision reply also contains a released window", async () => {
    const host = simulatedHost("epoch-1");
    const session = createArtifactPageSession("epic", undefined);
    const attachment = session.attach(host.source);
    const revision = { published: 1, edits: 1 };
    const demand = { windows: [root(0, 1), root(1, 1)], ids: ["file"] };
    const rows = [artifactRow("other", null), artifactRow("file", null)];
    const windows = rows.map((row) => ({
      total: 2,
      folderCount: 0,
      rows: [row],
      points: [],
    }));
    const file = idRow("file", null, null);
    if (file.result !== "live" || file.row.refs?.refs !== "object")
      throw new Error("Expected object refs");
    const refs = file.row.refs;
    const withSha = (sha256: string) => ({
      ...file,
      row: {
        ...file.row,
        refs: { ...refs, object: { ...refs.object, sha256 } },
      },
    });

    session.setDemand(demand);
    (await host.nextRead()).answer(
      answer(revision, { windows, ids: [withSha("a".repeat(64))] }),
    );
    await stateMatching(session, ({ status }) => status === "ready");

    attachment.notice(notice(revision, [], false));
    const held = await host.nextRead();
    session.setDemand({ windows: [root(1, 1)], ids: ["file"] });
    held.answer(answer(revision, { windows, ids: [withSha("b".repeat(64))] }));
    await Promise.resolve();
    expect(session.store.getState().cache.ids.get("file")).toMatchObject({
      answer: { row: { refs: { object: { sha256: "b".repeat(64) } } } },
    });
    expect(session.store.getState().status).toBe("ready");
    await new Promise<void>((resolve) => queueMicrotask(resolve));
    expect(host.read).toHaveBeenCalledTimes(2);
    attachment.close();
  });

  it("draws fixed windows on the first valid reply while an extra ID changes", async () => {
    const host = simulatedHost("epoch-1");
    const session = createArtifactPageSession("epic", undefined);
    const attachment = session.attach(host.source);
    const windows = [root(0, 1), root(1, 1)];
    const rows = [artifactRow("a", null), artifactRow("b", null)];
    const revision = { published: 1, edits: 1 };
    session.setDemand({ windows, ids: ["a", "discarded"] });
    const held = await host.nextRead();
    session.setDemand({ windows, ids: ["a", "next"] });
    held.answer(
      answer(revision, {
        windows: rows.map((row) => ({
          total: 2,
          folderCount: 0,
          rows: [row],
          points: [],
        })),
        ids: [idRow("a", null, null), idRow("discarded", null, null)],
      }),
    );
    const next = await host.nextRead();
    expect(rootRows(session.store.getState())).toEqual(rows);
    expect([...session.store.getState().cache.ids.keys()]).toEqual(["a"]);
    expect(session.store.getState().status).toBe("loading");
    expect(next.request).toMatchObject({ windows: [], ids: ["next"] });
    next.answer(answer(revision, { ids: [idRow("next", null, null)] }));
    await stateMatching(session, ({ status }) => status === "ready");
    attachment.close();
  });

  it("reads a visible range again when the reply would leave an older visible range beside it", async () => {
    const host = simulatedHost("epoch-1");
    const session = createArtifactPageSession("epic", undefined);
    const attachment = session.attach(host.source);
    const first = { windows: [root(0, 1)], ids: [] };
    const a = artifactRow("a", null);
    session.setDemand(first);
    (await host.nextRead()).answer(
      answer(
        { published: 1, edits: 1 },
        {
          windows: [{ total: 2, folderCount: 0, rows: [a], points: [] }],
        },
      ),
    );
    await stateMatching(session, ({ status }) => status === "ready");

    session.setDemand({ windows: [root(1, 1)], ids: [] });
    const held = await host.nextRead();
    const both = { windows: [root(0, 1), root(1, 1)], ids: [] };
    session.setDemand(both);
    const revised = { published: 2, edits: 1 };
    const b = artifactRow("b", null);
    held.answer(
      answer(revised, {
        windows: [{ total: 2, folderCount: 0, rows: [a], points: [] }],
      }),
    );
    const full = await host.nextRead();
    expect(rootRows(session.store.getState())).toEqual([a]);
    expect(full.request).toMatchObject(both);
    full.answer(
      answer(revised, {
        windows: [b, a].map((row) => ({
          total: 2,
          folderCount: 0,
          rows: [row],
          points: [],
        })),
      }),
    );
    expect(
      rootRows(
        await stateMatching(session, ({ status }) => status === "ready"),
      ),
    ).toEqual([b, a]);
    attachment.close();
  });

  it("keeps both mounted sidebar windows in one read and refreshes the one that stays open", async () => {
    const host = simulatedHost("epoch-1");
    const session = createArtifactPageSession("epic", undefined);
    const attachment = session.attach(host.source);
    const view = {
      sort: ROOT_LEVEL.sort,
      expanded: new Set<string>(),
      writes: NO_INDEX_WRITES,
    };
    const rows = Array.from({ length: 600 }, (_, offset) =>
      artifactRow(String(offset), null),
    );
    const near = renderHook(() =>
      useArtifactPageTree(session, view, "near", () => undefined),
    );
    const far = renderHook(() =>
      useArtifactPageTree(session, view, "far", () => undefined),
    );

    async function finish(call: ReadCall, published: number) {
      const before = session.store.getState().cache.received;
      await act(async () => {
        call.answer(
          answer(
            { published, edits: 0 },
            {
              windows: call.request.windows.map(({ offset, limit }) => ({
                total: rows.length,
                folderCount: 0,
                rows: rows.slice(offset, offset + limit),
                points: [],
              })),
            },
          ),
        );
        await stateMatching(session, ({ cache }) => cache.received > before);
      });
    }

    await finish(await host.nextRead(), 1);
    const heldLayout = near.result.current.tree.layout;
    act(() => {
      near.result.current.tree.setWindow({ start: 110, end: 125 });
      far.result.current.tree.setWindow({ start: 410, end: 425 });
    });
    const joint = await host.nextRead();
    expect(near.result.current.tree.layout).toBe(heldLayout);
    const covers = (call: ReadCall, offset: number) =>
      call.request.windows.some(
        (window) =>
          window.offset <= offset && offset < window.offset + window.limit,
      );
    expect(covers(joint, 110)).toBe(true);
    expect(covers(joint, 410)).toBe(true);
    await finish(joint, 1);
    expect(near.result.current.tree.rowAt(110)).toMatchObject({
      row: rows[110],
    });
    expect(far.result.current.tree.rowAt(410)).toMatchObject({
      row: rows[410],
    });

    near.unmount();
    act(() => attachment.notice(notice({ published: 2, edits: 0 }, [], false)));
    const refresh = await host.nextRead();
    expect(covers(refresh, 110)).toBe(false);
    expect(covers(refresh, 410)).toBe(true);
    await finish(refresh, 2);
    expect(far.result.current.tree.rowAt(410)).toMatchObject({
      row: rows[410],
    });
    far.unmount();
    attachment.close();
  });

  it.each([
    ["computer", "insert", "artifact"],
    ["computer", "rename", "artifact"],
    ["cloud", "insert", "artifact"],
    ["cloud", "rename", "artifact"],
    ["cloud", "insert", "folder"],
  ] as const)(
    "settles after a %s %s shifts an expanded %s above the viewport",
    async (hostKind, edit, kind) => {
      vi.useFakeTimers({ toFake: ["performance"] });
      const replyMs = 2;
      const host = simulatedHost("epoch-1");
      const session = createArtifactPageSession("epic", undefined);
      const attachment = session.attach({
        ...host.source,
        hostId: hostKind === "cloud" ? POOL_HOST_ID : "computer",
      });
      const expanded =
        kind === "artifact"
          ? "r010"
          : artifactIndexFolderKey({ kind: "root" }, "docs");
      const view = {
        sort: ROOT_LEVEL.sort,
        expanded: new Set([expanded]),
        writes: NO_INDEX_WRITES,
      };
      const { result, unmount } = renderHook(() =>
        useArtifactPageTree(
          session,
          view,
          "expanded-offscreen",
          () => undefined,
        ),
      );
      const makeFolder = (path: string): EpicIndexLevelRow => ({
        row: "folder",
        path,
        name: path,
        childCount: 1,
      });
      const original: EpicIndexLevelRow[] = Array.from(
        { length: 600 },
        (_, i) => {
          const id = `r${String(i).padStart(3, "0")}`;
          const row = artifactRow(id, null);
          return id === expanded ? { ...row, childCount: 1 } : row;
        },
      );
      if (kind === "folder") original.unshift(makeFolder("docs"));
      const inserted =
        kind === "folder"
          ? [makeFolder("before"), ...original]
          : [
              ...original.slice(0, 6),
              artifactRow("r005b", null),
              ...original.slice(6),
            ];
      const r005 = artifactRow("r005", null);
      const renamed = [
        ...original.slice(0, 5),
        ...original.slice(6),
        {
          ...r005,
          artifact: { ...r005.artifact, title: "zz" },
        },
      ];
      const revised = edit === "insert" ? inserted : renamed;
      const early = { published: 1, edits: 0 };
      const later = { published: 2, edits: 1 };

      async function finish(
        call: ReadCall,
        publication: ArtifactPageRevision,
        population: readonly EpicIndexLevelRow[],
      ) {
        const before = session.store.getState().cache.received;
        vi.advanceTimersByTime(replyMs);
        await act(async () => {
          call.answer(
            answer(publication, {
              windows: call.request.windows.map(
                ({ offset, limit, position, points }) => {
                  const all =
                    position.kind === "root"
                      ? population
                      : [artifactRow("child", "r010")];
                  return {
                    total: all.length,
                    folderCount: all.filter((row) => row.row === "folder")
                      .length,
                    rows: all.slice(offset, offset + limit),
                    points: (points ?? []).map((point) => {
                      const rank = all.findIndex((row) =>
                        row.row === "artifact"
                          ? point.row === "artifact" &&
                            row.artifact.id === point.artifactId
                          : point.row === "folder" && row.path === point.path,
                      );
                      return rank < 0 ? null : rank;
                    }),
                  };
                },
              ),
            }),
          );
          await stateMatching(session, ({ cache }) => cache.received > before);
        });
      }

      let answered = 0;
      async function settle(
        publication: ArtifactPageRevision,
        population: readonly EpicIndexLevelRow[],
      ) {
        while (answered < host.read.mock.calls.length) {
          if (answered > 8)
            throw new Error("The sidebar kept requesting the same position.");
          answered += 1;
          await finish(await host.nextRead(), publication, population);
        }
      }

      try {
        const window = (start: number, end: number) =>
          act(() => {
            result.current.tree.setWindow({ start, end });
            return Promise.resolve();
          });
        await window(0, 30);
        await settle(early, original);
        await window(400, 430);
        await settle(early, original);
        // The viewport has stopped moving before the publication. Let the
        // measured reply window elapse so scroll read-ahead cannot add a range.
        vi.advanceTimersByTime(replyMs * 2);
        const before = host.read.mock.calls.length;
        act(() => attachment.notice(notice(later, [], false)));
        const call = await host.nextRead();
        expect(
          call.request.windows.flatMap(({ points }) => points ?? []),
        ).toContainEqual(
          kind === "artifact"
            ? { row: "artifact", artifactId: "r010" }
            : { row: "folder", path: "docs" },
        );
        await finish(call, later, revised);
        answered += 1;
        expect(host.read).toHaveBeenCalledTimes(before + 1);
        expect(
          result.current.tree.layout.levels.has(
            canonicalIndexLevelKey({
              ...ROOT_LEVEL,
              position:
                kind === "artifact"
                  ? { kind: "artifact", artifactId: "r010" }
                  : { kind: "folder", parent: { kind: "root" }, path: "docs" },
            }),
          ),
        ).toBe(true);

        await window(0, 30);
        await settle(later, revised);
        expect(host.read).toHaveBeenCalledTimes(before + 2);
        const artifactRank = edit === "insert" ? 11 : 9;
        const rank = kind === "folder" ? 1 : artifactRank;
        expect(result.current.tree.rowAt(rank)).toMatchObject(
          kind === "artifact"
            ? {
                row: { row: "artifact", artifact: { id: "r010" } },
                expanded: true,
              }
            : { row: { row: "folder", path: "docs" }, expanded: true },
        );
        expect(result.current.tree.rowAt(rank + 1)).toMatchObject({
          row: { row: "artifact", artifact: { id: "child" } },
        });
      } finally {
        unmount();
        attachment.close();
      }
    },
  );

  it("draws a moved row only at its new place while the old page is being read again", async () => {
    const host = simulatedHost("epoch-1");
    const session = createArtifactPageSession("epic", undefined);
    const attachment = session.attach(host.source);
    const tabId = "paged-sidebar";
    const view = {
      sort: ROOT_LEVEL.sort,
      expanded: new Set<string>(),
      writes: NO_INDEX_WRITES,
    };
    const rows = Array.from({ length: 350 }, (_, offset) =>
      artifactRow(String(offset), null),
    );
    const moved = [...rows.slice(1, 201), rows[0], ...rows.slice(201)];
    const { result, unmount } = renderHook(() =>
      useArtifactPageTree(session, view, tabId, () => undefined),
    );

    async function finish(
      call: ReadCall,
      revision: ArtifactPageRevision,
      population: readonly EpicIndexLevelRow[],
    ) {
      const before = session.store.getState().cache.received;
      await act(async () => {
        call.answer(
          answer(revision, {
            windows: call.request.windows.map(({ offset, limit }) => ({
              total: population.length,
              folderCount: 0,
              rows: population.slice(offset, offset + limit),
              points: [],
            })),
          }),
        );
        await stateMatching(session, ({ cache }) => cache.received > before);
      });
    }

    await finish(await host.nextRead(), { published: 1, edits: 0 }, rows);
    expect(result.current.tree.rowAt(0)).toMatchObject({ row: rows[0] });
    act(() => result.current.tree.setWindow({ start: 200, end: 216 }));
    await finish(await host.nextRead(), { published: 2, edits: 0 }, moved);
    expect(result.current.tree.count).toBe(rows.length);
    expect(result.current.tree.rowAt(200)).toMatchObject({ row: rows[0] });
    expect(result.current.tree.indexOf(ROOT_LEVEL, 200)).toBe(200);

    act(() => result.current.tree.setWindow({ start: 0, end: 16 }));
    const backscroll = await host.nextRead();
    expect(backscroll.request.windows.some(({ offset }) => offset === 0)).toBe(
      true,
    );
    expect(
      rootRows(session.store.getState()).filter(
        (row) => row?.row === "artifact" && row.artifact.id === "0",
      ),
    ).toHaveLength(2);
    const drawing = Array.from({ length: result.current.tree.count }, (_, i) =>
      result.current.tree.rowAt(i),
    );
    expect(
      drawing.filter(
        (row) => row?.kind === "artifact" && row.row.artifact.id === "0",
      ),
    ).toHaveLength(1);
    expect(drawing.slice(0, 16).map((row) => row?.kind)).toEqual(
      Array.from({ length: 16 }, () => "artifact"),
    );
    expect(result.current.tree.rowAt(0)).toMatchObject({ row: moved[0] });
    expect(
      artifactIndexTreeSelectionLayout(result.current.tree.layout).rows.has(
        "1",
      ),
    ).toBe(true);
    await finish(backscroll, { published: 2, edits: 0 }, moved);
    expect(result.current.tree.rowAt(0)).toMatchObject({ row: moved[0] });
    unmount();
    attachment.close();
  });

  it("recovers ready standing when a failed current viewport returns to held rows", async () => {
    const host = simulatedHost("epoch-1");
    const session = createArtifactPageSession("epic", undefined);
    const attachment = session.attach(host.source);
    const home = { windows: [root(0, 1)], ids: [] };
    const away = { windows: [root(1, 1)], ids: [] };
    session.setDemand(home);
    const a = artifactRow("a", null);
    const revision = { published: 1, edits: 1 };
    (await host.nextRead()).answer(
      answer(revision, {
        windows: [{ total: 2, folderCount: 0, rows: [a], points: [] }],
      }),
    );
    await stateMatching(session, ({ status }) => status === "ready");

    session.setDemand(away);
    await (await host.nextRead()).fail(undefined);
    expect(session.store.getState().status).toBe("retrying");
    session.setDemand(home);
    await Promise.resolve();
    expect(session.store.getState().status).toBe("ready");
    expect(host.read).toHaveBeenCalledTimes(2);

    session.setDemand(away);
    const retry = await host.nextRead();
    expect(retry.request).toMatchObject(away);
    await retry.fail(undefined);
    expect(session.store.getState().status).toBe("retrying");
    attachment.close();
  });

  it("keeps an anchored page whole when its one-row slices would use more memory", async () => {
    const host = simulatedHost("epoch-1");
    const session = createArtifactPageSession("epic", undefined);
    const attachment = session.attach(host.source);
    const rows = Array.from({ length: 67 }, (_, i) =>
      artifactRow(String(i), null),
    );
    const points = Array.from({ length: 64 }, (_, i) => ({
      row: "artifact" as const,
      artifactId: String(i),
    }));
    session.setDemand({
      windows: [{ ...root(0, 65), points }, root(65, 1), root(66, 1)],
      ids: [],
    });
    const revision = { published: 1, edits: 1 };
    (await host.nextRead()).answer(
      answer(revision, {
        windows: [
          {
            total: 67,
            folderCount: 0,
            rows: rows.slice(0, 65),
            points: Array.from({ length: 64 }, (_, i) => i),
          },
          { total: 67, folderCount: 0, rows: rows.slice(65, 66), points: [] },
          { total: 67, folderCount: 0, rows: rows.slice(66), points: [] },
        ],
      }),
    );
    await stateMatching(session, ({ status }) => status === "ready");
    session.setDemand({ windows: [{ ...root(66, 1), points }], ids: [] });
    expect(session.shedCache(Number.MAX_SAFE_INTEGER)).toBeGreaterThan(0);
    expect(rootRows(session.store.getState())).toEqual([
      ...rows.slice(0, 65),
      rows[66],
    ]);
    expect(host.read).toHaveBeenCalledTimes(1);
    attachment.close();
  });

  it.runIf(typeof globalThis.gc === "function")(
    "releases shed pages while a refresh is held",
    async () => {
      const host = simulatedHost("epoch-1");
      const session = createArtifactPageSession("epic", undefined);
      const attachment = session.attach(host.source);
      async function warmPages() {
        session.setDemand({ windows: [root(0, 1), root(1, 1)], ids: [] });
        (await host.nextRead()).answer(
          answer(
            { published: 1, edits: 1 },
            {
              windows: ["a", "b"].map((id) => ({
                total: 2,
                folderCount: 0,
                rows: [artifactRow(id, null)],
                points: [],
              })),
            },
          ),
        );
        await stateMatching(session, ({ status }) => status === "ready");
      }
      await warmPages();
      host.read.mockClear();
      session.setDemand({ windows: [root(1, 1)], ids: [] });
      session.refresh();
      await host.nextRead();

      function shedAndObserve() {
        const { cache } = session.store.getState();
        const page = cache.levels.get(canonicalIndexLevelKey(ROOT_LEVEL))
          ?.pages[0];
        const row = page?.rows[0];
        if (!page || !row) throw new Error("Expected a page to shed");
        const refs = [new WeakRef(cache), new WeakRef(page), new WeakRef(row)];
        expect(session.shedCache(Number.MAX_SAFE_INTEGER)).toBeGreaterThan(0);
        return refs;
      }

      const refs = shedAndObserve();
      await new Promise<void>((resolve) => setImmediate(resolve));
      const collect = globalThis.gc;
      if (collect === undefined) throw new Error("Run with Node --expose-gc");
      collect();
      expect(refs.map((ref) => ref.deref())).toEqual([
        undefined,
        undefined,
        undefined,
      ]);
      attachment.close();
    },
  );

  it("locates a cold artifact and reads its ID together while the viewport is held", async () => {
    const host = simulatedHost("epoch-1");
    const session = createArtifactPageSession("epic", undefined);
    const attachment = session.attach(host.source);
    try {
      const first = { published: 1, edits: 0 };
      const visible = artifactRow("visible", null);
      const windows = [root(0, 1)];
      session.setDemand({ windows, ids: [] });
      (await host.nextRead()).answer(
        answer(first, {
          windows: [{ total: 2, folderCount: 0, rows: [visible], points: [] }],
        }),
      );
      await stateMatching(session, ({ status }) => status === "ready");

      const reveal = { artifactId: "deep", sort: ROOT_LEVEL.sort };
      session.setDemand({ windows, ids: ["deep"], reveal });
      const locating = await host.nextRead();
      expect(locating.request).toMatchObject({
        windows: [],
        ids: ["deep"],
        reveal,
      });
      locating.answer(
        answer(first, {
          ids: [idRow("deep", null, null)],
          reveal: {
            artifactId: "deep",
            result: "found",
            steps: [{ position: ROOT_LEVEL.position, offset: 1, total: 2 }],
          },
        }),
      );
      const located = await stateMatching(
        session,
        (state) => state.cache.reveal !== null,
      );
      expect(rootRows(located)).toEqual([visible]);
      expect(located.cache.ids.get("deep")).toMatchObject({
        answer: { result: "live" },
      });
      expect(host.read).toHaveBeenCalledTimes(2);
    } finally {
      attachment.close();
    }
  });

  it("refreshes a visible remote edit without waiting for an older ID lookup", async () => {
    const host = simulatedHost("epoch-1");
    const session = createArtifactPageSession("epic", undefined);
    const attachment = session.attach(host.source);
    try {
      const windows = [root(0, 1)];
      const row = artifactRow("file", null);
      session.setDemand({ windows, ids: [] });
      (await host.nextRead()).answer(
        answer(
          { published: 1, edits: 0 },
          { windows: [{ total: 1, folderCount: 0, rows: [row], points: [] }] },
        ),
      );
      await stateMatching(session, ({ status }) => status === "ready");

      session.setDemand({ windows, ids: ["file"] });
      const lookup = await host.nextRead();
      expect(lookup.request.windows).toEqual([]);
      const changed = { published: 2, edits: 0 };
      attachment.notice(notice(changed, [], false));
      expect(lookup.signal.aborted).toBe(true);

      const refresh = await host.nextRead();
      expect(refresh.request).toMatchObject({ windows, ids: ["file"] });
      const edited = { ...row, artifact: { ...row.artifact, title: "Edited" } };
      refresh.answer(
        answer(changed, {
          windows: [{ total: 1, folderCount: 0, rows: [edited], points: [] }],
          ids: [
            {
              artifactId: "file",
              result: "live",
              row: {
                artifact: edited.artifact,
                childCount: 0,
                parent: null,
                refs: null,
              },
            },
          ],
        }),
      );
      const state = await stateMatching(
        session,
        (state) => state.cache.revision?.published === changed.published,
      );
      expect(rootRows(state)).toEqual([edited]);
      await lookup.fail(undefined);
      expect(session.store.getState().status).toBe("ready");
    } finally {
      attachment.close();
    }
  });

  it("draws coalesced windows and pins without waiting for the reveal", async () => {
    const host = simulatedHost("epoch-1");
    const session = createArtifactPageSession("epic", undefined);
    const attachment = session.attach(host.source);
    session.setDemand({ windows: [root(0, 1)], ids: [] });
    const first = await host.nextRead();
    expect(session.store.getState().status).toBe("loading");

    const openFolder: ArtifactPageWindow = {
      ...root(0, 0),
      position: { kind: "folder", path: "docs", parent: { kind: "root" } },
    };
    const point = { row: "folder", path: "docs" } as const;
    const demanded = {
      windows: [{ ...root(1, 1), points: [point] }, openFolder],
      ids: ["x"],
      reveal: { artifactId: "x", sort: ROOT_LEVEL.sort },
    };
    session.setDemand({ windows: [root(17, 2)], ids: [] });
    session.setDemand(demanded);
    expect(host.read).toHaveBeenCalledTimes(1);
    const oldRow = artifactRow("initial", null);
    first.answer(
      answer(
        { published: 2, edits: 1 },
        {
          windows: [{ total: 3, folderCount: 0, rows: [oldRow], points: [] }],
        },
      ),
    );

    const batched = await host.nextRead();
    expect(batched.request).toMatchObject({
      windows: demanded.windows,
      ids: demanded.ids,
    });
    expect(batched.request.reveal).toBeUndefined();
    const applied: ArtifactPageState[] = [];
    const unsubscribe = session.store.subscribe((state) => applied.push(state));
    const requestedRow = artifactRow("x", null);
    batched.answer(
      answer(
        { published: 3, edits: 1 },
        {
          windows: [
            { total: 3, folderCount: 1, rows: [requestedRow], points: [2] },
            { total: 5, folderCount: 0, rows: [], points: [] },
          ],
          ids: [idRow("x", null, null)],
        },
      ),
    );
    const next = await stateMatching(
      session,
      (state) => state.cache.revision?.published === 3,
    );
    expect(applied).toEqual([next]);
    expect(rootRows(next)).toEqual([requestedRow]);
    expect(
      Array.from(
        next.cache.levels.get(canonicalIndexLevelKey(ROOT_LEVEL))?.points ?? [],
        ([key, point]) => [key, point.offset],
      ),
    ).toEqual([[JSON.stringify(["folder", "docs"]), 2]]);
    expect(
      next.cache.levels.get(canonicalIndexLevelKey(openFolder))?.total,
    ).toBe(5);
    expect(next.cache.ids.get("x")).toMatchObject({
      answer: { result: "live" },
    });
    expect(next.cache.reveal).toBeNull();

    const reveal = await host.nextRead();
    expect(reveal.request).toMatchObject({
      windows: [],
      ids: ["x"],
      reveal: demanded.reveal,
    });
    reveal.answer(
      answer(
        { published: 3, edits: 1 },
        {
          ids: [idRow("x", null, null)],
          reveal: {
            artifactId: "x",
            result: "found",
            steps: [{ position: ROOT_LEVEL.position, offset: 1, total: 3 }],
          },
        },
      ),
    );
    const ready = await stateMatching(
      session,
      (state) => state.cache.reveal !== null,
    );
    expect(ready.cache.reveal?.answer).toMatchObject({
      result: "found",
      artifactId: "x",
    });
    unsubscribe();
    attachment.close();
  });

  it("publishes a reveal and current windows together when steady edits advance the view", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance"] });
    const host = simulatedHost("epoch-1");
    const session = createArtifactPageSession("epic", undefined);
    const attachment = session.attach(host.source);
    const plan = {
      windows: [root(0, 1)],
      ids: ["x"],
      reveal: { artifactId: "x", sort: ROOT_LEVEL.sort },
    };
    const windows = [
      { total: 1, folderCount: 0, rows: [artifactRow("x", null)], points: [] },
    ];
    const ids = [idRow("x", null, null)];
    const reveal: NonNullable<EpicIndexReadResponse["reveal"]> = {
      artifactId: "x",
      result: "found",
      steps: [{ position: ROOT_LEVEL.position, offset: 0, total: 1 }],
    };
    const edit = async (edits: number) => {
      await vi.advanceTimersByTimeAsync(100);
      attachment.notice({
        kind: "artifactsChanged",
        hasBinaryPayload: false,
        authorityEpoch: "epoch-1",
        revision: { published: 1, edits },
        deletedIds: [],
        deletionsOverflowed: false,
      });
    };
    try {
      session.setDemand(plan);
      (await host.nextRead()).answer(
        answer({ published: 1, edits: 0 }, { windows, ids }),
      );
      const located = await host.nextRead();
      expect(located.request.windows).toEqual([]);
      for (const revision of [1, 2, 3]) await edit(revision);
      located.answer(answer({ published: 1, edits: 1 }, { ids, reveal }));

      const coherent = await host.nextRead();
      expect(coherent.request).toMatchObject(plan);
      expect(session.store.getState().cache.reveal).toBeNull();
      for (const revision of [4, 5, 6]) await edit(revision);
      coherent.answer(
        answer({ published: 1, edits: 4 }, { windows, ids, reveal }),
      );
      const accepted = await stateMatching(
        session,
        (state) => state.cache.reveal !== null,
      );
      expect(accepted.cache.revision).toEqual({ published: 1, edits: 4 });
      expect(accepted.cache.reveal?.revision).toEqual(accepted.cache.revision);
      expect(rootRows(accepted)).toEqual(windows[0].rows);
    } finally {
      attachment.close();
    }
  });

  it("refreshes a known reveal together with the viewport after a notice", async () => {
    const host = simulatedHost("epoch-1");
    const session = createArtifactPageSession("epic", undefined);
    const attachment = session.attach(host.source);
    const wanted = {
      windows: [root(0, 1)],
      ids: ["x"],
      reveal: { artifactId: "x", sort: ROOT_LEVEL.sort },
    };
    const windows = [
      { total: 1, folderCount: 0, rows: [artifactRow("x", null)], points: [] },
    ];
    const ids = [idRow("x", null, null)];
    const reveal = {
      artifactId: "x",
      result: "found" as const,
      steps: [{ position: ROOT_LEVEL.position, offset: 0, total: 1 }],
    };
    try {
      session.setDemand(wanted);
      (await host.nextRead()).answer(
        answer({ published: 1, edits: 0 }, { windows, ids }),
      );
      (await host.nextRead()).answer(
        answer({ published: 1, edits: 0 }, { ids, reveal }),
      );
      await stateMatching(session, ({ status }) => status === "ready");

      attachment.notice(notice({ published: 2, edits: 0 }, [], false));
      const refresh = await host.nextRead();
      expect(refresh.request).toMatchObject(wanted);
      refresh.answer(
        answer({ published: 2, edits: 0 }, { windows, ids, reveal }),
      );
      const state = await stateMatching(
        session,
        ({ status }) => status === "ready",
      );
      expect(state.cache.reveal?.revision).toEqual({ published: 2, edits: 0 });
      expect(host.read).toHaveBeenCalledTimes(3);
    } finally {
      attachment.close();
    }
  });

  it("refreshes a pinned sibling with a newer reveal even without viewport windows", async () => {
    const host = simulatedHost("epoch-1");
    const session = createArtifactPageSession("epic", undefined);
    const attached = session.attach(host.source);
    const ids = [idRow("a", null, null), idRow("b", null, null)];
    const reveal: NonNullable<EpicIndexReadResponse["reveal"]> = {
      artifactId: "b",
      result: "found",
      steps: [{ position: ROOT_LEVEL.position, offset: 1, total: 2 }],
    };
    try {
      session.setDemand({
        windows: [],
        ids: ["a", "b"],
        reveal: { artifactId: "b", sort: ROOT_LEVEL.sort },
      });
      (await host.nextRead()).answer(
        answer({ published: 1, edits: 0 }, { ids }),
      );
      const locate = await host.nextRead();
      expect(locate.request.ids).toEqual(["b"]);
      locate.answer(
        answer({ published: 1, edits: 1 }, { ids: [ids[1]], reveal }),
      );
      const merged = await host.nextRead();
      expect(merged.request.ids).toEqual(["a", "b"]);
      expect(merged.request.reveal).toMatchObject({ artifactId: "b" });
      merged.answer(answer({ published: 1, edits: 2 }, { ids, reveal }));
      const state = await stateMatching(
        session,
        ({ status }) => status === "ready",
      );
      expect(state.cache.reveal?.answer).toEqual(reveal);
      expect(state.cache.ids.get("a")?.revision).toEqual(state.cache.revision);
      expect(host.read).toHaveBeenCalledTimes(3);
    } finally {
      attached.close();
    }
  });

  it("reads a newly demanded window before retrying a refused reveal", async () => {
    const host = simulatedHost("epoch-1");
    const session = createArtifactPageSession("epic", undefined);
    const attached = session.attach(host.source);
    const ids = [idRow("x", null, null)];
    const reveal = { artifactId: "x", sort: ROOT_LEVEL.sort };
    try {
      session.setDemand({ windows: [root(0, 1)], ids: ["x"], reveal });
      (await host.nextRead()).answer(
        answer(
          { published: 1, edits: 0 },
          {
            windows: [
              {
                total: 2,
                folderCount: 0,
                rows: [artifactRow("x", null)],
                points: [],
              },
            ],
            ids,
          },
        ),
      );
      const located = await host.nextRead();
      expect(located.request.reveal).toEqual(reveal);
      await located.fail(undefined);
      session.setDemand({ windows: [root(1, 1)], ids: ["x"], reveal });
      const moving = await host.nextRead();
      expect(moving.request.windows).toEqual([root(1, 1)]);
      expect(moving.request.reveal).toBeUndefined();
      expect(host.read).toHaveBeenCalledTimes(3);
    } finally {
      attached.close();
    }
  });

  it.each(["scroll", "reattach"])(
    "discards a held reveal after %s",
    async (change) => {
      const host = simulatedHost("epoch-1");
      const session = createArtifactPageSession("epic", undefined);
      const old = session.attach(host.source);
      session.setDemand({
        windows: [root(0, 1)],
        ids: ["x"],
        reveal: { artifactId: "x", sort: ROOT_LEVEL.sort },
      });
      const ids = [idRow("x", null, null)];
      (await host.nextRead()).answer(
        answer(
          { published: 1, edits: 0 },
          {
            windows: [
              {
                total: 2,
                folderCount: 0,
                rows: [artifactRow("x", null)],
                points: [],
              },
            ],
            ids,
          },
        ),
      );
      const held = await host.nextRead();
      const replacement = simulatedHost("epoch-2");
      const next =
        change === "reattach" ? session.attach(replacement.source) : old;
      try {
        session.setDemand({ windows: [root(1, 1)], ids: [] });
        const drawn = await (
          change === "reattach" ? replacement : host
        ).nextRead();
        expect(held.signal.aborted).toBe(true);
        expect(drawn.request.reveal).toBeUndefined();
        held.answer(
          answer(
            { published: 9, edits: 0 },
            {
              ids,
              reveal: {
                artifactId: "x",
                result: "found",
                steps: [{ position: ROOT_LEVEL.position, offset: 0, total: 2 }],
              },
            },
          ),
        );
        const row = artifactRow("y", null);
        drawn.answer(
          answer(
            { published: 2, edits: 0 },
            {
              ...(change === "reattach" ? { authorityEpoch: "epoch-2" } : {}),
              windows: [{ total: 2, folderCount: 0, rows: [row], points: [] }],
            },
          ),
        );
        const ready = await stateMatching(
          session,
          (state) => state.status === "ready",
        );
        expect(ready.cache.reveal).toBeNull();
        expect(rootRows(ready)).toContainEqual(row);
      } finally {
        next.close();
      }
    },
  );

  it("removes only pre-deletion copies when a late notice follows a read of the revived item", async () => {
    const host = simulatedHost("epoch-1");
    const session = createArtifactPageSession("epic", undefined);
    const attachment = session.attach(host.source);
    session.setDemand({ windows: [root(0, 1)], ids: ["y"] });
    const y = artifactRow("y", null);
    (await host.nextRead()).answer(
      answer(
        { published: 29, edits: 9 },
        {
          windows: [{ total: 2, folderCount: 0, rows: [y], points: [] }],
          ids: [idRow("y", null, null)],
        },
      ),
    );
    await stateMatching(session, ({ status }) => status === "ready");

    session.setDemand({ windows: [root(1, 1)], ids: ["x"] });
    const newer = await host.nextRead();
    expect(newer.request.ids).toEqual(["x"]);
    const x = artifactRow("x", null);
    newer.answer(
      answer(
        { published: 31, edits: 9 },
        {
          windows: [{ total: 2, folderCount: 0, rows: [x], points: [] }],
          ids: [idRow("x", null, null)],
        },
      ),
    );
    await stateMatching(
      session,
      (state) => state.cache.revision?.published === 31,
    );

    attachment.notice(notice({ published: 30, edits: 9 }, ["x", "y"], false));
    const refreshed = await host.nextRead();
    const state = session.store.getState();
    expect(rootRows(state)).toEqual([x]);
    expect(state.cache.ids.has("y")).toBe(false);
    expect(state.cache.ids.get("x")).toMatchObject({
      answer: { result: "live" },
    });
    expect(refreshed.request.ids).toEqual(["x"]);
    attachment.close();
  });

  it("prevents an in-flight older reply from restoring a named deletion", async () => {
    const host = simulatedHost("epoch-1");
    const session = createArtifactPageSession("epic", undefined);
    const attachment = session.attach(host.source);
    session.setDemand({ windows: [root(0, 1)], ids: ["x"] });
    const row = artifactRow("x", null);
    const beforeDelete = answer(
      { published: 3, edits: 2 },
      {
        windows: [{ total: 1, folderCount: 0, rows: [row], points: [] }],
        ids: [idRow("x", null, null)],
      },
    );
    (await host.nextRead()).answer(beforeDelete);
    await stateMatching(session, ({ status }) => status === "ready");
    session.refresh();
    const obsolete = await host.nextRead();

    const revision = { published: 4, edits: 2 };
    attachment.notice(notice(revision, ["x"], false));
    expect(rootRows(session.store.getState())).toEqual([]);
    obsolete.answer(beforeDelete);
    const replacement = await host.nextRead();
    expect(rootRows(session.store.getState())).toEqual([]);
    expect(session.store.getState().cache.ids.get("x")).toMatchObject({
      kind: "announced-deletion",
      revision,
    });
    replacement.answer(
      answer(revision, {
        windows: [{ total: 0, folderCount: 0, rows: [], points: [] }],
        ids: [{ artifactId: "x", result: "unknown" }],
      }),
    );
    const state = await stateMatching(
      session,
      (current) => current.cache.revision?.published === 4,
    );
    expect(rootRows(state)).toEqual([]);
    expect(state.cache.ids.get("x")).toMatchObject({
      kind: "announced-deletion",
      revision,
    });
    attachment.close();
  });

  it("draws the rest of an older reply after applying the named deletions received during it", async () => {
    const host = simulatedHost("epoch-1");
    const session = createArtifactPageSession("epic", undefined);
    const attachment = session.attach(host.source);
    const point = { row: "artifact", artifactId: "y" } as const;
    session.setDemand({
      windows: [{ ...root(0, 2), points: [point] }],
      ids: ["y", "z"],
    });
    const held = await host.nextRead();
    attachment.notice(notice({ published: 30, edits: 9 }, ["y"], false));
    const z = artifactRow("z", null);
    held.answer(
      answer(
        { published: 29, edits: 9 },
        {
          windows: [
            {
              total: 2,
              folderCount: 0,
              rows: [artifactRow("y", null), z],
              points: [0],
            },
          ],
          ids: [idRow("y", null, null), idRow("z", null, null)],
        },
      ),
    );
    const next = await host.nextRead();
    const read = session.store.getState();
    expect(read.status).toBe("loading");
    expect(rootRows(read)).toEqual([z]);
    expect(read.cache.ids.has("y")).toBe(false);
    expect(read.cache.ids.get("z")).toMatchObject({
      answer: { result: "live" },
    });
    expect(
      Array.from(
        read.cache.levels.get(canonicalIndexLevelKey(ROOT_LEVEL))?.points ?? [],
        ([key, point]) => [key, point.offset],
      ),
    ).toEqual([[JSON.stringify(["artifact", "y"]), null]]);
    expect(next.request.ids).toEqual(["y", "z"]);
    attachment.close();
  });

  it("sheds only offscreen bytes and keeps a demanded point and its anchored row", async () => {
    vi.useFakeTimers({ toFake: ["queueMicrotask"] });
    const host = simulatedHost("epoch-1");
    const session = createArtifactPageSession("epic", undefined);
    const attachment = session.attach(host.source);
    const rows = [
      artifactRow("a", null),
      artifactRow("b", null),
      artifactRow("c", null),
    ];
    const point = { row: "artifact", artifactId: "a" } as const;
    const window = { ...root(0, 1), points: [point] };
    session.setDemand({ windows: [window, root(1, 1), root(2, 1)], ids: [] });
    vi.runAllTicks();
    (await host.nextRead()).answer(
      answer(
        { published: 1, edits: 1 },
        {
          windows: rows.map((row, index) => ({
            total: 3,
            folderCount: 0,
            rows: [row],
            points: index === 0 ? [0] : [],
          })),
        },
      ),
    );
    await stateMatching(session, ({ status }) => status === "ready");
    session.setDemand({
      windows: [{ ...root(2, 1), points: [point] }],
      ids: [],
    });
    vi.runAllTicks();
    expect(host.read).toHaveBeenCalledTimes(1);
    expect(session.shedCache(Number.MAX_SAFE_INTEGER)).toBeGreaterThan(0);
    const held = session.store.getState();
    expect(rootRows(held)).toEqual([rows[0], rows[2]]);
    expect(
      Array.from(
        held.cache.levels.get(canonicalIndexLevelKey(ROOT_LEVEL))?.points ?? [],
        ([key, point]) => [key, point.offset],
      ),
    ).toEqual([[JSON.stringify(["artifact", "a"]), 0]]);
    expect(host.read).toHaveBeenCalledTimes(1);
    attachment.close();
  });

  it("fences the uncached row omitted by an overflowed deletion notice", async () => {
    const host = simulatedHost("epoch-1");
    const session = createArtifactPageSession("epic", undefined);
    const attachment = session.attach(host.source);
    const y = artifactRow("y", null);
    const viewport = { windows: [root(3, 1)], ids: [] };
    session.setDemand(viewport);
    const held = await host.nextRead();
    const seenRows: Array<readonly (EpicIndexLevelRow | null)[]> = [];
    const stop = session.store.subscribe((state) =>
      seenRows.push(rootRows(state)),
    );
    attachment.notice(notice({ published: 30, edits: 3 }, [], true));
    held.answer(
      answer(
        { published: 29, edits: 3 },
        {
          windows: [{ total: 4, folderCount: 0, rows: [y], points: [] }],
        },
      ),
    );
    const replacement = await host.nextRead();
    expect(session.store.getState().status).toBe("loading");
    const current = artifactRow("replacement", null);
    replacement.answer(
      answer(
        { published: 30, edits: 3 },
        {
          windows: [{ total: 4, folderCount: 0, rows: [current], points: [] }],
        },
      ),
    );
    await stateMatching(session, ({ status }) => status === "ready");
    expect(seenRows).toEqual([[], [current]]);
    stop();
    attachment.close();
  });

  it("treats too many distinct named deletions during one read as an overflow", async () => {
    const host = simulatedHost("epoch-1");
    const session = createArtifactPageSession("epic", undefined);
    const attachment = session.attach(host.source);
    session.setDemand({ windows: [root(0, 1)], ids: [] });
    const held = await host.nextRead();
    const deletions = Array.from(
      { length: 256 },
      (_, index) => "deleted-" + index,
    );
    attachment.notice(notice({ published: 30, edits: 3 }, deletions, false));
    attachment.notice(
      notice({ published: 31, edits: 3 }, ["last-deletion"], false),
    );
    held.answer(
      answer(
        { published: 29, edits: 3 },
        {
          windows: [
            {
              total: 1,
              folderCount: 0,
              rows: [artifactRow("deleted-0", null)],
              points: [],
            },
          ],
        },
      ),
    );
    await host.nextRead();
    expect(session.store.getState().cache.revision).toBeNull();
    expect(rootRows(session.store.getState())).toEqual([]);
    attachment.close();
  });

  it("keeps the two revision components independent and accepts refreshed refs at equal revisions", async () => {
    const host = simulatedHost("epoch-1");
    const session = createArtifactPageSession("epic", undefined);
    const attachment = session.attach(host.source);
    session.setDemand({ windows: [], ids: ["file"] });
    const revision = { published: 9, edits: 6 };
    (await host.nextRead()).answer(
      answer(revision, { ids: [idRow("file", null, null)] }),
    );
    await stateMatching(session, ({ status }) => status === "ready");

    session.refresh();
    const behindEdits = await host.nextRead();
    attachment.notice(notice(revision, [], false));
    behindEdits.answer(
      answer(
        { published: 10, edits: 5 },
        {
          ids: [{ artifactId: "file", result: "unknown" }],
        },
      ),
    );
    const refresh = await host.nextRead();
    expect(session.store.getState().cache.revision).toEqual(revision);
    const live = idRow("file", null, null);
    if (live.result !== "live" || live.row.refs?.refs !== "object")
      throw new Error("Expected file refs");
    const sha256 = "b".repeat(64);
    refresh.answer(
      answer(revision, {
        ids: [
          {
            ...live,
            row: {
              ...live.row,
              refs: {
                refs: "object",
                object: { ...live.row.refs.object, sha256 },
              },
            },
          },
        ],
      }),
    );
    const current = await stateMatching(
      session,
      ({ cache }) => cache.received === 2,
    );
    expect(current.cache.ids.get("file")).toMatchObject({
      answer: { row: { refs: { object: { sha256 } } } },
    });
    attachment.close();
  });

  it("rejects a different epoch before the old attachment ends and accepts lower revisions on restart", async () => {
    const firstHost = simulatedHost("epoch-1");
    const session = createArtifactPageSession("epic", undefined);
    const firstAttachment = session.attach(firstHost.source);
    session.setDemand({ windows: [root(0, 1)], ids: [] });
    const held = artifactRow("before-restart", null);
    const firstReply = answer(
      { published: 30, edits: 12 },
      {
        windows: [{ total: 1, folderCount: 0, rows: [held], points: [] }],
      },
    );
    (await firstHost.nextRead()).answer(firstReply);
    await stateMatching(session, ({ status }) => status === "ready");

    session.refresh();
    const wrongEpoch = await firstHost.nextRead();
    wrongEpoch.answer(
      answer(
        { published: 1, edits: 1 },
        {
          authorityEpoch: "epoch-2",
          windows: [{ total: 0, folderCount: 0, rows: [], points: [] }],
        },
      ),
    );
    const refused = await stateMatching(
      session,
      ({ status }) => status === "unavailable",
    );
    expect(rootRows(refused)).toEqual([held]);
    session.refresh();
    const previousAttachment = await firstHost.nextRead();

    const nextHost = simulatedHost("epoch-2");
    const nextAttachment = session.attach(nextHost.source);
    expect(previousAttachment.signal.aborted).toBe(true);
    previousAttachment.answer(firstReply);
    firstAttachment.close();
    const fresh = await nextHost.nextRead();
    expect(session.store.getState()).toMatchObject({
      status: "loading",
      cache: { revision: null },
    });
    fresh.answer(
      answer(
        { published: 1, edits: 1 },
        {
          authorityEpoch: "epoch-2",
          windows: [{ total: 0, folderCount: 0, rows: [], points: [] }],
        },
      ),
    );
    const ready = await stateMatching(
      session,
      ({ status }) => status === "ready",
    );
    expect(ready.cache.revision).toEqual({ published: 1, edits: 1 });
    expect(rootRows(ready)).toEqual([]);
    nextAttachment.close();
  });

  it("retains the requested IDs' own parent chains across reads of other IDs", async () => {
    const host = simulatedHost("epoch-1");
    const session = createArtifactPageSession("epic", undefined);
    const attachment = session.attach(host.source);
    session.setDemand({ windows: [], ids: ["x", "y"] });
    const revision = { published: 1, edits: 1 };
    const ancestor = {
      step: "artifact",
      kind: "file",
      id: "parent",
      title: "Parent",
      folderName: "parent",
      relativePath: null,
    } as const;
    (await host.nextRead()).answer(
      answer(revision, {
        ancestors: [[ancestor, null]],
        ids: [idRow("x", "parent", 0), idRow("y", "parent", 0)],
      }),
    );
    const first = await stateMatching(
      session,
      ({ status }) => status === "ready",
    );
    const x = first.cache.ids.get("x");
    const y = first.cache.ids.get("y");
    if (
      x?.kind !== "answer" ||
      x.answer.result !== "live" ||
      y?.kind !== "answer" ||
      y.answer.result !== "live"
    )
      throw new Error("Expected both held rows");
    expect(x.answer.row.parent).toBe(y.answer.row.parent);
    expect(x.answer.row.parent).toEqual({ node: ancestor, parent: null });

    session.setDemand({ windows: [], ids: ["y", "z"] });
    const next = await host.nextRead();
    expect(next.request.ids).toEqual(["z"]);
    const otherParent = {
      ...ancestor,
      id: "other",
      title: "Other",
      folderName: "other",
    };
    next.answer(
      answer(revision, {
        ancestors: [[otherParent, null]],
        ids: [idRow("z", "other", 0)],
      }),
    );
    const later = await stateMatching(session, (state) =>
      state.cache.ids.has("z"),
    );
    expect(later.cache.ids.get("y")).toBe(y);
    expect(later.cache.ids.get("z")).toMatchObject({
      answer: { row: { parent: { node: otherParent, parent: null } } },
    });
    expect(later.cache.ids.has("x")).toBe(false);
    attachment.close();
  });

  it("reuses cached pages on backscroll and trims the oldest released page first", async () => {
    vi.useFakeTimers({ toFake: ["queueMicrotask"] });
    const host = simulatedHost("epoch-1");
    const session = createArtifactPageSession("epic", 1);
    const attachment = session.attach(host.source);
    const rows = [
      artifactRow("a", null),
      artifactRow("b", null),
      artifactRow("c", null),
    ];
    for (const [offset, row] of rows.entries()) {
      session.setDemand({ windows: [root(offset, 1)], ids: [] });
      vi.runAllTicks();
      const next = await host.nextRead();
      next.answer(
        answer(
          { published: 1, edits: 1 },
          {
            windows: [{ total: 3, folderCount: 0, rows: [row], points: [] }],
          },
        ),
      );
      await stateMatching(
        session,
        (state) => state.cache.received === offset + 1,
      );
    }
    expect(rootRows(session.store.getState())).toEqual(rows.slice(1));
    session.setDemand({ windows: [root(1, 1)], ids: [] });
    vi.runAllTicks();
    expect(host.read).toHaveBeenCalledTimes(3);
    session.setDemand({ windows: [root(0, 1)], ids: [] });
    vi.runAllTicks();
    expect((await host.nextRead()).request.windows).toEqual([root(0, 1)]);
    attachment.close();
  });

  it("does not apply a schema-valid reply with windows that do not answer the request", async () => {
    const host = simulatedHost("epoch-1");
    const session = createArtifactPageSession("epic", undefined);
    const attachment = session.attach(host.source);
    session.setDemand({ windows: [root(0, 1)], ids: [] });
    (await host.nextRead()).answer(answer({ published: 1, edits: 1 }, {}));
    const refused = await stateMatching(
      session,
      ({ status }) => status === "unavailable",
    );
    expect(refused.cache.levels.size).toBe(0);
    expect(refused.cache.revision).toBeNull();
    attachment.close();
  });
});

describe("oversized cloud artifact pages", () => {
  function tooLarge(): HostRpcError {
    return new HostRpcError({
      requestId: "page-size",
      method: "epic.index.read",
      code: "MESSAGE_TOO_LARGE",
      message: "Index answer exceeds its size limit",
      fatalDetails: null,
    });
  }

  function setup() {
    const cloud = simulatedHost("epoch-1");
    const pages = createArtifactPageSession("epic", undefined);
    const source = { ...cloud.source, hostId: POOL_HOST_ID };
    return { cloud, pages, source, attachment: pages.attach(source) };
  }

  function viewport(start: number) {
    return {
      windows: [root(start, 100), root(start + 100, 100)],
      ids: [],
      withoutReadAhead: [root(start, 100)],
    };
  }

  function revision(published: number): ArtifactPageRevision {
    return { published, edits: 0 };
  }

  function finish(call: ReadCall, published: number): void {
    call.answer(
      answer(revision(published), {
        windows: call.request.windows.map(
          ({ offset, limit, position, points }) => ({
            total: 1000,
            folderCount: 0,
            rows: Array.from({ length: limit }, (_, index) =>
              artifactRow(
                `${position.kind}-${offset + index}-${published}`,
                null,
              ),
            ),
            points: points?.map(() => null) ?? [],
          }),
        ),
        ids: call.request.ids.map((id) => idRow(id, null, null)),
        reveal:
          call.request.reveal === undefined
            ? null
            : {
                artifactId: call.request.reveal.artifactId,
                result: "found",
                steps: [
                  { position: ROOT_LEVEL.position, offset: 1, total: 1000 },
                ],
              },
      }),
    );
  }

  it("drops read-ahead inside the refused pages and restores it after scrolling away", async () => {
    const { cloud, pages, attachment } = setup();
    const view = Symbol();
    pages.setReadDemand(Symbol(), root(0, 0));
    const initial = viewport(200);
    pages.setViewportDemand(view, initial);
    const first = await cloud.nextRead();
    expect(first.request.windows).toEqual([root(0, 0), ...initial.windows]);
    await first.fail(tooLarge());
    const smaller = await cloud.nextRead();
    expect(smaller.request.windows).toEqual([
      root(0, 0),
      ...initial.withoutReadAhead,
    ]);
    finish(smaller, 1);
    await stateMatching(pages, ({ status }) => status === "ready");

    pages.setViewportDemand(view, viewport(200));
    attachment.notice(notice(revision(2), [], false));
    const refresh = await cloud.nextRead();
    expect(refresh.request.windows).toEqual([root(0, 0), root(200, 100)]);
    finish(refresh, 2);
    await stateMatching(pages, ({ status }) => status === "ready");

    const away = viewport(600);
    pages.setViewportDemand(view, away);
    const normal = await cloud.nextRead();
    expect(normal.request.windows).toEqual(away.windows);
    attachment.close();
  });

  it("keeps required windows together after dropping read-ahead across a publication", async () => {
    const { cloud, pages, attachment } = setup();
    const view = Symbol();
    const child = {
      ...root(0, 100),
      position: { kind: "artifact", artifactId: "parent" },
    } as const;
    const grid = [root(0, 100), child];
    const withReadAhead = [...grid, root(100, 100)];
    pages.setViewportDemand(view, {
      windows: withReadAhead,
      ids: [],
      withoutReadAhead: grid,
    });
    finish(await cloud.nextRead(), 1);
    const shown = await stateMatching(
      pages,
      ({ status }) => status === "ready",
    );
    expect(shown.cache.revision).toEqual(revision(1));

    attachment.notice(notice(revision(2), [], false));
    const wide = await cloud.nextRead();
    expect(wide.request.windows).toEqual(withReadAhead);
    await wide.fail(tooLarge());
    const smaller = await cloud.nextRead();
    expect(smaller.request.windows).toEqual(grid);
    attachment.notice(notice(revision(3), [], false));
    finish(smaller, 2);
    const refresh = await cloud.nextRead();
    expect(refresh.request.windows).toEqual(grid);
    const drawn = pages.store.getState().cache;
    expect(drawn.revision).toEqual(revision(2));
    expect([...drawn.levels.values()].map(({ revision }) => revision)).toEqual([
      revision(2),
      revision(2),
    ]);
    finish(refresh, 3);
    await stateMatching(
      pages,
      ({ status, cache }) =>
        status === "ready" && cache.revision?.published === 3,
    );
    const accepted = pages.store.getState().cache;
    expect(
      [...accepted.levels.values()].map(({ revision }) => revision),
    ).toEqual([revision(3), revision(3)]);
    expect(cloud.read).toHaveBeenCalledTimes(4);
    attachment.close();
  });

  it("accepts the smaller ID batches across revisions and keeps their limit for this attachment", async () => {
    const { cloud, pages, source, attachment } = setup();
    const ids = ["a", "b", "c", "d"];
    pages.setDemand({ windows: [], ids });
    finish(await cloud.nextRead(), 1);
    await stateMatching(pages, ({ status }) => status === "ready");

    attachment.notice(notice(revision(2), [], false));
    const oversized = await cloud.nextRead();
    expect(oversized.request.ids).toEqual(ids);
    await oversized.fail(tooLarge());
    const first = await cloud.nextRead();
    expect(first.request.ids).toEqual(["a", "b"]);
    finish(first, 2);
    const second = await cloud.nextRead();
    expect(second.request.ids).toEqual(["c", "d"]);
    finish(second, 2);
    await stateMatching(pages, ({ status }) => status === "ready");
    expect([...pages.store.getState().cache.ids.keys()]).toEqual(ids);

    attachment.notice(notice(revision(3), [], false));
    const next = await cloud.nextRead();
    expect(next.request.ids).toEqual(["a", "b"]);
    const renewed = pages.attach(source);
    expect((await cloud.nextRead()).request.ids).toEqual(ids);
    expect(next.signal.aborted).toBe(true);
    renewed.close();
  });

  it("accepts every ID in reduced batches while publications keep coming", async () => {
    const { cloud, pages, attachment } = setup();
    const ids = ["a", "b", "c", "d", "e", "f"];
    pages.setDemand({ windows: [], ids });
    await (await cloud.nextRead()).fail(tooLarge());

    for (const published of [1, 2, 3, 4]) {
      const call = await cloud.nextRead();
      expect(call.request.ids).toEqual(
        published % 2 === 1 ? ["a", "b", "c"] : ["d", "e", "f"],
      );
      attachment.notice(notice(revision(published), [], false));
      finish(call, published);
      const accepted = await stateMatching(
        pages,
        ({ cache }) => cache.revision?.published === published,
      );
      for (const id of call.request.ids)
        expect(accepted.cache.ids.get(id)?.revision).toEqual(
          revision(published),
        );
    }
    expect([...pages.store.getState().cache.ids.keys()]).toEqual(ids);
    attachment.close();
  });

  it("keeps an out-of-order reveal target in a reduced forced ID batch", async () => {
    const { cloud, pages, attachment } = setup();
    const reveal = { artifactId: "b", sort: ROOT_LEVEL.sort };
    pages.setDemand({ windows: [], ids: ["a", "b"], reveal });
    finish(await cloud.nextRead(), 1);
    const locate = await cloud.nextRead();
    expect(locate.request).toMatchObject({ ids: ["b"], reveal });
    finish(locate, 2);

    const together = await cloud.nextRead();
    expect(together.request).toMatchObject({ ids: ["a", "b"], reveal });
    await together.fail(tooLarge());
    const target = await cloud.nextRead();
    expect(target.request).toMatchObject({ ids: ["b"], reveal });
    finish(target, 2);

    const other = await cloud.nextRead();
    expect(other.request.ids).toEqual(["a"]);
    finish(other, 2);
    const ready = await stateMatching(
      pages,
      ({ status }) => status === "ready",
    );
    expect(ready.cache.reveal?.answer.artifactId).toBe("b");
    attachment.close();
  });

  it("loads a new pin after an oversized demand is parked", async () => {
    const { cloud, pages, attachment } = setup();
    const readers = createArtifactPageReaders("epic", pages);
    const release = readers.acquirePin("blocked", "content");
    try {
      await (await cloud.nextRead()).fail(tooLarge());
      expect(pages.store.getState().status).toBe("unavailable");
      const lookup = readers.awaitPinAnswer("new", "row", null);
      const next = await cloud.nextRead();
      expect(next.request.ids).toContain("new");
      finish(next, 1);
      expect(await lookup).toMatchObject({
        state: "live",
        row: { artifact: { id: "new" } },
      });
    } finally {
      release();
      readers.dispose();
      attachment.close();
    }
  });

  it.each(["refresh", "notice", "viewport"] as const)(
    "keeps the drawing after a size refusal and retries on %s",
    async (trigger) => {
      vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
      const { cloud, pages, attachment } = setup();
      const view = Symbol();
      pages.setViewportDemand(view, viewport(0));
      finish(await cloud.nextRead(), 1);
      await stateMatching(pages, ({ status }) => status === "ready");
      attachment.notice(notice(revision(2), [], false));
      await (await cloud.nextRead()).fail(tooLarge());
      const withoutReadAhead = await cloud.nextRead();
      expect(withoutReadAhead.request.windows).toEqual([root(0, 100)]);
      await withoutReadAhead.fail(tooLarge());
      expect(pages.store.getState().status).toBe("unavailable");
      expect(rootRows(pages.store.getState())).toContainEqual(
        artifactRow("root-80-1", null),
      );

      await vi.advanceTimersByTimeAsync(60_000);
      expect(cloud.read).toHaveBeenCalledTimes(3);

      let expected = [root(0, 100)];
      if (trigger === "refresh") pages.refresh();
      else if (trigger === "viewport") {
        const changed = viewport(300);
        pages.setViewportDemand(view, changed);
        expected = changed.windows;
      } else {
        attachment.notice(notice(revision(3), [], false));
        attachment.notice(notice(revision(4), [], false));
        await vi.advanceTimersByTimeAsync(999);
        expect(cloud.read).toHaveBeenCalledTimes(3);
        expect(pages.store.getState().status).toBe("unavailable");
        await vi.advanceTimersByTimeAsync(1);
      }
      await vi.advanceTimersByTimeAsync(0);
      expect(cloud.read).toHaveBeenCalledTimes(4);
      const next = await cloud.nextRead();
      expect(next.request.windows).toEqual(expected);
      finish(next, 4);
      await stateMatching(pages, ({ status }) => status === "ready");
      attachment.close();
    },
  );

  it("settles a refused singleton with a notice pending and waits before retrying", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const { cloud, pages, attachment } = setup();
    const readers = createArtifactPageReaders("epic", pages);
    const release = readers.acquirePin("file", "content");
    try {
      const lookup = readers.awaitPinAnswer("file", "content", null);
      const singleton = await cloud.nextRead();
      expect(singleton.request).toMatchObject({ windows: [], ids: ["file"] });
      attachment.notice(notice(revision(2), [], false));
      await singleton.fail(tooLarge());
      expect(await lookup).toEqual({ state: "cancelled" });
      await vi.advanceTimersByTimeAsync(999);
      expect(cloud.read).toHaveBeenCalledTimes(1);
      await vi.advanceTimersByTimeAsync(1);
      expect(cloud.read).toHaveBeenCalledTimes(2);
      await (await cloud.nextRead()).fail(tooLarge());
      await vi.advanceTimersByTimeAsync(60_000);
      expect(cloud.read).toHaveBeenCalledTimes(2);
    } finally {
      release();
      readers.dispose();
      attachment.close();
    }
  });

  it("parks a refused view with a singleton and keeps its drawing", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const { cloud, pages, attachment } = setup();
    const windows = [root(0, 2)];
    pages.setViewportDemand(Symbol(), { windows, ids: ["target"] });
    finish(await cloud.nextRead(), 1);
    const drawn = await stateMatching(
      pages,
      ({ status }) => status === "ready",
    );
    attachment.notice(notice(revision(2), [], false));
    const combined = await cloud.nextRead();
    expect(combined.request).toMatchObject({ windows, ids: ["target"] });
    await combined.fail(tooLarge());
    await vi.advanceTimersByTimeAsync(60_000);
    expect(pages.store.getState().status).toBe("unavailable");
    expect(rootRows(pages.store.getState())).toEqual(rootRows(drawn));
    expect(cloud.read).toHaveBeenCalledTimes(2);
    attachment.close();
  });

  it("loads an ordinary sidebar beside 768 KiB of references within the pool limit", async () => {
    const { cloud, pages, attachment } = setup();
    pages.setDemand({ windows: [], ids: ["canvas"] });
    pages.setViewportDemand(Symbol(), viewport(0));

    const ref = entryOf("object", { kind: "file" }).content;
    if (ref?.refs !== "object") throw new Error("Expected a file reference");
    const empty = {
      refs: "head",
      head: { files: {}, capturedAt: null },
    } as const;
    const bytes = (value: unknown) =>
      new TextEncoder().encode(JSON.stringify(value)).length;
    const refBytes = 768 * 1024;
    const entryBytes = bytes({ "asset-00000.txt": ref.object }) - 1;
    const available = refBytes - bytes(empty) + 1;
    const count = Math.floor(available / entryBytes);
    const files = Object.fromEntries(
      Array.from({ length: count }, (_, index) => {
        const padding = index === 0 ? "x".repeat(available % entryBytes) : "";
        return [
          `asset-${String(index).padStart(5, "0")}${padding}.txt`,
          ref.object,
        ];
      }),
    );
    const refs = { ...empty, head: { ...empty.head, files } };
    expect(bytes(refs)).toBe(refBytes);

    const call = await cloud.nextRead();
    expect(call.request.windows).toEqual([root(0, 100), root(100, 100)]);
    const response = answer(revision(1), {
      windows: call.request.windows.map(({ offset, limit }) => ({
        total: 1200,
        folderCount: 0,
        rows: Array.from({ length: limit }, (_, index) => {
          const row = artifactRow(String(offset + index), null);
          return {
            ...row,
            artifact: { ...row.artifact, title: "x".repeat(245) },
          };
        }),
        points: [],
      })),
      ids: [
        {
          artifactId: "canvas",
          result: "live",
          row: {
            artifact: entryOf("canvas", { kind: "canvas" }).artifact,
            parent: null,
            childCount: 0,
            refs,
          },
        },
      ],
    });
    const size = bytes(response);
    expect(size).toBeLessThanOrEqual(1024 * 1024);
    if (size > 1024 * 1024) await call.fail(tooLarge());
    else call.answer(response);
    const ready = await stateMatching(
      pages,
      ({ status }) => status === "ready",
    );
    expect(rootRows(ready)).toHaveLength(200);
    expect(ready.cache.ids.get("canvas")?.kind).toBe("answer");
    expect(cloud.read).toHaveBeenCalledTimes(1);
    attachment.close();
  });

  it("keeps the title and parent of a file without refs and confirms the other pin", async () => {
    const { cloud, pages, attachment } = setup();
    const readers = createArtifactPageReaders("epic", pages);
    const large = idRow("large", "folder", 0);
    if (large.result !== "live") throw new Error("Expected a live file");
    const first = readers.awaitPinAnswer("large", "content", null);
    const sibling = readers.awaitPinAnswer("small", "content", null);
    try {
      const call = await cloud.nextRead();
      expect(call.request.ids).toEqual(["large", "small"]);
      call.answer(
        answer(revision(1), {
          ids: [
            { ...large, row: { ...large.row, refs: null } },
            idRow("small", null, null),
          ],
          ancestors: [
            [
              {
                step: "artifact",
                kind: "file",
                id: "folder",
                title: "Folder",
                folderName: "folder",
                relativePath: null,
              },
              null,
            ],
          ],
        }),
      );
      expect(await first).toMatchObject({
        state: "live",
        row: {
          artifact: { title: large.row.artifact.title, parentId: "folder" },
          ancestors: [{ id: "folder" }],
        },
        content: { coverage: "unavailable" },
      });
      expect(await sibling).toMatchObject({
        state: "live",
        content: { coverage: "local" },
      });
      expect(cloud.read).toHaveBeenCalledTimes(1);
    } finally {
      readers.dispose();
      attachment.close();
    }
  });

  it("keeps the ordinary retry on a computer", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const computer = simulatedHost("epoch-1");
    const pages = createArtifactPageSession("epic", undefined);
    const attachment = pages.attach({ ...computer.source, hostId: "computer" });
    pages.setViewportDemand(Symbol(), viewport(0));
    const original = await computer.nextRead();
    await original.fail(tooLarge());
    await stateMatching(pages, ({ status }) => status === "retrying");
    expect(computer.read).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1_000);
    expect((await computer.nextRead()).request).toEqual(original.request);
    attachment.close();
  });
});
