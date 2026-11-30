import { z } from "zod";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { JsonContent } from "@traycer/protocol/common/registry";
import { canvasAnnotationRecordSchema } from "@traycer/protocol/persistence/epic/schemas";
import { chatDraftKey } from "@/lib/drafts/chat-draft-address";
import {
  composerCanvasAnnotationsKey,
  persistKey,
  retiredComposerCanvasAnnotationsKey,
  STORE_KEYS,
} from "@/lib/persist";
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

beforeEach(() => {
  window.localStorage.clear();
  window.sessionStorage.clear();
  useComposerDraftStore.setState({
    drafts: {},
    pendingSubmittedDraftDeletes: {},
  });
});

afterEach(() => {
  Reflect.deleteProperty(globalThis, "runnerHost");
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
      chatDraftKey({ epicId: TASK_A, chatId: CHAT }),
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
        chatDraftKey({ epicId: TASK_A, chatId: CHAT }),
      ]);
      expect(Object.keys(useComposerDraftStore.getState().drafts)).toEqual([
        chatDraftKey({ epicId: TASK_A, chatId: CHAT }),
      ]);
      expect(window.localStorage.getItem(RETIRED_KEY)).toBeNull();
    },
  );

  it("is moved once: migrating the same retired record again leaves every moved row byte for byte as it was", async () => {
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

describe("a window's canvas annotations saved under a chat id alone", () => {
  function seedRetiredSidecar(byChatId: Record<string, unknown>): void {
    Reflect.set(globalThis, "runnerHost", { windows: { windowId: WINDOW } });
    window.localStorage.setItem(
      retiredComposerCanvasAnnotationsKey(WINDOW),
      JSON.stringify(byChatId),
    );
  }

  function annotationIds(address: {
    epicId: string;
    chatId: string;
  }): ReadonlyArray<string> {
    return readComposerDraftSnapshot(address).browserAnnotations.map(
      (record) => record.annotationId,
    );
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
    ).toEqual([chatDraftKey({ epicId: TASK_A, chatId: CHAT })]);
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
