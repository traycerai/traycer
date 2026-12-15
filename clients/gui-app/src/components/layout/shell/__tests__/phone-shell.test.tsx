import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type {
  OrganizationAction,
  OrganizationView,
} from "@traycer/protocol/host/organization/contracts";
import {
  dispatchAction,
  type KeybindingRouter,
} from "@/lib/keybindings/dispatch";
import { installTabSyncCoordinator } from "@/lib/tab-sync/tab-sync-coordinator";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import { useMobileNavStore } from "@/stores/layout/mobile-nav-store";
import { tabItemId } from "@/stores/tabs/layout";
import { useTabsStore } from "@/stores/tabs/store";
import {
  resetTabsStoreForTest,
  seedActiveEpicTabInTabsStore,
} from "@/stores/tabs/test-support/tabs-store-fixtures";

installTabSyncCoordinator({ readyPromise: Promise.resolve() });

const routerState = vi.hoisted(() => ({ pathname: "/" }));
const mockUnsynced = vi.hoisted(() => ({
  epicIds: new Set<string>(),
}));
const navigateSpy = vi.hoisted(() => vi.fn());

const organizationState = vi.hoisted(() => {
  const view: OrganizationView = {
    catalog: [],
    groups: { version: "0", groups: [], memberships: [] },
    appearances: [],
    taskLabels: {},
    ready: true,
    authenticationRequired: false,
    pending: [],
    failures: [],
  };
  return {
    context: {
      supported: true,
      userId: "user-1",
      readView: () => view,
      subscribeView: () => () => undefined,
      register: () => () => undefined,
      openDialog: () => undefined,
      command: vi.fn<(action: OrganizationAction) => Promise<void>>(() =>
        Promise.resolve(),
      ),
      refresh: () => Promise.resolve(),
    },
  };
});

vi.mock("@tanstack/react-router", () => ({
  useNavigate: () => navigateSpy,
  useRouter: () => ({
    state: {
      location: {
        get pathname() {
          return routerState.pathname;
        },
      },
    },
  }),
  useRouterState: ({
    select,
  }: {
    select: (state: { location: { pathname: string } }) => unknown;
  }) => select({ location: { pathname: routerState.pathname } }),
}));

vi.mock("@/providers/windows-bridge-context", () => ({
  useWindowsBridge: () => null,
}));

vi.mock("@/lib/registries/epic-session-registry", () => ({
  epicHasUnsyncedEdits: (epicId: string) => mockUnsynced.epicIds.has(epicId),
  discardEpicDeviceCopyOnClose: () => undefined,
  releaseOpenEpicSessionIfUnused: () => undefined,
  getOpenEpicRegistry: () => ({
    subscribe: () => () => undefined,
    peek: () => null,
  }),
  getEpicSessionHandleHostId: () => null,
  getEpicSessionHostId: () => null,
}));

vi.mock("@/hooks/organization/organization-context", () => ({
  useOrganization: () => organizationState.context,
}));

vi.mock("@/components/layout/shell/mobile-nav-drawer", () => ({
  MobileNavDrawer: () => <div data-testid="mobile-nav-drawer-stub" />,
}));

import {
  PhoneNavDrawer,
  PhoneTabCommands,
} from "@/components/layout/shell/phone-shell";

function routerForEpic(epicId: string): KeybindingRouter {
  const pathname = `/epics/${epicId}/${epicId}`;
  return {
    getPathname: () => pathname,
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
}

describe("phone-shell", () => {
  beforeEach(() => {
    routerState.pathname = "/";
    mockUnsynced.epicIds.clear();
    navigateSpy.mockClear();
    useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState(), true);
    resetTabsStoreForTest();
    useMobileNavStore.setState({ open: false });
  });

  afterEach(() => {
    cleanup();
    useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState(), true);
    resetTabsStoreForTest();
    useMobileNavStore.setState({ open: false });
  });

  it("guards epic.close on a task with unsynced edits, showing the confirmation dialog and keeping the tab open", async () => {
    const epicId = "one";
    useEpicCanvasStore
      .getState()
      .seedEpic(epicId, { tabId: epicId, name: "Task One" }, []);
    seedActiveEpicTabInTabsStore(epicId);
    routerState.pathname = `/epics/${epicId}/${epicId}`;
    mockUnsynced.epicIds.add(epicId);

    render(<PhoneTabCommands />);

    let handled = false;
    act(() => {
      handled = dispatchAction("epic.close", routerForEpic(epicId));
    });

    expect(handled).toBe(true);
    expect(await screen.findByRole("dialog")).not.toBeNull();
    expect(screen.getByTestId("epic-tab-unsynced-discard")).not.toBeNull();
    expect(
      useTabsStore
        .getState()
        .items.some(
          (item) => item.id === tabItemId({ kind: "epic", id: epicId }),
        ),
    ).toBe(true);
    expect(useEpicCanvasStore.getState().tabsById[epicId]).not.toBeUndefined();
  });

  it("closes the open drawer when the focused tab changes from outside", () => {
    const refA = { kind: "epic" as const, id: "task-a" };
    const refB = { kind: "epic" as const, id: "task-b" };
    const idA = tabItemId(refA);
    const idB = tabItemId(refB);
    useTabsStore.setState({
      version: 2,
      items: [
        { kind: "tab", id: idA, ref: refA },
        { kind: "tab", id: idB, ref: refB },
      ],
      activeItemId: idA,
      stripOrder: [refA, refB],
      systemTabs: { history: null, settings: null },
      groups: {},
      customizations: {},
    });
    useMobileNavStore.setState({ open: true });

    render(<PhoneNavDrawer />);
    expect(useMobileNavStore.getState().open).toBe(true);

    act(() => {
      useTabsStore.setState({ activeItemId: idB });
    });

    expect(useMobileNavStore.getState().open).toBe(false);
  });
});
