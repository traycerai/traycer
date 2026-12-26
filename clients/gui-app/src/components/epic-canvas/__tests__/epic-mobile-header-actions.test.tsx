import "../../../../__tests__/test-browser-apis";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import type { ReactElement } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { assistantTaskIdFor } from "@traycer/protocol/host/epic/assistant-task";
import { AnalyticsEvent } from "@/lib/analytics";
import {
  EpicMobileSwitcherTrigger,
  MobileEpicHeaderActionsBinder,
  MobileEpicHeaderTitle,
} from "@/components/epic-canvas/mobile/epic-mobile-header-actions";
import {
  epicTabRightActionsKey,
  useMobileHeaderStore,
} from "@/stores/layout/mobile-header-store";
import { useMobileSwitcherStore } from "@/stores/epics/mobile-switcher-store";
import { useMobileTaskPanelStore } from "@/stores/layout/mobile-task-panel-store";
import { useAuthStore } from "@/stores/auth/auth-store";
import type { HostRequester } from "@traycer-clients/shared/host-client/host-client";
import type { HostRpcRegistry } from "@traycer/protocol/host";
import {
  installShellForm,
  SHELL_WIDTH_COLUMN_256,
  SHELL_WIDTH_MENU,
} from "../../../../__tests__/mobile-level2-form-harness";

interface RenameVariables {
  readonly requester: HostRequester<HostRpcRegistry> | null;
  readonly epicDelta: {
    readonly id: string;
    readonly title: string;
    readonly updatedAt: number;
  };
}

const holder = vi.hoisted(() => ({
  role: "owner" as "owner" | "editor" | null,
  mobile: true,
  localHome: false,
}));
const mutateAsyncSpy = vi.hoisted(() =>
  vi.fn<(vars: RenameVariables) => Promise<void>>(),
);

/**
 * Default is NO session, which is what every pre-existing test in this file
 * runs under - the app-wide fallback path - so adding this seam leaves them
 * on the arm they were written against.
 */
const session = vi.hoisted(() => ({
  registered: false,
  busy: false,
  /** A registered session whose serving client is momentarily gone. */
  hasHostClient: false,
  /**
   * The handle's stable transport binding. `null` is the cold-restore shape -
   * a registered session that never announced a host because the provider
   * that stamps identity is unmounted. No longer selects a routing ARM (there
   * is only one, post-T11: enqueue on the session's own store) - it is read
   * for the cloud-cache-update call only.
   */
  hostId: null as string | null,
}));
interface FakeWriteCommandResolution {
  readonly kind: "rejected";
  readonly reason: string;
}
interface FakeWriteCommandRecord {
  readonly state: "committed" | "rejected" | "superseded";
  readonly resolution: FakeWriteCommandResolution | null;
}
/**
 * The session store's write-command seam post-T11 (`enqueueWriteCommand` +
 * `waitForWriteCommand`), faked directly rather than backed by a real
 * `createOpenEpicStore` session: these tests are about WHICH requester a
 * registered session's rename reaches (session-scoped vs. app-wide), not
 * about the command queue's own lifecycle (FIFO ordering, dead-sweep
 * reconciliation, ...) - that is covered by `use-rename-canvas-tab.test.tsx`
 * and `use-switcher-rename.test.tsx`. A thin fake keeps the routing claim
 * legible without dragging in queue plumbing this file has no opinion about.
 */
const enqueueWriteCommand = vi.hoisted(() =>
  vi.fn<
    (intent: {
      readonly kind: string;
      readonly title: string;
      readonly updatedAt: number;
    }) => string | null
  >(() => "cmd-1"),
);
const waitForWriteCommand = vi.hoisted(() =>
  vi.fn<(commandId: string) => Promise<FakeWriteCommandRecord>>(() =>
    Promise.resolve({ state: "committed", resolution: null }),
  ),
);
const trackSpy = vi.hoisted(() =>
  vi.fn<(event: string, properties: unknown) => void>(),
);
const reportableErrorToastSpy = vi.hoisted(() =>
  vi.fn<(message: unknown, options: unknown, context: unknown) => void>(),
);

