import { describe, expect, it, onTestFinished, vi } from "vitest";
import type { CompatibleChatRecordSummary } from "@traycer/protocol/host/epic/chat-records";
import { createFakeBridgePair } from "@traycer-clients/shared/replica-runtime/worker/test-support/fake-bridge-pair";
import { createFakeWorkerTarget } from "@traycer-clients/shared/replica-runtime/worker/test-support/fake-worker-target";
import { createRecordingStreamClient } from "@traycer-clients/shared/replica-runtime/worker/test-support/recording-stream-client";
import type { RuntimeProjectionHandlers } from "@traycer-clients/shared/replica-runtime/worker/runtime-projection-subscription";
import { isRecord } from "@/lib/editor/prosemirror-json";
import { createRecordingAccountingPort } from "@/stores/epics/open-epic/test-support/accounting-port-fixture";
import {
  answeringWorkspaceContext,
  createLaneSessionDriver,
  emptyWorkspaceContext,
  laneTask,
  listedChatRecord,
} from "@/stores/epics/open-epic/test-support/lane-session-fixture";
import { openStoreForTest } from "@/stores/epics/open-epic/test-support/open-store-for-test";
import { startEpicRuntimeWorkerHost } from "../epic-runtime-worker-host";
import { createLateBoundProjectionTarget } from "../late-bound-projection-target";
import { changedRows, noteChangedRows } from "../../changed-rows";
import {
  createProjectionTableDecoder,
  createProjectionTableEncoder,
} from "../projection-table-wire";
import {
  spawnEpicRuntimeWorker,
  type RuntimeWorkerLike,
} from "../spawn-epic-runtime-worker";

interface Row {
  readonly id: string;
  readonly title: string;
  readonly labels: readonly string[];
}

interface Table {
  readonly byId: Readonly<Record<string, Row>>;
  readonly allIds: readonly string[];
}

interface Node {
  readonly id: string;
  readonly title: string;
}

interface Publication {
  readonly chats: Table;
  readonly tree: {
    readonly rootIds: readonly string[];
    readonly childrenByParent: Readonly<Record<string, readonly string[]>>;
    readonly nodeById: Readonly<Record<string, Node>>;
  };
}

function row(id: string): Row {
  return { id, title: "first", labels: ["label"] };
}

/** `allIds` runs against `byId`, so neither order can stand in for the other. */
function tableOf(rows: readonly Row[]): Table {
  return {
    byId: Object.fromEntries(rows.map((entry) => [entry.id, entry])),
    allIds: rows.map((entry) => entry.id).reverse(),
  };
}

const MANY: readonly Row[] = Array.from({ length: 300 }, (_, index) =>
  row(`chat-${String(index)}`),
);

/** The table with one row replaced and every other row the object it was. */
function retitled(table: Table, id: string, title: string): Table {
  return {
    byId: Object.fromEntries(
      Object.entries(table.byId).map(([key, value]) => [
        key,
        key === id ? { ...value, title } : value,
      ]),
    ),
    allIds: table.allIds,
  };
}

/** One node object for each row object, as the projector keeps them. */
const nodes = new WeakMap<Row, Node>();
function nodeOf(source: Row): Node {
  const held = nodes.get(source);
  if (held !== undefined) return held;
  const node = { id: source.id, title: source.title };
  nodes.set(source, node);
  return node;
}

const CHILDREN: Readonly<Record<string, readonly string[]>> = {
  "chat-1": ["chat-2"],
  "chat-3": ["chat-4"],
};

function publicationOf(
  chats: Table,
  childrenByParent: Readonly<Record<string, readonly string[]>>,
): Publication {
  return {
    chats,
    tree: {
      rootIds: chats.allIds,
      childrenByParent,
      nodeById: Object.fromEntries(
        Object.entries(chats.byId).map(([id, value]) => [id, nodeOf(value)]),
      ),
    },
  };
}

function record(value: unknown): Readonly<Record<string, unknown>> {
  if (!isRecord(value)) throw new Error("expected a record");
  return value;
}

/** The columns that hold a row by id. */
function rowColumns(value: unknown) {
  const chats = record(record(value).chats);
  const tree = record(record(value).tree);
  return [
    { name: "chats.byId", rows: record(chats.byId) },
    { name: "tree.nodeById", rows: record(tree.nodeById) },
    { name: "tree.childrenByParent", rows: record(tree.childrenByParent) },
  ];
}

/** Every value published under `key`, in order. */
function tablesOf(values: readonly object[], key: string): unknown[] {
  return values.flatMap((value) => {
    const table: unknown = Reflect.get(value, key);
    return table === undefined ? [] : [table];
  });
}

