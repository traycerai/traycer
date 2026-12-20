import { recordMapStorageKey } from "@/lib/persist/keys";
import { installFakeWebLocks } from "@/lib/persist/test-support/fake-web-locks";
import { withAccountStorageLock } from "@/lib/persist/account-storage-lock";
import { z } from "zod";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { JsonContent } from "@traycer/protocol/common/registry";
import { canvasAnnotationRecordSchema } from "@traycer/protocol/persistence/epic/schemas";
import { stampDraftKey } from "@traycer-clients/shared/draft-entry-operations";
import { chatDraftKey } from "@/lib/drafts/chat-draft-address";
import {
  composerCanvasAnnotationsKey,
  persistKey,
  retiredComposerCanvasAnnotationsKey,
  STORE_KEYS,
} from "@/lib/persist";
import { useAuthStore } from "@/stores/auth/auth-store";
import {
  readComposerDraftSnapshot,
  useComposerDraftStore,
} from "../composer-draft-store";

const RETIRED_KEY = "traycer-gui-app:composer-drafts";
const BY_TASK_KEY = "traycer-gui-app:composer-drafts-by-task";
const TASK_A = "task-a";
const TASK_B = "task-b";
const CHAT = "chat-1";
const WINDOW = "window-a";
const USER_ID = "user-legacy-migration";

function stamped(key: string): string {
  return stampDraftKey(USER_ID, key);
}

function doc(text: string): JsonContent {
  return {
    type: "doc",
    content: [{ type: "paragraph", content: [{ type: "text", text }] }],
  };
}

/** One row as today's build saved it: keyed by chat id, the task inside the value. */
function retiredRow(input: {
  readonly text: string;
  readonly draftId: string;
  readonly targetEpicId?: string | null;
}): Record<string, unknown> {
  return {
    content: doc(input.text),
    selection: null,
    draftId: input.draftId,
    ...(input.targetEpicId === undefined
      ? {}
      : { targetEpicId: input.targetEpicId }),
  };
}

function seedRetired(rows: Record<string, Record<string, unknown>>): void {
  window.localStorage.setItem(
    RETIRED_KEY,
    JSON.stringify({ version: 1, state: { drafts: rows } }),
  );
}

async function rehydrate(): Promise<void> {
  await useComposerDraftStore.persist.rehydrate();
  await withAccountStorageLock(() => undefined);
}

function textOf(address: { epicId: string; chatId: string }): string | null {
  const draft = readComposerDraftSnapshot(address);
  return draft.draftId === null
    ? null
    : (draft.content.content?.[0]?.content?.[0]?.text ?? "");
}

function savedDraftKeys(): ReadonlyArray<string> {
  const raw = window.localStorage.getItem(BY_TASK_KEY);
  if (raw === null) return [];
  const parsed = z
    .object({ state: z.object({ drafts: z.record(z.string(), z.unknown()) }) })
    .parse(JSON.parse(raw));
  return Object.keys(parsed.state.drafts);
}

const CANVAS = canvasAnnotationRecordSchema.parse({
  kind: "browser-annotation",
  annotationId: "canvas-ann",
  source: {
    kind: "canvas",
    artifactId: "artifact-1",
    boardPath: "boards/home.html",
    canvasPage: null,
    artifactTitle: "Study",
  },
  capturedAt: 1,
  comment: "canvas note",
  counts: { elements: 1, regions: 0, strokes: 0 },
  elements: [],
  imageFileName: null,
  imageHash: null,
});

const ADDRESS_X = { epicId: TASK_A, chatId: CHAT };

function asWindow(windowId: string): void {
  Reflect.set(globalThis, "runnerHost", { windows: { windowId } });
}

function seedRetiredSidecarFor(
  windowId: string,
  byChatId: Record<string, unknown>,
): void {
  window.localStorage.setItem(
    retiredComposerCanvasAnnotationsKey(windowId),
    JSON.stringify(byChatId),
  );
}

function sidecarKeys(storage: Storage, windowId: string): string[] | null {
  const raw = storage.getItem(composerCanvasAnnotationsKey(windowId));
  return raw === null
    ? null
    : Object.keys(z.record(z.string(), z.unknown()).parse(JSON.parse(raw)));
}

function annotationIds(address: {
  epicId: string;
  chatId: string;
}): ReadonlyArray<string> {
  return readComposerDraftSnapshot(address).browserAnnotations.map(
    (record) => record.annotationId,
  );
}

function refuseWrites(refused: (key: string, value: string) => boolean): {
  mockRestore(): void;
} {
  const store = window.localStorage;
  const write = store.setItem.bind(store);
  return vi
    .spyOn(Storage.prototype, "setItem")
    .mockImplementation((key: string, value: string) => {
      if (refused(key, value)) throw new Error("quota");
      write(key, value);
    });
}