vi.mock("@/hooks/ui/use-mobile-viewport", () => ({
  useIsMobileViewport: () => holder.mobile,
}));
vi.mock("@/lib/epic-selectors", () => ({
  useRegisteredEpicPermissionRole: () => holder.role,
  useRegisteredEpicLocalHome: () => holder.localHome,
}));
vi.mock("@/hooks/epic/use-epic-title-mutation", () => ({
  useEpicUpdateTitle: () => ({ mutateAsync: mutateAsyncSpy, isPending: false }),
}));
// Whole-module, deliberately not a `...actual` partial: the component imports
// exactly these two, and a partial would quietly hand any export added later
// its real module-scoped registry.
vi.mock("@/lib/registries/epic-session-registry", async () => {
  const { forwardWriteSubmission, idleWriteAdmission } =
    await import("@/stores/epics/open-epic/test-support/write-admission-fixture");
  const busyWriteFields: Readonly<Record<string, true | undefined>> = {
    "epic-title": true,
  };
  const subscribe = () => () => undefined;
  const state = {
    ...idleWriteAdmission,
    get occupiedWriteFields() {
      return session.busy
        ? busyWriteFields
        : idleWriteAdmission.occupiedWriteFields;
    },
    enqueueWriteCommand,
    submitWriteCommand: forwardWriteSubmission(enqueueWriteCommand),
    waitForWriteCommand,
  };
  const handle = { store: { getState: () => state, subscribe } };
  const registry = {
    peek: () => (session.registered ? handle : null),
    subscribe,
  };
  return {
    getOpenEpicRegistry: () => registry,
    getEpicSessionHandleHostClient: () =>
      session.hasHostClient
        ? {
            getActiveHostId: () => session.hostId ?? "host-b",
            getRequestContextUserId: () => "user-1",
          }
        : null,
  };
});
// Whole-module and empty: the real module builds the app's session controller
// at import, subscribed to the registry mocked above. Nothing this file
// renders calls the controller, so a call would fail on vitest's missing
// export rather than run over the fake registry.
vi.mock("@/lib/registries/epic-session-controller", () => ({}));
vi.mock("@/lib/reportable-error-toast", () => ({
  reportableErrorToast: reportableErrorToastSpy,
}));
// Only the SINGLETON is replaced. `AnalyticsEvent` stays the real enum on
// purpose: asserting against a literal the test invented would keep passing
// if the shipped member changed, which is the whole thing this test exists
// to pin.
vi.mock("@/lib/analytics", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/analytics")>();
  return { ...actual, Analytics: { getInstance: () => ({ track: trackSpy }) } };
});

function openEdit(testId: string): HTMLElement {
  fireEvent.keyDown(screen.getByTestId(testId), { key: "Enter" });
  return screen.getByTestId(`${testId}-input`);
}

