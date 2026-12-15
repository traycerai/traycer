import { vi } from "vitest";
import { screen, fireEvent } from "@testing-library/react";
import type { ListTaskLight } from "@traycer/protocol/host/epic/unary-schemas";
import type { EnvironmentDescriptorV11 } from "@traycer/protocol/host/environment/contracts";
import type { HostDirectoryEntry } from "@traycer-clients/shared/host-client/host-directory";
import type { HostOwnerPrincipal } from "@traycer/protocol/host/host-status";
import { useAuthStore } from "@/stores/auth/auth-store";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import { useLandingDraftStore } from "@/stores/home/landing-draft-store";
import { useSideTabStripStore } from "@/stores/layout/side-tab-strip-store";
import { useTabsStore } from "@/stores/tabs/store";
import {
  tabItemId,
  type SplitSide,
  type StripItem,
} from "@/stores/tabs/layout";
import type { HeaderTab, TabRef } from "@/stores/tabs/types";
import type {
  HeaderStripItem,
  HeaderStripMember,
} from "@/stores/tabs/use-header-tabs";
import {
  taskListEnvironments,
  type TaskListEnvironmentOption,
} from "../task-list-grouping";
import type { TabStripController } from "../../tab-strip-controller";
import { HANDLERS } from "./strip-sections-fixture";

export const VIEWER = "user-1";
export const OTHER = "user-2";
export const HOST_A = "host-a";

export const PERSONAL: EnvironmentDescriptorV11 = {
  environmentId: "env-personal",
  ownerKind: "user",
  ownerId: VIEWER,
  roomId: "room-personal",
  label: "Personal",
  effectiveRole: "owner",
  kind: "personal",
  hostCount: 1,
  providerHandle: null,
};

export const TEAM: EnvironmentDescriptorV11 = {
  environmentId: "env-acme",
  ownerKind: "organization",
  ownerId: "org-acme",
  roomId: "room-acme",
  label: "acme",
  effectiveRole: "editor",
  kind: "team",
  hostCount: 2,
  providerHandle: "acme",
};

/** What the task list's mocked readers answer; a test sets it before it draws. */
export const world = {
  environments: [] as readonly TaskListEnvironmentOption[],
  /** Who the listing says is viewing, or `null` while it has not said. */
  viewerId: VIEWER as string | null,
  tasks: [] as readonly unknown[],
  tabs: [] as readonly HeaderTab[],
  items: [] as readonly HeaderStripItem[],
  active: null as string | null,
  /** The host directory's rows, by host id. */
  entries: new Map<string, HostDirectoryEntry>(),
  /** What the account says of a computer's owner, by host id, once read. */
  ownership: new Map<string, HostOwnerPrincipal>(),
};

function taskLight(
  id: string,
  options: {
    /** Who created the task, and holds the direct permission unless `grantedTo` says another. */
    readonly owner: string;
    readonly grantedTo: string;
    readonly factory: boolean;
    /** The environment the task names as its own, or none. */
    readonly environment: "team" | "personal" | null;
  },
): ListTaskLight {
  return {
    epic: {
      light: {
        id,
        title: id,
        initialUserPrompt: "",
        ticketCount: 0,
        specCount: 0,
        storyCount: 0,
        reviewCount: 0,
        status: "draft",
        createdAt: 0,
        updatedAt: 0,
        createdBy: options.owner,
        version: "1.0.0",
      },
      permission: {
        role: "editor",
        accessType: "direct",
        userId: options.grantedTo,
        grantedBy: options.owner,
        grantedAt: 0,
      },
      repos: [],
      workspaces: [],
      roomInfo: null,
    },
    pinned: false,
    home: "cloud",
    ...(options.environment === null
      ? {}
      : {
          ownerEnvironmentId:
            options.environment === "team"
              ? TEAM.environmentId
              : PERSONAL.environmentId,
        }),
    ...(options.factory
      ? {
          kind: "factory" as const,
          appearance: { color: "green" as const, mascot: null },
        }
      : { kind: "task" as const }),
  };
}