/** A retired-format row whose draft id is `draftId`, or has no such field when "missing". */
function rowWithDraftId(
  text: string,
  draftId: string | null,
): Record<string, unknown> {
  const { draftId: _dropped, ...rest } = retiredRow({
    text,
    draftId: "unused",
  });
  return draftId === "missing" ? rest : { ...rest, draftId };
}

beforeEach(() => installFakeWebLocks().restore);

beforeEach(() => {
  window.localStorage.clear();
  window.sessionStorage.clear();
  useAuthStore.setState({
    status: "signed-in",
    contextMetadata: { userId: USER_ID, username: USER_ID },
  });
  useComposerDraftStore.setState({
    drafts: {},
    pendingSubmittedDraftDeletes: {},
  });
});

afterEach(() => {
  vi.restoreAllMocks();
  Reflect.deleteProperty(globalThis, "runnerHost");
  useAuthStore.getState().setSignedOut();
  window.localStorage.clear();
  window.sessionStorage.clear();
  useComposerDraftStore.setState({
    drafts: {},
    pendingSubmittedDraftDeletes: {},
  });
});

describe("a chat draft saved by today's build, keyed by chat id alone", () => {
  it("lands under its own task, with its draft id, and not under another task's chat of the same id", async () => {
    seedRetired({
      [CHAT]: retiredRow({
        text: "typed in task A",
        draftId: "draft-a",
        targetEpicId: TASK_A,
      }),
    });

    await rehydrate();

    expect(textOf({ epicId: TASK_A, chatId: CHAT })).toBe("typed in task A");
    expect(
      readComposerDraftSnapshot({ epicId: TASK_A, chatId: CHAT }).draftId,
    ).toBe("draft-a");
    expect(textOf({ epicId: TASK_B, chatId: CHAT })).toBeNull();
    expect(window.localStorage.getItem(RETIRED_KEY)).toBeNull();
    expect(savedDraftKeys()).toEqual([
      stamped(chatDraftKey({ epicId: TASK_A, chatId: CHAT })),
    ]);
    expect(window.localStorage.getItem(BY_TASK_KEY)).not.toContain(
      "targetEpicId",
    );
  });

  it.each([
    ["names no task", null],
    ["carries no task field", undefined],
  ])(
    "deletes a draft that %s, from storage and from the store",
    async (_name, target) => {
      seedRetired({
        "chat-orphan": retiredRow({
          text: "no task",
          draftId: "draft-orphan",
          targetEpicId: target,
        }),
        [CHAT]: retiredRow({
          text: "kept",
          draftId: "draft-kept",
          targetEpicId: TASK_A,
        }),
      });

      await rehydrate();

      expect(savedDraftKeys()).toEqual([
        stamped(chatDraftKey({ epicId: TASK_A, chatId: CHAT })),
      ]);
      expect(Object.keys(useComposerDraftStore.getState().drafts)).toEqual([
        chatDraftKey({ epicId: TASK_A, chatId: CHAT }),
      ]);
      expect(window.localStorage.getItem(RETIRED_KEY)).toBeNull();
    },
  );

  it("leaves every moved row byte for byte as it was on a re-run of the same retired record", async () => {
    const retired = {
      [CHAT]: retiredRow({
        text: "first",
        draftId: "draft-first",
        targetEpicId: TASK_A,
      }),
    };
    seedRetired(retired);
    await rehydrate();
    const moved = window.localStorage.getItem(BY_TASK_KEY);

    seedRetired(retired);
    await rehydrate();

    expect(window.localStorage.getItem(BY_TASK_KEY)).toBe(moved);
    expect(window.localStorage.getItem(RETIRED_KEY)).toBeNull();
  });

  it("moves each retired row whose address holds none and keeps a row already saved there, when an older build wrote after the move", async () => {
    seedRetired({
      [CHAT]: retiredRow({
        text: "first",
        draftId: "draft-first",
        targetEpicId: TASK_A,
      }),
    });
    await rehydrate();

    seedRetired({
      [CHAT]: retiredRow({
        text: "an older build's edit",
        draftId: "draft-older",
        targetEpicId: TASK_A,
      }),
      "chat-2": retiredRow({
        text: "written after the move",
        draftId: "draft-two",
        targetEpicId: TASK_A,
      }),
    });
    await rehydrate();

    expect(textOf({ epicId: TASK_A, chatId: CHAT })).toBe("first");
    expect(
      readComposerDraftSnapshot({ epicId: TASK_A, chatId: CHAT }).draftId,
    ).toBe("draft-first");
    expect(textOf({ epicId: TASK_A, chatId: "chat-2" })).toBe(
      "written after the move",
    );
    expect(window.localStorage.getItem(RETIRED_KEY)).toBeNull();
  });

  it("leaves the start page's own draft record byte for byte as it was", async () => {
    const landing = JSON.stringify({
      state: { drafts: [{ id: "landing-1" }], activeDraftId: "landing-1" },
      version: 1,
    });
    window.localStorage.setItem(persistKey(STORE_KEYS.landingDraft), landing);
    seedRetired({
      [CHAT]: retiredRow({
        text: "typed in task A",
        draftId: "draft-a",
        targetEpicId: TASK_A,
      }),
    });

    await rehydrate();

    expect(
      window.localStorage.getItem(persistKey(STORE_KEYS.landingDraft)),
    ).toBe(landing);
    expect(savedDraftKeys()).toHaveLength(1);
  });
});