describe("<EpicMobileSwitcherTrigger />", () => {
  beforeEach(() => {
    useMobileSwitcherStore.setState({ openTabId: null, mountCountByTabId: {} });
    useMobileTaskPanelStore.setState({ openTabId: null });
  });
  afterEach(cleanup);

  /** Stands in for a `MobileTabSwitcherMount` rendered somewhere on the canvas. */
  function mountSheetFor(tabId: string): void {
    act(() => useMobileSwitcherStore.getState().registerMount(tabId));
  }

  /**
   * Narrowed rather than cast, so `.disabled` below is the NATIVE button
   * property - the one that actually decides whether a press dispatches a
   * click. The narrowing is load-bearing on its own: an `aria-disabled` div
   * would satisfy an attribute check while still answering the tap, which is
   * the exact failure this control is being fixed for.
   */
  function switcherTrigger(): HTMLButtonElement {
    const element = screen.getByTestId("mobile-epic-switcher-trigger");
    if (!(element instanceof HTMLButtonElement)) {
      throw new Error("The switcher trigger is not a native <button>");
    }
    return element;
  }

  it("opens the task's drawer for its own tabId when tapped, not the sheet", () => {
    mountSheetFor("tab-1");
    render(<EpicMobileSwitcherTrigger tabId="tab-1" />);
    const trigger = switcherTrigger();
    expect(trigger.getAttribute("aria-label")).toBe("Switch tab");
    fireEvent.click(trigger);
    expect(useMobileTaskPanelStore.getState().openTabId).toBe("tab-1");
    expect(useMobileSwitcherStore.getState().openTabId).toBeNull();
  });

  /**
   * The loading epic: the header slot is bound for the whole pane, but the
   * canvas branch that mounts the sheet has not been reached. A tap here used
   * to write an open flag nothing rendered - dead on the press, and then a
   * sheet the user never asked for once the canvas mounted.
   */
  it("is disabled while no sheet is mounted for its tab", () => {
    render(<EpicMobileSwitcherTrigger tabId="tab-1" />);
    const trigger = switcherTrigger();
    expect(trigger.disabled).toBe(true);
    expect(trigger.getAttribute("aria-label")).toBe("Switch tab");
    fireEvent.click(trigger);
    expect(useMobileTaskPanelStore.getState().openTabId).toBeNull();
  });

  it("is scoped to its own tab - another tab's mount does not enable it", () => {
    mountSheetFor("tab-2");
    render(<EpicMobileSwitcherTrigger tabId="tab-1" />);
    expect(switcherTrigger().disabled).toBe(true);
  });

  it("enables when a sheet mounts and disables again when it goes", () => {
    render(<EpicMobileSwitcherTrigger tabId="tab-1" />);
    const trigger = switcherTrigger();
    expect(trigger.disabled).toBe(true);
    mountSheetFor("tab-1");
    expect(trigger.disabled).toBe(false);
    fireEvent.click(trigger);
    expect(useMobileTaskPanelStore.getState().openTabId).toBe("tab-1");
    act(() => useMobileSwitcherStore.getState().unregisterMount("tab-1"));
    expect(trigger.disabled).toBe(true);
    // Losing the mount re-disables the trigger without closing the drawer.
    expect(useMobileTaskPanelStore.getState().openTabId).toBe("tab-1");
  });

  it("draws only where level 2 is the bottom bar with its drawer", () => {
    mountSheetFor("tab-1");
    const shell = installShellForm(SHELL_WIDTH_COLUMN_256);
    try {
      render(<EpicMobileSwitcherTrigger tabId="tab-1" />);
      expect(screen.queryByTestId("mobile-epic-switcher-trigger")).toBeNull();
      shell.set({ width: SHELL_WIDTH_MENU, portrait: false });
      expect(screen.queryByTestId("mobile-epic-switcher-trigger")).toBeNull();
      shell.set({ width: SHELL_WIDTH_MENU, portrait: true });
      expect(
        screen.queryByTestId("mobile-epic-switcher-trigger"),
      ).not.toBeNull();
    } finally {
      shell.dispose();
    }
  });

  it("renders for a role that grants no write access too - switching tabs is not permission-gated", () => {
    holder.role = null;
    mountSheetFor("tab-1");
    render(<EpicMobileSwitcherTrigger tabId="tab-1" />);
    expect(switcherTrigger().disabled).toBe(false);
    holder.role = "owner";
  });
});

/**
 * `MobileEpicHeaderTitle` reads `useQueryClient()` for the session-host
 * success arm's cloud-cache patch, so it must render under a provider - the
 * mocked mutation hook used to hide that dependency.
 */
function renderWithQueryClient(element: ReactElement) {
  return render(
    <QueryClientProvider client={new QueryClient()}>
      {element}
    </QueryClientProvider>,
  );
}

