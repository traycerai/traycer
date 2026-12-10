/**
 * The journal's own take, driven without a registry: what a take whose
 * transaction fails leaves behind for the next one.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { waitFor } from "@testing-library/react";
import { IDBObjectStore, IDBRequest } from "fake-indexeddb";
import * as Y from "yjs";
import { captureTimeouts } from "@/lib/registries/test-support/captured-timeouts";
import type {
  RendererBodyBasis,
  RendererBodyCutRef,
} from "@/stores/epics/open-epic/runtime/worker/renderer-body-cut";
import { installFreshIndexedDb } from "@/lib/composer/__tests__/fake-idb";
import {
  installFakeWebLocks,
  type FakeWebLocks,
} from "@/lib/persist/test-support/fake-web-locks";
import {
  installFaultyIndexedDb,
  type FaultyIndexedDb,
} from "@/lib/persist/test-support/faulty-indexed-db";
import { journalKeys } from "@/lib/persist/test-support/held-body-journal-reader";
import {
  FIRST_ACCOUNT,
  restoreLastWorld,
  startWorld,
} from "@/lib/registries/test-support/held-body-worlds";

let locks: FakeWebLocks;
let faulty: FaultyIndexedDb | null = null;

function isPutRequest(value: unknown): value is IDBRequest<IDBValidKey> {
  return value instanceof IDBRequest;
}

beforeEach(() => {
  installFreshIndexedDb();
  locks = installFakeWebLocks();
});

afterEach(() => {
  restoreLastWorld();
  locks.releaseAll();
  locks.restore();
  faulty?.restore();
  faulty = null;
});

describe("the held-body journal's take", () => {
  it("retries a queued linked cut with its failed basis before either is durable", async () => {
    vi.resetModules();
    const { heldBodyJournal: journal } =
      await import("@/lib/persist/held-body-journal");
    const timers = captureTimeouts([1_000], "held-body-journal.ts");
    const editor = new Y.Doc();
    const text = editor.getText("body");
    text.insert(0, "base");
    const initial: RendererBodyBasis = {
      update: Y.encodeStateAsUpdate(editor),
      previous: null,
    };
    const type = (word: string) => {
      const before = Y.encodeStateVector(editor);
      text.insert(text.length, word);
      return Y.encodeStateAsUpdate(editor, before);
    };
    const firstUpdate = type(" first");
    const secondUpdate = type(" second");
    const cut = (
      sequence: number,
      basis: RendererBodyBasis,
      update: Uint8Array,
    ): RendererBodyCutRef => ({
      artifactId: "body",
      binding: "binding",
      cutId: `cut-${sequence}`,
      attachment: "attachment",
      sequence,
      capture: () => null,
      readHeld: () => ({ docGuid: "doc", basis, update }),
      isOwed: () => true,
      state: () => "recoverable",
      workerAttachment: () => null,
      retire: () => {},
    });
    const firstPut = Promise.withResolvers<IDBTransaction>();
    const originalPut: unknown = Reflect.get(IDBObjectStore.prototype, "put");
    if (typeof originalPut !== "function") throw new Error("expected put");
    let puts = 0;
    const spy = vi
      .spyOn(IDBObjectStore.prototype, "put")
      .mockImplementation(function (this: IDBObjectStore, value, key) {
        const request: unknown = Reflect.apply(originalPut, this, [value, key]);
        if (!isPutRequest(request)) throw new Error("expected put request");
        puts += 1;
        if (puts === 1)
          request.addEventListener("success", () =>
            firstPut.resolve(this.transaction),
          );
        return request;
      });
    try {
      journal.hold(FIRST_ACCOUNT, "task", cut(1, initial, firstUpdate));
      const transaction = await firstPut.promise;
      journal.hold(
        FIRST_ACCOUNT,
        "task",
        cut(2, { update: firstUpdate, previous: initial }, secondUpdate),
      );
      await new Promise<void>((resolve) => queueMicrotask(resolve));
      transaction.abort();
      await waitFor(() => expect(timers.pending(1_000)).toBe(1));
      await journal.take(FIRST_ACCOUNT, "task");
      expect(await journalKeys()).toEqual([]);
      expect(puts).toBe(1);
      expect(timers.fire(1_000)).toBe(1);
      await waitFor(async () => expect(await journalKeys()).toHaveLength(2));
      spy.mockRestore();
      locks.releaseAll();
      vi.resetModules();
      const { heldBodyJournal: reopened } =
        await import("@/lib/persist/held-body-journal");
      const restored = await reopened.take(FIRST_ACCOUNT, "task");
      expect(restored?.bodies).toHaveLength(1);
      const edits = restored?.bodies[0]?.edits ?? [];
      expect(edits).toHaveLength(2);
      const recovered = new Y.Doc();
      try {
        Y.applyUpdate(recovered, edits[0].basis.update);
        for (const edit of edits) Y.applyUpdate(recovered, edit.update);
        expect(recovered.getText("body").toJSON()).toBe("base first second");
      } finally {
        recovered.destroy();
      }
    } finally {
      spy.mockRestore();
      timers.restore();
      editor.destroy();
    }
  });
  it("a take whose transaction aborts leaves the records it was taking takeable by the next take", async () => {
    // A world types words the pool never confirms, and the app ends: its
    // writer is gone and its record is on the device.
    const dead = await startWorld({
      name: "journal-unit",
      userId: FIRST_ACCOUNT,
    });
    await dead.rig.type(dead.edits.append(0, "vn2b"));
    await dead.rig.drive();
    expect(await journalKeys()).toHaveLength(1);
    locks.releaseAll();
    faulty = installFaultyIndexedDb("cuts");

    // The next launch loads the journal again: a writer of its own.
    vi.resetModules();
    const { heldBodyJournal: journal } =
      await import("@/lib/persist/held-body-journal");
    const epicId = dead.epicId;

    // The first take rewrites the record under this journal's writer; nothing
    // places it, so it is given back: the journal's own record, neither held
    // nor taken.
    const first = await journal.take(FIRST_ACCOUNT, epicId);
    expect(first?.bodies).toHaveLength(1);
    if (first === null) throw new Error("expected the record");
    journal.abandon(first);

    // The next take reads the record and its transaction then aborts.
    faulty.armAfterRead((write) => write === 1);
    await expect(journal.take(FIRST_ACCOUNT, epicId)).rejects.toThrow();
    expect(faulty.writes()).toBe(1);

    // The one after it finds the record again, with its edits.
    faulty.armAfterRead(() => false);
    const again = await journal.take(FIRST_ACCOUNT, epicId);
    expect(again?.bodies).toHaveLength(1);
    expect(again?.bodies[0]?.edits).toHaveLength(
      first.bodies[0]?.edits.length ?? 0,
    );
  }, 20_000);
});
