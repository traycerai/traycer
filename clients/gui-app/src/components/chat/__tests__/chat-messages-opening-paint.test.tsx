import { QueryClient } from "@tanstack/react-query";
import { act, cleanup, render, screen } from "@testing-library/react";
import type { ReactElement } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ChatOldHistory } from "@traycer/protocol/host/epic/chat-records";
import {
  OpeningChatPositionContext,
  type OpeningChatPosition,
} from "@/components/chat/chat-scroll-restoration";
import type { AppLogFields } from "@/lib/logger";
import {
  chatProjection,
  warmEpic,
} from "@/components/layout/tabs/side-strip/__tests__/warm-epic-fixture";
import {
  __getOpenEpicRegistryForTests,
  handleHostIds,
} from "@/lib/registries/epic-session-registry";
import {
  skeletonEntry,
  span,
  windowOf,
} from "@/stores/chats/__tests__/transcript-list-rows-fixtures";
import { saveChatTabState } from "@/stores/chats/chat-tab-state-cache";
import type { TranscriptWindow } from "@/stores/chats/transcript-window";
import type { ChatMessage } from "@/stores/composer/chat-store";
import {
  BOT,
  CUT_AT,
  EPIC_ID,
  HOST,
  bubbleRow,
  cleanUpOldHistoryEnvironment,
  installOldHistoryEnvironment,
  proseRow,
  scene,
  sceneIdentity,
  settle,
  userRow,
} from "./chat-messages-old-history-helpers";
import { SceneProviders } from "./chat-messages-old-history-support";

vi.mock("@/hooks/pr/use-owner-pr-references", () => ({
  useOwnerPrItems: () => [],
}));

vi.mock("@/stores/epics/canvas/tile-instance-liveness", () => ({
  isEpicCanvasTileInstanceLive: () => true,
}));

vi.mock("@/components/chat/chat-message", () => ({
  ChatMessage: function MockChatMessage(props: {
    message: ChatMessage;
  }): ReactElement {
    return <div data-testid={`mock-message-${props.message.id}`}>body</div>;
  },
}));

let previousElementFromPoint: PropertyDescriptor | undefined;

function installVisibleGeometry(transcript: HTMLElement): void {
  Object.defineProperty(transcript, "getBoundingClientRect", {
    configurable: true,
    value: () => new DOMRect(0, 0, 800, 700),
  });
  for (const row of transcript.querySelectorAll<HTMLElement>(
    "[data-row-key]",
  )) {
    Object.defineProperty(row, "getBoundingClientRect", {
      configurable: true,
      value: () => new DOMRect(20, 100, 760, 80),
    });
    Object.defineProperty(row, "checkVisibility", {
      configurable: true,
      value: () => true,
    });
  }
  Object.defineProperty(document, "elementFromPoint", {
    configurable: true,
    value: () => {
      const openRowKey = transcript.dataset.openRow;
      if (openRowKey === undefined || openRowKey === "") return transcript;
      return (
        transcript.querySelector<HTMLElement>(
          `[data-row-key="${openRowKey}"]`,
        ) ?? transcript
      );
    },
  });
}

async function mountWithOpening(input: {
  readonly messages: readonly ChatMessage[];
  readonly transcriptWindow: TranscriptWindow;
  readonly openingPosition: OpeningChatPosition;
  readonly oldHistory?: ChatOldHistory | null;
  readonly heightCap?: number | null;
}): Promise<void> {
  warmEpic(EPIC_ID, [
    chatProjection(BOT, {
      title: "Bot",
      userId: "me",
      hostId: HOST,
      chatKind: "bot",
    }),
  ]);
  const handle = __getOpenEpicRegistryForTests().peek(EPIC_ID);
  if (handle === null) throw new Error("the task is not warm");
  handleHostIds.set(handle, HOST);
  const client = new QueryClient();
  const baseScene = {
    ...scene(input.oldHistory ?? null, input.messages),
    transcriptWindow: input.transcriptWindow,
    heightCap: input.heightCap ?? null,
    courierSkin: true,
  };
  render(
    <OpeningChatPositionContext value={input.openingPosition}>
      <SceneProviders client={client} handle={handle} scene={baseScene} />
    </OpeningChatPositionContext>,
  );
  await settle();
}