function savedRecord(): {
  readonly drafts: Record<string, unknown>;
  readonly fences: Record<string, unknown>;
} {
  const parsed = z
    .object({
      state: z.object({
        drafts: z.record(z.string(), z.unknown()),
        pendingSubmittedDraftDeletes: z.record(z.string(), z.unknown()),
      }),
    })
    .parse(JSON.parse(window.localStorage.getItem(BY_TASK_KEY) ?? "{}"));
  return {
    drafts: parsed.state.drafts,
    fences: parsed.state.pendingSubmittedDraftDeletes,
  };
}

describe("the rest of the retired record", () => {
  it("carries over each pending-delete fence the saved record lacks and keeps one it already has", async () => {
    window.localStorage.setItem(
      BY_TASK_KEY,
      JSON.stringify({
        version: 1,
        state: {
          drafts: {},
          pendingSubmittedDraftDeletes: {
            "draft-both": { hostId: "host-saved", retract: false },
          },
        },
      }),
    );
    window.localStorage.setItem(
      RETIRED_KEY,
      JSON.stringify({
        version: 1,
        state: {
          drafts: {},
          pendingSubmittedDraftDeletes: {
            "draft-both": { hostId: "host-retired", retract: true },
            "draft-only-retired": { hostId: "host-retired", retract: true },
          },
        },
      }),
    );

    await rehydrate();

    expect(savedRecord().fences).toEqual({
      [stamped("draft-both")]: { hostId: "host-saved", retract: false },
      [stamped("draft-only-retired")]: {
        hostId: "host-retired",
        retract: true,
      },
    });
    expect(window.localStorage.getItem(RETIRED_KEY)).toBeNull();
  });

  it("removes a malformed retired record without writing the destination", async () => {
    window.localStorage.setItem(
      BY_TASK_KEY,
      JSON.stringify({
        version: 1,
        state: {
          ownerlessClaim: USER_ID,
          drafts: {},
          pendingSubmittedDraftDeletes: {},
        },
      }),
    );
    window.localStorage.setItem(RETIRED_KEY, "{ not json");
    const store = window.localStorage;
    const setItem = vi.spyOn(Storage.prototype, "setItem");

    try {
      await rehydrate();

      expect(
        setItem.mock.calls.some(
          ([key], index) =>
            key === BY_TASK_KEY && setItem.mock.contexts[index] === store,
        ),
      ).toBe(false);
      expect(window.localStorage.getItem(RETIRED_KEY)).toBeNull();
      expect(savedRecord().drafts).toEqual({});
      expect(useComposerDraftStore.getState().drafts).toEqual({});
    } finally {
      setItem.mockRestore();
    }
  });

  it("keeps the retired record when storage refuses the write, and moves it on the next read", async () => {
    seedRetired({
      [CHAT]: retiredRow({
        text: "survives a refusal",
        draftId: "draft-a",
        targetEpicId: TASK_A,
      }),
    });
    const store = window.localStorage;
    const write = store.setItem.bind(store);
    const refusal = vi
      .spyOn(Storage.prototype, "setItem")
      .mockImplementation((key: string, value: string) => {
        if (key === BY_TASK_KEY && value.includes("survives a refusal")) {
          throw new Error("quota");
        }
        write(key, value);
      });

    await rehydrate();

    expect(window.localStorage.getItem(RETIRED_KEY)).not.toBeNull();
    expect(window.localStorage.getItem(BY_TASK_KEY)).toBeNull();
    refusal.mockRestore();

    await rehydrate();

    expect(textOf({ epicId: TASK_A, chatId: CHAT })).toBe("survives a refusal");
    expect(window.localStorage.getItem(RETIRED_KEY)).toBeNull();
  });
});