export function listedTask(
  id: string,
  options: {
    readonly owner: string;
    readonly factory: boolean;
    readonly team: boolean;
  },
): ListTaskLight {
  return taskLight(id, {
    owner: options.owner,
    grantedTo: options.owner,
    factory: options.factory,
    environment: options.team ? "team" : null,
  });
}

/** The viewer's own task, in Personal. */
export function mine(id: string): ListTaskLight {
  return listedTask(id, { owner: VIEWER, factory: false, team: false });
}
export function mineFactory(id: string): ListTaskLight {
  return listedTask(id, { owner: VIEWER, factory: true, team: false });
}
export function inTeam(id: string): ListTaskLight {
  return listedTask(id, { owner: VIEWER, factory: false, team: true });
}
export function sharedWithMe(id: string): ListTaskLight {
  return listedTask(id, { owner: OTHER, factory: false, team: false });
}
/** A team's task that someone else created. */
export function inTeamByOther(id: string): ListTaskLight {
  return listedTask(id, { owner: OTHER, factory: false, team: true });
}
/** Someone else's task with a direct permission for the viewer: in Personal, not the viewer's own. */
export function grantedToMe(id: string): ListTaskLight {
  return taskLight(id, {
    owner: OTHER,
    grantedTo: VIEWER,
    factory: false,
    environment: null,
  });
}
/** Someone else's task that names the viewer's Personal as its environment: Personal, not the viewer's own. */
export function inPersonalByOther(id: string): ListTaskLight {
  return taskLight(id, {
    owner: OTHER,
    grantedTo: OTHER,
    factory: false,
    environment: "personal",
  });
}

export function epicTab(
  epicId: string,
): Extract<HeaderTab, { readonly kind: "epic" }> {
  return {
    kind: "epic",
    id: epicId,
    epicId,
    hostId: null,
    route: `/epics/${epicId}`,
    name: epicId,
    icon: null,
    canClose: true,
    canDuplicate: true,
    canOpenInNewWindow: true,
  };
}

export function draftTab(draftId: string): HeaderTab {
  return {
    kind: "draft",
    id: draftId,
    route: `/draft/${draftId}`,
    name: "",
    icon: null,
    canDuplicate: true,
    canOpenInNewWindow: true,
  };
}

export function refOf(tab: HeaderTab): TabRef {
  return tab.kind === "epic"
    ? { kind: "epic", id: tab.epicId }
    : { kind: "draft", id: tab.id };
}

/** A split pair of two tabs, its right side focused. */
export function splitOf(left: HeaderTab, right: HeaderTab): HeaderStripItem {
  return {
    kind: "split",
    id: `item-split-${left.id}-${right.id}`,
    focusedSide: "right",
    left: { kind: "tab", tab: left },
    right: { kind: "tab", tab: right },
  };
}

function membersOf(item: HeaderStripItem): readonly HeaderTab[] {
  if (item.kind === "tab") return [item.tab];
  return [item.left, item.right].flatMap((member) =>
    member.kind === "tab" ? [member.tab] : [],
  );
}

function layoutItemOf(item: HeaderStripItem): StripItem {
  if (item.kind === "tab") {
    return { kind: "tab", id: item.id, ref: refOf(item.tab) };
  }
  const side = (member: HeaderStripMember): SplitSide =>
    member.kind === "tab"
      ? { kind: "tab", ref: refOf(member.tab) }
      : { kind: "empty" };
  return {
    kind: "split",
    id: item.id,
    left: side(item.left),
    right: side(item.right),
    focusedSide: item.focusedSide,
    routeBackingSide: item.focusedSide,
    leftRatio: 0.5,
  };
}

/** `items` are open, in strip order, and `listed` are the tasks the listing holds. */
export function openItems(
  items: readonly HeaderStripItem[],
  listed: readonly ListTaskLight[],
  activeItemId: string | null,
): void {
  const tabs = items.flatMap(membersOf);
  world.tasks = listed;
  world.tabs = tabs;
  world.active = activeItemId;
  world.items = items;
  for (const tab of tabs) {
    if (tab.kind === "epic") {
      useEpicCanvasStore
        .getState()
        .seedEpic(tab.epicId, { tabId: tab.id, name: tab.epicId }, []);
    }
  }
  useTabsStore.setState({
    version: 2,
    items: items.map(layoutItemOf),
    activeItemId,
    stripOrder: tabs.map(refOf),
    systemTabs: { history: null, settings: null },
  });
}

