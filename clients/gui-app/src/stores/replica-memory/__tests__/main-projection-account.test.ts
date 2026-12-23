import { describe, expect, it, vi } from "vitest";
import {
  createMainProjectionAccount,
  MAIN_PROJECTION_BOOKKEEPING_HEAP_BYTES,
} from "../main-projection-account";
import {
  retainedValueSize,
  type RetainedValueSize,
} from "../retained-value-size";
import { noteChangedRows } from "@/stores/epics/open-epic/runtime/changed-rows";

function rawJsonBytes(value: unknown): number {
  return new TextEncoder().encode(JSON.stringify(value)).byteLength;
}

function rawRootBytes(...roots: readonly unknown[]): number {
  return roots.reduce<number>((total, root) => total + rawJsonBytes(root), 0);
}

describe("main projection memory account", () => {
  it("tracks changed top-level patches and counts aliased values once", () => {
    const account = createMainProjectionAccount();
    const shared = { title: "retained title", rows: ["row-a", "row-b"] };
    const initial = account.recordPatch({ chats: shared, aliases: shared });
    expect(initial).toEqual({
      rawBytes: rawRootBytes(shared, shared),
      estimatedHeapBytes:
        retainedValueSize(shared).estimatedHeapBytes +
        MAIN_PROJECTION_BOOKKEEPING_HEAP_BYTES,
    });

    const next = { title: "replacement title", rows: ["row-c"] };
    const updated = account.recordPatch({ chats: next });
    const expectedChat = retainedValueSize(next);
    const expectedAlias = retainedValueSize(shared);
    expect(updated).toEqual({
      rawBytes: rawRootBytes(next, shared),
      estimatedHeapBytes:
        expectedChat.estimatedHeapBytes +
        expectedAlias.estimatedHeapBytes +
        MAIN_PROJECTION_BOOKKEEPING_HEAP_BYTES,
    });

    const encode = vi.spyOn(TextEncoder.prototype, "encode");
    try {
      expect(account.recordPatch({ chats: next })).toBeNull();
      expect(encode).not.toHaveBeenCalled();
    } finally {
      encode.mockRestore();
    }
  });

  it("matches retainedValueSize for escaped primitives and shared JSON-shaped graphs", () => {
    const shared = {
      text: 'ASCII, café, 漢字, 😀, quote: " slash: \\',
      controls: "\u0000\u0001\b\f\n\r\t\u001f",
      loneSurrogates: "\ud800 and \udfff",
      numbers: [-0, -12, 0.125, 1e21, 1e-7, Number.NaN, Infinity],
    };
    const input = {
      'key with quote " and slash \\': shared,
      nested: [
        shared,
        { same: shared, empty: null, truth: true, falsity: false },
      ],
      undefinedObjectField: undefined,
      undefinedArrayEntry: [undefined],
    };
    const expected = retainedValueSize(input);
    const actual = createMainProjectionAccount().recordPatch({ input });

    expect(actual).toEqual({
      rawBytes: expected.rawBytes,
      estimatedHeapBytes:
        expected.estimatedHeapBytes + MAIN_PROJECTION_BOOKKEEPING_HEAP_BYTES,
    });
  });

  it("recomputes a dynamic key size on each patch and preserves accounting", () => {
    const account = createMainProjectionAccount();
    const dynamicKey = "lane-two-dynamic-key-size";
    const set = vi.spyOn(Map.prototype, "set");
    try {
      const firstRoot = { [dynamicKey]: "first" };
      const firstSize = retainedValueSize(firstRoot);
      expect(account.recordPatch({ slice: firstRoot })).toEqual({
        rawBytes: firstSize.rawBytes,
        estimatedHeapBytes:
          firstSize.estimatedHeapBytes + MAIN_PROJECTION_BOOKKEEPING_HEAP_BYTES,
      });
      expect(
        set.mock.calls.filter(
          ([key, value]) => key === dynamicKey && typeof value === "number",
        ),
      ).toHaveLength(1);

      set.mockClear();
      const nextRoot = { [dynamicKey]: "second" };
      const nextSize = retainedValueSize(nextRoot);
      expect(account.recordPatch({ slice: nextRoot })).toEqual({
        rawBytes: nextSize.rawBytes,
        estimatedHeapBytes:
          nextSize.estimatedHeapBytes + MAIN_PROJECTION_BOOKKEEPING_HEAP_BYTES,
      });
      expect(
        set.mock.calls.filter(
          ([key, value]) => key === dynamicKey && typeof value === "number",
        ),
      ).toHaveLength(1);
    } finally {
      set.mockRestore();
    }
  });

  it("does not re-encode an unchanged large row when one byId row changes", () => {
    const account = createMainProjectionAccount();
    const largeBody = "sibling-body/".repeat(80_000);
    const sibling = { id: "sibling", body: largeBody };
    const oldRow = { id: "changed", body: "before" };
    account.recordPatch({
      chats: { byId: { sibling, changed: oldRow } },
    });

    const encode = vi.spyOn(TextEncoder.prototype, "encode");
    try {
      account.recordPatch({
        chats: {
          byId: { sibling, changed: { id: "changed", body: "after" } },
        },
      });
      const siblingEncodes = encode.mock.calls.filter(
        ([value]) => typeof value === "string" && value.includes(largeBody),
      );
      expect(siblingEncodes).toHaveLength(0);
    } finally {
      encode.mockRestore();
    }
  });

  it("counts rows made from the held ones as a fresh account does, without reading the others", () => {
    const row = (id: string, title: string) => ({ id, title, tags: [title] });
    const first = {
      a: row("a", "A"),
      b: row("b", "B"),
      c: row("c", "C"),
    };
    const account = createMainProjectionAccount();
    account.recordPatch({ chats: { byId: first }, tree: { byId: first } });

    const renamed = { ...first, b: row("b", "A much longer title") };
    noteChangedRows(renamed, first, ["b"]);
    const reads = vi.spyOn(Object, "keys");
    let counted: RetainedValueSize | null;
    let readRows: boolean;
    try {
      counted = account.recordPatch({ chats: { byId: renamed } });
      readRows = reads.mock.calls.some(([value]) => value === renamed);
    } finally {
      reads.mockRestore();
    }
    expect(readRows).toBe(false);
    // The other table still holds the earlier rows.
    expect(counted).toEqual(
      createMainProjectionAccount().recordPatch({
        chats: { byId: renamed },
        tree: { byId: first },
      }),
    );

    const again = { ...renamed, a: row("a", "") };
    noteChangedRows(again, renamed, ["a"]);
    expect(
      account.recordPatch({ chats: { byId: again }, tree: { byId: again } }),
    ).toEqual(
      createMainProjectionAccount().recordPatch({
        chats: { byId: again },
        tree: { byId: again },
      }),
    );
  });

  it("charges shared rows once across chats and chatRecords roots", () => {
    const account = createMainProjectionAccount();
    const rows = Array.from({ length: 1_000 }, (_, index) => ({
      id: `chat-${index}`,
      title: `Chat title ${index}`,
      summary: `Retained summary for chat row ${index}`,
    }));
    const allIds = rows.map((row) => row.id);
    const chatsById = Object.fromEntries(
      rows.map((row) => [row.id, row] as const),
    );
    const recordsById = { ...chatsById };
    const chats = { byId: chatsById, allIds };
    const chatRecords = { byId: recordsById, allIds: [...allIds] };
    const rootSizes = [
      retainedValueSize(chats),
      retainedValueSize(chatRecords),
    ];
    const expected = {
      rawBytes: rawRootBytes(chats, chatRecords),
      estimatedHeapBytes:
        rootSizes[0].estimatedHeapBytes +
        rootSizes[1].estimatedHeapBytes -
        rows.reduce(
          (total, row) => total + retainedValueSize(row).estimatedHeapBytes,
          0,
        ) +
        MAIN_PROJECTION_BOOKKEEPING_HEAP_BYTES,
    };
    expect(account.recordPatch({ chats, chatRecords })).toEqual(expected);

    const replacement = {
      id: rows[0].id,
      title: "Updated title",
      summary: "Updated summary",
    };
    const nextChats = {
      byId: { ...chatsById, [replacement.id]: replacement },
      allIds,
    };
    const nextRootSizes = [
      retainedValueSize(nextChats),
      retainedValueSize(chatRecords),
    ];
    expect(account.recordPatch({ chats: nextChats })).toEqual({
      rawBytes: rawRootBytes(nextChats, chatRecords),
      estimatedHeapBytes:
        nextRootSizes[0].estimatedHeapBytes +
        nextRootSizes[1].estimatedHeapBytes -
        rows
          .slice(1)
          .reduce(
            (total, row) => total + retainedValueSize(row).estimatedHeapBytes,
            0,
          ) +
        MAIN_PROJECTION_BOOKKEEPING_HEAP_BYTES,
    });
  });

  it("matches retainedValueSize across plain printable ASCII keys, values and lengths", () => {
    const allPlainAscii = Array.from(
      { length: 0x7e - 0x20 + 1 },
      (_, offset) => 0x20 + offset,
    )
      .filter((code) => code !== 0x22 && code !== 0x5c)
      .map((code) => String.fromCharCode(code))
      .join("");
    const samples = [
      "",
      " ",
      "!",
      "#",
      "[",
      "]",
      "~",
      allPlainAscii,
      ...Array.from({ length: 18 }, (_, length) => "a".repeat(length)),
    ];

    for (const sample of samples) {
      const slice = {
        [sample]: sample,
        items: [sample, `prefix-${sample}-suffix`],
      };
      const expected = retainedValueSize(slice);
      expect(createMainProjectionAccount().recordPatch({ slice })).toEqual({
        rawBytes: expected.rawBytes,
        estimatedHeapBytes:
          expected.estimatedHeapBytes + MAIN_PROJECTION_BOOKKEEPING_HEAP_BYTES,
      });
    }
  });

  it.each([
    { label: "double quote", sample: 'plain " quote' },
    { label: "backslash", sample: "plain \\ slash" },
    { label: "backspace", sample: "plain\bcontrol" },
    { label: "form feed", sample: "plain\fcontrol" },
    { label: "newline", sample: "plain\ncontrol" },
    { label: "carriage return", sample: "plain\rcontrol" },
    { label: "tab", sample: "plain\tcontrol" },
    { label: "NUL control", sample: "plain\u0000control" },
    { label: "0x1f control", sample: "plain\u001fcontrol" },
    { label: "DEL 0x7f", sample: "plain\u007fcontrol" },
    { label: "Latin-1 non-ASCII", sample: "plain café \u0080\u00ff" },
    { label: "two-byte UTF-8 above Latin-1", sample: "plain αβγ \u07ff" },
    { label: "three-byte UTF-8", sample: "plain 漢字 \u0800" },
    { label: "surrogate pair", sample: "plain 😀 astral" },
    { label: "lone high surrogate", sample: "plain \ud800 high" },
    { label: "lone low surrogate", sample: "plain \udfff low" },
  ])(
    "measures a string containing only $label outside plain ASCII like retainedValueSize",
    ({ sample }) => {
      const slice = { [sample]: sample, list: [sample] };
      const expected = retainedValueSize(slice);

      expect(createMainProjectionAccount().recordPatch({ slice })).toEqual({
        rawBytes: expected.rawBytes,
        estimatedHeapBytes:
          expected.estimatedHeapBytes + MAIN_PROJECTION_BOOKKEEPING_HEAP_BYTES,
      });
    },
  );
});