/** The projections among the messages the pipe cloned. */
function projectionsIn(messages: readonly unknown[]): object[] {
  return messages.flatMap((message) => {
    const event = isRecord(message) ? message.event : null;
    return isRecord(event) && event.kind === "projection"
      ? [record(event.value)]
      : [];
  });
}

/** Encoder to decoder through the clone the worker boundary makes. */
function createWire() {
  const { encode } = createProjectionTableEncoder();
  const decode = createProjectionTableDecoder(noteChangedRows);
  return (value: object) => {
    const encoded = encode(value);
    return { encoded, decoded: record(decode(structuredClone(encoded))) };
  };
}

function handlersInto(
  applied: object[],
): RuntimeProjectionHandlers<Readonly<Record<string, unknown>>> {
  return {
    accept: (value) => (isRecord(value) ? value : null),
    apply: (value) => {
      applied.push(value);
    },
    reject: () => {},
  };
}

/** The real worker host and spawner over one pipe. */
function openPipe(
  projection: RuntimeProjectionHandlers<Readonly<Record<string, unknown>>>,
) {
  const pair = createFakeBridgePair("sync");
  const host = startEpicRuntimeWorkerHost(pair.worker);
  const worker: RuntimeWorkerLike = {
    ...createFakeWorkerTarget(pair),
    terminate: () => {},
    onWorkerFault: () => {},
  };
  const fatals: string[] = [];
  const handle = spawnEpicRuntimeWorker<Readonly<Record<string, unknown>>>({
    createWorker: () => worker,
    projection,
    relay: {
      log: () => {},
      fatal: (message) => {
        fatals.push(message);
      },
    },
    accounting: createRecordingAccountingPort().port,
    epicId: "epic-test",
    hostId: "host-1",
    windowLabel: "window-1",
    streams: createRecordingStreamClient().client,
    methodSupport: {
      getMethodSupport: () => "unknown",
      subscribeMethodSupport: () => () => {},
    },
    writeCommand: () => Promise.reject(new Error("no write in this test")),
    laneUnary: () => Promise.reject(new Error("no unary in this test")),
    body: { applyDocUpdate: () => {}, applyAwareness: () => {} },
  });
  onTestFinished(() => {
    handle.dispose();
    host.shutdown();
  });
  return { pair, host, fatals };
}

function laneDriver() {
  return createLaneSessionDriver({
    unaries: answeringWorkspaceContext(
      emptyWorkspaceContext({
        epicId: "epic-test",
        title: "",
        permissionRole: "editor",
      }),
    ),
    onLanesOpened: null,
  });
}

const RUN: ReadonlyArray<{
  readonly name: string;
  readonly change: (last: Publication) => Publication;
}> = [
  {
    name: "one row changed",
    change: ({ chats }) =>
      publicationOf(retitled(chats, "chat-7", "renamed"), CHILDREN),
  },
  {
    name: "one row added in the middle",
    change: ({ chats }) => {
      const rows = Object.values(chats.byId);
      return publicationOf(
        tableOf([...rows.slice(0, 150), row("chat-added"), ...rows.slice(150)]),
        CHILDREN,
      );
    },
  },
  {
    name: "one row removed",
    change: ({ chats }) =>
      publicationOf(
        tableOf(
          Object.values(chats.byId).filter((entry) => entry.id !== "chat-42"),
        ),
        CHILDREN,
      ),
  },
  {
    name: "only the shown order changed",
    change: ({ chats }) =>
      publicationOf(
        { byId: chats.byId, allIds: [...chats.allIds].reverse() },
        CHILDREN,
      ),
  },
  {
    name: "only the key order changed",
    change: ({ chats }) =>
      publicationOf(
        {
          byId: Object.fromEntries(Object.entries(chats.byId).reverse()),
          allIds: chats.allIds,
        },
        CHILDREN,
      ),
  },
  {
    name: "a new table of the same rows",
    change: ({ chats }) =>
      publicationOf(
        { byId: { ...chats.byId }, allIds: [...chats.allIds] },
        CHILDREN,
      ),
  },
  {
    name: "the same rows as equal copies",
    change: ({ chats }) =>
      publicationOf(structuredClone(chats), structuredClone(CHILDREN)),
  },
  {
    name: "all rows changed",
    change: ({ chats }) =>
      publicationOf(
        tableOf(
          Object.values(chats.byId).map((entry) => ({
            ...entry,
            title: "all",
          })),
        ),
        CHILDREN,
      ),
  },
  {
    name: "one row changed after all of them",
    change: ({ chats }) =>
      publicationOf(retitled(chats, "chat-8", "renamed"), CHILDREN),
  },
  { name: "emptied", change: () => publicationOf(tableOf([]), CHILDREN) },
  {
    name: "back to many",
    change: () => publicationOf(tableOf(MANY), CHILDREN),
  },
  {
    name: "one row changed after refilling",
    change: ({ chats }) =>
      publicationOf(retitled(chats, "chat-9", "renamed"), CHILDREN),
  },
  {
    name: "one parent's children changed",
    change: ({ chats }) =>
      publicationOf(chats, { ...CHILDREN, "chat-1": ["chat-2", "chat-5"] }),
  },
];

