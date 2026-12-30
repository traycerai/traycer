import { projectTranscriptRows } from "@traycer/protocol/persistence/chat-transcript/row-projection";
import type { OpenMessage } from "@traycer/protocol/host/agent/gui/open-harness-wire";
import {
  CONTENT,
  userMessage,
} from "@/stores/chats/__tests__/windowed-session-fixtures";
import {
  editingUserActions,
  INLINE_EDIT_INITIAL_CONTENT,
} from "./chat-message-user-body-fixtures";
import {
  choiceField,
  inputRequest,
  openRequestSession,
  OWNER_ACCESS,
  permissionRequest,
  questionInput,
  seatRequests,
  settlement,
  stampOf,
  type RequestSession,
} from "@/stores/chats/__tests__/request-test-support";
import { placeholderRowHeight } from "../chat-transcript-placeholder-height";
import { publishedReadingRecord } from "../chat-reader-anchor";
import { act, cleanup, fireEvent, screen } from "@testing-library/react";
import {
  bubbleRow,
  cleanUpOldHistoryEnvironment,
  installOldHistoryEnvironment,
  mount,
  mountChat,
  proseRow,
  userRow,
  rowOf,
  scene,
  sendTool,
  type SceneProps,
  settle,
} from "./chat-messages-old-history-helpers";
import {
  setLegendListViewportSize,
  advanceLegendListTime,
  setLegendListMessageRowHeightOverrides,
  setLegendListScrollContainerScrollHeightOverride,
  ITEM_HEIGHT_PX,
} from "./legend-list-test-environment";

import type { ChatMessage } from "@/stores/composer/chat-store";
import {
  beforeEach,
  afterEach,
  describe,
  it,
  expect,
  onTestFinished,
  vi,
} from "vitest";
import {
  applyIndexChange,
  applySkeletonChunk,
  applyWindowedSnapshot,
  emptyTranscriptWindow,
  installTurnPublication,
  planTranscriptHydration,
  type TranscriptWindow,
} from "@/stores/chats/transcript-window";
import type {
  TurnPublication,
  TurnSelection,
} from "@/stores/chats/turn-records";
import {
  transcriptListRows,
  includeWaitingRows,
  publishedRowGaps,
  type OldHistoryFold,
  type PublishedGaps,
} from "@/stores/chats/transcript-list-rows";
import {
  model,
  skeletonEntry,
} from "@/stores/chats/__tests__/transcript-list-rows-fixtures";
import { turnMessage } from "@/stores/chats/__tests__/range-record-fixtures";
import {
  forgetChatScreens,
  rememberDrawnScreen,
  retireDrawnRows,
  screenFor,
} from "@/stores/chats/drawn-screen";
import { heldPresentation } from "../drawn-transcript-screen";

vi.mock("@/hooks/host/use-tab-host-client", () => ({
  useTabHostClient: () => null,
}));
vi.mock("../segments/use-approval-settings-reach", () => ({
  useApprovalSettingsReach: () => ({
    canOpenJudge: false,
    canDraftRule: false,
  }),
}));
vi.mock("@/providers/use-runner-host", () => ({
  useRunnerHost: () => ({
    fileDrops: { readNativeClipboardFilePaths: () => Promise.resolve([]) },
  }),
}));
vi.mock("@/providers/use-resolved-theme", () => ({
  useResolvedTheme: () => ({ resolvedTheme: "dark", themePreset: "neutral" }),
}));
vi.mock("../composer/picker/use-composer-picker-items", () => ({
  useComposerPickerItems: () => undefined,
}));
const implement = vi.hoisted(() => vi.fn(() => true));
vi.mock("../chat-plan-actions-context", async (original) => ({
  ...(await original<typeof import("../chat-plan-actions-context")>()),
  useChatPlanActions: () => ({
    ...identity,
    canSend: true,
    pending: false,
    onImplement: implement,
  }),
}));
let requests: RequestSession | undefined;
vi.mock("@/lib/registries/chat-session-registry", async (original) => ({
  ...(await original<
    typeof import("@/lib/registries/chat-session-registry")
  >()),
  useExistingChatSessionHandle: () => requests?.handle ?? null,
}));
const identity = { epicId: "e", chatId: "c", tileInstanceId: "manifest-tile" };
function group(id: string, rows: [string, number][]): TurnSelection {
  const entry = {
    record: turnMessage(id, id),
    bytes: 100,
    tag: "10",
    servedAt: 1,
    touchedAt: 1,
  };
  return {
    manifest: {
      turnId: "t/" + id,
      terminal: false,
      state: "present",
      order: [{ kind: "message", id, tag: entry.tag }],
      placement: {
        epoch: 0,
        indexRevision: 0,
        rows: rows.map(([rowId, ordinal]) => ({
          rowId,
          ordinal,
          hidden: false,
          context: {},
        })),
      },
    },
    entries: () => [entry],
    get: (key) => (key.kind === "message" && key.id === id ? entry : undefined),
  };
}
function publish(groups: TurnSelection[], frozen: string[]): TurnPublication {
  return {
    published: new Map(groups.map((g) => [g.manifest.turnId, g])),
    frozen: new Set(frozen),
    linked: new Map(),
    staged: [],
  };
}
function draw(
  window: TranscriptWindow,
  rendered: ChatMessage[],
  gaps: PublishedGaps | null,
) {
  return transcriptListRows({
    gaps,
    window,
    rendered,
    splitLongTurns: true,
    oldHistory: null,
  });
}
const a = group("a", [["a", 0]]);
const b = group("b", [["b", 1]]);
const pending = {
  ...model("pending"),
  role: "user" as const,
  persistentMessageId: null,
  statusLabel: "Sending",
};
afterEach(() => forgetChatScreens("e", "c"));

