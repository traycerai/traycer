import { vi } from "vitest";
import { fireEvent, screen } from "@testing-library/react";
import type { KeybindingRouter } from "@/lib/keybindings/dispatch";
import type {
  CommandContext,
  CommandItem,
  CommandSubpage,
} from "@/lib/commands/types";

export interface OpenTileArgs {
  readonly tabId: string | null;
  readonly groupId: string | null;
  readonly dedupe?: boolean;
  readonly ref?: { readonly name: string; readonly epicId?: string };
}

export const spies = {
  deletedArtifactsAvailable: false,
  newBot: vi.fn<() => void>(),
  openedChat: vi.fn<(label: string) => void>(),
  openTileIntoTargetGroup: vi.fn<(args: OpenTileArgs) => void>(),
};

export const stubRouter: KeybindingRouter = {
  getPathname: () => "/",
  navigateHome: () => undefined,
  navigateSettings: () => undefined,
  navigateToEpic: () => undefined,
  navigateToEpicTab: () => undefined,
  navigateToEpicList: () => undefined,
  navigateSettingsSection: () => undefined,
  navigateToTabIntent: () => undefined,
  goBack: () => undefined,
  goForward: () => undefined,
  isHistoryNavAvailable: () => false,
  canGoBack: () => false,
  canGoForward: () => false,
};

/**
 * Which rows the category pages list. "stub": plain leaves. "rich": rows
 * carrying the chat metadata the real Bots and Threads views read,
 * active and archived. "sparse": Bots with one active and one archived row.
 */
export type ChatRowsMode = "stub" | "rich" | "sparse";

// Real category pages read live host data; the grid under test is the root, so
// each page keeps its real id and title and lists leaves that open into the
// invoking pane.
const stubRowsBySubpage = new Map<string, ReadonlyArray<CommandItem>>();
function stubLeaf(ctx: CommandContext, id: string, label: string): CommandItem {
  return {
    id,
    label,
    description: null,
    keywords: [label],
    group: "open",
    scope: "actions",
    shortcut: null,
    actionId: null,
    subpage: null,
    run: () =>
      spies.openTileIntoTargetGroup({
        tabId: ctx.activeTabId,
        groupId: ctx.targetGroupId,
      }),
  };
}

function isChatSubpageId(id: string): boolean {
  return id === "open:bots" || id === "open:threads";
}

function chatRow(
  ctx: CommandContext,
  label: string,
  meta: {
    readonly kind: "bot" | "thread";
    readonly archived: boolean;
    readonly parentBot: string | null;
  },
): CommandItem {
  const id = `open:chats:${label.toLowerCase().replaceAll(" ", "-")}`;
  return {
    ...stubLeaf(ctx, id, label),
    run: () => {
      spies.openedChat(label);
      spies.openTileIntoTargetGroup({
        tabId: ctx.activeTabId,
        groupId: ctx.targetGroupId,
      });
    },
    openerChatRow: {
      kind: meta.kind,
      chatId: id,
      taskId: null,
      appearance: null,
      ownerLabel: null,
      archived: meta.archived,
      activity: "idle",
      parentBot:
        meta.parentBot === null
          ? null
          : {
              botChatId: "bot-parent",
              appearance: null,
              label: meta.parentBot,
            },
    },
  };
}

function chatRowsFor(
  ctx: CommandContext,
  subpageId: string,
  mode: ChatRowsMode,
): ReadonlyArray<CommandItem> {
  if (subpageId === "open:bots") {
    const newBot = {
      ...stubLeaf(ctx, "open:chats:new", "New bot"),
      run: () => spies.newBot(),
    };
    const maple = chatRow(ctx, "Maple", {
      kind: "bot",
      archived: true,
      parentBot: null,
    });
    if (mode === "sparse") return [newBot, maple];
    return [
      newBot,
      chatRow(ctx, "Alpha bot", {
        kind: "bot",
        archived: false,
        parentBot: null,
      }),
      maple,
    ];
  }
  return [
    chatRow(ctx, "Apricot", {
      kind: "thread",
      archived: false,
      parentBot: "Alpha bot",
    }),
    chatRow(ctx, "Birch thread", {
      kind: "thread",
      archived: true,
      parentBot: "Alpha bot",
    }),
  ];
}

function rowsForSubpage(
  ctx: CommandContext,
  subpage: CommandSubpage,
  mode: ChatRowsMode,
): ReadonlyArray<CommandItem> {
  if (mode !== "stub" && isChatSubpageId(subpage.id)) {
    return chatRowsFor(ctx, subpage.id, mode);
  }
  if (subpage.id === "open:bots") {
    return [
      {
        ...stubLeaf(ctx, "open:chats:new", "New bot"),
        run: () => spies.newBot(),
      },
      stubLeaf(ctx, "open:chats:alpha", "Alpha bot"),
      stubLeaf(ctx, "open:chats:beta", "Beta bot"),
    ];
  }
  if (subpage.id === "open:threads") {
    return [stubLeaf(ctx, "open:chats:gamma", "Gamma thread")];
  }
  return [stubLeaf(ctx, `${subpage.id}:leaf`, `${subpage.title} leaf`)];
}

function stubSubpage(
  subpage: CommandSubpage,
  mode: ChatRowsMode,
): CommandSubpage {
  return {
    ...subpage,
    useItems: (ctx: CommandContext): ReadonlyArray<CommandItem> => {
      const key = `${subpage.id}|${ctx.activeTabId}|${ctx.targetGroupId}`;
      const known = stubRowsBySubpage.get(key);
      if (known !== undefined) return known;
      const rows = rowsForSubpage(ctx, subpage, mode);
      stubRowsBySubpage.set(key, rows);
      return rows;
    },
  };
}

/** The real opener root, with each category's page standing in for its host hooks. */
export function stubOpenerRoot(
  items: ReadonlyArray<CommandItem>,
  mode: ChatRowsMode,
): ReadonlyArray<CommandItem> {
  return items.map((item) =>
    item.subpage === null
      ? item
      : { ...item, subpage: stubSubpage(item.subpage, mode) },
  );
}

/** Put the shared fixture state back for the next test. */
export function resetOpenerFixture(): void {
  spies.deletedArtifactsAvailable = false;
  stubRowsBySubpage.clear();
  stubCoarsePointer(false);
}

/**
 * The opener's search box. cmdk renders its input as a combobox (same accessor
 * shape the modal palette's tests use), named by the `aria-label` the opener
 * sets.
 */
export function searchInput(): HTMLElement {
  return screen.getByRole("combobox", { name: "Open into pane" });
}

/** Keep the global media-query shim deterministic across focus tests. */
export function stubCoarsePointer(coarse: boolean): void {
  Object.defineProperty(window, "matchMedia", {
    configurable: true,
    writable: true,
    value: (query: string) => ({
      matches: coarse && query === "(pointer: coarse)",
      media: query,
      onchange: null,
      addEventListener: () => undefined,
      removeEventListener: () => undefined,
      addListener: () => undefined,
      removeListener: () => undefined,
      dispatchEvent: () => false,
    }),
  });
}

export function selectedName(): string {
  const selected = screen
    .getAllByRole("option")
    .find((option) => option.getAttribute("data-selected") === "true");
  return selected?.textContent ?? "";
}

export function backButton(): HTMLElement {
  return screen.getByRole("button", { name: "Back" });
}

/** A key on a focused button, as a browser delivers it: Enter clicks unless prevented. */
export function pressEnterOn(button: HTMLElement): void {
  const proceeds = fireEvent.keyDown(button, { key: "Enter" });
  if (proceeds) fireEvent.click(button);
}
