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
  advanceLegendListTime,
  setLegendListMessageRowHeightOverrides,
  setLegendListScrollContainerScrollHeightOverride,
  ITEM_HEIGHT_PX,
} from "./legend-list-test-environment";

import type { ChatMessage } from "@/stores/composer/chat-store";
import { beforeEach, afterEach, describe, it, expect, vi } from "vitest";
import {
  applySkeletonChunk,
  applyWindowedSnapshot,
  emptyTranscriptWindow,
  installTurnPublication,
  type TranscriptWindow,
} from "@/stores/chats/transcript-window";
import type {
  TurnPublication,
  TurnSelection,
} from "@/stores/chats/turn-records";
import {
  transcriptListRows,
  type OldHistoryFold,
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
const copyMessage = vi.hoisted(() => vi.fn());
vi.mock("@/hooks/ui/use-clipboard-copy", async (original) => ({
  ...(await original<typeof import("@/hooks/ui/use-clipboard-copy")>()),
  useClipboardCopy: () => ({
    copied: false,
    copy: copyMessage,
    copyWith: copyMessage,
  }),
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
    transferBytes: 0,
  };
}
function draw(
  window: TranscriptWindow,
  rendered: ChatMessage[],
  oldHistory: OldHistoryFold | null,
) {
  return transcriptListRows({
    window,
    rendered,
    splitLongTurns: true,
    oldHistory,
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
      { ...emptyTranscriptWindow(), screenScope: owner, rowCount: 2 },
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
    const rendered = [model("a"), currentB];
    const project = (
      window: TranscriptWindow,
      oldHistory: OldHistoryFold | null,
    ) =>
      heldPresentation({
        owner,
        identity,
        window,
        rows: draw(window, rendered, oldHistory),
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
      rows: draw(indexed, [currentB], null),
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

  it("leaves a hole for the unrelated row following a completed split", () => {
    const published = group("a", [["assistant:a", 0]]);
    const ids = [
      "assistant:a:part:0",
      "steer:x",
      "assistant:a:part:1",
      "unrelated",
    ];
    const window = installTurnPublication(
      {
        ...emptyTranscriptWindow(),
        rowCount: ids.length,
        skeletonComplete: true,
        skeleton: ids.map(skeletonEntry),
        indexRevision: 1,
      },
      publish([published], ["t/a"]),
    );
    const rows = draw(window, [model("assistant:a")], null);
    expect(rows.map((row) => row.kind)).toEqual(["hydrated", "placeholder"]);
    expect(rows[1].ordinal).toBe(3);
  });

  it("keeps the published rows through random deliveries of repeated steers and splits", () => {
    let seed = 189;
    function random(limit: number) {
      seed = (Math.imul(1664525, seed) + 1013904223) >>> 0;
      return seed % limit;
    }
    for (let trial = 0; trial < 100; trial++) {
      const split = ["assistant:a:part:0"];
      const count = 3 + random(6);
      for (let part = 1; part <= count; part++) {
        const steers = 1 + random(3);
        for (let i = 0; i < steers; i++) {
          const prefix = random(2) === 0 ? "steer:" : "user-";
          split.push(prefix + part + "-" + i);
        }
        split.push("assistant:a:part:" + part);
      }
      const old =
        trial % 2 === 0
          ? ["assistant:a"]
          : split.slice(0, split.indexOf("assistant:a:part:1") + 1);
      const tail = trial % 3 === 0 ? [] : ["assistant:b"];
      const start = [...old, ...tail];
      const index = [...split, ...tail];
      function selections(rows: string[]) {
        const result = [
          group(
            "a",
            rows.map((id, i) => [id, i]),
          ),
        ];
        if (tail.length)
          result.push(group("b", [["assistant:b", rows.length]]));
        return result;
      }
      const groups = selections(old);
      const frozen = installTurnPublication(
        frame(groups, start),
        publish(groups, ["t/a"]),
      );
      let window = applyWindowedSnapshot(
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
      for (let from = 0; from < index.length;) {
        const end = Math.min(from + 1 + random(4), index.length);
        window = applySkeletonChunk(window, {
          epoch: 1,
          recordIndexRevision: 1,
          fromOrdinal: from,
          isFinal: end === index.length,
          entries: index
            .slice(from, end)
            .map((id) =>
              id.startsWith("user-")
                ? { ...skeletonEntry(id), role: "user" as const }
                : skeletonEntry(id),
            ),
        });
        expect(
          draw(window, start.map(model), null).map((row) => row.key),
        ).toEqual(start);
        from = end;
      }
      const next = selections(split);
      for (const selection of next) {
        selection.manifest.placement.epoch = 1;
        selection.manifest.placement.indexRevision = 1;
      }
      window = installTurnPublication(window, publish(next, []));
      expect(
        draw(window, index.map(model), null).map((row) => row.key),
      ).toEqual(index);
    }
  });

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
    copyMessage.mockClear();
    fireEvent.click(screen.getByRole("menuitem", { name: "Copy" }));
    await settle();
    expect(copyMessage).toHaveBeenCalledOnce();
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