describe("projection table wire", () => {
  it("gives back every publication of a run, keeping the rows that did not change", () => {
    const cross = createWire();
    let published = publicationOf(tableOf(MANY), CHILDREN);
    let held = cross(published).decoded;
    expect(held).toEqual(published);

    for (const step of RUN) {
      const next = step.change(published);
      const plain = structuredClone(next);
      const { decoded } = cross(next);

      expect(decoded, step.name).toEqual(plain);
      // What was handed over before is not written into.
      expect(held, step.name).toEqual(published);
      const before = rowColumns(published);
      const after = rowColumns(next);
      const heldBefore = rowColumns(held);
      const arrived = rowColumns(decoded);
      for (const [index, column] of after.entries()) {
        const at = `${step.name}: ${column.name}`;
        expect(Object.keys(arrived[index].rows), at).toEqual(
          Object.keys(column.rows),
        );
        expect(
          Object.keys(column.rows).filter(
            (id) =>
              JSON.stringify(before[index].rows[id]) ===
                JSON.stringify(column.rows[id]) &&
              arrived[index].rows[id] !== heldBefore[index].rows[id],
          ),
          at,
        ).toEqual([]);
      }

      published = next;
      held = decoded;
    }
  });

  it("sends one changed chat as one row in each table that holds it, and one tree node", () => {
    const cross = createWire();
    const first = publicationOf(tableOf(MANY), CHILDREN);
    const chatRecords = tableOf(MANY);
    const artifacts = tableOf([row("spec-1")]);
    cross({ ...first, chatRecords, artifacts });
    const next = publicationOf(
      retitled(first.chats, "chat-7", "renamed"),
      CHILDREN,
    );
    const nextRecords = retitled(chatRecords, "chat-7", "renamed");
    const oneRow = (changed: unknown) => ({
      kind: "rows",
      changed: { "chat-7": changed },
      ids: null,
    });
    const same = { kind: "same" };

    expect(
      cross({ ...next, chatRecords: nextRecords, artifacts }).encoded,
    ).toEqual({
      chats: {
        kind: "table-patch",
        columns: { byId: oneRow(next.chats.byId["chat-7"]), allIds: same },
      },
      chatRecords: {
        kind: "table-patch",
        columns: { byId: oneRow(nextRecords.byId["chat-7"]), allIds: same },
      },
      artifacts: {
        kind: "table-patch",
        columns: { byId: same, allIds: same },
      },
      tree: {
        kind: "table-patch",
        columns: {
          rootIds: same,
          childrenByParent: same,
          nodeById: oneRow(next.tree.nodeById["chat-7"]),
        },
      },
    });
  });

  it("tells which rows it replaced while no row comes, goes or moves", () => {
    const cross = createWire();
    const first = publicationOf(tableOf(MANY), CHILDREN);
    const chatsOf = (value: Publication) =>
      record(record(cross(value).decoded.chats).byId);
    const held = chatsOf(first);

    const renamed = retitled(first.chats, "chat-7", "renamed");
    const one = chatsOf(publicationOf(renamed, CHILDREN));
    expect(changedRows(held, one)).toEqual(["chat-7"]);

    // A row that arrives equal to the one held did not change.
    const copied = {
      ...renamed,
      byId: {
        ...renamed.byId,
        "chat-8": structuredClone(renamed.byId["chat-8"]),
      },
    };
    expect(chatsOf(publicationOf(copied, CHILDREN))).toBe(one);

    const two = chatsOf(
      publicationOf(retitled(copied, "chat-9", "renamed"), CHILDREN),
    );
    expect(changedRows(one, two)).toEqual(["chat-9"]);
    // Two changes on: nothing says what differs.
    expect(changedRows(held, two)).toBeNull();

    const fewer = chatsOf(publicationOf(tableOf(MANY.slice(1)), CHILDREN));
    expect(changedRows(two, fewer)).toBeNull();
  });

  it("keeps two keys on one table while they share it, and right when they stop or start", () => {
    const cross = createWire();
    const send = (chats: Table, chatRecords: Table) => {
      const { decoded } = cross({ chats, chatRecords });
      expect(decoded).toEqual(structuredClone({ chats, chatRecords }));
      return decoded;
    };
    const shared = tableOf(MANY);
    const whole = send(shared, shared);
    expect(whole.chatRecords).toBe(whole.chats);

    const changed = retitled(shared, "chat-7", "renamed");
    const patched = send(changed, changed);
    expect(patched.chatRecords).toBe(patched.chats);

    // They stop sharing, each with its own change.
    const one = retitled(changed, "chat-8", "one");
    send(one, retitled(changed, "chat-9", "other"));

    // They share again, on the table one of them already holds.
    const joined = send(one, one);
    expect(joined.chatRecords).toBe(joined.chats);

    const again = retitled(one, "chat-10", "again");
    const after = send(again, again);
    expect(after.chatRecords).toBe(after.chats);
  });

  it("passes other keys through, and patches rightly after a publication without the table", () => {
    const cross = createWire();
    const chats = tableOf(MANY);
    const others = {
      epic: { title: "Task", updatedAt: 1 },
      isDirty: false,
      snapshotMeta: null,
      commentThreads: { byArtifactId: {} },
      writeCommands: [],
    };
    cross({ chats, ...others });
    const second = cross({ chats, ...others });
    for (const [key, value] of Object.entries(others)) {
      expect(Reflect.get(second.encoded, key), key).toBe(value);
    }
    expect(second.decoded).toEqual(structuredClone({ chats, ...others }));
    const rowsBefore = record(record(second.decoded.chats).byId);

    expect(cross({ isDirty: true }).decoded).toEqual({ isDirty: true });

    const next = retitled(chats, "chat-7", "renamed");
    const resumed = cross({ chats: next });
    expect(resumed.encoded).toHaveProperty("chats.columns.byId.changed", {
      "chat-7": next.byId["chat-7"],
    });
    expect(resumed.decoded).toEqual({ chats: structuredClone(next) });
    expect(record(record(resumed.decoded.chats).byId)["chat-8"]).toBe(
      rowsBefore["chat-8"],
    );
  });

  it("keeps a changed row's equal parts, and the row itself once another row changes", () => {
    const cross = createWire();
    const first = tableOf(MANY);
    const rowsOf = (chats: Table) =>
      record(record(cross({ chats }).decoded.chats).byId);
    const initial = record(rowsOf(first)["chat-7"]);
    const second = retitled(first, "chat-7", "renamed");
    const changed = record(rowsOf(second)["chat-7"]);
    expect(changed.labels).toBe(initial.labels);

    const third = retitled(second, "chat-8", "renamed");

    expect(rowsOf(third)["chat-7"]).toBe(changed);
  });

  it("hands the store whole tables across the real spawner and worker host", () => {
    const applied: object[] = [];
    const { pair, host } = openPipe(handlersInto(applied));
    const first = tableOf(MANY);
    const second = retitled(first, "chat-7", "renamed");

    host.publishProjection({ chats: first });
    host.publishProjection({ chats: second });

    expect(tablesOf(applied, "chats")).toEqual([first, second]);
    const [before, after] = tablesOf(applied, "chats");
    expect(record(record(after).byId)["chat-8"]).toBe(
      record(record(before).byId)["chat-8"],
    );
    // Without this, a pipe that never used the codec would pass.
    expect(pair.fromWorker.at(-1)?.delivered).toHaveProperty(
      "event.value.chats.columns.byId.changed",
      { "chat-7": second.byId["chat-7"] },
    );
  });

  it("removes a row whose removal is published while main handles the row's arrival", () => {
    const applied: object[] = [];
    const without = tableOf(MANY);
    const added = tableOf([...MANY, row("chat-added")]);
    const { host } = openPipe({
      ...handlersInto(applied),
      apply: (value) => {
        applied.push(value);
        if (applied.length === 2) host.publishProjection({ chats: without });
      },
    });

    host.publishProjection({ chats: without });
    host.publishProjection({ chats: added });

    expect(tablesOf(applied, "chats")).toEqual([without, added, without]);
  });

  it("brings main level after an emit that never left", () => {
    const applied: object[] = [];
    const { host } = openPipe(handlersInto(applied));
    const first = tableOf(MANY);
    const second = retitled(first, "chat-7", "renamed");
    const third = retitled(second, "chat-8", "renamed");
    host.publishProjection({ chats: first });

    // The clone refuses a function, so this emit throws and nothing leaves.
    expect(() =>
      host.publishProjection({ chats: second, refused: () => {} }),
    ).toThrow();
    host.publishProjection({ chats: third });

    expect(tablesOf(applied, "chats").at(-1)).toEqual(third);
  });

  it("ends the runtime when a patch arrives without its table", () => {
    const applied: object[] = [];
    const { host, fatals } = openPipe(handlersInto(applied));

    host.publishProjection({ chats: { kind: "table-patch", columns: {} } });

    expect(fatals).toEqual([expect.stringContaining('"chats"')]);
    expect(applied).toEqual([]);
  });

  it("hands publications made before the store attaches to it whole", () => {
    const target = createLateBoundProjectionTarget<
      Readonly<Record<string, unknown>>
    >(
      (value) => (isRecord(value) ? value : null),
      () => {},
    );
    const { host } = openPipe(target.handlers);
    const first = tableOf(MANY);
    const second = retitled(first, "chat-7", "renamed");
    host.publishProjection({ chats: first });
    host.publishProjection({ chats: second });
    const applied: object[] = [];

    target.attach(handlersInto(applied));

    expect(tablesOf(applied, "chats")).toEqual([first, second]);
  });
});