describe("<MobileEpicHeaderTitle />", () => {
  beforeEach(() => {
    holder.role = "owner";
    holder.localHome = false;
    // A cloud-homed rename follows the live cloud verdict; the store is
    // module-scope Zustand defaulting to `signed-out`.
    useAuthStore.setState({ status: "signed-in" });
    mutateAsyncSpy.mockClear();
    mutateAsyncSpy.mockResolvedValue(undefined);
    session.registered = false;
    session.busy = false;
    session.hasHostClient = false;
    session.hostId = null;
    enqueueWriteCommand.mockClear();
    enqueueWriteCommand.mockReturnValue("cmd-1");
    waitForWriteCommand.mockClear();
    waitForWriteCommand.mockResolvedValue({
      state: "committed",
      resolution: null,
    });
    trackSpy.mockClear();
    reportableErrorToastSpy.mockClear();
  });
  afterEach(() => {
    cleanup();
    useAuthStore.setState({ status: "signed-out", contextMetadata: null });
  });

  it("renders the epic title as an editable control for an editor", () => {
    renderWithQueryClient(
      <MobileEpicHeaderTitle epicId="epic-1" title="My Epic" />,
    );
    const title = screen.getByTestId("mobile-epic-header-title");
    expect(title.tagName).toBe("BUTTON");
    expect((title as HTMLButtonElement).disabled).toBe(false);
    expect(title.textContent).toBe("My Epic");
  });

  it("shows the assistant task's title with nothing to edit it", () => {
    useAuthStore.setState({
      contextMetadata: { userId: "user-1", username: "user-1" },
    });
    renderWithQueryClient(
      <MobileEpicHeaderTitle
        epicId={assistantTaskIdFor("user-1")}
        title="Tracy"
      />,
    );

    expect(screen.getByText("Tracy")).toBeTruthy();
    expect(screen.queryByRole("button")).toBeNull();
  });

  it("keeps the mobile title button present but disabled while the task-title key is busy", () => {
    session.registered = true;
    session.busy = true;
    renderWithQueryClient(
      <MobileEpicHeaderTitle epicId="epic-1" title="My Epic" />,
    );
    const title = screen.getByTestId("mobile-epic-header-title");
    expect(title.tagName).toBe("BUTTON");
    expect((title as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(title);
    fireEvent.keyDown(title, { key: "Enter" });
    expect(screen.queryByTestId("mobile-epic-header-title-input")).toBeNull();
    expect(enqueueWriteCommand).not.toHaveBeenCalled();
  });

  it.each([false, true])(
    "keeps the mobile title absent without a grant when the task-title key is %s",
    (busy) => {
      holder.role = null;
      session.registered = true;
      session.busy = busy;
      renderWithQueryClient(
        <MobileEpicHeaderTitle epicId="epic-1" title="My Epic" />,
      );
      const title = screen.getByTestId("mobile-epic-header-title");
      expect(title.tagName).toBe("SPAN");
      fireEvent.click(title);
      fireEvent.keyDown(title, { key: "Enter" });
      expect(screen.queryByTestId("mobile-epic-header-title-input")).toBeNull();
      expect(enqueueWriteCommand).not.toHaveBeenCalled();
    },
  );

  it("retains an already-open mobile title draft when another surface makes the field busy", () => {
    session.registered = true;
    renderWithQueryClient(
      <MobileEpicHeaderTitle epicId="epic-1" title="My Epic" />,
    );
    const input = openEdit("mobile-epic-header-title");
    fireEvent.change(input, { target: { value: "Second title" } });
    session.busy = true;
    fireEvent.keyDown(input, { key: "Enter" });

    expect(screen.getByTestId("mobile-epic-header-title-input")).toBe(input);
    if (!(input instanceof HTMLInputElement))
      throw new Error("expected the mobile title input");
    expect(input.value).toBe("Second title");
    expect(enqueueWriteCommand).not.toHaveBeenCalled();

    session.busy = false;
    fireEvent.keyDown(input, { key: "Enter" });
    expect(enqueueWriteCommand).toHaveBeenCalledTimes(1);
  });

  it("commits a new title via the epic title mutation", async () => {
    renderWithQueryClient(
      <MobileEpicHeaderTitle epicId="epic-1" title="My Epic" />,
    );
    const input = openEdit("mobile-epic-header-title");
    fireEvent.change(input, { target: { value: "Renamed epic" } });
    fireEvent.blur(input);
    expect(mutateAsyncSpy).toHaveBeenCalledTimes(1);
    const variables = mutateAsyncSpy.mock.calls[0][0];
    expect(variables.requester).toBeNull();
    expect(variables.epicDelta.id).toBe("epic-1");
    expect(variables.epicDelta.title).toBe("Renamed epic");
    // Flush the retire `.then` arms so no unhandled-promise warning bleeds
    // into the next test - there is no session registered under "epic-1"
    // here, so the retire itself is a no-op, but the promise still settles.
    await Promise.resolve();
  });

  it("Escape cancels the edit without committing", () => {
    renderWithQueryClient(
      <MobileEpicHeaderTitle epicId="epic-1" title="My Epic" />,
    );
    const input = openEdit("mobile-epic-header-title");
    fireEvent.change(input, { target: { value: "Discarded" } });
    fireEvent.keyDown(input, { key: "Escape" });
    expect(mutateAsyncSpy).not.toHaveBeenCalled();
    expect(screen.getByTestId("mobile-epic-header-title").textContent).toBe(
      "My Epic",
    );
  });

  it("an empty commit keeps the previous title and does not mutate", () => {
    renderWithQueryClient(
      <MobileEpicHeaderTitle epicId="epic-1" title="My Epic" />,
    );
    const input = openEdit("mobile-epic-header-title");
    fireEvent.change(input, { target: { value: "   " } });
    fireEvent.blur(input);
    expect(mutateAsyncSpy).not.toHaveBeenCalled();
    expect(screen.getByTestId("mobile-epic-header-title").textContent).toBe(
      "My Epic",
    );
  });

  it("records the rename analytics event on the session-host path", async () => {
    session.registered = true;
    session.hasHostClient = true;
    renderWithQueryClient(
      <MobileEpicHeaderTitle epicId="epic-1" title="My Epic" />,
    );
    const input = openEdit("mobile-epic-header-title");
    fireEvent.change(input, { target: { value: "Renamed epic" } });
    fireEvent.blur(input);
    expect(enqueueWriteCommand).toHaveBeenCalledTimes(1);
    const [[enqueuedRename]] = enqueueWriteCommand.mock.calls;
    expect(enqueuedRename.kind).toBe("update-epic-title");
    expect(enqueuedRename.title).toBe("Renamed epic");
    expect(typeof enqueuedRename.updatedAt).toBe("number");
    // Post-T11 this arm's success is `command.state === "committed"`,
    // resolved through `waitForWriteCommand` rather than an RPC promise this
    // component awaits directly - it still bypasses `useEpicUpdateTitle`'s
    // own `onSuccess`, which is the only other place the event is emitted.
    // It is also the NORMAL case - an epic with a live session - so losing
    // it here would zero out mobile rename analytics rather than dent them.
    await waitFor(() => {
      expect(trackSpy).toHaveBeenCalledWith(AnalyticsEvent.TaskRenamed, {
        source: "direct_ui",
      });
    });
    expect(mutateAsyncSpy).not.toHaveBeenCalled();
  });

  // Replaces "refuses the rename when the session names a host the app-wide
  // client is not on". Nothing refuses anymore - the host-comparison branch
  // that used to guard this was deleted (`0d4f8e1c`) because the
  // hazard it guarded against became unreachable by construction:
  // `epic-session-provider.tsx` resolves a registered session's
  // `commandRequester` for THAT session's own host
  // (`useHostClientForHostId(session?.hostId ?? targetHostId)`), so there is
  // no longer any path from a registered session to the app-wide client at
  // all. What replaces the refusal is the positive property it existed to
  // protect, asserted directly with the two requesters kept distinct
  // (`enqueueWriteCommand` vs. `mutateAsyncSpy`): a registered session's
  // rename reaches the session's own requester, and never the app-wide one -
  // pinned even under the exact host-mismatch shape the deleted branch used
  // to special-case, so a future regression that re-routes a registered
  // session's rename back through the app-wide mutation still fails here,
  // where the old test could only ever have caught a broken comparison in
  // logic that no longer exists.
  // Scope note: this pins the COMPONENT's half - the rename is enqueued on
  // the session's own store and never on the app-wide mutation. The other
  // half, that the session's queue then sends on the session's host, is
  // `epic-session-provider`'s binding (`commandRequester:
  // useHostClientForHostId(session.hostId)`) and is pinned where that binding
  // lives. Naming this test for the whole property would claim coverage this
  // file does not provide.
  it("a registered session's rename is enqueued on the SESSION's own store, never through the app-wide mutation - even when the session names a different host", () => {
    session.registered = true;
    session.hasHostClient = false;
    session.hostId = "host-b";
    renderWithQueryClient(
      <MobileEpicHeaderTitle epicId="epic-1" title="My Epic" />,
    );
    const input = openEdit("mobile-epic-header-title");
    fireEvent.change(input, { target: { value: "Renamed epic" } });
    fireEvent.blur(input);
    expect(enqueueWriteCommand).toHaveBeenCalledTimes(1);
    const [[enqueuedRename]] = enqueueWriteCommand.mock.calls;
    expect(enqueuedRename.kind).toBe("update-epic-title");
    expect(enqueuedRename.title).toBe("Renamed epic");
    expect(typeof enqueuedRename.updatedAt).toBe("number");
    expect(mutateAsyncSpy).not.toHaveBeenCalled();
  });

  // Replaces "still renames through the app-wide mutation when the session
  // names no host". Retargeted onto the guarantee that now delivers the
  // rename for EVERY registered session regardless of host shape: it
  // enqueues on its own store, never on the app-wide mutation.
  it("a registered session enqueues on its own store even when it announces no host (cold-restore)", () => {
    session.registered = true;
    session.hasHostClient = false;
    session.hostId = null;
    renderWithQueryClient(
      <MobileEpicHeaderTitle epicId="epic-1" title="My Epic" />,
    );
    const input = openEdit("mobile-epic-header-title");
    fireEvent.change(input, { target: { value: "Renamed epic" } });
    fireEvent.blur(input);
    // The cold-restore shape: a registered session whose provider is
    // unmounted, so it never announced a host. There is no separate
    // app-wide arm to fall back to post-T11 - the session's own store still
    // enqueues.
    expect(enqueueWriteCommand).toHaveBeenCalledTimes(1);
    expect(mutateAsyncSpy).not.toHaveBeenCalled();
    expect(reportableErrorToastSpy).not.toHaveBeenCalled();
  });

  // Replaces "still renames through the app-wide mutation when the session is
  // on that same host" - same retarget as above, different `hostId` shape.
  it("a registered session enqueues on its own store even when its host happens to match what an app-wide client would resolve to", () => {
    session.registered = true;
    session.hasHostClient = false;
    session.hostId = "host-a";
    renderWithQueryClient(
      <MobileEpicHeaderTitle epicId="epic-1" title="My Epic" />,
    );
    const input = openEdit("mobile-epic-header-title");
    fireEvent.change(input, { target: { value: "Renamed epic" } });
    fireEvent.blur(input);
    expect(enqueueWriteCommand).toHaveBeenCalledTimes(1);
    expect(mutateAsyncSpy).not.toHaveBeenCalled();
    expect(reportableErrorToastSpy).not.toHaveBeenCalled();
  });

  it("still falls back to the app-wide mutation when no session is registered", () => {
    session.registered = false;
    renderWithQueryClient(
      <MobileEpicHeaderTitle epicId="epic-1" title="My Epic" />,
    );
    const input = openEdit("mobile-epic-header-title");
    fireEvent.change(input, { target: { value: "Renamed epic" } });
    fireEvent.blur(input);
    // No handle means no stamp to strand, so this is a substitution of
    // nothing - it is all this surface ever had before sessions carried a
    // host, and the refusal above must not have swallowed it.
    expect(mutateAsyncSpy).toHaveBeenCalledTimes(1);
    expect(reportableErrorToastSpy).not.toHaveBeenCalled();
  });

  it("renders plain text for an editor of a cloud-homed epic once the session is unverified", () => {
    // The admission keeps the Epic open on a local-capable shell, but the
    // rename is a cloud write over a connection that does not carry the
    // renderer's verdict. RED before the fix: editability was role-only.
    useAuthStore.setState({ status: "unverified" });
    renderWithQueryClient(
      <MobileEpicHeaderTitle epicId="epic-1" title="My Epic" />,
    );
    expect(screen.getByTestId("mobile-epic-header-title").tagName).toBe("SPAN");
  });

  it("keeps a local-homed epic renamable while the session is unverified", () => {
    // The exemption: a local-homed title lives on this machine's disk and
    // spends nothing.
    holder.localHome = true;
    useAuthStore.setState({ status: "unverified" });
    renderWithQueryClient(
      <MobileEpicHeaderTitle epicId="epic-1" title="My Epic" />,
    );
    expect(screen.getByTestId("mobile-epic-header-title").tagName).toBe(
      "BUTTON",
    );
  });

  it("refuses a commit when the session went unverified after the edit was opened", () => {
    session.registered = true;
    session.hasHostClient = true;
    renderWithQueryClient(
      <MobileEpicHeaderTitle epicId="epic-1" title="My Epic" />,
    );
    const input = openEdit("mobile-epic-header-title");
    act(() => {
      useAuthStore.setState({ status: "unverified" });
    });
    fireEvent.change(input, { target: { value: "Renamed epic" } });
    fireEvent.blur(input);
    expect(enqueueWriteCommand).not.toHaveBeenCalled();
    expect(mutateAsyncSpy).not.toHaveBeenCalled();
  });

  it("renders plain text for a role that grants no write access (no editable control)", () => {
    holder.role = null;
    renderWithQueryClient(
      <MobileEpicHeaderTitle epicId="epic-1" title="My Epic" />,
    );
    const title = screen.getByTestId("mobile-epic-header-title");
    expect(title.tagName).toBe("SPAN");
    expect(screen.queryByTestId("mobile-epic-header-title-input")).toBeNull();
  });
});

describe("<MobileEpicHeaderActionsBinder />", () => {
  afterEach(() => {
    cleanup();
    holder.mobile = true;
    useMobileHeaderStore.setState({ rightActionEntries: new Map() });
    useAuthStore.setState({ contextMetadata: null });
  });

  it("registers the menu's place and no switcher for the assistant's task", () => {
    holder.mobile = true;
    useAuthStore.setState({
      contextMetadata: { userId: "user-1", username: "user-1" },
    });
    render(
      <MobileEpicHeaderActionsBinder
        epicId={assistantTaskIdFor("user-1")}
        tabId="tab-1"
      />,
    );

    render(
      <>
        {useMobileHeaderStore
          .getState()
          .rightActionEntries.get(epicTabRightActionsKey("tab-1"))}
      </>,
    );

    expect(useMobileHeaderStore.getState().taskActionsSlot).not.toBeNull();
    expect(screen.queryByTestId("mobile-epic-switcher-trigger")).toBeNull();
  });

  it("registers its tab's entry on mobile and unregisters it on unmount", () => {
    holder.mobile = true;
    const { unmount } = render(
      <MobileEpicHeaderActionsBinder epicId="epic-1" tabId="tab-1" />,
    );
    expect(
      useMobileHeaderStore
        .getState()
        .rightActionEntries.get(epicTabRightActionsKey("tab-1")),
    ).not.toBeUndefined();
    unmount();
    expect(useMobileHeaderStore.getState().rightActionEntries.size).toBe(0);
  });

  it("registers nothing on desktop", () => {
    holder.mobile = false;
    render(<MobileEpicHeaderActionsBinder epicId="epic-1" tabId="tab-1" />);
    expect(useMobileHeaderStore.getState().rightActionEntries.size).toBe(0);
  });

  // Launching a task hands the header from the start page to the epic the
  // launch created, and the two halves of that handoff are not ordered: the
  // start page's terminal panel follows its pane anchor, so it is torn down a
  // commit after this binder has already registered. Teardowns on other keys
  // cannot touch this tab's entry.
  it("keeps its entry when another surface unregisters afterwards", () => {
    holder.mobile = true;
    useMobileHeaderStore
      .getState()
      .registerRightActions("landing-terminal", <button type="button" />);
    render(<MobileEpicHeaderActionsBinder epicId="epic-1" tabId="tab-1" />);
    const key = epicTabRightActionsKey("tab-1");
    const registered = useMobileHeaderStore
      .getState()
      .rightActionEntries.get(key);
    expect(registered).not.toBeUndefined();

    useMobileHeaderStore.getState().unregisterRightActions("landing-terminal");

    expect(useMobileHeaderStore.getState().rightActionEntries.get(key)).toBe(
      registered,
    );
  });
});