describe("published transcript screen", () => {
  it("seats manifest slices in ordinal order before pending sends and leaves them there when pending disappears", () => {
    const split = group("split", [
      ["p0", 1],
      ["steer", 2],
      ["p1", 3],
    ]);
    const window = installTurnPublication(
      { ...emptyTranscriptWindow(), rowCount: 5 },
      publish([group("b", [["b", 4]]), split, a], []),
    );
    const models = ["a", "b", "p0", "steer", "p1"].map(model);
    const rows = draw(window, [pending, ...models], null);
    expect(rows.map((row) => row.key)).toEqual([
      "a",
      "p0",
      "steer",
      "p1",
      "b",
      "pending",
    ]);
    expect(draw(window, models, null).map((row) => row.key)).toEqual([
      "a",
      "p0",
      "steer",
      "p1",
      "b",
    ]);
    expect(rows.map((row) => row.ordinal)).toEqual([0, 1, 2, 3, 4, null]);
  });

  it("keeps the exact picture through final index and releases it on publication even when text is equal", () => {
    const owner = {};
    const start = installTurnPublication(
      {
        ...emptyTranscriptWindow(),
        screenScope: owner,
        rowCount: 2,
        skeleton: ["a", "b"].map(skeletonEntry),
        skeletonComplete: true,
      },
      publish([a, b], []),
    );
    const original = model("a");
    const initial = draw(start, [original, model("b"), pending], null);
    rememberDrawnScreen({
      window: start,
      owner,
      identity,
      rows: initial,
      first: 0,
      last: 2,
      epoch: 0,
      atEnd: true,
    });
    const repairing = installTurnPublication(start, publish([a, b], ["t/a"]));
    const indexed = applySkeletonChunk(repairing, {
      epoch: 0,
      fromOrdinal: 0,
      isFinal: true,
      entries: [skeletonEntry("new"), skeletonEntry("b")],
    });
    retireDrawnRows(owner, (id) => id === "a");
    const currentB = model("b");
    const prior = publishedRowGaps(start, null);
    const rendered = [model("a"), currentB];
    const project = (
      window: TranscriptWindow,
      oldHistory: OldHistoryFold | null,
    ) =>
      heldPresentation({
        owner,
        identity,
        window,
        rows: transcriptListRows({
          window,
          rendered,
          oldHistory,
          gaps: publishedRowGaps(window, prior),
          splitLongTurns: true,
        }),
        rendered,
      });
    const held = project(indexed, null);
    expect(indexed.skeletonComplete).toBe(true);
    expect(held?.rows.map((row) => row.key)).toEqual(["a", "b"]);
    const first = held?.rows[0];
    const second = held?.rows[1];
    expect(first?.kind === "hydrated" && first.model).toBe(original);
    expect(second?.kind === "hydrated" && second.model).toBe(currentB);
    const omitted = heldPresentation({
      owner,
      identity,
      window: indexed,
      rows: draw(indexed, [currentB], publishedRowGaps(indexed, prior)),
      rendered: [currentB],
    });
    expect(omitted?.rows.map((row) => row.key)).toEqual(["a", "b"]);
    expect(
      project(indexed, { cut: { kind: "fold", before: 2000 }, open: false }),
    ).toBeNull();
    const replacement = group("a", [["new", 0]]);
    const done = installTurnPublication(indexed, publish([replacement, b], []));
    expect(project(done, null)).toBeNull();
    expect(
      draw(done, [model("new"), currentB], null).map((row) => row.key),
    ).toEqual(["new", "b"]);
    const again = installTurnPublication(
      done,
      publish([replacement, b], ["t/a"]),
    );
    expect(project(again, null)).toBeNull();
    forgetChatScreens("e", "c");
    expect(screenFor(owner, identity)).toBeUndefined();
    expect(project(indexed, null)).toBeNull();
  });
});
describe("mounted manifest timeline", () => {
  beforeEach(installOldHistoryEnvironment);
  afterEach(() => {
    cleanup();
    requests?.handle.dispose();
    requests = undefined;
    cleanUpOldHistoryEnvironment();
    vi.restoreAllMocks();
  });
  function frame(groups: TurnSelection[], ids: string[]) {
    return installTurnPublication(
      {
        ...emptyTranscriptWindow(),
        screenScope: {},
        rowCount: ids.length,
        skeletonComplete: true,
        skeleton: ids.map(skeletonEntry),
      },
      publish(groups, []),
    );
  }

  async function tick() {
    await settle();
    await act(async () => {
      await advanceLegendListTime(500);
    });
    await settle();
  }

  function positions() {
    return Array.from(
      document.querySelectorAll(
        '[data-row-key],[data-testid="chat-transcript-placeholder-row"]',
      ),
      (el) => [
        el.getAttribute("data-row-key") ?? "gap",
        el.getBoundingClientRect().top,
      ],
    );
  }

  async function freezeRow(
    message: ChatMessage,
    getMessageActions: SceneProps["getMessageActions"],
  ) {
    const id = message.id;
    const groups = [group(id, [[id, 0]])];
    const start = frame(groups, [id]);
    const mounted = mountChat(
      {
        ...scene(null, [message]),
        courierSkin: false,
        transcriptWindow: start,
        getMessageActions,
      },
      "agent",
    );
    await tick();
    const frozen = installTurnPublication(start, publish(groups, ["t/" + id]));
    mounted.update({ transcriptWindow: frozen });
    await tick();
    return async (next: ChatMessage | null) => {
      mounted.update({
        messages: [next ?? message],
        transcriptWindow: installTurnPublication(
          frozen,
          publish([group(id, [[id, 0]])], []),
        ),
      });
      await tick();
    };
  }

  function approval(withdrawn: boolean): ChatMessage {
    return {
      ...proseRow(0, "", 1000, false),
      segments: [
        {
          id: "approval-block",
          kind: "approval",
          toolName: "bash",
          description: "Apply the migration",
          inputSummary: "psql -f 0042.sql",
          inputDetail: null,
          decision: null,
          request: stampOf(
            "permission",
            null,
            withdrawn ? settlement({ outcome: "withdrawn" }) : null,
          ),
        },
      ],
    };
  }

  it("sends Allow once on the first click during a repair", async () => {
    requests = openRequestSession(true);
    seatRequests(requests, OWNER_ACCESS, [permissionRequest("permission", {})]);
    const thaw = await freezeRow(approval(false), null);
    fireEvent.click(screen.getByRole("button", { name: "Allow once" }));
    await thaw(null);
    expect(
      requests.sent.filter((frame) => frame.kind === "requestDecide"),
    ).toEqual([
      expect.objectContaining({
        requestId: "permission",
        decision: "allowOnce",
      }),
    ]);
  });

  it("shows the usual explanation when the request was withdrawn during repair", async () => {
    const session = openRequestSession(true);
    requests = session;
    seatRequests(session, OWNER_ACCESS, [permissionRequest("permission", {})]);
    const thaw = await freezeRow(approval(false), null);
    expect(screen.getByRole("button", { name: "Allow once" })).toBeDefined();
    act(() => seatRequests(session, OWNER_ACCESS, []));
    await thaw(approval(true));
    fireEvent.click(screen.getByText("Taken back"));
    expect(
      screen.getByText("The agent no longer needs this. It did not run."),
    ).toBeDefined();
  });

  it("sends the selected answer once on the first click during a repair", async () => {
    const question = questionInput("Choose", [choiceField("field", {})]);
    requests = openRequestSession(true);
    seatRequests(requests, OWNER_ACCESS, [
      inputRequest("question", question, {}),
    ]);
    const thaw = await freezeRow(
      {
        ...proseRow(0, "", 1000, false),
        segments: [
          {
            ...sendTool("question", ""),
            toolName: "request_input",
            agentMessageSend: null,
            request: stampOf("question", question, null),
          },
        ],
      },
      null,
    );
    fireEvent.click(screen.getByRole("button", { name: "Option B" }));
    await tick();
    await thaw(null);
    expect(
      requests.sent.filter((frame) => frame.kind === "requestAnswer"),
    ).toEqual([
      expect.objectContaining({
        requestId: "question",
        answers: [
          { fieldId: "field", value: { optionIds: ["b"], text: null } },
        ],
      }),
    ]);
  });

  it("sends Implement once on the first click during a repair", async () => {
    const thaw = await freezeRow(
      {
        ...proseRow(0, "", 1000, false),
        segments: [
          {
            kind: "plan",
            id: "plan",
            planId: "plan",
            planStatus: "ready",
            harnessId: "codex",
            source: {
              harnessId: "codex",
              sessionId: "s",
              turnId: "t",
              kind: "structured",
            },
            title: "Plan",
            summary: "Preview",
            markdownPreview: "Preview",
            fullContentRef: null,
            steps: [],
            actions: [],
            approvalId: null,
            supersededByPlanId: null,
            isStreaming: false,
            contentIdentity: "one",
          },
        ],
      },
      null,
    );
    fireEvent.click(screen.getByRole("button", { name: "Implement" }));
    await thaw(null);
    expect(implement).toHaveBeenCalledOnce();
  });

  it.each([true, false])(
    "submits the visible pasted draft once with thaw before Send edit=%s",
    async (thawFirst) => {
      const content = INLINE_EDIT_INITIAL_CONTENT;
      const actions = editingUserActions(content);
      if (!actions.editing) throw new Error("missing editor");
      let draft = content;
      const submit = vi.fn<(value: typeof content) => void>();
      const editing = {
        ...actions.editing,
        canSubmit: true,
        onSnapshot: (next: typeof content) => {
          draft = next;
        },
        onSubmit: () => submit(draft),
      };
      const message = {
        ...userRow(0, "Edit this message", 1000),
        structuredContent: content,
      };
      const thaw = await freezeRow(message, () => ({
        ...actions,
        editing: { ...editing, currentContent: draft },
      }));
      const editor = () =>
        screen.getByRole("textbox", { name: "Edit message" });
      fireEvent.paste(editor(), {
        clipboardData: {
          files: [],
          items: [],
          types: ["text/plain"],
          getData: (type: string) => (type === "text/plain" ? " latest" : ""),
        },
      });
      await tick();
      const shown = editor().textContent;
      expect(shown).toContain("latest");
      if (thawFirst) await thaw(null);
      expect(editor().textContent).toBe(shown);
      fireEvent.click(screen.getByRole("button", { name: "Send edit" }));
      await tick();
      expect(submit).toHaveBeenCalledExactlyOnceWith(
        expect.objectContaining({
          content: [
            expect.objectContaining({
              content: [{ type: "text", text: shown }],
            }),
          ],
        }),
      );
    },
  );

  it("locates the captured record inside its own published row", () => {
    const start = frame([a, b], ["a", "b"]);
    expect(publishedReadingRecord(start, "a", "a-text", "a")).toBe("a");
    expect(publishedReadingRecord(start, "a", "b-text", "b")).toBeNull();
  });

  it("preserves opening gaps beside frozen rows, then restores an evicted seat to history", () => {
    const start = frame([a, b], ["a", "b", "cold"]);
    const frozen = installTurnPublication(start, publish([a, b], ["t/b"]));
    const first = publishedRowGaps(frozen, null);
    expect(
      draw(frozen, [model("a"), model("b")], first).map((row) => row.key),
    ).toEqual(["a", "b", "cold"]);
    const evicted = installTurnPublication(frozen, publish([a], []));
    const next = publishedRowGaps(evicted, first);
    expect(draw(evicted, [model("a")], next).map((row) => row.key)).toEqual([
      "a",
      "b",
      "cold",
    ]);
  });

  it("holds the history before an unconfirmed seat throughout a replacement index", () => {
    const old = Array.from({ length: 80 }, (_, i) => "old-" + i);
    const initial = frame([group("a", [["a", 80]])], [...old, "a"]);
    const index = [...old, "a", "new"];
    let gaps = publishedRowGaps(initial, null);
    let window = rebuild(initial, index.length);
    for (const [fromOrdinal, end] of [
      [0, 22],
      [22, 80],
      [80, 82],
    ]) {
      window = applySkeletonChunk(window, {
        epoch: 1,
        recordIndexRevision: 1,
        fromOrdinal,
        isFinal: end === index.length,
        entries: index.slice(fromOrdinal, end).map(skeletonEntry),
      });
      gaps = publishedRowGaps(window, gaps);
      expect(draw(window, [model("a")], gaps).map((row) => row.key)).toEqual([
        ...old,
        "a",
      ]);
    }
    expect(gaps?.waiting.has(81)).toBe(true);
  });

  it.each([
    { present: false, final: 80 },
    { present: true, final: 80 },
    { present: false, final: 24 },
    { present: false, final: null },
  ])(
    "keeps the row in place across a second reconnect (present at opening $present, final position $final)",
    ({ present, final }) => {
      const old = Array.from({ length: 80 }, (_, i) => "old-" + i);
      const initial = present
        ? frame([group("x", [["x", 80]])], [...old, "x"])
        : frame([], old);
      let gaps = publishedRowGaps(initial, null);
      const x = group("x", [["x", 80]]);
      x.manifest.placement.epoch = 1;
      x.manifest.placement.indexRevision = 1;
      const first = applySkeletonChunk(rebuild(initial, 81), {
        epoch: 1,
        recordIndexRevision: 1,
        fromOrdinal: 0,
        isFinal: false,
        entries: old.slice(0, 10).map(skeletonEntry),
      });
      const position = (window: TranscriptWindow) => {
        gaps = publishedRowGaps(window, gaps);
        return draw(window, [model("x")], gaps).findIndex(
          (row) => row.key === "x",
        );
      };
      const drawn = installTurnPublication(first, publish([x], []));
      expect(position(drawn)).toBe(80);
      const frozen = installTurnPublication(drawn, publish([x], ["t/x"]));
      expect(position(frozen)).toBe(80);
      const ids = final === null ? old : old.toSpliced(final, 0, "x");
      const second = rebuildAtEpoch(frozen, ids.length, 2);
      expect(position(second)).toBe(80);
      const partial = applySkeletonChunk(second, {
        epoch: 2,
        recordIndexRevision: 2,
        fromOrdinal: 0,
        isFinal: false,
        entries: ids.slice(0, 10).map(skeletonEntry),
      });
      expect(position(partial)).toBe(80);
      const complete = applySkeletonChunk(partial, {
        epoch: 2,
        recordIndexRevision: 2,
        fromOrdinal: 10,
        isFinal: true,
        entries: ids.slice(10).map(skeletonEntry),
      });
      // The session prunes missing owners when it accepts a complete index.
      const published =
        final === null
          ? installTurnPublication(complete, publish([], []))
          : complete;
      expect(position(published)).toBe(final ?? -1);
      expect(position({ ...published })).toBe(final ?? -1);
      expect(gaps?.history.has("x")).toBe(final !== null);
    },
  );

  it.each([false, true])(
    "bounds history across 300 reconnects with isFinal=%s",
    (isFinal) => {
      let window = frame(
        [group("anchor", [["anchor", 2]])],
        ["a", "b", "anchor"],
      );
      const base = publishedRowGaps(window, null);
      let gaps = base;
      for (let epoch = 1; epoch <= 300; epoch++) {
        const id = "replacement-" + epoch;
        window = applySkeletonChunk(rebuildAtEpoch(window, 3, epoch), {
          epoch,
          recordIndexRevision: epoch,
          fromOrdinal: 0,
          isFinal,
          entries: (isFinal ? [id, "b", "anchor"] : [id]).map(skeletonEntry),
        });
        const groups = [group(id, [[id, 0]]), group("anchor", [["anchor", 2]])];
        for (const { manifest } of groups) {
          manifest.placement.epoch = epoch;
          manifest.placement.indexRevision = epoch;
        }
        window = installTurnPublication(window, publish(groups, []));
        gaps = publishedRowGaps(window, gaps);
        expect(window.invalidated).toBe(false);
        expect(window.skeletonComplete).toBe(isFinal);
        if (!isFinal) {
          expect(gaps?.history).toBe(base?.history);
          expect(gaps?.working).toEqual(new Map([[id, 0]]));
        } else {
          expect(gaps?.history.size).toBe(3);
          expect(gaps?.history.get(id)).toBe(0);
          expect(gaps?.working).toBeNull();
        }
      }
      if (!isFinal) {
        window = applySkeletonChunk(window, {
          epoch: 300,
          recordIndexRevision: 300,
          fromOrdinal: 1,
          isFinal: true,
          entries: ["b", "anchor"].map(skeletonEntry),
        });
        gaps = publishedRowGaps(window, gaps);
      }
      expect(gaps?.history).toEqual(
        new Map([
          ["replacement-300", 0],
          ["b", 1],
          ["anchor", 2],
        ]),
      );
      expect(gaps?.working).toBeNull();
    },
  );

  it.each([1, 2, 3])(
    "keeps both cold placeholders when the index swaps them across cut %i",
    (cut) => {
      const start = frame([group("d", [["d", 3]])], ["a", "b", "c", "d"]);
      const ids = ["b", "a", "c", "d"];
      const before = publishedRowGaps(start, null);
      const partial = applySkeletonChunk(rebuild(start, 4), {
        epoch: 1,
        recordIndexRevision: 1,
        fromOrdinal: 0,
        isFinal: false,
        entries: ids.slice(0, cut).map(skeletonEntry),
      });
      const during = publishedRowGaps(partial, before);
      const complete = applySkeletonChunk(partial, {
        epoch: 1,
        recordIndexRevision: 1,
        fromOrdinal: cut,
        isFinal: true,
        entries: ids.slice(cut).map(skeletonEntry),
      });
      const last = publishedRowGaps(complete, during);
      expect(draw(complete, [model("d")], last).map((row) => row.key)).toEqual(
        ids,
      );
      expect(during?.history).toBe(before?.history);
      expect(last?.waiting.size).toBe(0);
      expect(last?.working).toBeNull();
    },
  );

  it("drops a temporary refusal on a new stream or epoch and keeps it through completion on the same stream", () => {
    const start = frame([a], ["a"]);
    const partial = applySkeletonChunk(rebuild(start, 3), {
      epoch: 1,
      recordIndexRevision: 1,
      fromOrdinal: 0,
      isFinal: false,
      entries: ["a", "new"].map(skeletonEntry),
    });
    const denied = publishedRowGaps(
      { ...partial, unavailableRowIds: ["new"], unavailableRowOrdinals: [1] },
      publishedRowGaps(start, null),
    );
    const same = publishedRowGaps(partial, denied);
    expect(same?.waiting.has(1)).toBe(false);
    for (const restarted of [
      rebuild(partial, 3),
      rebuildAtEpoch(partial, 3, 2),
    ]) {
      const fresh = applySkeletonChunk(restarted, {
        epoch: restarted.epoch,
        recordIndexRevision: restarted.epoch,
        fromOrdinal: 0,
        isFinal: false,
        entries: ["a", "new"].map(skeletonEntry),
      });
      expect(publishedRowGaps(fresh, same)?.waiting.has(1)).toBe(true);
    }
    const complete = applySkeletonChunk(partial, {
      epoch: 1,
      recordIndexRevision: 1,
      fromOrdinal: 2,
      isFinal: true,
      entries: [skeletonEntry("next")],
    });
    expect(publishedRowGaps(complete, same)?.history.get("new")).toBe(1);
  });

  it("keeps opening history independent for tiles opened before and after a live append", () => {
    const start = frame([group("a", [["a", 1]])], ["old", "a"]);
    const next = applyIndexChange(
      { ...start, skeletonStreamCoveredThrough: 2 },
      {
        epoch: 0,
        indexRevision: 1,
        rowCount: 4,
        activeTurnId: null,
        changes: [{ type: "appended", entries: ["b", "c"].map(skeletonEntry) }],
      },
    );
    const early = publishedRowGaps(next, publishedRowGaps(start, null));
    const late = publishedRowGaps(next, null);
    const keys = (window: TranscriptWindow, gaps: PublishedGaps | null) =>
      draw(window, [model("a")], gaps).map((row) => row.key);
    expect(keys(next, early)).toEqual(["old", "a"]);
    expect(keys(next, late)).toEqual(["old", "a", "b", "c"]);
    const denied = {
      ...next,
      unavailableRowIds: ["c"],
      unavailableRowOrdinals: [3],
    };
    expect(keys(denied, publishedRowGaps(denied, early))).toEqual([
      "old",
      "a",
      "c",
    ]);
    expect(keys(denied, publishedRowGaps(denied, late))).toEqual([
      "old",
      "a",
      "b",
      "c",
    ]);
  });

  it("forgets removed IDs once a new epoch is complete and starts a fresh tile from its own index", () => {
    const start = frame([a], ["a", "cold"]);
    const before = publishedRowGaps(start, null);
    const pruned = applySkeletonChunk(rebuild(start, 1), {
      epoch: 1,
      recordIndexRevision: 1,
      fromOrdinal: 0,
      isFinal: true,
      entries: [skeletonEntry("a")],
    });
    const last = publishedRowGaps(pruned, before);
    const restored = applyIndexChange(pruned, {
      epoch: 1,
      indexRevision: 2,
      rowCount: 2,
      activeTurnId: null,
      changes: [{ type: "appended", entries: [skeletonEntry("cold")] }],
    });
    expect(publishedRowGaps(restored, last)?.waiting.has(1)).toBe(true);
    expect(
      publishedRowGaps({ ...restored, screenScope: {} }, last)?.waiting.size,
    ).toBe(0);
  });

  it("draws only published arrivals in every ordering and batching of three bodies and their index", () => {
    const ids = ["b", "c", "d"];
    function orders(parts: string[]): string[][] {
      if (!parts.length) return [[]];
      return parts.flatMap((id) =>
        orders(parts.filter((p) => p !== id)).map((rest) => [id, ...rest]),
      );
    }
    for (const sequence of orders(["index", ...ids])) {
      for (let paints = 0; paints < 8; paints++) {
        let window: TranscriptWindow = {
          ...frame([a], ["a"]),
          skeletonStreamCoveredThrough: 1,
        };
        let gaps = publishedRowGaps(window, null);
        const ready = [a];
        const shown = new Set<string>();
        for (const [i, id] of sequence.entries()) {
          if (id === "index") {
            window = applyIndexChange(window, {
              epoch: 0,
              rowCount: 4,
              indexRevision: 1,
              activeTurnId: null,
              changes: [{ type: "appended", entries: ids.map(skeletonEntry) }],
            });
          } else {
            const added = group(id, [[id, ids.indexOf(id) + 1]]);
            added.manifest.placement.indexRevision = 1;
            shown.add(id);
            ready.push(added);
            window = installTurnPublication(window, publish(ready, []));
          }
          if (i < 3 && !(paints & (1 << i))) continue;
          gaps = publishedRowGaps(window, gaps);
          const expected = ["a", ...ids.filter((id) => shown.has(id))];
          const rows = draw(window, expected.map(model), gaps);
          expect(rows.map((row) => row.key)).toEqual(expected);
        }
      }
    }
  });

  it.each([0, 1, 2, 20])(
    "draws only the %i ready bodies of 30 arrivals after cold history",
    (count) => {
      const first = group("a", [["a", 1]]);
      const start = frame([first], ["old", "a"]);
      const ids = Array.from({ length: 30 }, (_, i) => "arrival-" + i);
      const changed = applyIndexChange(
        { ...start, skeletonStreamCoveredThrough: 2 },
        {
          epoch: 0,
          indexRevision: 1,
          rowCount: 32,
          activeTurnId: null,
          changes: [{ type: "appended", entries: ids.map(skeletonEntry) }],
        },
      );
      const ready = ids.slice(0, count);
      const added = ready.map((id, i) => {
        const selection = group(id, [[id, i + 2]]);
        selection.manifest.placement.indexRevision = 1;
        return selection;
      });
      const window = installTurnPublication(
        changed,
        publish([first, ...added], []),
      );
      const gaps = publishedRowGaps(window, publishedRowGaps(start, null));
      const rows = draw(window, ["a", ...ready].map(model), gaps);
      expect(rows.map((row) => row.key)).toEqual(["old", "a", ...ready]);
      expect(gaps?.waiting.size).toBe(30 - count);
    },
  );

  it.each([
    { count: 2, together: true },
    { count: 2, together: false },
    { count: 30, together: true },
    { count: 30, together: false },
  ])(
    "holds new rows until ready ($count arrivals, first body shares index paint $together)",
    async ({ count, together }) => {
      const messages = Array.from({ length: count + 1 }, (_, i) =>
        userRow(i, "message " + i, 1000 + i),
      );
      const ids = messages.map((m) => m.id);
      const first = group("old", [[ids[0], 0]]);
      const second = group("fresh", [[ids[1], 1]]);
      second.manifest.placement.indexRevision = 1;
      const start = {
        ...frame([first], [ids[0]]),
        skeletonStreamCoveredThrough: 1,
      };
      const mounted = mountChat(
        {
          ...scene(null, messages.slice(0, 1)),
          courierSkin: false,
          transcriptWindow: start,
        },
        "agent",
      );
      await tick();
      const changed = applyIndexChange(start, {
        epoch: 0,
        indexRevision: 1,
        rowCount: ids.length,
        activeTurnId: null,
        changes: [
          { type: "appended", entries: ids.slice(1).map(skeletonEntry) },
        ],
      });
      if (!together) {
        mounted.update({ transcriptWindow: changed });
        await tick();
        expect(positions()).toEqual([[ids[0], 40]]);
      }
      mounted.update({
        transcriptWindow: installTurnPublication(
          changed,
          publish([first, second], []),
        ),
        messages: messages.slice(0, 2),
      });
      await tick();
      expect(positions()).toEqual([
        [ids[0], 40],
        [ids[1], 130],
      ]);
    },
  );

  type Piece = "text" | "stored" | "temporary";
  function projectedTurn(
    id: string,
    start: number,
    pieces: Piece[],
  ): OpenMessage[] {
    const reply = turnMessage(id, "reply");
    if (reply.role !== "assistant") throw new Error("expected assistant");
    const users: OpenMessage[] = [];
    const blocks = pieces.map((kind, i) => {
      const timestamp = start + i;
      const blockId = id + "-" + i;
      if (kind === "text") return { ...reply.blocks[0], blockId, timestamp };
      const messageId = "user-" + blockId;
      if (kind === "stored") users.push(userMessage(messageId, timestamp));
      return {
        type: "steer",
        blockId,
        status: "completed",
        timestamp,
        queueItemId: blockId,
        messageId,
        mode: "safe_point",
        sender: null,
        content: CONTENT,
      } as const;
    });
    return [
      { ...reply, startedAt: start, timestamp: start + pieces.length, blocks },
      ...users,
    ];
  }

  function hostRows(first: Piece[], second: Piece[]) {
    return projectTranscriptRows({
      chatId: "c",
      activeTurnId: "b",
      messages: [
        ...projectedTurn("a", 1000, first),
        ...projectedTurn("b", 2000, second),
      ],
      events: [],
    }).map(({ rowId, createdAt, source }) => {
      if (source.kind !== "assistant-slice" && source.kind !== "steer")
        throw new Error("unexpected row");
      const role =
        source.kind === "steer" ? ("user" as const) : ("assistant" as const);
      return {
        owner: source.turnKey,
        entry: { ...skeletonEntry(rowId), createdAt, role },
      };
    });
  }

  function rebuild(window: TranscriptWindow, rowCount: number) {
    return rebuildAtEpoch(window, rowCount, 1);
  }

  function rebuildAtEpoch(
    window: TranscriptWindow,
    rowCount: number,
    epoch: number,
  ) {
    return applyWindowedSnapshot(
      window,
      {
        epoch,
        rowCount,
        recordGeneration: epoch,
        recordIndexRevision: epoch,
        indexRevision: null,
        tail: { fromOrdinal: rowCount, messages: [], events: [] },
      },
      null,
      null,
    );
  }

  it("keeps newly indexed runs out of the picture on every delivery until each turn publishes", () => {
    let seed = 189;
    function random(limit: number) {
      seed = (Math.imul(1664525, seed) + 1013904223) >>> 0;
      return (seed >>> 8) % limit;
    }
    function steers(): Piece[] {
      return Array.from({ length: 1 + random(3) }, () =>
        random(2) ? "stored" : "temporary",
      );
    }
    function parts(): Piece[] {
      const pieces: Piece[] = random(2) ? steers() : [];
      pieces.push("text");
      for (let n = 1 + random(4); n > 0; n--) pieces.push(...steers(), "text");
      if (random(2)) pieces.push(...steers());
      return pieces;
    }
    for (let trial = 0; trial < 200; trial++) {
      const owners = ["a", "b"];
      const prefix: Piece[] = trial % 2 === 0 ? [] : ["text", "stored", "text"];
      const old = hostRows(prefix.length ? prefix : ["text"], ["text"]);
      const index = hostRows([...prefix, ...parts()], parts());
      const ids = old.map((row) => row.entry.rowId);
      function selection(id: string, rows: typeof old) {
        return group(
          id,
          rows.flatMap(({ owner, entry }, at) =>
            owner === id ? [[entry.rowId, at]] : [],
          ),
        );
      }
      const groups = owners.map((id) => selection(id, old));
      const pending = random(2) ? [0, 1] : [1, 0];
      const publication = () =>
        publish(
          groups,
          pending.map((i) => "t/" + owners[i]),
        );
      const start = frame(groups, ids);
      let gaps = publishedRowGaps(start, null);
      let window = rebuild(
        installTurnPublication(start, publication()),
        index.length,
      );
      function check() {
        const shown = groups.flatMap((g) =>
          g.manifest.placement.rows.map((row) => row.rowId),
        );
        gaps = publishedRowGaps(window, gaps);
        const rows = draw(window, shown.map(model), gaps);
        expect(rows.every((row) => row.kind === "hydrated")).toBe(true);
        expect(rows.map((row) => row.key)).toEqual(shown);
      }
      let from = 0;
      while (from < index.length || pending.length) {
        if (pending.length && (from === index.length || random(6) === 0)) {
          const i = pending.shift();
          if (i === undefined) throw new Error("missing turn");
          const next = selection(owners[i], index);
          next.manifest.placement.epoch = 1;
          next.manifest.placement.indexRevision = 1;
          groups[i] = next;
          window = installTurnPublication(window, publication());
        } else {
          const end = Math.min(from + 1 + random(4), index.length);
          window = applySkeletonChunk(window, {
            epoch: 1,
            recordIndexRevision: 1,
            fromOrdinal: from,
            isFinal: end === index.length,
            entries: index.slice(from, end).map((row) => row.entry),
          });
          from = end;
        }
        check();
      }
      expect(window.turnLayout?.rows.map((row) => row.rowId)).toEqual(
        index.map((row) => row.entry.rowId),
      );
    }
  });

  it.each([true, false])(
    "holds both edges through leading and trailing steers with courierSkin=%s",
    async (courierSkin) => {
      const ids = ["assistant:a", "assistant:b"];
      const messages = ids.map((id, i) => ({
        ...(courierSkin ? bubbleRow : proseRow)(i, "reply", 1000 + i, false),
        id,
      }));
      const groups = [group("a", [[ids[0], 0]]), group("b", [[ids[1], 1]])];
      const start = frame(groups, ids);
      const mounted = mountChat(
        { ...scene(null, messages), courierSkin, transcriptWindow: start },
        "agent",
      );
      await tick();
      const before = positions();
      expect(before.map(([key]) => key)).toEqual(ids);
      const index = hostRows(
        ["temporary", "text"],
        ["stored", "text", "stored", "stored"],
      );
      let window = rebuild(
        installTurnPublication(start, publish(groups, ["t/a", "t/b"])),
        index.length,
      );
      for (const [fromOrdinal, { entry }] of index.entries()) {
        window = applySkeletonChunk(window, {
          epoch: 1,
          recordIndexRevision: 1,
          fromOrdinal,
          isFinal: fromOrdinal === index.length - 1,
          entries: [entry],
        });
        mounted.update({ transcriptWindow: window });
        await tick();
        expect(positions()).toEqual(before);
      }
    },
  );

  it.each([
    [true, true],
    [true, false],
    [false, true],
    [false, false],
  ] as const)(
    "leaves a split out of the old picture until publication with courierSkin=%s, tall=%s",
    async (courierSkin, tall) => {
      const messages = Array.from({ length: 2 }, (_, i) => ({
        ...(courierSkin ? bubbleRow : proseRow)(
          i,
          "reply " + String(i),
          1000 + i,
          false,
        ),
        id: "assistant:" + String(i),
      }));
      const ids = messages.map((message) => message.id);
      const groups = ids.map((id, i) => group(id, [[id, i]]));
      const start = frame(groups, ids);
      if (tall) {
        setLegendListMessageRowHeightOverrides(new Map([[ids[0], 1200]]));
        setLegendListScrollContainerScrollHeightOverride(
          1200 + 80 + ITEM_HEIGHT_PX,
        );
      }
      const mounted = mountChat(
        { ...scene(null, messages), courierSkin, transcriptWindow: start },
        "agent",
      );
      await tick();
      const before = positions();
      expect(before.map(([key]) => key)).toEqual(ids);
      const frozen = installTurnPublication(
        start,
        publish(groups, ["t/assistant:0"]),
      );
      mounted.update({ transcriptWindow: frozen });
      await tick();
      const index = [
        "assistant:0:part:0",
        "steer:x",
        "assistant:0:part:1",
        "steer:y",
        "assistant:0:part:2",
        ids[1],
      ];
      const opened = applyWindowedSnapshot(
        frozen,
        {
          epoch: 1,
          rowCount: index.length,
          recordGeneration: 1,
          recordIndexRevision: 1,
          indexRevision: null,
          tail: { fromOrdinal: index.length, messages: [], events: [] },
        },
        null,
        null,
      );
      const partial = applySkeletonChunk(opened, {
        epoch: 1,
        recordIndexRevision: 1,
        fromOrdinal: 0,
        isFinal: false,
        entries: index.slice(0, 4).map(skeletonEntry),
      });
      mounted.update({ transcriptWindow: partial });
      await tick();
      expect(positions()).toEqual(before);
      const indexed = applySkeletonChunk(partial, {
        epoch: 1,
        recordIndexRevision: 1,
        fromOrdinal: 4,
        isFinal: true,
        entries: index.slice(4).map(skeletonEntry),
      });
      mounted.update({ transcriptWindow: indexed });
      await tick();
      expect(positions()).toEqual(before);
    },
  );

  it.each([true, false])(
    "keeps a withheld unindexed row before a new local send with courierSkin=%s",
    async (courierSkin) => {
      const message = (courierSkin ? bubbleRow : proseRow)(
        0,
        "reply",
        1000,
        false,
      );
      const send = {
        ...userRow(1, "new send", 2000),
        persistentMessageId: null,
        statusLabel: "Sending",
      };
      const groups = [group(message.id, [[message.id, 0]])];
      const start = frame(groups, []);
      const mounted = mountChat(
        { ...scene(null, [message]), courierSkin, transcriptWindow: start },
        "agent",
      );
      await tick();
      const before = positions();
      const frozen = installTurnPublication(
        start,
        publish(groups, ["t/" + message.id]),
      );
      mounted.update({ transcriptWindow: frozen, messages: [send] });
      await tick();
      const withheld = positions();
      expect(withheld[0]).toEqual(before[0]);
      expect(withheld[1]?.[0]).toBe(send.id);
      mounted.update({ messages: [message, send] });
      await tick();
      expect(positions()).toEqual(withheld);
    },
  );

  it("allows copying a frozen message through its portal", async () => {
    const message = userRow(0, "upload", 1000);
    const id = message.id;
    const groups = [group(id, [[id, 0]])];
    const start = frame(groups, [id]);
    const mounted = mountChat(
      {
        ...scene(null, [message]),
        courierSkin: false,
        transcriptWindow: start,
      },
      "agent",
    );
    await tick();
    mounted.update({
      transcriptWindow: installTurnPublication(
        start,
        publish(groups, ["t/" + id]),
      ),
    });
    await tick();
    const trigger = rowOf(id)?.querySelector('[aria-label="Message actions"]');
    if (!trigger) throw new Error("missing copy menu");
    fireEvent.pointerDown(trigger, { button: 0 });
    await settle();
    let copiedText: string | null = null;
    const originalClipboard = Object.getOwnPropertyDescriptor(
      navigator,
      "clipboard",
    );
    onTestFinished(() => {
      if (originalClipboard === undefined) {
        Reflect.deleteProperty(navigator, "clipboard");
      } else {
        Object.defineProperty(navigator, "clipboard", originalClipboard);
      }
    });
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: {
        writeText: (text: string) => {
          copiedText = text;
          return Promise.resolve();
        },
      },
    });
    fireEvent.click(screen.getByRole("menuitem", { name: "Copy" }));
    await settle();
    expect(copiedText).toBe(message.content);
  });

  it.each([true, false])(
    "starts editing from a menu opened before freeze=%s",
    async (before) => {
      const message = userRow(0, "upload", 1000);
      const id = message.id;
      const groups = [group(id, [[id, 0]])];
      const start = frame(groups, [id]);
      const onEdit = vi.fn();
      const actions = {
        type: "user" as const,
        enabled: true,
        deliveryPhase: null,
        confirmingDelete: false,
        editing: null,
        onEdit,
        onDeleteRequest: vi.fn(),
        onDeleteCancel: vi.fn(),
        onDeleteConfirm: vi.fn(),
      };
      const mounted = mountChat(
        {
          ...scene(null, [message]),
          getMessageActions: () => actions,
          courierSkin: false,
          transcriptWindow: start,
        },
        "agent",
      );
      await tick();
      const open = async () => {
        const trigger = rowOf(id)?.querySelector(
          '[aria-label="Message actions"]',
        );
        if (!trigger) throw new Error("missing message menu");
        fireEvent.pointerDown(trigger, { button: 0 });
        await settle();
      };
      if (before) await open();
      const frozen = installTurnPublication(
        start,
        publish(groups, ["t/" + id]),
      );
      mounted.update({ transcriptWindow: frozen });
      await settle();
      if (!before) await open();
      const edit = () => screen.getByRole("menuitem", { name: "Edit" });
      fireEvent.keyDown(edit(), { key: "Enter" });
      await settle();
      expect(onEdit).toHaveBeenCalledOnce();
    },
  );

  it("keeps history scrollable and requests a long live run until publication or denial", () => {
    const first = group("first", [["first", 1]]);
    const start = frame([first], ["cold", "first"]);
    const appended = Array.from({ length: 100 }, (_, i) => "live-" + i);
    const next = applyIndexChange(
      { ...start, skeletonStreamCoveredThrough: 2 },
      {
        epoch: 0,
        indexRevision: 1,
        rowCount: 102,
        activeTurnId: null,
        changes: [{ type: "appended", entries: appended.map(skeletonEntry) }],
      },
    );
    const waiting = publishedRowGaps(next, publishedRowGaps(start, null));
    expect(waiting?.waiting.size).toBe(100);
    expect(publishedRowGaps(next, null)?.waiting.size).toBe(0);
    expect(publishedRowGaps(next, waiting)).toBe(waiting);
    const visible = { fromOrdinal: 1, toOrdinal: 2 };
    const viewport = includeWaitingRows(visible, waiting);
    expect(viewport).toEqual(visible);
    expect(planTranscriptHydration(next, viewport, [])?.toOrdinal).toBe(102);
    const elsewhere = { fromOrdinal: 0, toOrdinal: 1 };
    expect(includeWaitingRows(elsewhere, waiting)).toEqual(elsewhere);
    // The first new row now separates the other arrivals from the old screen.
    const one = group("new", [[appended[0], 2]]);
    one.manifest.placement.indexRevision = 1;
    const partial = installTurnPublication(next, publish([first, one], []));
    const remaining = publishedRowGaps(partial, waiting);
    expect(remaining?.waiting.size).toBe(99);
    const denied = {
      ...partial,
      unavailableRowIds: [appended[1]],
      unavailableRowOrdinals: [3],
    };
    const gaps = publishedRowGaps(denied, remaining);
    const shown = transcriptListRows({
      window: denied,
      gaps,
      rendered: [model("first"), model(appended[0])],
      splitLongTurns: true,
      oldHistory: null,
    });
    expect(shown.map((r) => r.key)).toEqual([
      "cold",
      "first",
      appended[0],
      appended[1],
    ]);
    expect(shown.at(-1)).toMatchObject({
      kind: "placeholder",
      unavailable: true,
      ordinal: 3,
    });
    const all = group(
      "new",
      appended.map((id, i) => [id, i + 2]),
    );
    all.manifest.placement.indexRevision = 1;
    const ready = installTurnPublication(denied, publish([first, all], []));
    const done = publishedRowGaps(ready, gaps);
    expect(done?.waiting.size).toBe(0);
    expect(
      transcriptListRows({
        window: ready,
        gaps: done,
        rendered: ["first", ...appended].map(model),
        splitLongTurns: true,
        oldHistory: null,
      }).map((row) => row.key),
    ).toEqual(["cold", "first", ...appended]);
  });

  it.each([1322, 64])(
    "keeps the last screen still between the revision 8 append and the second steer body (%i bytes)",
    async (byteLength) => {
      // Installed Detailed trace, frames 467–470. Retain the three painted
      // rows and the index coordinates, stand in prose for the old history.
      const history = Array.from({ length: 78 }, (_, i) =>
        proseRow(i, "history", 1000 + i, false),
      );
      const steps = [
        { ...proseRow(78, "step 1", 2000, false), id: "412" },
        { ...userRow(79, "steer 1", 2001), id: "413" },
        { ...proseRow(80, "step 2", 2002, true), id: "448" },
      ];
      const messages = [...history, ...steps];
      const ids = messages.map((m) => m.id);
      function selection(names: string[], indexRevision: number) {
        const turn = group(
          "reply",
          names.map((id, i) => [id, i]),
        );
        turn.manifest.placement.epoch = 1;
        turn.manifest.placement.indexRevision = indexRevision;
        return turn;
      }
      const start = installTurnPublication(
        {
          ...emptyTranscriptWindow(),
          epoch: 1,
          indexRevision: 7,
          rowCount: 81,
          skeletonComplete: true,
          skeletonStreamCoveredThrough: 81,
          skeleton: ids.map(skeletonEntry),
        },
        publish([selection(ids, 7)], []),
      );
      const steer = {
        ...skeletonEntry("470"),
        role: "user" as const,
        byteLength,
      };
      if (byteLength === 1322) expect(placeholderRowHeight(steer)).toBe(320);
      else expect(placeholderRowHeight(steer)).toBeLessThan(100);
      setLegendListViewportSize(800, 701);
      setLegendListMessageRowHeightOverrides(
        new Map([
          ["412", 116],
          ["413", 92],
          ["448", 180],
          ["470", 92],
        ]),
      );
      const height = history.length * ITEM_HEIGHT_PX + 80 + 116 + 92 + 180;
      setLegendListScrollContainerScrollHeightOverride(height);
      const onVisibleOrdinalRangeChange = vi.fn();
      const mounted = mountChat(
        {
          ...scene(null, messages),
          courierSkin: false,
          transcriptWindow: start,
          onVisibleOrdinalRangeChange,
        },
        "agent",
      );
      await tick();
      const node = screen.getByTestId("chat-messages-scroll");
      const picture = () =>
        steps.map((m) => rowOf(m.id)?.getBoundingClientRect().top);
      const initial = picture();
      const painted = positions();
      expect(initial.every((y) => y !== undefined && y >= 0 && y < 701)).toBe(
        true,
      );
      const offset = node.scrollTop;
      const changed = applyIndexChange(start, {
        epoch: 1,
        indexRevision: 8,
        rowCount: 82,
        activeTurnId: "reply",
        changes: [
          { type: "appended", entries: [steer] },
          {
            type: "updated",
            entries: [78, 80].map((ordinal) => ({
              ordinal,
              entry: { ...skeletonEntry(ids[ordinal]), bodyDigest: "updated" },
            })),
          },
        ],
      });
      const snapshot = applyWindowedSnapshot(
        changed,
        {
          epoch: 1,
          indexRevision: 8,
          recordIndexRevision: 8,
          rowCount: 82,
          tail: { fromOrdinal: 82, messages: [], events: [] },
        },
        "reply",
        null,
      );
      for (const window of [changed, snapshot]) {
        mounted.update({ transcriptWindow: window });
        await tick();
        expect(positions()).toEqual(painted);
        expect(picture()).toEqual(initial);
        expect(node.scrollTop).toBe(offset);
        expect(onVisibleOrdinalRangeChange).toHaveBeenLastCalledWith(
          expect.objectContaining({ toOrdinal: 81 }),
        );
      }
      const ready = installTurnPublication(
        snapshot,
        publish([selection([...ids, "470"], 8)], []),
      );
      setLegendListScrollContainerScrollHeightOverride(height + 92);
      mounted.update({
        transcriptWindow: ready,
        messages: [...messages, { ...userRow(81, "steer 2", 2003), id: "470" }],
      });
      await tick();
      expect(rowOf("470")).not.toBeNull();
      expect(node.scrollTop - offset).toBe(92);
      expect(picture()).toEqual(initial.map((y) => Number(y) - 92));
    },
  );

  it.each([false, true])(
    "holds the reader through insertion and jumps to the new end with frozen=%s",
    async (freeze) => {
      const messages = Array.from({ length: 24 }, (_, i) =>
        proseRow(i, "reply " + i, 1000 + i * 10, false),
      );
      const ids = messages.map((m) => m.id);
      const groups = ids.map((id, i) => group(id, [[id, i]]));
      const start = frame(groups, ids);
      const height = (window: TranscriptWindow, models: ChatMessage[]) =>
        draw(window, models, null).length * ITEM_HEIGHT_PX + 80;
      setLegendListScrollContainerScrollHeightOverride(height(start, messages));
      const mounted = mountChat(
        {
          ...scene(null, messages),
          courierSkin: false,
          transcriptWindow: start,
        },
        "agent",
      );
      await tick();
      const node = screen.getByTestId("chat-messages-scroll");
      await act(async () => {
        fireEvent.wheel(node, { deltaY: -300 });
        node.scrollTop -= 300;
        fireEvent.scroll(node);
        await advanceLegendListTime(150);
      });
      await tick();
      const readTop = () => rowOf(ids[16])?.getBoundingClientRect().top;
      const before = readTop();
      expect(before).toBeGreaterThan(0);
      expect(before).toBeLessThan(node.clientHeight);
      const oldHeight = node.scrollHeight;
      const oldOffset = node.scrollTop;
      const added = [
        userRow(30, "new message", 1091),
        userRow(31, "second message", 1092),
      ];
      const next = messages.toSpliced(10, 0, ...added);
      const frozen = installTurnPublication(
        start,
        publish(groups, freeze ? ["t/" + ids[9]] : []),
      );
      const indexed = applySkeletonChunk(rebuild(frozen, next.length), {
        epoch: 1,
        recordIndexRevision: 1,
        fromOrdinal: 0,
        isFinal: true,
        entries: next.map((m) => skeletonEntry(m.id)),
      });
      const gaps = publishedRowGaps(indexed, publishedRowGaps(start, null));
      expect(gaps?.waiting.size).toBe(2);
      expect(
        includeWaitingRows(
          {
            fromOrdinal: 12,
            toOrdinal: 14,
            runs: [{ fromOrdinal: 12, toOrdinal: 14 }],
          },
          gaps,
        )?.runs,
      ).toEqual([{ fromOrdinal: 10, toOrdinal: 14 }]);
      mounted.update({ transcriptWindow: indexed });
      await tick();
      expect(positions().map(([id]) => id)).not.toContain("gap");
      expect(node.scrollHeight).toBe(oldHeight);
      expect(node.scrollTop).toBe(oldOffset);
      expect(readTop()).toBe(before);
      const ready = next.map(({ id }, i) => {
        const g = group(id, [[id, i]]);
        g.manifest.placement.epoch = 1;
        g.manifest.placement.indexRevision = 1;
        return g;
      });
      const published = installTurnPublication(indexed, publish(ready, []));
      setLegendListScrollContainerScrollHeightOverride(height(published, next));
      mounted.update({ transcriptWindow: published, messages: next });
      await tick();
      expect(node.scrollHeight - oldHeight).toBe(added.length * ITEM_HEIGHT_PX);
      expect(readTop()).toBe(before);
      expect(node.scrollTop - oldOffset).toBe(added.length * ITEM_HEIGHT_PX);
      expect(node.dataset.scrollMode).toBe("free-scrolling");
      const tail = applyIndexChange(published, {
        epoch: 1,
        indexRevision: 2,
        rowCount: next.length + 1,
        activeTurnId: null,
        changes: [
          { type: "appended", entries: [skeletonEntry("waiting-tail")] },
        ],
      });
      mounted.update({ transcriptWindow: tail });
      await tick();
      expect(readTop()).toBe(before);
      fireEvent.click(screen.getByRole("button", { name: "Scroll to end" }));
      await tick();
      expect(positions().map(([id]) => id)).not.toContain("gap");
      expect(node.dataset.scrollMode).toBe("following-end");
      expect(node.scrollTop).toBe(node.scrollHeight - node.clientHeight);
      expect(
        rowOf(ids[23])?.getBoundingClientRect().bottom,
      ).toBeLessThanOrEqual(node.clientHeight);
    },
  );

  it.each([true, false])(
    "preserves the row top through a repair with follow=%s",
    async (following) => {
      const messages = Array.from({ length: 20 }, (_, i) =>
        bubbleRow(i, "reply " + String(i), 1000 + i, false),
      );
      const ids = messages.map((message) => message.id);
      const groups = ids.map((id, i) => group(id, [[id, i]]));
      const height = messages.length * ITEM_HEIGHT_PX + 80;
      setLegendListScrollContainerScrollHeightOverride(height);
      const start = installTurnPublication(
        {
          ...emptyTranscriptWindow(),
          rowCount: ids.length,
          skeleton: ids.map(skeletonEntry),
          skeletonComplete: true,
        },
        publish(groups, []),
      );
      const mounted = mount({
        ...scene(null, messages),
        transcriptWindow: start,
      });
      await settle();
      await act(async () => {
        await advanceLegendListTime(1500);
      });
      const node = screen.getByTestId("chat-messages-scroll");
      const readTop = () => {
        const el = rowOf("message-16");
        if (!el) throw new Error("Lost reading row");
        return (
          el.getBoundingClientRect().top - node.getBoundingClientRect().top
        );
      };
      const repair = installTurnPublication(
        start,
        publish(groups, ["t/message-16"]),
      );
      const before = readTop();
      mounted.update({ transcriptWindow: repair });
      await settle();
      expect(readTop()).toBe(before);
      const click = () => {
        const row = rowOf("message-16");
        if (!row) throw new Error("No action target");
        const action = document.createElement("button");
        row.append(action);
        const pressed = vi.fn();
        action.addEventListener("click", pressed);
        fireEvent.click(action);
        action.remove();
        return pressed.mock.calls.length;
      };
      expect(click()).toBe(1);
      if (!following) {
        await act(async () => {
          fireEvent.wheel(node, { deltaY: -95 });
          node.scrollTop -= 95;
          fireEvent.scroll(node);
          await advanceLegendListTime(100);
        });
        await settle();
        expect(readTop()).toBeGreaterThan(before);
      }
      const top = readTop();
      expect(top).toBeGreaterThanOrEqual(0);
      expect(top).toBeLessThan(node.clientHeight);
      const replaced = installTurnPublication(repair, publish(groups, []));
      mounted.update({ transcriptWindow: replaced });
      await settle();
      expect(readTop()).toBe(top);
      expect(click()).toBe(1);
      const above = rowOf("message-10");
      if (!above) throw new Error("Expected an overscanned row");
      expect(above.getBoundingClientRect().bottom).toBeLessThanOrEqual(
        node.getBoundingClientRect().top,
      );
      const initialScroll = node.scrollTop;
      setLegendListMessageRowHeightOverrides(
        new Map([["message-10", ITEM_HEIGHT_PX + 120]]),
      );
      setLegendListScrollContainerScrollHeightOverride(height + 120);
      mounted.update({
        messages: messages.map((m, i) =>
          i === 10 ? bubbleRow(i, "reply expanded", m.createdAt, false) : m,
        ),
      });
      await settle();
      expect(node.dataset.scrollMode).toBe(
        following ? "following-end" : "free-scrolling",
      );
      expect(node.scrollTop - initialScroll).toBeCloseTo(120, 0);
      expect(readTop()).toBeCloseTo(top, 0);
    },
  );
});
