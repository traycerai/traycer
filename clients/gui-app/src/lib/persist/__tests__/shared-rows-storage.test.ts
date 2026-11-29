import { afterEach, describe, expect, it, vi } from "vitest";
import {
  createRecordMapStorage,
  createSharedRowsStorage,
} from "@/lib/persist/record-map-storage";
import { recordMapStorageKey } from "@/lib/persist/keys";

const key = "shared-draft-test";
const a = { id: "a", content: "A" };
const b = { id: "b", content: "B" };

function snapshot(state: object): string {
  return JSON.stringify({ state, version: 1 });
}

afterEach(() => {
  vi.restoreAllMocks();
  localStorage.removeItem(key);
});

describe("shared draft snapshots", () => {
  it("does not revive a removed read row or leave the active pointer on it", () => {
    const rule = { field: "drafts", idField: "id" };
    const pointer = { field: "activeDraftId", target: "drafts" };
    const stale = createSharedRowsStorage([rule], undefined, pointer).storage;
    const editing = createSharedRowsStorage([rule], undefined, pointer).storage;
    localStorage.setItem(key, snapshot({ drafts: [a], activeDraftId: null }));
    stale.getItem(key);
    editing.getItem(key);
    editing.setItem(key, snapshot({ drafts: [b], activeDraftId: "b" }));
    stale.setItem(
      key,
      snapshot({ drafts: [{ ...a, content: "late ACK" }], activeDraftId: "a" }),
    );
    expect(localStorage.getItem(key)).toBe(
      snapshot({ drafts: [b], activeDraftId: "b" }),
    );
  });

  it("deletes an observed row and preserves a different row saved later", () => {
    const stale = createSharedRowsStorage(
      [{ field: "drafts" }],
      undefined,
      undefined,
    ).storage;
    localStorage.setItem(key, snapshot({ drafts: { a } }));
    stale.getItem(key);
    localStorage.setItem(key, snapshot({ drafts: { a, b } }));
    stale.setItem(key, snapshot({ drafts: {} }));
    expect(localStorage.getItem(key)).toBe(snapshot({ drafts: { b } }));
  });

  it("does not delete the newer incarnation of the same key", () => {
    const stale = createSharedRowsStorage(
      [{ field: "drafts" }],
      undefined,
      undefined,
    ).storage;
    localStorage.setItem(key, snapshot({ drafts: { ep: a } }));
    stale.getItem(key);
    localStorage.setItem(key, snapshot({ drafts: { ep: b } }));
    stale.setItem(key, snapshot({ drafts: {} }));
    expect(localStorage.getItem(key)).toBe(snapshot({ drafts: { ep: b } }));
  });

  it("keeps returned cards and identity on a stale edit of the same box", () => {
    const stale = createSharedRowsStorage(
      [
        {
          field: "drafts",
          protectedFields: ["returnedSendId", "browserAnnotations"],
        },
      ],
      undefined,
      undefined,
    ).storage;
    stale.getItem(key);
    const committed = {
      ...a,
      returnedSendId: "send",
      browserAnnotations: [{ annotationId: "card" }],
    };
    localStorage.setItem(key, snapshot({ drafts: { a: committed } }));
    const edited = {
      ...a,
      content: "typed in the second window",
      browserAnnotations: [],
    };
    stale.setItem(key, snapshot({ drafts: { a: edited } }));
    expect(JSON.parse(localStorage.getItem(key) ?? "{}")).toEqual({
      state: { drafts: { a: { ...committed, content: edited.content } } },
      version: 1,
    });
  });

  it("does not attach an old task's cards after storage adopted a different draft", () => {
    const stale = createSharedRowsStorage(
      [{ field: "drafts", protectedFields: ["draftId", "browserAnnotations"] }],
      undefined,
      undefined,
    ).storage;
    const old = {
      draftId: "old",
      browserAnnotations: [{ annotationId: "old-card" }],
      content: "old",
    };
    localStorage.setItem(key, snapshot({ drafts: { task: old } }));
    stale.getItem(key);
    localStorage.setItem(
      key,
      snapshot({ drafts: { task: { draftId: "adopted", content: "new" } } }),
    );
    stale.setItem(
      key,
      snapshot({ drafts: { task: { ...old, content: "typed" } } }),
    );
    expect(JSON.parse(localStorage.getItem(key) ?? "{}")).toEqual({
      state: { drafts: { task: { draftId: "adopted", content: "typed" } } },
      version: 1,
    });
  });

  it("handles a refused durable read without treating the bucket as empty", () => {
    const stale = createSharedRowsStorage(
      [{ field: "drafts" }],
      undefined,
      undefined,
    ).storage;
    stale.getItem(key);
    localStorage.setItem(key, snapshot({ drafts: { b } }));
    const unreadable = vi
      .spyOn(Storage.prototype, "getItem")
      .mockImplementation(() => {
        throw new Error("storage read refused");
      });
    expect(() => stale.setItem(key, snapshot({ drafts: { a } }))).toThrow(
      "storage read refused",
    );
    unreadable.mockRestore();
    stale.setItem(key, snapshot({ drafts: { a } }));
    expect(JSON.parse(localStorage.getItem(key) ?? "{}")).toEqual({
      state: { drafts: { a, b } },
      version: 1,
    });
  });

  it("does not advance the local base when storage refuses the write", () => {
    const stale = createSharedRowsStorage(
      [{ field: "drafts" }],
      undefined,
      undefined,
    ).storage;
    stale.getItem(key);
    const denied = vi
      .spyOn(Storage.prototype, "setItem")
      .mockImplementation(() => {
        throw new Error("storage write refused");
      });
    expect(() => stale.setItem(key, snapshot({ drafts: { a } }))).toThrow(
      "storage write refused",
    );
    denied.mockRestore();
    stale.setItem(key, snapshot({ drafts: { a } }));
    expect(localStorage.getItem(key)).toBe(snapshot({ drafts: { a } }));
  });

  it("does not recreate an observed row cleared by a scope wipe", () => {
    const options = [{ field: "drafts" }];
    const stale = createSharedRowsStorage(
      options,
      undefined,
      undefined,
    ).storage;
    const resetting = createSharedRowsStorage(
      options,
      undefined,
      undefined,
    ).storage;
    localStorage.setItem(key, snapshot({ drafts: { a } }));
    stale.getItem(key);
    resetting.removeItem(key);
    stale.setItem(key, snapshot({ drafts: { a: { ...a, content: "late" } } }));
    expect(localStorage.getItem(key)).toBe(snapshot({ drafts: {} }));
  });
});

it("legacy record-map migration honours an existing tombstone", () => {
  const tombstone = recordMapStorageKey(key, "a");
  try {
    localStorage.setItem(key, snapshot({ sends: { a } }));
    localStorage.setItem(tombstone, "null");
    const storage = createRecordMapStorage("sends");
    expect(storage.getItem(key)).toBe(snapshot({ sends: {} }));
    expect(localStorage.getItem(tombstone)).toBe("null");
  } finally {
    localStorage.removeItem(tombstone);
  }
});