beforeEach(() => {
  previousElementFromPoint = Object.getOwnPropertyDescriptor(
    document,
    "elementFromPoint",
  );
  installOldHistoryEnvironment();
});

afterEach(() => {
  cleanup();
  cleanUpOldHistoryEnvironment();
  if (previousElementFromPoint === undefined) {
    Reflect.deleteProperty(document, "elementFromPoint");
  } else {
    Object.defineProperty(
      document,
      "elementFromPoint",
      previousElementFromPoint,
    );
  }
});

describe("ChatMessages opening paint gate with Courier-projected rows", () => {
  it("acknowledges the visible tail when a non-follow confirmed ordinal was dropped by Courier", async () => {
    const messages = [
      userRow(0, "Question", 100),
      proseRow(1, "Internal tool-only turn hidden by Courier", 200, false),
      bubbleRow(2, "Final visible reply", 300, false),
    ];
    const window = windowOf({
      rowCount: 3,
      skeleton: [
        skeletonEntry("message-0"),
        skeletonEntry("message-1"),
        skeletonEntry("message-2"),
      ],
      spans: [span(0, ["message-0", "message-1", "message-2"])],
      skeletonComplete: true,
      invalidated: false,
    });

    const holder: { probe: (() => HTMLElement | null) | null } = {
      probe: null,
    };
    await mountWithOpening({
      messages,
      transcriptWindow: window,
      openingPosition: {
        ordinal: 1,
        offset: 0,
        follow: false,
        onPaintWhen: (target) => {
          holder.probe = target;
          return () => {
            holder.probe = null;
          };
        },
      },
    });

    const transcript = screen.getByTestId("chat-transcript-container");
    installVisibleGeometry(transcript);
    expect(holder.probe).not.toBeNull();
    const paintedRow = holder.probe?.();
    expect(paintedRow?.dataset.rowKey).toBe("message-2");
  });

  it("falls back to the visible tail when saved free-scrolling state also pointed to the Courier-hidden row", async () => {
    const messages = [
      userRow(0, "Question", 100),
      proseRow(1, "Hidden by Courier", 200, false),
      bubbleRow(2, "Visible reply", 300, false),
    ];
    saveChatTabState({
      identity: sceneIdentity(null),
      mode: "free-scrolling",
      anchorMessageId: "message-1",
      anchorRowKey: "message-1",
      anchorIndex: 1,
      offset: 0,
    });
    const window = windowOf({
      rowCount: 3,
      skeleton: [
        skeletonEntry("message-0"),
        skeletonEntry("message-1"),
        skeletonEntry("message-2"),
      ],
      spans: [span(0, ["message-0", "message-1", "message-2"])],
      skeletonComplete: true,
      invalidated: false,
    });

    const holder: { probe: (() => HTMLElement | null) | null } = {
      probe: null,
    };
    await mountWithOpening({
      messages,
      transcriptWindow: window,
      openingPosition: {
        ordinal: 1,
        offset: 0,
        follow: false,
        onPaintWhen: (target) => {
          holder.probe = target;
          return () => {
            holder.probe = null;
          };
        },
      },
    });

    const transcript = screen.getByTestId("chat-transcript-container");
    installVisibleGeometry(transcript);
    expect(holder.probe?.()?.dataset.rowKey).toBe("message-2");
  });

  it("acknowledges the visible transcript when Courier projects out every hydrated row", async () => {
    const messages = [proseRow(0, "Only internal assistant turn", 100, false)];
    const window = windowOf({
      rowCount: 1,
      skeleton: [skeletonEntry("message-0")],
      spans: [span(0, ["message-0"])],
      skeletonComplete: true,
      invalidated: false,
    });

    const holder: { probe: (() => HTMLElement | null) | null } = {
      probe: null,
    };
    await mountWithOpening({
      messages,
      transcriptWindow: window,
      openingPosition: {
        ordinal: 0,
        offset: 0,
        follow: true,
        onPaintWhen: (target) => {
          holder.probe = target;
          return () => {
            holder.probe = null;
          };
        },
      },
    });

    const transcript = screen.getByTestId("chat-transcript-container");
    installVisibleGeometry(transcript);
    expect(holder.probe?.()).toBe(transcript);
  });

  it("still withholds acknowledgement and reports ordinal-mismatch when the confirmed ordinal is not yet covered by a hydrated span", async () => {
    const messages = [
      userRow(0, "Question", 100),
      bubbleRow(2, "Later reply", 300, false),
    ];
    const window = windowOf({
      rowCount: 3,
      skeleton: [
        skeletonEntry("message-0"),
        skeletonEntry("message-1"),
        skeletonEntry("message-2"),
      ],
      spans: [span(0, ["message-0"]), span(2, ["message-2"])],
      skeletonComplete: true,
      invalidated: false,
    });

    const holder: {
      probe: (() => HTMLElement | null) | null;
      diagnose: (() => AppLogFields) | null;
    } = { probe: null, diagnose: null };
    await mountWithOpening({
      messages,
      transcriptWindow: window,
      openingPosition: {
        ordinal: 1,
        offset: 0,
        follow: false,
        onPaintWhen: (target) => {
          holder.probe = target;
          return () => {
            holder.probe = null;
          };
        },
        registerPaintDiagnostic: (fn) => {
          holder.diagnose = fn;
          return () => {
            holder.diagnose = null;
          };
        },
      },
    });

    const transcript = screen.getByTestId("chat-transcript-container");
    installVisibleGeometry(transcript);
    expect(holder.probe?.()).toBeNull();
    let diagnostic: AppLogFields | null = null;
    act(() => {
      diagnostic = holder.diagnose?.() ?? null;
    });
    expect(diagnostic).toMatchObject({
      reason: "ordinal-mismatch",
      confirmedOrdinal: 1,
      rowOrdinal: 2,
      projectedOut: false,
      follow: false,
      courierSkin: true,
    });
  });

  it("acknowledges the visible fold row when opening on a closed old-history fold whose new history exceeds the slice budget", async () => {
    const oldCount = 6;
    const newCount = 24;
    const messages: ChatMessage[] = [];
    for (let index = 0; index < oldCount; index += 1) {
      messages.push(
        index % 2 === 0
          ? userRow(index, `Old prompt ${String(index)}`, 100 + index)
          : proseRow(index, `Old answer ${String(index)}`, 100 + index, false),
      );
    }
    messages.push(userRow(oldCount, "First message after fold", CUT_AT));
    for (let index = oldCount + 1; index < oldCount + newCount; index += 1) {
      messages.push(
        index % 2 === 0
          ? userRow(index, `New prompt ${String(index)}`, CUT_AT + index)
          : bubbleRow(
              index,
              `New reply ${String(index)}`,
              CUT_AT + index,
              false,
            ),
      );
    }
    const folded: ChatOldHistory = {
      version: 1,
      state: "folded",
      messageId: `message-${String(oldCount)}`,
      at: CUT_AT,
    };
    saveChatTabState({
      identity: sceneIdentity(null),
      mode: "free-scrolling",
      anchorMessageId: "message-2",
      anchorRowKey: "message-2",
      anchorIndex: 2,
      offset: 0,
    });
    const allIds = messages.map((message) => message.id);
    const window = windowOf({
      rowCount: allIds.length,
      skeleton: allIds.map((id) => skeletonEntry(id)),
      spans: [span(0, allIds)],
      skeletonComplete: true,
      invalidated: false,
    });

    const holder: { probe: (() => HTMLElement | null) | null } = {
      probe: null,
    };
    await mountWithOpening({
      messages,
      transcriptWindow: window,
      oldHistory: folded,
      heightCap: 1_500,
      openingPosition: {
        ordinal: 2,
        offset: 0,
        follow: false,
        onPaintWhen: (target) => {
          holder.probe = target;
          return () => {
            holder.probe = null;
          };
        },
      },
    });

    const transcript = screen.getByTestId("chat-transcript-container");
    const tailId = messages.at(-1)?.id ?? "";
    expect(transcript.querySelector(`[data-row-key="${tailId}"]`)).toBeNull();
    expect(transcript.dataset.openRow).toBe("old-history-fold");
    installVisibleGeometry(transcript);
    const paintedRow = holder.probe?.();
    expect(paintedRow?.dataset.rowKey).toBe("old-history-fold");
  });
});
