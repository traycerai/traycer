/**
 * Selection-preservation and split-pane focus isolation tests for the pane
 * opener's React-ranked list and controlled selection.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import userEvent from "@testing-library/user-event";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { readSyncItems } from "@/lib/commands/__tests__/source-test-utils";
import type { CommandContext, CommandItem } from "@/lib/commands/types";
import {
  resetOpenerFixture,
  searchInput,
  spies,
  type OpenTileArgs,
} from "./pane-opener-test-fixture";

type SelectionScenario =
  | "redirect-list"
  | "many-threads"
  | "split-rename-matching"
  | "split-rename-remaining"
  | "split-rename-empty";

const scenario = vi.hoisted(() => ({
  kind: "redirect-list" as SelectionScenario,
  parentLabel: "Release helper",
}));

function makeThreadItem(args: {
  readonly ctx: CommandContext;
  readonly id: string;
  readonly chatId: string;
  readonly label: string;
  readonly archived: boolean;
  readonly ownerLabel: string | null;
  readonly parentBotLabel: string;
  readonly parentBotId: string;
  readonly keywords: ReadonlyArray<string>;
}): CommandItem {
  const {
    ctx,
    id,
    chatId,
    label,
    archived,
    ownerLabel,
    parentBotLabel,
    parentBotId,
    keywords,
  } = args;
  return {
    id,
    label,
    description: null,
    keywords,
    group: "open",
    scope: "actions",
    shortcut: null,
    actionId: null,
    subpage: null,
    run: () => {
      spies.openedChat(label);
      spies.openTileIntoTargetGroup({
        tabId: ctx.activeTabId,
        groupId: ctx.targetGroupId,
      });
    },
    openerChatRow: {
      kind: "thread",
      chatId,
      taskId: null,
      appearance: null,
      ownerLabel,
      archived,
      activity: "idle",
      parentBot: {
        botChatId: parentBotId,
        appearance: null,
        label: parentBotLabel,
      },
    },
  };
}

function overrideThreadsSubpage(
  items: ReadonlyArray<CommandItem>,
  useItems: (ctx: CommandContext) => ReadonlyArray<CommandItem>,
): ReadonlyArray<CommandItem> {
  return items.map((item) => {
    if (item.subpage === null || item.subpage.id !== "open:threads") {
      return item;
    }
    return {
      ...item,
      subpage: {
        ...item.subpage,
        useItems,
      },
    };
  });
}

vi.mock("@/lib/commands/actions", async (importOriginal) => {
  const { spies: fixtureSpies } = await import("./pane-opener-test-fixture");
  return {
    ...(await importOriginal<typeof import("@/lib/commands/actions")>()),
    openTileIntoTargetGroup: (args: OpenTileArgs) =>
      fixtureSpies.openTileIntoTargetGroup(args),
  };
});

vi.mock("@/hooks/epic/use-epic-session-host-id", () => ({
  useEpicSessionHostId: () => "host-1",
}));

vi.mock("@/hooks/epic/use-deleted-artifacts-available", async () => {
  const { spies: fixtureSpies } = await import("./pane-opener-test-fixture");
  return {
    useDeletedArtifactsAvailable: () => fixtureSpies.deletedArtifactsAvailable,
  };
});

vi.mock("@/components/command-palette/command-palette-context", async () => {
  const { stubRouter: router } = await import("./pane-opener-test-fixture");
  return { useCommandPaletteRouter: () => router };
});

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
      if (scenario.kind === "redirect-list") {
        return overrideThreadsSubpage(base, (subCtx) => [
          makeThreadItem({
            ctx: subCtx,
            id: "open:chats:thread-rollout",
            chatId: "thread-rollout",
            label: "Staging rollout",
            archived: false,
            ownerLabel: null,
            parentBotLabel: "Docs writer",
            parentBotId: "bot-docs",
            keywords: ["Staging rollout", "Docs writer", "thread"],
          }),
          makeThreadItem({
            ctx: subCtx,
            id: "open:chats:cloud:teammate-1:cloud-question",
            chatId: "cloud-question",
            label: "Which quarter first?",
            archived: false,
            ownerLabel: "Teammate",
            parentBotLabel: "Roadmap helper",
            parentBotId: "cloud-roadmap",
            keywords: [
              "Which quarter first?",
              "Roadmap helper",
              "Teammate",
              "thread",
            ],
          }),
          makeThreadItem({
            ctx: subCtx,
            id: "open:chats:cloud:viewer-1:post-1",
            chatId: "post-1",
            label: "Incumbent",
            archived: false,
            ownerLabel: null,
            parentBotLabel: scenario.parentLabel,
            parentBotId: "bot-release",
            keywords: ["Incumbent", scenario.parentLabel, "thread"],
          }),
        ]);
      }
      if (scenario.kind === "many-threads") {
        return overrideThreadsSubpage(base, (subCtx) =>
          Array.from({ length: 20 }, (_, index) => {
            const suffix = String(index).padStart(2, "0");
            const label = `Ticket ${suffix}`;
            return makeThreadItem({
              ctx: subCtx,
              id: `open:chats:ticket-${suffix}`,
              chatId: `ticket-${suffix}`,
              label,
              archived: false,
              ownerLabel: null,
              parentBotLabel: scenario.parentLabel,
              parentBotId: "bot-release",
              keywords: [label, scenario.parentLabel, "thread"],
            });
          }),
        );
      }
      if (scenario.kind === "split-rename-matching") {
        return overrideThreadsSubpage(base, (subCtx) =>
          ["Alpha 0", "Alpha 1", "Alpha 2"].map((label, index) => {
            const parentBotLabel =
              index === 1 ? scenario.parentLabel : "Docs writer";
            const parentBotId = index === 1 ? "bot-release" : "bot-docs";
            return makeThreadItem({
              ctx: subCtx,
              id: `open:chats:alpha-${String(index)}`,
              chatId: `alpha-${String(index)}`,
              label,
              archived: false,
              ownerLabel: null,
              parentBotLabel,
              parentBotId,
              keywords: [label, parentBotLabel, "thread"],
            });
          }),
        );
      }
      if (scenario.kind === "split-rename-remaining") {
        return overrideThreadsSubpage(base, (subCtx) => [
          makeThreadItem({
            ctx: subCtx,
            id: "open:chats:handoff",
            chatId: "handoff",
            label: "Release helper handoff",
            archived: false,
            ownerLabel: null,
            parentBotLabel: "Docs writer",
            parentBotId: "bot-docs",
            keywords: ["Release helper handoff", "Docs writer", "thread"],
          }),
          makeThreadItem({
            ctx: subCtx,
            id: "open:chats:thread-notes",
            chatId: "thread-notes",
            label: "Changelog notes",
            archived: false,
            ownerLabel: null,
            parentBotLabel: scenario.parentLabel,
            parentBotId: "bot-release",
            keywords: ["Changelog notes", scenario.parentLabel, "thread"],
          }),
          makeThreadItem({
            ctx: subCtx,
            id: "open:chats:thread-closed",
            chatId: "thread-closed",
            label: "Closed thread",
            archived: true,
            ownerLabel: null,
            parentBotLabel: scenario.parentLabel,
            parentBotId: "bot-release",
            keywords: [
              "Closed thread",
              scenario.parentLabel,
              "archived",
              "thread",
            ],
          }),
        ]);
      }
      return overrideThreadsSubpage(base, (subCtx) => [
        makeThreadItem({
          ctx: subCtx,
          id: "open:chats:thread-notes",
          chatId: "thread-notes",
          label: "Changelog notes",
          archived: false,
          ownerLabel: null,
          parentBotLabel: scenario.parentLabel,
          parentBotId: "bot-release",
          keywords: ["Changelog notes", scenario.parentLabel, "thread"],
        }),
        makeThreadItem({
          ctx: subCtx,
          id: "open:chats:thread-closed",
          chatId: "thread-closed",
          label: "Closed thread",
          archived: true,
          ownerLabel: null,
          parentBotLabel: scenario.parentLabel,
          parentBotId: "bot-release",
          keywords: [
            "Closed thread",
            scenario.parentLabel,
            "archived",
            "thread",
          ],
        }),
      ]);
    },
  };
});

import { PaneOpener } from "@/components/epic-canvas/canvas/pane-opener";
import { resetPaneOpenerFocusForTests } from "@/lib/canvas/focus-pane-opener";

afterEach(() => {
  cleanup();
  resetPaneOpenerFocusForTests();
  resetOpenerFixture();
  scenario.kind = "redirect-list";
  scenario.parentLabel = "Release helper";
  vi.useRealTimers();
  vi.clearAllMocks();
});

describe("PaneOpener selection survival across live parent bot updates", () => {
  it("keeps a keyboard-navigated thread selected when its parent bot label changes", async () => {
    scenario.kind = "redirect-list";
    const { rerender } = render(
      <PaneOpener
        epicId="epic-1"
        tabId="tab-sel-redirect"
        groupId="group-sel-redirect"
        active
      />,
    );

    fireEvent.click(screen.getByRole("option", { name: "Threads" }));
    fireEvent.change(searchInput(), { target: { value: "st" } });
    fireEvent.keyDown(searchInput(), { key: "Home" });
    fireEvent.keyDown(searchInput(), { key: "ArrowDown" });
    fireEvent.keyDown(searchInput(), { key: "ArrowDown" });

    await waitFor(() => {
      const incumbent = screen.getByRole("option", { name: /Incumbent/ });
      expect(incumbent.getAttribute("aria-selected")).toBe("true");
      expect(incumbent.textContent).toContain("Release helper");
    });

    scenario.parentLabel = "Zyzzbot";
    rerender(
      <PaneOpener
        epicId="epic-1"
        tabId="tab-sel-redirect"
        groupId="group-sel-redirect"
        active
      />,
    );

    await waitFor(() => {
      const incumbent = screen.getByRole("option", { name: /Incumbent/ });
      expect(incumbent.textContent).toContain("Zyzzbot");
      expect(incumbent.getAttribute("aria-selected")).toBe("true");
      expect(incumbent.id).not.toBe("");
      expect(searchInput().getAttribute("aria-activedescendant")).toBe(
        incumbent.id,
      );
    });

    fireEvent.keyDown(searchInput(), { key: "Enter" });
    expect(spies.openedChat).toHaveBeenCalledExactlyOnceWith("Incumbent");
  });

  it("keeps the last thread selected after End when its parent bot is renamed", async () => {
    scenario.kind = "many-threads";
    const { rerender } = render(
      <PaneOpener
        epicId="epic-1"
        tabId="tab-sel-many"
        groupId="group-sel-many"
        active
      />,
    );

    fireEvent.click(screen.getByRole("option", { name: "Threads" }));
    fireEvent.change(searchInput(), { target: { value: "ticket" } });
    fireEvent.keyDown(searchInput(), { key: "End" });

    await waitFor(() => {
      const last = screen.getByRole("option", { name: /^Ticket 19/ });
      expect(last.getAttribute("aria-selected")).toBe("true");
    });

    scenario.parentLabel = "Support desk";
    rerender(
      <PaneOpener
        epicId="epic-1"
        tabId="tab-sel-many"
        groupId="group-sel-many"
        active
      />,
    );

    await waitFor(() => {
      const last = screen.getByRole("option", { name: /^Ticket 19/ });
      expect(last.textContent).toContain("Support desk");
      expect(last.getAttribute("aria-selected")).toBe("true");
    });

    fireEvent.keyDown(searchInput(), { key: "Enter" });
    expect(spies.openedChat).toHaveBeenCalledExactlyOnceWith("Ticket 19");
  });
});

describe("PaneOpener live parent rename in an inactive split", () => {
  it("never steals focus from the active split when the inactive split's selected row still matches", async () => {
    scenario.kind = "split-rename-matching";
    const user = userEvent.setup();
    const { rerender } = render(
      <>
        <PaneOpener epicId="epic-1" tabId="tab-a" groupId="pane-a" active />
        <PaneOpener
          epicId="epic-1"
          tabId="tab-b"
          groupId="pane-b"
          active={false}
        />
      </>,
    );

    const [paneA, paneB] = screen.getAllByTestId("pane-opener");
    const inputA = within(paneA).getByRole<HTMLInputElement>("combobox");
    const inputB = within(paneB).getByRole<HTMLInputElement>("combobox");

    inputB.focus();
    fireEvent.click(within(paneB).getByRole("option", { name: "Threads" }));
    fireEvent.change(inputB, { target: { value: "alpha" } });
    fireEvent.keyDown(inputB, { key: "ArrowDown" });
    await waitFor(() => {
      expect(
        within(paneB)
          .getByRole("option", { name: /^Alpha 1/ })
          .getAttribute("aria-selected"),
      ).toBe("true");
    });

    inputA.focus();
    await user.keyboard("file");
    expect(document.activeElement).toBe(inputA);

    scenario.parentLabel = "Support desk";
    rerender(
      <>
        <PaneOpener epicId="epic-1" tabId="tab-a" groupId="pane-a" active />
        <PaneOpener
          epicId="epic-1"
          tabId="tab-b"
          groupId="pane-b"
          active={false}
        />
      </>,
    );

    await user.keyboard("s");

    expect(document.activeElement).toBe(inputA);
    expect(inputA.value).toBe("files");
    expect(inputB.value).toBe("alpha");
    const rowInB = within(paneB).getByRole("option", { name: /^Alpha 1/ });
    expect(rowInB.textContent).toContain("Support desk");
    expect(rowInB.getAttribute("aria-selected")).toBe("true");
  });

  it("moves an inactive split's selection to the first remaining row without stealing focus when its selected row stops matching", async () => {
    scenario.kind = "split-rename-remaining";
    const user = userEvent.setup();
    const { rerender } = render(
      <>
        <PaneOpener epicId="epic-1" tabId="tab-a" groupId="pane-a" active />
        <PaneOpener
          epicId="epic-1"
          tabId="tab-b"
          groupId="pane-b"
          active={false}
        />
      </>,
    );

    const [paneA, paneB] = screen.getAllByTestId("pane-opener");
    const inputA = within(paneA).getByRole<HTMLInputElement>("combobox");
    const inputB = within(paneB).getByRole<HTMLInputElement>("combobox");

    inputB.focus();
    fireEvent.click(within(paneB).getByRole("option", { name: "Threads" }));
    fireEvent.change(inputB, { target: { value: "Release helper" } });
    fireEvent.keyDown(inputB, { key: "ArrowDown" });
    fireEvent.keyDown(inputB, { key: "ArrowDown" });
    await waitFor(() => {
      expect(
        within(paneB)
          .getByRole("option", { name: /^Closed thread/ })
          .getAttribute("aria-selected"),
      ).toBe("true");
    });

    inputA.focus();
    await user.keyboard("file");
    expect(document.activeElement).toBe(inputA);

    scenario.parentLabel = "Support desk";
    rerender(
      <>
        <PaneOpener epicId="epic-1" tabId="tab-a" groupId="pane-a" active />
        <PaneOpener
          epicId="epic-1"
          tabId="tab-b"
          groupId="pane-b"
          active={false}
        />
      </>,
    );

    await user.keyboard("s");

    expect(document.activeElement).toBe(inputA);
    expect(inputA.value).toBe("files");
    expect(inputB.value).toBe("Release helper");
    expect(
      within(paneB).queryByRole("option", { name: /^Closed thread/ }),
    ).toBeNull();
    expect(
      within(paneB)
        .getByRole("option", { name: /^Release helper handoff/ })
        .getAttribute("aria-selected"),
    ).toBe("true");
  });

  it("clears an inactive split's selection to no matches without stealing focus when all its rows stop matching", async () => {
    scenario.kind = "split-rename-empty";
    const user = userEvent.setup();
    const { rerender } = render(
      <>
        <PaneOpener epicId="epic-1" tabId="tab-a" groupId="pane-a" active />
        <PaneOpener
          epicId="epic-1"
          tabId="tab-b"
          groupId="pane-b"
          active={false}
        />
      </>,
    );

    const [paneA, paneB] = screen.getAllByTestId("pane-opener");
    const inputA = within(paneA).getByRole<HTMLInputElement>("combobox");
    const inputB = within(paneB).getByRole<HTMLInputElement>("combobox");

    inputB.focus();
    fireEvent.click(within(paneB).getByRole("option", { name: "Threads" }));
    fireEvent.change(inputB, { target: { value: "Release helper" } });
    fireEvent.keyDown(inputB, { key: "ArrowDown" });
    await waitFor(() => {
      expect(
        within(paneB)
          .getByRole("option", { name: /^Closed thread/ })
          .getAttribute("aria-selected"),
      ).toBe("true");
    });

    inputA.focus();
    await user.keyboard("file");
    expect(document.activeElement).toBe(inputA);

    scenario.parentLabel = "Support desk";
    rerender(
      <>
        <PaneOpener epicId="epic-1" tabId="tab-a" groupId="pane-a" active />
        <PaneOpener
          epicId="epic-1"
          tabId="tab-b"
          groupId="pane-b"
          active={false}
        />
      </>,
    );

    await user.keyboard("s");

    expect(document.activeElement).toBe(inputA);
    expect(inputA.value).toBe("files");
    expect(inputB.value).toBe("Release helper");
    expect(within(paneB).getByText("No matches")).not.toBeNull();
    expect(within(paneB).queryAllByRole("option")).toEqual([]);
  });
});