/** `tasks` are listed and open, in strip order; `active` is the open one. */
export function openTabs(
  tabs: readonly HeaderTab[],
  listed: readonly ListTaskLight[],
  active: string | null,
): void {
  const activeTab = tabs.find((tab) => tab.id === active);
  openItems(
    tabs.map((tab) => ({ kind: "tab", id: tabItemId(refOf(tab)), tab })),
    listed,
    activeTab === undefined ? null : tabItemId(refOf(activeTab)),
  );
}

export function controller(): TabStripController {
  const itemIds = world.items.map((item) => item.id);
  return {
    ...HANDLERS,
    headerItemIds: itemIds,
    layoutItems: world.items.map(layoutItemOf),
    groups: undefined,
    customizations: undefined,
    tabs: world.tabs,
    activeItemId: world.active,
    homeTabDrawn: false,
    homeIsActive: false,
    isEmptyLanding: false,
    dropIndicatorIndex: null,
    dropGroupId: null,
    dragSourceItemId: null,
    offsets: new Map(),
    indicators: {
      epicIds: [],
      indicators: { epics: {}, chats: {} },
      chatEpicIds: {},
      chatScopes: [],
    },
    onNewTab: vi.fn(),
    onHomeTab: vi.fn(),
    onCloseGroup: vi.fn(),
    dialogs: null,
  };
}

export function sectionKeys(): readonly (string | null)[] {
  return Array.from(document.querySelectorAll("[data-task-list-section]")).map(
    (section) => section.getAttribute("data-task-list-section"),
  );
}

export function sectionOf(key: string): HTMLElement {
  const section = document.querySelector<HTMLElement>(
    `[data-task-list-section="${key}"]`,
  );
  if (section === null) throw new Error(`no section ${key}`);
  return section;
}

/** The rows a section draws, as the lanes hold them: factories, then tasks. */
export function rowsOf(
  key: string,
): readonly (readonly [string | null, string])[] {
  return Array.from(
    sectionOf(key).querySelectorAll<HTMLElement>("[data-strip-lane]"),
  ).map((row) => [
    row.getAttribute("data-strip-lane"),
    (row.matches("[data-testid^='tab-']")
      ? row
      : row.querySelector("[data-testid^='tab-']")
    )?.getAttribute("data-testid") ?? "",
  ]);
}

export function toggleOf(heading: string): HTMLElement {
  return screen.getByRole("button", {
    name: new RegExp(`^${heading}, \\d+ open$`),
  });
}

export function openMenu(trigger: HTMLElement): void {
  fireEvent.keyDown(trigger, { key: "Enter" });
}

/** A computer of this device, whose directory row names `owner`, or none. */
export function computerEntry(
  owner: HostOwnerPrincipal | null,
): HostDirectoryEntry {
  return {
    hostId: HOST_A,
    label: "Ada's Mac",
    kind: "local",
    websocketUrl: "ws://127.0.0.1:4917/rpc",
    version: "0.0.0-test",
    transportDialability: "dialable",
    ...(owner === null ? {} : { owner }),
  };
}

export const ALL = taskListEnvironments(
  [PERSONAL, TEAM],
  [{ hostId: HOST_A, label: "Ada's Mac" }],
);

/** Puts the world and the stores the list reads back to their start. */
export function resetWorld(): void {
  world.viewerId = VIEWER;
  world.environments = taskListEnvironments([PERSONAL, TEAM], []);
  world.entries = new Map([
    [HOST_A, computerEntry({ kind: "user", id: VIEWER })],
  ]);
  world.ownership = new Map();
  useSideTabStripStore.setState({ groupBy: "none", foldedSectionKeys: [] });
  useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState(), true);
  useTabsStore.setState(useTabsStore.getInitialState(), true);
  useLandingDraftStore.setState({ drafts: [], activeDraftId: null });
  useAuthStore.setState({
    status: "signed-in",
    profile: {
      userId: VIEWER,
      userName: "Ada",
      email: "ada@example.com",
      avatarUrl: null,
    },
  });
}