describe("a window's canvas annotations saved under a chat id alone", () => {
  function seedRetiredSidecar(byChatId: Record<string, unknown>): void {
    asWindow(WINDOW);
    seedRetiredSidecarFor(WINDOW, byChatId);
  }

  it("ends up on the saved draft of its chat, and an entry with no saved draft, or whose draft named no task, is gone", async () => {
    seedRetired({
      [CHAT]: retiredRow({
        text: "has a task",
        draftId: "draft-a",
        targetEpicId: TASK_A,
      }),
      "chat-no-task": retiredRow({
        text: "no task",
        draftId: "draft-n",
        targetEpicId: null,
      }),
    });
    seedRetiredSidecar({
      [CHAT]: [CANVAS],
      "chat-no-task": [CANVAS],
      "chat-no-row": [CANVAS],
    });

    await rehydrate();

    expect(annotationIds({ epicId: TASK_A, chatId: CHAT })).toEqual([
      "canvas-ann",
    ]);
    expect(Object.keys(useComposerDraftStore.getState().drafts)).toEqual([
      chatDraftKey({ epicId: TASK_A, chatId: CHAT }),
    ]);
    expect(
      window.localStorage.getItem(retiredComposerCanvasAnnotationsKey(WINDOW)),
    ).toBeNull();
    expect(
      Object.keys(
        z
          .record(z.string(), z.unknown())
          .parse(
            JSON.parse(
              window.localStorage.getItem(
                composerCanvasAnnotationsKey(WINDOW),
              ) ?? "{}",
            ),
          ),
      ),
    ).toEqual([stamped(`/draft-a/${chatDraftKey(ADDRESS_X)}`)]);
  });

  it("moves a web tab's retired sidecar in session storage onto its saved draft, since a web tab has no window id", async () => {
    seedRetired({
      [CHAT]: retiredRow({
        text: "web tab",
        draftId: "draft-a",
        targetEpicId: TASK_A,
      }),
    });
    window.sessionStorage.setItem(
      retiredComposerCanvasAnnotationsKey("session"),
      JSON.stringify({ [CHAT]: [CANVAS] }),
    );

    await rehydrate();

    expect(annotationIds({ epicId: TASK_A, chatId: CHAT })).toEqual([
      "canvas-ann",
    ]);
    expect(
      window.sessionStorage.getItem(
        retiredComposerCanvasAnnotationsKey("session"),
      ),
    ).toBeNull();
    expect(
      Object.keys(
        z
          .record(z.string(), z.unknown())
          .parse(
            JSON.parse(
              window.sessionStorage.getItem(
                composerCanvasAnnotationsKey("session"),
              ) ?? "{}",
            ),
          ),
      ),
    ).toEqual([stamped(`/draft-a/${chatDraftKey(ADDRESS_X)}`)]);
  });

  it("keeps a web tab's stamped entry for another chat whole beside the retired entry it moves onto a saved draft", async () => {
    const other = { epicId: TASK_B, chatId: "chat-2" };
    const otherCard = canvasAnnotationRecordSchema.parse({
      ...CANVAS,
      annotationId: "canvas-ann-2",
    });
    // A card the tab saved for a chat with no saved row: stamped, unassigned.
    const keptKey = stamped(chatDraftKey(other));
    seedRetired({
      [CHAT]: retiredRow({
        text: "web tab",
        draftId: "draft-a",
        targetEpicId: TASK_A,
      }),
    });
    window.sessionStorage.setItem(
      composerCanvasAnnotationsKey("session"),
      JSON.stringify({ [keptKey]: { unassigned: [otherCard] } }),
    );
    window.sessionStorage.setItem(
      retiredComposerCanvasAnnotationsKey("session"),
      JSON.stringify({ [CHAT]: [CANVAS] }),
    );

    await rehydrate();

    const record = (): Record<string, unknown> =>
      z
        .record(z.string(), z.unknown())
        .parse(
          JSON.parse(
            window.sessionStorage.getItem(
              composerCanvasAnnotationsKey("session"),
            ) ?? "{}",
          ),
        );
    const movedKey = stamped(`/draft-a/${chatDraftKey(ADDRESS_X)}`);
    // Both entries are kept, each under its owner's stamp, the first as saved.
    expect(Object.keys(record()).sort()).toEqual([keptKey, movedKey].sort());
    expect(record()[keptKey]).toEqual({ unassigned: [otherCard] });
    expect(annotationIds(ADDRESS_X)).toEqual(["canvas-ann"]);
    expect(annotationIds(other)).toEqual(["canvas-ann-2"]);
    expect(
      window.sessionStorage.getItem(
        retiredComposerCanvasAnnotationsKey("session"),
      ),
    ).toBeNull();

    // A second read of the same session changes nothing.
    await rehydrate();
    expect(Object.keys(record()).sort()).toEqual([keptKey, movedKey].sort());
    expect(annotationIds(ADDRESS_X)).toEqual(["canvas-ann"]);
    expect(annotationIds(other)).toEqual(["canvas-ann-2"]);
  });

  it("is kept after a half-finished move: the saved row is the retired row's own draft, moved by an earlier read that never removed the retired record", async () => {
    const savedRecord = JSON.stringify({
      version: 1,
      state: {
        ownerlessClaim: USER_ID,
        drafts: {
          [stamped(chatDraftKey({ epicId: TASK_A, chatId: CHAT }))]: retiredRow(
            {
              text: "moved already",
              draftId: "draft-a",
            },
          ),
        },
      },
    });
    window.localStorage.setItem(BY_TASK_KEY, savedRecord);
    seedRetired({
      [CHAT]: retiredRow({
        text: "moved already",
        draftId: "draft-a",
        targetEpicId: TASK_A,
      }),
    });
    seedRetiredSidecar({ [CHAT]: [CANVAS] });

    await rehydrate();

    expect(annotationIds({ epicId: TASK_A, chatId: CHAT })).toEqual([
      "canvas-ann",
    ]);
    expect(window.localStorage.getItem(RETIRED_KEY)).toBeNull();
    expect(
      window.localStorage.getItem(retiredComposerCanvasAnnotationsKey(WINDOW)),
    ).toBeNull();
    expect(window.localStorage.getItem(BY_TASK_KEY)).toBe(savedRecord);
    expect(
      Object.keys(
        z
          .record(z.string(), z.unknown())
          .parse(
            JSON.parse(
              window.localStorage.getItem(
                composerCanvasAnnotationsKey(WINDOW),
              ) ?? "{}",
            ),
          ),
      ),
    ).toEqual([stamped(`/draft-a/${chatDraftKey(ADDRESS_X)}`)]);
  });

  it("is deleted when its row was dropped because the address already held a saved row", async () => {
    window.localStorage.setItem(
      BY_TASK_KEY,
      JSON.stringify({
        version: 1,
        state: {
          drafts: {
            [chatDraftKey({ epicId: TASK_A, chatId: CHAT })]: retiredRow({
              text: "saved",
              draftId: "draft-saved",
            }),
          },
        },
      }),
    );
    seedRetired({
      [CHAT]: retiredRow({
        text: "retired",
        draftId: "draft-retired",
        targetEpicId: TASK_A,
      }),
    });
    seedRetiredSidecar({ [CHAT]: [CANVAS] });

    await rehydrate();

    expect(textOf({ epicId: TASK_A, chatId: CHAT })).toBe("saved");
    expect(annotationIds({ epicId: TASK_A, chatId: CHAT })).toEqual([]);
    expect(
      window.localStorage.getItem(retiredComposerCanvasAnnotationsKey(WINDOW)),
    ).toBeNull();
    expect(
      window.localStorage.getItem(composerCanvasAnnotationsKey(WINDOW)),
    ).toBeNull();
  });
});

