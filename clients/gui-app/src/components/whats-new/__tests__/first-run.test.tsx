import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { IHostStreamClient } from "@traycer-clients/shared/host-transport/host-stream-client";
import type { GuiHarnessId } from "@traycer/protocol/host/index";
import type { HostStreamRpcRegistry } from "@traycer/protocol/host/registry";
import type { SessionImportGroup } from "@traycer/protocol/host/session-import/candidate";
import {
  sessionImportSelectionKey,
  type SessionImportWizardAction,
  type SessionImportWizardState,
} from "@/components/session-import/session-import-model";
import type { SessionImportScanHandle } from "@/components/session-import/use-session-import-scan";
import {
  hostScopeFixture,
  hostScopeOptionFixture,
} from "@/components/settings/host-scope/host-scope-fixture";
import type {
  HostScope,
  HostScopeSelection,
} from "@/components/settings/host-scope/use-host-scope";
import { agentLook } from "@/components/whats-new/agent-looks";
import type { TourScene } from "@/components/whats-new/building/scene";
import { FirstRun } from "@/components/whats-new/first-run";
import type { StreamRuntimeBinding } from "@/lib/host/stream-runtime-context";
import { setMobileApp } from "@/lib/mobile-app";
import { useAuthStore } from "@/stores/auth/auth-store";
import { useFirstTaskGuideStore } from "@/stores/onboarding/first-task-guide-store";
import { useOnboardingStore } from "@/stores/onboarding/onboarding-store";
import { useWhatsNewProgressStore } from "@/stores/onboarding/whats-new-progress-store";
import { useWhatsNewStore } from "@/stores/onboarding/whats-new-store";
import { useSessionImportRunStore } from "@/stores/session-import/session-import-run-store";
import { useFeatureAnnouncementsStore } from "@/stores/settings/feature-announcements-store";

const folderOf = (
  harness: GuiHarnessId,
  sessions: readonly string[],
): SessionImportGroup => ({
  location: { kind: "folder", path: `/work/${harness}`, workspaceId: null },
  gitBacked: false,
  sessions: sessions.map((title) => ({
    harness,
    nativeSessionId: title,
    title,
    firstPrompt: null,
    createdAt: 0,
    updatedAt: 0,
    messageCount: null,
    hasSubagents: false,
    state: { kind: "importable" },
  })),
});

/** The computers there are, and what the picked one answers. */
const setup = vi.hoisted(() => ({
  hostIds: ["host-a"],
  canImport: true,
  scan: {} as Partial<SessionImportWizardState>,
  /** Null until the computer has said which agents are on. */
  cursorIsOn: false as boolean | null,
  scanned: false,
  /** The scan as the last render had it. */
  handle: null as SessionImportScanHandle | null,
  streamMismatchFor: null as string | null,
  unsupportedImportFor: null as string | null,
  /** An imported task is about to open. */
  taskOpens: () => Promise.resolve(false),
}));
const scenes = vi.hoisted((): TourScene[] => []);
vi.mock("@/components/whats-new/building/room-picture", () => {
  const picture = document.createElement("canvas");
  return { drawRoomPictures: () => Array.from({ length: 6 }, () => picture) };
});
vi.mock("@/components/whats-new/whats-new-stage", () => ({
  WhatsNewStage: (props: { readonly scene: TourScene }) => {
    scenes.push(props.scene);
    return null;
  },
}));

const agent = vi.hoisted(
  () => (providerId: string, enabled: boolean, available: boolean) => ({
    providerId,
    enabled,
    candidates: [{ available }],
  }),
);
vi.mock("@/hooks/sandboxes/use-sandbox-catalogue-query", () => ({
  useSandboxCatalogue: () => ({ data: undefined, isSuccess: false }),
}));
vi.mock("@/hooks/providers/use-providers-list-query", () => ({
  useProvidersList: () => ({
    data:
      setup.cursorIsOn === null
        ? undefined
        : {
            providers: [
              agent("codex", true, true),
              agent("cursor", setup.cursorIsOn, true),
              agent("opencode", true, false),
              agent("traycer", true, false),
            ],
          },
  }),
}));

vi.mock("@/components/onboarding/onboarding-provider-discovery", () => ({
  OnboardingProviderPrefetch: () => <div data-testid="provider-prefetch" />,
}));

