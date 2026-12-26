/**
 * Regression suite for the pane opener's filtering, ranking, split-pane focus,
 * browser empty-state parity, and whitespace-only root query contracts.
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
import { Command, CommandInput, CommandList } from "@/components/ui/command";
import { SubpageView } from "@/components/command-palette/palette-cmdk";
import { paletteFilter } from "@/components/command-palette/palette-cmdk-controller";
import { readSyncItems } from "@/lib/commands/__tests__/source-test-utils";
import type {
  CommandContext,
  CommandItem,
  CommandSubpage,
} from "@/lib/commands/types";
import {
  resetOpenerFixture,
  searchInput,
  spies,
  stubRouter,
  type OpenTileArgs,
} from "./pane-opener-test-fixture";

type RegressionScenario =
  | "default"
  | "redirect"
  | "backspace-threads"
  | "backspace-root";

const scenario = vi.hoisted(() => ({
  kind: "default" as RegressionScenario,
  incumbentParentLabel: "Release helper",
}));

function makeChatItem(args: {
  readonly ctx: CommandContext;
  readonly id: string;
  readonly chatId: string;
  readonly label: string;
  readonly kind: "thread" | "worker";
  readonly archived: boolean;
  readonly ownerLabel: string | null;
  readonly parentBotLabel: string | null;
  readonly parentBotId: string | null;
  readonly keywords: ReadonlyArray<string>;
  readonly activity: "idle" | "turn";
}): CommandItem {
  const {
    ctx,
    id,
    chatId,
    label,
    kind,
    archived,
    ownerLabel,
    parentBotLabel,
    parentBotId,
    keywords,
    activity,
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
      kind,
      chatId,
      taskId: null,
      appearance: null,
      ownerLabel,
      archived,
      activity,
      parentBot:
        parentBotLabel === null
          ? null
          : {
              botChatId: parentBotId,
              appearance: null,
              label: parentBotLabel,
            },
    },
    ...(kind === "worker"
      ? {
          agentTreeRow: {
            nodeId: chatId,
            depth: 0,
            ancestorIds: [],
            hasChildren: false,
            activity,
          },
        }
      : {}),
  };
}

function overrideSubpageItems(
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
      if (scenario.kind === "redirect") {
        return overrideSubpageItems(base, {
          "open:threads": (subCtx) => [
            makeChatItem({
              ctx: subCtx,
              id: "open:chats:cloud:viewer-1:post-1",
              chatId: "post-1",
              label: "Incumbent",
              kind: "thread",
              archived: false,
              ownerLabel: null,
              parentBotLabel: scenario.incumbentParentLabel,
              parentBotId: "bot-release",
              keywords: ["Incumbent", scenario.incumbentParentLabel, "thread"],
              activity: "idle",
            }),
          ],
        });
      }
      if (scenario.kind === "backspace-threads") {
        return overrideSubpageItems(base, {
          "open:threads": (subCtx) => [
            makeChatItem({
              ctx: subCtx,
              id: "open:chats:cloud:teammate-1:cloud-question",
              chatId: "cloud-question",
              label: "Which quarter first?",
              kind: "thread",
              archived: false,
              ownerLabel: "Teammate",
              parentBotLabel: "Roadmap helper",
              parentBotId: "cloud-roadmap",
              keywords: [
                "Which quarter first?",
                "Roadmap helper",
                "Teammate",
                "the host",
                "thread",
              ],
              activity: "idle",
            }),
            makeChatItem({
              ctx: subCtx,
              id: "open:chats:thread-closed",
              chatId: "thread-closed",
              label: "Closed thread",
              kind: "thread",
              archived: true,
              ownerLabel: null,
              parentBotLabel: "Release helper",
              parentBotId: "bot-release",
              keywords: [
                "Closed thread",
                "Release helper",
                "archived",
                "thread",
              ],
              activity: "idle",
            }),
          ],
        });
      }
      if (scenario.kind === "backspace-root") {
        return overrideSubpageItems(base, {
          "open:threads": (subCtx) => [
            makeChatItem({
              ctx: subCtx,
              id: "open:chats:thread-rollout",
              chatId: "thread-rollout",
              label: "Staging rollout",
              kind: "thread",
              archived: false,
              ownerLabel: null,
              parentBotLabel: "Docs writer",
              parentBotId: "bot-docs",
              keywords: [
                "Staging rollout",
                "Docs writer",
                "the host",
                "thread",
              ],
              activity: "idle",
            }),
          ],
          "open:agents": (subCtx) => [
            makeChatItem({
              ctx: subCtx,
              id: "open:chats:worker-running",
              chatId: "worker-running",
              label: "Running worker",
              kind: "worker",
              archived: false,
              ownerLabel: null,
              parentBotLabel: null,
              parentBotId: null,
              keywords: ["Running worker", "worker"],
              activity: "turn",
            }),
          ],
        });
      }
      return base;
    },
  };
});

import { PaneOpener } from "@/components/epic-canvas/canvas/pane-opener";
import { resetPaneOpenerFocusForTests } from "@/lib/canvas/focus-pane-opener";

afterEach(() => {
  cleanup();
  resetPaneOpenerFocusForTests();
  resetOpenerFixture();
  scenario.kind = "default";
  scenario.incumbentParentLabel = "Release helper";
  vi.useRealTimers();
  vi.clearAllMocks();
});

describe("PaneOpener delayed parent-bot keyword updates while filtering", () => {
  it("re-indexes a thread's parent bot keywords on Threads when the parent label updates mid-filter", async () => {
    scenario.kind = "redirect";
    const { rerender } = render(
      <PaneOpener
        epicId="epic-1"
        tabId="tab-redirect-a"
        groupId="group-a"
        active
      />,
    );
    fireEvent.click(screen.getByRole("option", { name: "Threads" }));
    fireEvent.change(searchInput(), { target: { value: "Incumbent" } });
    expect(
      screen.getByRole("option", { name: /Incumbent/ }).textContent,
    ).toContain("Release helper");

    scenario.incumbentParentLabel = "Zyzzbot";
    rerender(
      <PaneOpener
        epicId="epic-1"
        tabId="tab-redirect-a"
        groupId="group-a"
        active
      />,
    );
    expect(
      screen.getByRole("option", { name: /Incumbent/ }).textContent,
    ).toContain("Zyzzbot");

    fireEvent.change(searchInput(), { target: { value: "Zyzzbot" } });
    await waitFor(() => {
      const match = screen.getByRole("option", { name: /Incumbent/ });
      expect(match.getAttribute("aria-selected")).toBe("true");
      expect(match.id).not.toBe("");
      expect(searchInput().getAttribute("aria-activedescendant")).toBe(
        match.id,
      );
    });
    fireEvent.keyDown(searchInput(), { key: "Enter" });
    expect(spies.openedChat).toHaveBeenCalledExactlyOnceWith("Incumbent");

    spies.openedChat.mockClear();
    fireEvent.change(searchInput(), { target: { value: "Release helper" } });
    expect(screen.queryByRole("option", { name: /Incumbent/ })).toBeNull();
    fireEvent.keyDown(searchInput(), { key: "Enter" });
    expect(spies.openedChat).not.toHaveBeenCalled();
  });

  it("surfaces a thread on Threads when its parent bot updates while already filtering for the new parent", async () => {
    scenario.kind = "redirect";
    const { rerender } = render(
      <PaneOpener
        epicId="epic-1"
        tabId="tab-redirect-b"
        groupId="group-b"
        active
      />,
    );
    fireEvent.click(screen.getByRole("option", { name: "Threads" }));
    fireEvent.change(searchInput(), { target: { value: "Zyzzbot" } });
    expect(screen.getByText("No matches")).not.toBeNull();

    scenario.incumbentParentLabel = "Zyzzbot";
    rerender(
      <PaneOpener
        epicId="epic-1"
        tabId="tab-redirect-b"
        groupId="group-b"
        active
      />,
    );

    await waitFor(() => {
      expect(screen.queryByText("No matches")).toBeNull();
      const match = screen.getByRole("option", { name: /Incumbent/ });
      expect(match.getAttribute("aria-selected")).toBe("true");
    });
  });

  it("re-indexes a thread's parent bot keywords in root deep search when the parent updates mid-filter", async () => {
    scenario.kind = "redirect";
    const { rerender } = render(
      <PaneOpener
        epicId="epic-1"
        tabId="tab-redirect-c"
        groupId="group-c"
        active
      />,
    );
    fireEvent.change(searchInput(), { target: { value: "Incumbent" } });
    expect(
      screen.getByRole("option", { name: /^Threads → Incumbent/ }),
    ).not.toBeNull();

    scenario.incumbentParentLabel = "Zyzzbot";
    rerender(
      <PaneOpener
        epicId="epic-1"
        tabId="tab-redirect-c"
        groupId="group-c"
        active
      />,
    );

    fireEvent.change(searchInput(), { target: { value: "Zyzzbot" } });
    await waitFor(() => {
      const match = screen.getByRole("option", {
        name: /^Threads → Incumbent/,
      });
      expect(match.getAttribute("aria-selected")).toBe("true");
    });
    fireEvent.keyDown(searchInput(), { key: "Enter" });
    expect(spies.openedChat).toHaveBeenCalledExactlyOnceWith("Incumbent");

    spies.openedChat.mockClear();
    fireEvent.change(searchInput(), { target: { value: "Release helper" } });
    expect(
      screen.queryByRole("option", { name: /^Threads → Incumbent/ }),
    ).toBeNull();
  });
});

describe("PaneOpener recovery from zero hits re-ranks before selecting", () => {
  it("selects the top-ranked thread on Threads after backspacing from zero hits", async () => {
    scenario.kind = "backspace-threads";
    render(
      <PaneOpener
        epicId="epic-1"
        tabId="tab-bs-threads"
        groupId="group-bs-threads"
        active
      />,
    );
    fireEvent.click(screen.getByRole("option", { name: "Threads" }));

    fireEvent.change(searchInput(), { target: { value: "closedx" } });
    expect(screen.getByText("No matches")).not.toBeNull();

    fireEvent.change(searchInput(), { target: { value: "closed" } });
    await waitFor(() => {
      const options = screen.getAllByRole("option");
      expect(options[0]?.textContent).toContain("Closed thread");
      expect(options[0]?.getAttribute("aria-selected")).toBe("true");
      expect(options[0]?.id ?? "").not.toBe("");
      expect(searchInput().getAttribute("aria-activedescendant")).toBe(
        options[0]?.id,
      );
    });

    fireEvent.keyDown(searchInput(), { key: "Enter" });
    expect(spies.openedChat).toHaveBeenCalledExactlyOnceWith("Closed thread");
  });

  it("selects the top-ranked worker at root after backspacing from zero hits", async () => {
    scenario.kind = "backspace-root";
    render(
      <PaneOpener
        epicId="epic-1"
        tabId="tab-bs-root"
        groupId="group-bs-root"
        active
      />,
    );

    fireEvent.change(searchInput(), { target: { value: "agents runningx" } });
    expect(screen.getByText("No matches")).not.toBeNull();

    fireEvent.change(searchInput(), { target: { value: "agents running" } });
    await waitFor(() => {
      const options = screen.getAllByRole("option");
      expect(options[0]?.getAttribute("aria-label")).toMatch(
        /^Workers → Running worker/,
      );
      expect(options[0]?.getAttribute("aria-selected")).toBe("true");
    });

    fireEvent.keyDown(searchInput(), { key: "Enter" });
    expect(spies.openedChat).toHaveBeenCalledExactlyOnceWith("Running worker");
  });
});

describe("PaneOpener inactive split hover isolation", () => {
  it("keeps focus and typing in the active split when hovering an option in an inactive split", async () => {
    const user = userEvent.setup();
    render(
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
    inputA.focus();
    await user.keyboard("fil");
    expect(document.activeElement).toBe(inputA);

    await user.hover(
      within(paneB).getByRole("option", { name: "Worker office" }),
    );
    await user.keyboard("e");

    expect(document.activeElement).toBe(inputA);
    expect(inputA.value).toBe("file");
    expect(inputB.value).toBe("");
  });
});

describe("Browser sub-page emptySearchMessage parity", () => {
  const browserSubpage: CommandSubpage = {
    id: "open:browser",
    title: "Browser",
    useItems: () => [
      {
        id: "open:browser:new",
        label: "New browser tab",
        description: null,
        keywords: ["browser", "tab"],
        group: "open",
        scope: "actions",
        shortcut: null,
        actionId: null,
        subpage: null,
        run: () => undefined,
      },
      {
        id: "open:browser:tab-1",
        label: "Docs",
        description: null,
        keywords: ["docs"],
        group: "open",
        scope: "actions",
        shortcut: null,
        actionId: null,
        subpage: null,
        run: () => undefined,
      },
    ],
  };

  const ctx: CommandContext = {
    pathname: "/",
    router: stubRouter,
    activeTabId: "tab-browser",
    activeEpicId: "epic-1",
    focusedComposerKind: null,
    targetGroupId: "group-browser",
  };

  it('renders "No matches" when emptySearchMessage is provided and omits it when not', () => {
    const onSelect = vi.fn<(item: CommandItem) => void>();
    render(
      <Command filter={paletteFilter} label="Browser">
        <CommandInput placeholder="Browser" />
        <CommandList>
          <SubpageView
            subpage={browserSubpage}
            ctx={ctx}
            onSelect={onSelect}
            emptySearchMessage="No matches"
          />
        </CommandList>
      </Command>,
    );
    fireEvent.change(screen.getByRole("combobox"), {
      target: { value: "zzzznomatch" },
    });
    expect(screen.getByText("No matches")).not.toBeNull();

    cleanup();

    render(
      <Command filter={paletteFilter} label="Browser">
        <CommandInput placeholder="Browser" />
        <CommandList>
          <SubpageView subpage={browserSubpage} ctx={ctx} onSelect={onSelect} />
        </CommandList>
      </Command>,
    );
    fireEvent.change(screen.getByRole("combobox"), {
      target: { value: "zzzznomatch" },
    });
    expect(screen.queryByText("No matches")).toBeNull();
  });
});

describe("PaneOpener whitespace-only root query", () => {
  it("keeps the full categorized root grid unfiltered for a whitespace-only query", () => {
    render(
      <PaneOpener epicId="epic-1" tabId="tab-ws" groupId="group-ws" active />,
    );

    fireEvent.change(searchInput(), { target: { value: "        " } });

    expect(
      screen
        .getByTestId("pane-opener")
        .querySelector('[data-opener-layout="grid"]'),
    ).not.toBeNull();
    expect(
      screen.getAllByRole("option").map((option) => option.textContent),
    ).toEqual([
      "Bots",
      "Threads",
      "Workers",
      "Worker office",
      "Bots in 3D",
      "Files",
      "Diff",
      "Artifacts",
      "Terminals",
      "Browser",
      "Text search",
      "Mobile simulators",
    ]);
  });
});