describe("every window's retired canvas annotations, moved with the retired drafts", () => {
  const KEY_X = chatDraftKey({ epicId: TASK_A, chatId: CHAT });
  const KEY_Y = chatDraftKey({ epicId: TASK_A, chatId: "chat-2" });
  const CANVAS_Y = { ...CANVAS, annotationId: "canvas-ann-y" };

  function seedTwoRows(): void {
    seedRetired({
      [CHAT]: retiredRow({
        text: "chat one",
        draftId: "draft-x",
        targetEpicId: TASK_A,
      }),
      "chat-2": retiredRow({
        text: "chat two",
        draftId: "draft-y",
        targetEpicId: TASK_A,
      }),
    });
  }

  it("keep the retired drafts and the retired annotations when the drafts' own write is refused, and both move on the next read", async () => {
    asWindow(WINDOW);
    seedRetired({
      [CHAT]: retiredRow({
        text: "survives a refusal",
        draftId: "draft-x",
        targetEpicId: TASK_A,
      }),
    });
    seedRetiredSidecarFor(WINDOW, { [CHAT]: [CANVAS] });
    const refusal = refuseWrites(
      (key, value) =>
        key === BY_TASK_KEY && value.includes("survives a refusal"),
    );

    await rehydrate();

    expect(window.localStorage.getItem(RETIRED_KEY)).not.toBeNull();
    expect(
      window.localStorage.getItem(retiredComposerCanvasAnnotationsKey(WINDOW)),
    ).not.toBeNull();
    refusal.mockRestore();

    await rehydrate();

    expect(annotationIds({ epicId: TASK_A, chatId: CHAT })).toEqual([
      "canvas-ann",
    ]);
    expect(window.localStorage.getItem(RETIRED_KEY)).toBeNull();
    expect(
      window.localStorage.getItem(retiredComposerCanvasAnnotationsKey(WINDOW)),
    ).toBeNull();
  });

  it("are all placed by one window's load, each under its own window, and the other window then finds its entry on its draft", async () => {
    seedTwoRows();
    seedRetiredSidecarFor("w1", { [CHAT]: [CANVAS] });
    seedRetiredSidecarFor("w2", { "chat-2": [CANVAS_Y] });
    asWindow("w1");

    await rehydrate();

    expect(sidecarKeys(window.localStorage, "w1")).toEqual([
      stamped(`/draft-x/${KEY_X}`),
    ]);
    expect(sidecarKeys(window.localStorage, "w2")).toEqual([KEY_Y]);
    expect(
      window.localStorage.getItem(retiredComposerCanvasAnnotationsKey("w1")),
    ).toBeNull();
    expect(
      window.localStorage.getItem(retiredComposerCanvasAnnotationsKey("w2")),
    ).toBeNull();
    expect(window.localStorage.getItem(RETIRED_KEY)).toBeNull();

    asWindow("w2");
    await rehydrate();

    expect(annotationIds({ epicId: TASK_A, chatId: "chat-2" })).toEqual([
      "canvas-ann-y",
    ]);
  });

  it("of another window are deleted, not placed, when their row was dropped because the address already held a different draft", async () => {
    asWindow("w1");
    window.localStorage.setItem(
      BY_TASK_KEY,
      JSON.stringify({
        version: 1,
        state: {
          drafts: {
            [KEY_X]: retiredRow({ text: "saved", draftId: "draft-saved" }),
          },
        },
      }),
    );
    seedRetired({
      [CHAT]: retiredRow({
        text: "retired",
        draftId: "draft-retired",
        targetEpicId: TASK_A,
      }),
    });
    seedRetiredSidecarFor("w2", { [CHAT]: [CANVAS] });

    await rehydrate();

    expect(
      window.localStorage.getItem(composerCanvasAnnotationsKey("w2")),
    ).toBeNull();
    expect(
      window.localStorage.getItem(retiredComposerCanvasAnnotationsKey("w2")),
    ).toBeNull();
  });

  it("keep the retired drafts and the refused window's retired record when one window's write is refused, and finish on the next read", async () => {
    seedTwoRows();
    seedRetiredSidecarFor("w1", { [CHAT]: [CANVAS] });
    seedRetiredSidecarFor("w2", { "chat-2": [CANVAS_Y] });
    asWindow("w1");
    const refusal = refuseWrites(
      (key) => key === composerCanvasAnnotationsKey("w2"),
    );

    await rehydrate();

    expect(sidecarKeys(window.localStorage, "w1")).toEqual([
      stamped(`/draft-x/${KEY_X}`),
    ]);
    expect(
      window.localStorage.getItem(retiredComposerCanvasAnnotationsKey("w1")),
    ).toBeNull();
    expect(
      window.localStorage.getItem(retiredComposerCanvasAnnotationsKey("w2")),
    ).not.toBeNull();
    expect(window.localStorage.getItem(RETIRED_KEY)).not.toBeNull();
    refusal.mockRestore();

    await rehydrate();

    expect(sidecarKeys(window.localStorage, "w2")).toEqual([KEY_Y]);
    expect(
      window.localStorage.getItem(retiredComposerCanvasAnnotationsKey("w2")),
    ).toBeNull();
    expect(window.localStorage.getItem(RETIRED_KEY)).toBeNull();
  });

  describe("of a web tab", () => {
    const RETIRED_SESSION = retiredComposerCanvasAnnotationsKey("session");
    const SAVED_SAME_DRAFT = "draft-a";

    function seedSavedRow(draftId: string): void {
      window.localStorage.setItem(
        BY_TASK_KEY,
        JSON.stringify({
          version: 1,
          state: {
            drafts: { [KEY_X]: retiredRow({ text: "saved", draftId }) },
          },
        }),
      );
    }

    function seedRetiredRowAndEntry(): void {
      seedRetired({
        [CHAT]: retiredRow({
          text: "retired",
          draftId: SAVED_SAME_DRAFT,
          targetEpicId: TASK_A,
        }),
      });
      window.sessionStorage.setItem(
        RETIRED_SESSION,
        JSON.stringify({ [CHAT]: [CANVAS] }),
      );
    }

    it("attach to the saved row when it is the retired row's own draft", async () => {
      seedSavedRow(SAVED_SAME_DRAFT);
      seedRetiredRowAndEntry();

      await rehydrate();

      expect(annotationIds({ epicId: TASK_A, chatId: CHAT })).toEqual([
        "canvas-ann",
      ]);
      expect(sidecarKeys(window.sessionStorage, "session")).toEqual([
        stamped(`/${SAVED_SAME_DRAFT}/${KEY_X}`),
      ]);
    });

    it("are deleted, not attached, when the saved row is a different draft", async () => {
      seedSavedRow("draft-saved");
      seedRetiredRowAndEntry();

      await rehydrate();

      expect(annotationIds({ epicId: TASK_A, chatId: CHAT })).toEqual([]);
      expect(window.sessionStorage.getItem(RETIRED_SESSION)).toBeNull();
      expect(
        window.sessionStorage.getItem(composerCanvasAnnotationsKey("session")),
      ).toBeNull();
    });

    it("of a tab that loads after the drafts moved are deleted, and not attached to the one saved draft of their chat id in another task", async () => {
      window.localStorage.setItem(
        BY_TASK_KEY,
        JSON.stringify({
          version: 1,
          state: {
            drafts: {
              [chatDraftKey({ epicId: TASK_B, chatId: CHAT })]: retiredRow({
                text: "another task's chat",
                draftId: "d-B",
              }),
            },
          },
        }),
      );
      window.sessionStorage.setItem(
        RETIRED_SESSION,
        JSON.stringify({ [CHAT]: [CANVAS] }),
      );

      await rehydrate();

      expect(annotationIds({ epicId: TASK_B, chatId: CHAT })).toEqual([]);
      expect(window.sessionStorage.getItem(RETIRED_SESSION)).toBeNull();
      expect(
        window.sessionStorage.getItem(composerCanvasAnnotationsKey("session")),
      ).toBeNull();
    });
  });

  it.each([
    ["no draft id", "missing"],
    ["a null draft id", null],
    ["an empty draft id", ""],
  ])(
    "are not attached to a saved row that shares %s with the retired row",
    async (_name, draftId) => {
      asWindow(WINDOW);
      const saved = JSON.stringify({
        version: 1,
        state: {
          ownerlessClaim: USER_ID,
          drafts: { [stamped(KEY_X)]: rowWithDraftId("saved", draftId) },
        },
      });
      window.localStorage.setItem(BY_TASK_KEY, saved);
      seedRetired({
        [CHAT]: { ...rowWithDraftId("retired", draftId), targetEpicId: TASK_A },
      });
      seedRetiredSidecarFor(WINDOW, { [CHAT]: [CANVAS] });

      await rehydrate();

      expect(window.localStorage.getItem(BY_TASK_KEY)).toBe(saved);
      expect(annotationIds({ epicId: TASK_A, chatId: CHAT })).toEqual([]);
      expect(
        window.localStorage.getItem(composerCanvasAnnotationsKey(WINDOW)),
      ).toBeNull();
      expect(
        window.localStorage.getItem(
          retiredComposerCanvasAnnotationsKey(WINDOW),
        ),
      ).toBeNull();
    },
  );
});