vi.mock("@/components/onboarding/onboarding-detected-agents", async () => {
  const { useStreamHostId } = await import("@/lib/host/stream-runtime-context");
  return {
    OnboardingDetectedAgents: () => (
      <div data-testid="agents" data-host-id={useStreamHostId() ?? ""}>
        <input aria-label="Search agents" />
      </div>
    ),
  };
});

vi.mock("@/components/onboarding/onboarding-host-picker", () => ({
  OnboardingHostPickerBar: (props: {
    readonly picker: {
      readonly scope: HostScope;
      readonly onSelectHost: (hostId: string) => void;
    };
  }) => (
    <div
      data-testid="onboarding-host-picker-bar"
      data-host-id={props.picker.scope.hostId ?? ""}
    >
      {props.picker.scope.hosts.map((host) => (
        <button
          key={host.hostId}
          type="button"
          onClick={() => props.picker.onSelectHost(host.hostId)}
        >
          {host.name}
        </button>
      ))}
    </div>
  ),
  OnboardingHostUnavailableNotice: (props: {
    readonly refusal: string | null;
  }) => (
    <div data-testid="host-unavailable" data-refusal={props.refusal ?? ""} />
  ),
}));

vi.mock("@/components/session-import/session-import-wizard", async () => {
  const { useStreamHostId } = await import("@/lib/host/stream-runtime-context");
  return {
    SessionImportWizard: (props: {
      readonly scan: SessionImportScanHandle;
      readonly onBeforeTaskOpen: () => Promise<boolean>;
    }) => {
      const { state, dispatch } = props.scan;
      setup.taskOpens = props.onBeforeTaskOpen;
      return (
        <div data-testid="wizard" data-host-id={useStreamHostId() ?? ""}>
          {state.scannedProviders.map((harness) => (
            <button
              key={harness}
              type="button"
              aria-pressed={!state.disabledHarnesses.has(harness)}
              onClick={() =>
                dispatch({ kind: "providerScopeToggled", harness })
              }
            >
              {harness}
            </button>
          ))}
        </div>
      );
    },
  };
});

vi.mock("@/components/session-import/use-session-import-scan", async () => {
  const { useReducer } = await import("react");
  const { SESSION_IMPORT_INITIAL_STATE, sessionImportWizardReducer } =
    await import("@/components/session-import/session-import-model");
  return {
    useSessionImportScan: (active: boolean) => {
      setup.scanned ||= active;
      const [state, dispatch] = useReducer(sessionImportWizardReducer, {
        ...SESSION_IMPORT_INITIAL_STATE,
        ...setup.scan,
      });
      setup.handle = { state, dispatch };
      return setup.handle;
    },
  };
});

vi.mock("@/hooks/session-import/use-session-import-available", () => ({
  useSessionImportAvailable: () => setup.canImport,
  useSessionImportAvailableFor: (
    client: IHostStreamClient<HostStreamRpcRegistry> | null,
  ) =>
    client === null ||
    client.instanceId !== `first-run-test:${setup.unsupportedImportFor}`,
}));

vi.mock("@/components/settings/host-scope/use-scoped-host-binding", () => ({
  useScopedHostBinding: () => null,
}));

vi.mock("@/components/settings/host-scope/use-scoped-stream-binding", () => ({
  useScopedStreamBinding: (scope: HostScope) =>
    scope.isViewingActive || scope.hostId === null
      ? null
      : streamBindingFor(
          scope.hostId === setup.streamMismatchFor ? "host-a" : scope.hostId,
        ),
}));

vi.mock(
  "@/components/settings/host-scope/use-host-scope",
  async (importOriginal) => ({
    ...(await importOriginal<
      typeof import("@/components/settings/host-scope/use-host-scope")
    >()),
    useHostScopeFor: (selection: HostScopeSelection) => setupScope(selection),
  }),
);

const address = vi.hoisted(() => ({ pathname: "/" }));
const navigateMock = vi.hoisted(() => vi.fn());
vi.mock("@tanstack/react-router", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@tanstack/react-router")>()),
  useNavigate: () => navigateMock,
  useRouter: () => ({ state: { location: address } }),
}));