describe("projection tables in the open-epic store", () => {
  function chat(index: number, title: string, revision: number) {
    return {
      ...listedChatRecord({
        chatId: `chat-${String(index)}`,
        title,
        parentChatId: index === 1 ? "chat-0" : null,
        ownerUserId: "user-a",
        originHostId: "host-1",
        docResident: false,
      }),
      revision,
    };
  }

  function openServedStore() {
    const lanes = laneDriver();
    const handle = openStoreForTest({
      epicId: "epic-test",
      userId: null,
      factories: lanes.factories,
      writeCommand: null,
    });
    onTestFinished(() => handle.dispose());
    lanes.serve(laneTask({ title: "" }));
    return handle;
  }

  it("leaves every other row's object as it was when one chat is touched", () => {
    const { store } = openServedStore();
    const rows = [0, 1, 2, 3, 4, 5].map((index) => chat(index, "first", 1));
    store.getState().applyChatRecords(rows, null);
    const before = store.getState();
    const clones = vi.spyOn(globalThis, "structuredClone");
    onTestFinished(() => clones.mockRestore());

    store.getState().applyChatRecords(
      rows.map((entry, index) => (index === 3 ? chat(3, "renamed", 2) : entry)),
      null,
    );

    const after = store.getState();
    expect(after.chats.byId["chat-3"].title).toBe("renamed");
    for (const id of ["chat-0", "chat-1", "chat-2", "chat-4", "chat-5"]) {
      expect(after.chats.byId[id], id).toBe(before.chats.byId[id]);
      expect(after.chatRecords.byId[id], id).toBe(before.chatRecords.byId[id]);
      expect(after.tree.nodeById[id], id).toBe(before.tree.nodeById[id]);
    }
    // The store compares rows itself, so also hold that one row crossed.
    const renamed: unknown = expect.objectContaining({ title: "renamed" });
    const crossed = projectionsIn(clones.mock.calls.map(([value]) => value));
    for (const [key, rowsColumn] of [
      ["chats", "byId"],
      ["chatRecords", "byId"],
      ["tree", "nodeById"],
    ]) {
      expect(tablesOf(crossed, key).at(-1), key).toHaveProperty(
        `columns.${rowsColumn}.changed`,
        { "chat-3": renamed },
      );
    }
  });

  it("keeps the worker's order when a chat is added, removed and returned", () => {
    const { store } = openServedStore();
    const list = (rows: readonly CompatibleChatRecordSummary[]) => {
      store.getState().applyChatRecords(rows, null);
      const { chats, chatRecords, tree } = store.getState();
      expect(Object.keys(chats.byId)).toEqual(chats.allIds);
      expect(Object.keys(chatRecords.byId)).toEqual(chats.allIds);
      expect(Object.keys(tree.nodeById)).toEqual(chats.allIds);
      expect(chatRecords.allIds).toEqual(chats.allIds);
      return { listed: chats.allIds, roots: tree.rootIds };
    };
    const [a, b, c, d] = [0, 2, 3, 4].map((index) => chat(index, "first", 1));

    list([a, b, c]);
    expect(list([a, b, c, d]).listed).toEqual([
      "chat-0",
      "chat-2",
      "chat-3",
      "chat-4",
    ]);
    expect(list([a, c, d]).listed).toEqual(["chat-0", "chat-3", "chat-4"]);
    expect(list([a, chat(2, "returned", 2), c, d])).toEqual({
      listed: ["chat-0", "chat-3", "chat-4", "chat-2"],
      roots: ["chat-0", "chat-2", "chat-3", "chat-4"],
    });
  });
});
