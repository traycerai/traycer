import {
  epicIndexReadRequestSchema,
  epicIndexReadResponseSchema,
  type EpicArtifactsChanged,
  type EpicIndexReadRequest,
  type EpicIndexReadResponse,
} from "@traycer/protocol/host/epic/index-read";
import type { EpicIndexLevelRow } from "@traycer/protocol/host/epic/index-shapes";
import {
  entryOf,
  ROOT_LEVEL,
} from "@traycer-clients/shared/epic-lanes/__testing__/epic-index-fixtures";
import { afterEach, describe, expect, it, vi } from "vitest";
import { canonicalIndexLevelKey } from "../artifact-index-store";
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
  answer(response: EpicIndexReadResponse): void;
  fail(): Promise<void>;
}

function simulatedHost(authorityEpoch: string) {
  const queued: ReadCall[] = [];
  let waiting: ((call: ReadCall) => void) | null = null;
  const read = vi.fn<ArtifactPageSource["read"]>((input, signal) => {
    const response = Promise.withResolvers<EpicIndexReadResponse>();
    const call: ReadCall = {
      request: epicIndexReadRequestSchema.parse(input),
      signal,
      answer: (value) =>
        response.resolve(epicIndexReadResponseSchema.parse(value)),
      fail: () => {
        response.reject(new Error("the simulated read failed"));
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

function artifactRow(id: string, parentId: string | null): EpicIndexLevelRow {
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

describe("artifact page store", () => {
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
    const row =
      returned.row === "artifact"
        ? { ...returned, artifact: { ...returned.artifact, title: "z" } }
        : returned;
    const revision = { published: 2, edits: 1 };
    const visible = Promise.race([
      host.nextRead().then((call) => ({ kind: "whole" as const, call })),
      stateMatching(
        session,
        (state) => state.cache.revision?.published === 2,
      ).then((state) => ({ kind: "mixed" as const, rows: rootRows(state) })),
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
        ids: [idRow("b", null, null), idRow("a", null, null)],
      }),
    );
    const corrected = await stateMatching(
      session,
      (state) => state.cache.revision?.published === 2,
    );
    expect(rootRows(corrected)).toEqual([artifactRow("b", null), row]);
    expect(
      corrected.cache.levels.get(canonicalIndexLevelKey(ROOT_LEVEL))?.points,
    ).toEqual(
      new Map([
        [
          JSON.stringify(["artifact", "a"]),
          { offset: 1, refreshGeneration: 0 },
        ],
      ]),
    );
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
    await stale.fail();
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
    await (await host.nextRead()).fail();
    expect(session.store.getState().status).toBe("unavailable");
    session.setDemand(home);
    await Promise.resolve();
    expect(session.store.getState().status).toBe("ready");
    expect(host.read).toHaveBeenCalledTimes(2);

    session.setDemand(away);
    const retry = await host.nextRead();
    expect(retry.request).toMatchObject(away);
    await retry.fail();
    expect(session.store.getState().status).toBe("unavailable");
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

  it("coalesces rapid demand into one request and applies its windows, IDs and reveal together", async () => {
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
    expect(batched.request).toMatchObject(demanded);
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
          reveal: {
            artifactId: "x",
            result: "found",
            steps: [{ position: ROOT_LEVEL.position, offset: 1, total: 3 }],
          },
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
      next.cache.levels.get(canonicalIndexLevelKey(ROOT_LEVEL))?.points,
    ).toEqual(
      new Map([
        [
          JSON.stringify(["folder", "docs"]),
          { offset: 2, refreshGeneration: 0 },
        ],
      ]),
    );
    expect(
      next.cache.levels.get(canonicalIndexLevelKey(openFolder))?.total,
    ).toBe(5);
    expect(next.cache.ids.get("x")).toMatchObject({
      answer: { result: "live" },
    });
    expect(next.cache.reveal?.answer).toMatchObject({
      result: "found",
      artifactId: "x",
    });
    unsubscribe();
    attachment.close();
  });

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
    expect(rootRows(state)).toEqual([null, x]);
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
    expect(rootRows(session.store.getState())).toEqual([null]);
    obsolete.answer(beforeDelete);
    const replacement = await host.nextRead();
    expect(rootRows(session.store.getState())).toEqual([null]);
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
    expect(rootRows(read)).toEqual([null, z]);
    expect(read.cache.ids.has("y")).toBe(false);
    expect(read.cache.ids.get("z")).toMatchObject({
      answer: { result: "live" },
    });
    expect(
      read.cache.levels.get(canonicalIndexLevelKey(ROOT_LEVEL))?.points,
    ).toEqual(
      new Map([
        [
          JSON.stringify(["artifact", "y"]),
          { offset: null, refreshGeneration: 0 },
        ],
      ]),
    );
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
      held.cache.levels.get(canonicalIndexLevelKey(ROOT_LEVEL))?.points,
    ).toEqual(
      new Map([
        [
          JSON.stringify(["artifact", "a"]),
          { offset: 0, refreshGeneration: 0 },
        ],
      ]),
    );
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