function setupScope(selection: HostScopeSelection): HostScope {
  const hosts = setup.hostIds.map((hostId) =>
    hostScopeOptionFixture({ hostId, name: hostId }),
  );
  const picked =
    selection.scopedHostId === null
      ? (hosts[0] ?? null)
      : (hosts.find((host) => host.hostId === selection.scopedHostId) ?? null);
  return hostScopeFixture({
    hosts,
    host: picked,
    hostId: picked?.hostId ?? null,
    hostLabel: picked?.name ?? "No host",
    activeHostId: hosts[0]?.hostId ?? null,
    activeHost: hosts[0] ?? null,
    isViewingActive: selection.scopedHostId === null,
    status: selection.scopedHostId === null ? "following" : "ready",
    setHostId: selection.setScopedHostId,
  });
}

const streamBindings = new Map<string, StreamRuntimeBinding>();

function streamBindingFor(hostId: string): StreamRuntimeBinding {
  const existing = streamBindings.get(hostId);
  if (existing !== undefined) return existing;
  const binding: StreamRuntimeBinding = {
    wsStreamClient: fakeWsStreamClient(hostId),
    hostId,
    retain: null,
  };
  streamBindings.set(hostId, binding);
  return binding;
}

function fakeWsStreamClient(
  hostId: string,
): IHostStreamClient<HostStreamRpcRegistry> {
  return {
    subscribe: () => {
      throw new Error("not exercised by this test");
    },
    subscribeWithParamsProvider: () => {
      throw new Error("not exercised by this test");
    },
    close: () => undefined,
    isClosed: () => false,
    isReady: () => true,
    notifyBearerRotated: () => undefined,
    notifyCloudVerdictChanged: () => undefined,
    reconnectAll: () => undefined,
    getMethodSupport: () => "unknown",
    subscribeMethodSupport: () => () => undefined,
    getMethodSchemaVersion: () => null,
    subscribeAvailabilityRecovered: () => () => undefined,
    getClosedReason: () => null,
    onClosed: () => () => undefined,
    instanceId: `first-run-test:${hostId}`,
  };
}

const press = (name: string): void => {
  fireEvent.click(screen.getByRole("button", { name }));
};
const announced = (id: "login-import" | "session-import" | "whats-new-2.0") =>
  Object.hasOwn(useFeatureAnnouncementsStore.getState().consumed, id);
const isSetUp = (): boolean =>
  useOnboardingStore.getState().completedAt !== null;
const guide = (): string => useFirstTaskGuideStore.getState().status;

/** `launch` is how the window opens for somebody the tour is owed to. */
function openFirstRun(phase: "launch" | "closed"): void {
  useWhatsNewStore.setState({ phase, userId: "user-1" });
  render(<FirstRun />);
}

beforeEach(() => {
  window.localStorage.clear();
  Object.assign(setup, {
    hostIds: ["host-a"],
    canImport: true,
    scan: {
      phase: "complete",
      groups: [folderOf("codex", ["a", "b"]), folderOf("cursor", ["c"])],
      scannedProviders: ["codex", "cursor"],
    },
    cursorIsOn: false,
    scanned: false,
    handle: null,
    streamMismatchFor: null,
    unsupportedImportFor: null,
  });
  scenes.length = 0;
  address.pathname = "/";
  navigateMock.mockReset();
  setMobileApp(false);
  useOnboardingStore.setState({ completedAt: null });
  useSessionImportRunStore.setState({ runs: new Map() });
  useFirstTaskGuideStore.setState(useFirstTaskGuideStore.getInitialState());
  useFeatureAnnouncementsStore.setState({ consumed: {}, claimants: {} });
  useWhatsNewStore.setState(useWhatsNewStore.getInitialState());
  useWhatsNewProgressStore.setState(useWhatsNewProgressStore.getInitialState());
  useAuthStore
    .getState()
    .setSignedIn(
      { userId: "user-1", userName: "User One", email: "user@example.com" },
      { userId: "user-1", username: "User One" },
      [],
    );
});

afterEach(() => {
  cleanup();
  setMobileApp(false);
  useAuthStore.getState().setSignedOut();
  useOnboardingStore.getState().reset();
});