describe("a retired draft with no draft id", () => {
  const KEY_X = chatDraftKey({ epicId: TASK_A, chatId: CHAT });

  function seedSaved(row: Record<string, unknown>): string {
    const record = JSON.stringify({
      version: 1,
      state: { ownerlessClaim: USER_ID, drafts: { [stamped(KEY_X)]: row } },
    });
    window.localStorage.setItem(BY_TASK_KEY, record);
    return record;
  }

  it("keeps its annotation through a refused annotation write and a clean load after it", async () => {
    asWindow(WINDOW);
    seedRetired({
      [CHAT]: { ...rowWithDraftId("sent", null), targetEpicId: TASK_A },
    });
    seedRetiredSidecarFor(WINDOW, { [CHAT]: [CANVAS] });
    const refusal = refuseWrites(
      (key) => key === composerCanvasAnnotationsKey(WINDOW),
    );

    await rehydrate();

    expect(savedDraftKeys()).toEqual([stamped(KEY_X)]);
    expect(window.localStorage.getItem(RETIRED_KEY)).not.toBeNull();
    expect(
      window.localStorage.getItem(retiredComposerCanvasAnnotationsKey(WINDOW)),
    ).not.toBeNull();
    refusal.mockRestore();

    await rehydrate();

    expect(annotationIds(ADDRESS_X)).toEqual(["canvas-ann"]);
    expect(window.localStorage.getItem(RETIRED_KEY)).toBeNull();
    expect(
      window.localStorage.getItem(retiredComposerCanvasAnnotationsKey(WINDOW)),
    ).toBeNull();
  });

  it.each([
    ["missing", "missing"],
    ["null", null],
    ["empty", ""],
  ])(
    "finds the row an earlier read moved, and attaches its annotation, when the draft id is %s on both rows",
    async (_name, draftId) => {
      asWindow(WINDOW);
      seedSaved(rowWithDraftId("sent", draftId));
      seedRetired({
        [CHAT]: { ...rowWithDraftId("sent", draftId), targetEpicId: TASK_A },
      });
      seedRetiredSidecarFor(WINDOW, { [CHAT]: [CANVAS] });

      await rehydrate();

      expect(annotationIds(ADDRESS_X)).toEqual(["canvas-ann"]);
      expect(window.localStorage.getItem(RETIRED_KEY)).toBeNull();
      expect(
        window.localStorage.getItem(
          retiredComposerCanvasAnnotationsKey(WINDOW),
        ),
      ).toBeNull();
    },
  );

  it("is placed for another window that loads between the two writes, and found by the first window afterwards", async () => {
    seedSaved(rowWithDraftId("sent", null));
    seedRetired({
      [CHAT]: { ...rowWithDraftId("sent", null), targetEpicId: TASK_A },
    });
    seedRetiredSidecarFor("w1", { [CHAT]: [CANVAS] });
    asWindow("w2");

    await rehydrate();

    expect(sidecarKeys(window.localStorage, "w1")).toEqual([KEY_X]);
    expect(
      window.localStorage.getItem(retiredComposerCanvasAnnotationsKey("w1")),
    ).toBeNull();

    asWindow("w1");
    await rehydrate();

    expect(annotationIds(ADDRESS_X)).toEqual(["canvas-ann"]);
  });

  it("is dropped, with its annotation, when the saved row has a draft id of its own, even with the same content", async () => {
    asWindow(WINDOW);
    const saved = seedSaved({
      ...rowWithDraftId("sent", "missing"),
      draftId: "draft-newer",
    });
    seedRetired({
      [CHAT]: { ...rowWithDraftId("sent", null), targetEpicId: TASK_A },
    });
    seedRetiredSidecarFor(WINDOW, { [CHAT]: [CANVAS] });

    await rehydrate();

    expect(window.localStorage.getItem(BY_TASK_KEY)).toBe(saved);
    expect(annotationIds(ADDRESS_X)).toEqual([]);
    expect(
      window.localStorage.getItem(composerCanvasAnnotationsKey(WINDOW)),
    ).toBeNull();
    expect(window.localStorage.getItem(RETIRED_KEY)).toBeNull();
    expect(
      window.localStorage.getItem(retiredComposerCanvasAnnotationsKey(WINDOW)),
    ).toBeNull();
  });

  describe("between a refused annotation write and the retry", () => {
    const OTHER = { epicId: TASK_A, chatId: "chat-2" };

    function savedRow(address: {
      epicId: string;
      chatId: string;
    }): Record<string, unknown> | undefined {
      const key = stamped(chatDraftKey(address));
      const storageKey = recordMapStorageKey(
        recordMapStorageKey(BY_TASK_KEY, USER_ID),
        JSON.stringify(["drafts", key]),
      );
      const raw = window.localStorage.getItem(storageKey);
      if (raw === null) return undefined;
      const record = z
        .object({
          state: z.object({
            drafts: z.record(z.string(), z.record(z.string(), z.unknown())),
          }),
        })
        .parse(JSON.parse(raw));
      return record.state.drafts[key];
    }

    async function loadWithRefusedAnnotationWrite(): Promise<{
      mockRestore(): void;
    }> {
      asWindow(WINDOW);
      seedRetired({
        [CHAT]: { ...rowWithDraftId("sent", null), targetEpicId: TASK_A },
      });
      seedRetiredSidecarFor(WINDOW, { [CHAT]: [CANVAS] });
      const refusal = refuseWrites(
        (key) => key === composerCanvasAnnotationsKey(WINDOW),
      );
      await rehydrate();
      return refusal;
    }

    it("keeps its annotation when another chat is edited between the refused write and the retry", async () => {
      const refusal = await loadWithRefusedAnnotationWrite();
      const before = savedRecord().drafts[stamped(chatDraftKey(ADDRESS_X))];
      expect(before).toMatchObject({ draftId: null });

      useComposerDraftStore
        .getState()
        .setSnapshot(OTHER, doc("elsewhere"), null);
      await withAccountStorageLock(() => undefined);

      expect(savedRow(OTHER)).toBeDefined();
      expect(savedRow(ADDRESS_X)).toBeUndefined();
      expect(savedRecord().drafts[stamped(chatDraftKey(ADDRESS_X))]).toEqual(
        before,
      );
      refusal.mockRestore();

      await rehydrate();

      expect(annotationIds(ADDRESS_X)).toEqual(["canvas-ann"]);
      expect(window.localStorage.getItem(RETIRED_KEY)).toBeNull();
      expect(
        window.localStorage.getItem(
          retiredComposerCanvasAnnotationsKey(WINDOW),
        ),
      ).toBeNull();
    });

    it("keeps its annotation when the caret is placed in the draft between a refused annotation write and the retry", async () => {
      const refusal = await loadWithRefusedAnnotationWrite();
      expect(
        savedRecord().drafts[stamped(chatDraftKey(ADDRESS_X))],
      ).toMatchObject({ draftId: null });

      useComposerDraftStore
        .getState()
        .setSelection(ADDRESS_X, { from: 1, to: 1 }, "host-a");
      await withAccountStorageLock(() => undefined);

      expect(savedRow(ADDRESS_X)).toMatchObject({
        draftId: null,
        selection: { from: 1, to: 1 },
      });
      refusal.mockRestore();

      await rehydrate();

      expect(annotationIds(ADDRESS_X)).toEqual(["canvas-ann"]);
      expect(
        window.localStorage.getItem(
          retiredComposerCanvasAnnotationsKey(WINDOW),
        ),
      ).toBeNull();
    });
  });
});
