/**
 * Regression tests for keeping chat loading/error notices visible while
 * filtering and including working activity in chat option accessible names.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  beginChatLiveMove,
  resetChatLiveMovesForTests,
} from "@/lib/chats/chat-live-move-state";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { readSyncItems } from "@/lib/commands/__tests__/source-test-utils";
import type { CommandContext, CommandItem } from "@/lib/commands/types";
import { resetOpenerFixture, searchInput } from "./pane-opener-test-fixture";

type StatusKind = "loading" | "error" | "empty";

const state = vi.hoisted<{
  threadsStatus: StatusKind | null;
}>(() => ({
  threadsStatus: null,
}));

function statusNoticeItem(
  id: string,
  label: string,
  statusNotice: StatusKind,
): CommandItem {
  return {
    id,
    label,
    description: null,
    keywords: [],
    group: "open",
    scope: "actions",
    shortcut: null,
    actionId: null,
    subpage: null,
    disabled: true,
    statusNotice,
    run: () => undefined,
  };
}

function threadRow(args: {
  readonly id: string;
  readonly label: string;
  readonly parentBotLabel: string;
  readonly activity: "idle" | "turn" | "background";
}): CommandItem {
  return {
    id: `open:chats:${args.id}`,
    label: args.label,
    description: null,
    keywords: [args.label, args.parentBotLabel, "thread"],
    group: "open",
    scope: "actions",
    shortcut: null,
    actionId: null,
    subpage: null,
    run: () => undefined,
    openerChatRow: {
      kind: "thread",
      chatId: args.id,
      taskId: "epic-1",
      appearance: null,
      ownerLabel: null,
      archived: false,
      activity: args.activity,
      parentBot: {
        botChatId: "bot-release",
        appearance: null,
        label: args.parentBotLabel,
      },
    },
  };
}

function threadsNotice(kind: StatusKind): CommandItem {
  if (kind === "loading") {
    return statusNoticeItem("open:threads:loading", "Loading threads…", kind);
  }
  if (kind === "error") {
    return statusNoticeItem(
      "open:threads:error",
      "Couldn’t load threads.",
      kind,
    );
  }
  return statusNoticeItem("open:threads:empty", "No threads yet.", kind);
}

vi.mock("@/hooks/epic/use-epic-session-host-id", () => ({
  useEpicSessionHostId: () => "host-1",
}));

vi.mock("@/hooks/epic/use-deleted-artifacts-available", () => ({
  useDeletedArtifactsAvailable: () => false,
}));

vi.mock("@/components/command-palette/command-palette-context", async () => {
  const { stubRouter: router } = await import("./pane-opener-test-fixture");
  return { useCommandPaletteRouter: () => router };
});

function overrideSubpages(
  items: ReadonlyArray<CommandItem>,
  bySubpageId: Readonly<
    Record<string, (ctx: CommandContext) => ReadonlyArray<CommandItem>>
  >,
): ReadonlyArray<CommandItem> {
  return items.map((item) => {
    if (item.subpage === null) return item;
    const useItems = Object.hasOwn(bySubpageId, item.subpage.id)
      ? bySubpageId[item.subpage.id]
      : undefined;
    if (useItems === undefined) return item;
    return {
      ...item,
      subpage: {
        ...item.subpage,
        useItems,
      },
    };
  });
}

vi.mock("@/lib/commands/registry", async () => {
  const { openSource } = await vi.importActual<
    typeof import("@/lib/commands/sources/open.source")
  >("@/lib/commands/sources/open.source");
  const { stubOpenerRoot } = await import("./pane-opener-test-fixture");
  return {
    getOpenerItems: (ctx: CommandContext): ReadonlyArray<CommandItem> => {
      const base = stubOpenerRoot(
        readSyncItems(openSource.getItems(ctx)),
        "stub",
      );
      return overrideSubpages(base, {
        "open:threads": () => {
          if (state.threadsStatus !== null) {
            return [threadsNotice(state.threadsStatus)];
          }
          return [
            threadRow({
              id: "t-idle",
              label: "Changelog notes",
              parentBotLabel: "Release helper",
              activity: "idle",
            }),
            threadRow({
              id: "t-turn",
              label: "Live deploy",
              parentBotLabel: "Release helper",
              activity: "turn",
            }),
            threadRow({
              id: "t-bg",
              label: "Nightly sync",
              parentBotLabel: "Release helper",
              activity: "background",
            }),
          ];
        },
      });
    },
  };
});

import { PaneOpener } from "@/components/epic-canvas/canvas/pane-opener";
import { resetPaneOpenerFocusForTests } from "@/lib/canvas/focus-pane-opener";

afterEach(() => {
  cleanup();
  resetChatLiveMovesForTests();
  resetPaneOpenerFocusForTests();
  resetOpenerFixture();
  state.threadsStatus = null;
});

function renderOpener(tabId: string) {
  return render(
    <PaneOpener
      epicId="epic-1"
      tabId={tabId}
      groupId={`group-${tabId}`}
      active
    />,
  );
}

describe("PaneOpener loading and error notices while filtering", () => {
  it("keeps loading and error notices visible on Threads while filtering until settled empty", () => {
    state.threadsStatus = "loading";
    const { rerender } = renderOpener("tab-threads-notices");
    fireEvent.click(screen.getByRole("option", { name: "Threads" }));

    fireEvent.change(searchInput(), { target: { value: "maple" } });
    expect(screen.getByText("Loading threads…")).not.toBeNull();
    expect(screen.queryByText("No matches")).toBeNull();

    state.threadsStatus = "error";
    rerender(
      <PaneOpener
        epicId="epic-1"
        tabId="tab-threads-notices"
        groupId="group-tab-threads-notices"
        active
      />,
    );
    expect(screen.getByText("Couldn’t load threads.")).not.toBeNull();
    expect(screen.queryByText("No matches")).toBeNull();

    state.threadsStatus = "empty";
    rerender(
      <PaneOpener
        epicId="epic-1"
        tabId="tab-threads-notices"
        groupId="group-tab-threads-notices"
        active
      />,
    );
    expect(screen.getByText("No matches")).not.toBeNull();
    expect(screen.queryByText("Loading threads…")).toBeNull();
    expect(screen.queryByText("Couldn’t load threads.")).toBeNull();
  });
});

describe("PaneOpener working chat accessible names", () => {
  it("names only the moving thread as Moving in the option and its spinner", () => {
    beginChatLiveMove({
      epicId: "epic-1",
      chatId: "t-idle",
      sourceHostId: "source",
      targetHostId: "destination",
      targetLabel: null,
      carriedMessages: null,
      carriedTranscriptWindow: null,
      retry: null,
    });
    renderOpener("tab-moving");
    fireEvent.click(screen.getByRole("option", { name: "Threads" }));
    expect(
      screen
        .getByRole("option", {
          name: "Changelog notes · Release helper · Moving",
        })
        .contains(screen.getByRole("status", { name: "Moving" })),
    ).toBe(true);
    expect(
      screen.getByRole("option", {
        name: "Live deploy · Release helper · Working",
      }),
    ).not.toBeNull();
  });

  it("names turn and background threads with their activity on Threads and leaves idle threads unchanged", () => {
    renderOpener("tab-thread-names");
    fireEvent.click(screen.getByRole("option", { name: "Threads" }));

    expect(
      screen.getByRole("option", {
        name: "Changelog notes · Release helper",
      }),
    ).not.toBeNull();
    expect(
      screen.getByRole("option", {
        name: "Live deploy · Release helper · Working",
      }),
    ).not.toBeNull();
    expect(
      screen.getByRole("option", {
        name: "Nightly sync · Release helper · Working in background",
      }),
    ).not.toBeNull();
    expect(
      screen
        .getAllByRole("status")
        .map((status) => status.getAttribute("aria-label")),
    ).toEqual(["Working", "Working in background"]);
  });

  it("names turn and background threads with their activity in root deep search", () => {
    renderOpener("tab-root-names");

    fireEvent.change(searchInput(), { target: { value: "Release helper" } });

    expect(
      screen.getByRole("option", {
        name: "Threads → Changelog notes · Release helper",
      }),
    ).not.toBeNull();
    expect(
      screen.getByRole("option", {
        name: "Threads → Live deploy · Release helper · Working",
      }),
    ).not.toBeNull();
    expect(
      screen.getByRole("option", {
        name: "Threads → Nightly sync · Release helper · Working in background",
      }),
    ).not.toBeNull();
  });
});