describe("FirstRun on a computer", () => {
  it("keeps the linked task underneath when setup ends", () => {
    address.pathname = "/task/epic-1/tab-1";
    openFirstRun("closed");
    press("Come in");
    fireEvent.keyDown(window, { key: "Escape" });
    expect(isSetUp()).toBe(true);
    expect(navigateMock).not.toHaveBeenCalled();
  });

  it("sets up agents and earlier work, then goes on as the tour", () => {
    openFirstRun("launch");
    expect(announced("login-import")).toBe(true);
    expect(screen.queryByTestId("provider-prefetch")).not.toBeNull();
    press("Come in");
    expect(screen.queryByTestId("agents")).not.toBeNull();
    expect(screen.queryByTestId("provider-prefetch")).toBeNull();
    expect(scenes.at(-1)).toMatchObject({
      step: "agents",
      crew: [agentLook("codex"), agentLook("traycer")],
      boxes: 3,
    });
    expect(announced("session-import")).toBe(false);
    press("Next");
    expect(screen.queryByTestId("wizard")).not.toBeNull();
    expect(announced("session-import")).toBe(true);
    // Quitting here brings the setup back, with its tour.
    expect(isSetUp()).toBe(false);
    expect(announced("whats-new-2.0")).toBe(false);

    press("Skip this");
    expect(isSetUp()).toBe(true);
    expect(announced("whats-new-2.0")).toBe(true);
    expect(guide()).toBe("active");
    expect(navigateMock.mock.calls).toEqual([
      [{ to: "/draft/new", replace: true }],
    ]);
    expect(scenes.at(-1)).toMatchObject({ step: 0 });
    expect(useWhatsNewStore.getState().phase).toBe("launch");

    // Leaving from the setup after riding on doesn't end it a second time.
    press("Your agents");
    press("Start working esc");
    expect(guide()).toBe("active");
    expect(navigateMock).toHaveBeenCalledOnce();
    expect(useWhatsNewStore.getState().phase).toBe("closed");
  });

  it.each([
    ["the computer can't import", { canImport: false }],
    ["the scan found nothing", {}],
  ])("has no step for earlier work when %s", (_name, answer) => {
    Object.assign(setup, { scan: { phase: "complete" }, ...answer });
    openFirstRun("closed");
    expect(setup.scanned).toBe(setup.canImport);
    press("Come in");
    expect(screen.queryByRole("button", { name: "Next" })).toBeNull();
    press("Start working");
    expect(isSetUp()).toBe(true);
    // The tour wasn't shown here, so it is still owed where it is owed.
    expect(announced("whats-new-2.0")).toBe(false);
  });

  it("is skipped by leaving it, and lets an open list have its Escape", () => {
    openFirstRun("launch");
    press("Come in");
    const list = document.createElement("div");
    list.setAttribute("data-slot", "popover-content");
    list.setAttribute("data-state", "open");
    document.body.append(list);
    fireEvent.keyDown(window, { key: "Escape" });
    expect(isSetUp()).toBe(false);
    list.remove();

    fireEvent.keyDown(window, { key: "Escape" });
    expect(isSetUp()).toBe(true);
    expect(guide()).toBe("finished");
    // Still to be heard of: they never saw that step.
    expect(announced("session-import")).toBe(false);
    expect(useWhatsNewStore.getState().phase).toBe("closed");
  });

  it("reads the picked computer in both steps", () => {
    setup.hostIds = ["host-a", "host-b"];
    openFirstRun("launch");
    press("Come in");
    press("host-b");
    expect(screen.getByTestId("agents").dataset.hostId).toBe("host-b");
    press("Next");
    expect(screen.getByTestId("wizard").dataset.hostId).toBe("host-b");
  });

  it("shows nothing of another computer while the picked one connects", () => {
    setup.hostIds = ["host-a", "host-b"];
    setup.streamMismatchFor = "host-b";
    openFirstRun("launch");
    press("Come in");
    press("host-b");
    expect(screen.queryByTestId("host-unavailable")).not.toBeNull();
    expect(screen.queryByTestId("agents")).toBeNull();
    expect(scenes.at(-1)?.crew).toEqual([]);
    press("Next");
    expect(screen.queryByTestId("wizard")).toBeNull();
  });

  it("says when the picked computer can't import", () => {
    setup.hostIds = ["host-a", "host-b"];
    setup.unsupportedImportFor = "host-b";
    openFirstRun("launch");
    press("Come in");
    press("host-b");
    press("Next");
    expect(screen.queryByTestId("wizard")).toBeNull();
    expect(screen.getByTestId("host-unavailable").dataset.refusal).toBe(
      "host-b can't import sessions",
    );
  });

  it("leaves out the sessions of an agent that is off, until it or they are turned on", () => {
    const brought = (): readonly (string | null)[] =>
      within(screen.getByTestId("wizard"))
        .getAllByRole("button", { pressed: true })
        .map((each) => each.textContent);
    openFirstRun("launch");
    press("Come in");
    press("Next");
    expect(brought()).toEqual(["codex"]);
    // What the person chose here themselves stays, whatever they look at.
    press("cursor");
    press("codex");
    press("Your agents");
    press("Next");
    expect(brought()).toEqual(["cursor"]);

    press("cursor");
    setup.cursorIsOn = true;
    press("Your agents");
    press("Next");
    expect(brought()).toEqual(["cursor"]);
  });

  it("starts over with them on another computer", () => {
    setup.hostIds = ["host-a", "host-b"];
    openFirstRun("launch");
    press("Come in");
    press("Next");
    const cursor = (): string | null =>
      within(screen.getByTestId("wizard"))
        .getByRole("button", { name: "cursor" })
        .getAttribute("aria-pressed");
    expect(cursor()).toBe("false");
    press("cursor");
    expect(cursor()).toBe("true");
    press("Your agents");
    press("host-b");
    press("Next");
    expect(cursor()).toBe("false");
  });

  it("leaves them out also when the scan or the agents are known late", () => {
    const scan = (): SessionImportScanHandle => {
      if (setup.handle === null) throw new Error("no scan");
      return setup.handle;
    };
    const send = (action: SessionImportWizardAction): void =>
      act(() => scan().dispatch(action));
    Object.assign(setup, {
      scan: { phase: "scanning", groups: [], scannedProviders: [] },
      cursorIsOn: null,
    });
    openFirstRun("launch");
    press("Come in");
    press("Next");
    send({ kind: "scanStarted", providers: ["codex", "cursor"] });
    send({ kind: "scanGroupArrived", group: folderOf("cursor", ["c"]) });
    setup.cursorIsOn = false;
    send({ kind: "scanGroupArrived", group: folderOf("codex", ["a"]) });
    send({
      kind: "scanGroupArrived",
      group: {
        ...folderOf("cursor", ["d"]),
        location: { kind: "folder", path: "/work/late", workspaceId: null },
      },
    });
    expect([...scan().state.selected]).toEqual([
      sessionImportSelectionKey("codex", "a"),
    ]);
  });

  it("makes way for a task opened from the import", async () => {
    openFirstRun("launch");
    press("Come in");
    press("Next");
    await act(async () => {
      expect(await setup.taskOpens()).toBe(true);
    });
    expect(isSetUp()).toBe(true);
    expect(useWhatsNewStore.getState().phase).toBe("closed");
    // The task is opened by the import, not a new draft over it.
    expect(navigateMock).not.toHaveBeenCalled();
    expect(useWhatsNewProgressStore.getState().progress.onStartPage).toBe(true);
  });

  it("stays where the person went while an imported task was opening", async () => {
    openFirstRun("launch");
    press("Come in");
    press("Next");
    const { taskOpens } = setup;
    press("Your agents");
    await act(async () => {
      expect(await taskOpens()).toBe(false);
    });
    expect(isSetUp()).toBe(false);
    expect(useWhatsNewStore.getState().phase).toBe("launch");
  });

  it("leaves the tour to the window the setup was ended in", () => {
    openFirstRun("launch");
    press("Come in");
    act(() => {
      useOnboardingStore.setState({ completedAt: 1 });
    });
    expect(useWhatsNewStore.getState().phase).toBe("closed");
    expect(navigateMock).not.toHaveBeenCalled();
  });
});

describe("FirstRun in the phone app", () => {
  beforeEach(() => setMobileApp(true));

  it.each(["launch", "closed"] as const)(
    "has nothing to set up, and shows the tour only where it is owed (%s)",
    (phase) => {
      openFirstRun(phase);
      expect(isSetUp()).toBe(true);
      expect(guide()).toBe("active");
      expect(announced("session-import")).toBe(true);
      expect(setup.scanned).toBe(false);
      expect(navigateMock).toHaveBeenCalledOnce();
      expect(screen.queryByRole("heading") !== null).toBe(phase === "launch");
      expect(screen.queryByRole("button", { name: "Come in" })).toBeNull();
    },
  );
});
