import {
  cleanup,
  act,
  fireEvent,
  render,
  renderHook,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ReactNode } from "react";
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  onTestFinished,
  vi,
  type Mock,
} from "vitest";
import { assertSettingsSearchTargets } from "@/components/settings/__tests__/settings-search-targets";
import { GeneralSettingsPanel } from "@/components/settings/panels/general-settings-panel";
import {
  CourierFloatingEye,
  CourierViewEyeScope,
  DefaultViewToggle,
} from "@/components/courier/courier-detailed-view-toggle";
import {
  chatProjection,
  coolAllEpics,
  warmEpic,
} from "@/components/layout/tabs/side-strip/__tests__/warm-epic-fixture";
import {
  __getOpenEpicRegistryForTests,
  EpicSessionContext,
  handleHostIds,
} from "@/lib/registries/epic-session-registry";
import {
  setDefaultDetailedView,
  useDefaultDetailedView,
} from "@/stores/courier/courier-detailed-view-store";
import { GENERAL } from "@/components/settings/panels/general-settings.definitions";
import { setMobileApp } from "@/lib/mobile-app";
import {
  isAgentFeedbackRowAvailable,
  isPreventSleepRowAvailable,
  isVoiceInputRowAvailable,
  type SettingsAvailabilityContext,
} from "@/lib/settings/settings-availability";
import { modLabel } from "@/lib/keybindings/platform";
import { clearAllPersistedStores } from "@/lib/persist/wipe";
import { RunnerHostProvider } from "@/providers/runner-host-provider";
import { createFakeRunnerHost } from "../../../../../__tests__/create-fake-runner-host";
import { useAuthStore } from "@/stores/auth/auth-store";
import { useSettingsStore } from "@/stores/settings/settings-store";
import {
  botConfirmSkipped,
  setBotConfirmSkipped,
  useBotRulesListStore,
} from "@/stores/task-bots/bot-rules-list-store";
import { useLocalSnapshotClearStore } from "@/stores/settings/local-snapshot-clear-store";
import type {
  HostLifecycleSetResult,
  HostLifecycleView,
  IHostLifecycleHost,
} from "@traycer-clients/shared/platform/runner-host";

interface CapturedHostQueryArgs {
  readonly method: string;
  readonly client: TestHostClient | null;
}

interface ClearLocalSnapshotsContext {
  readonly hostId: string | null;
  readonly userId: string | null;
}

interface CapturedClearLocalSnapshotsOptions {
  readonly onMutate: () => ClearLocalSnapshotsContext;
  readonly onSuccess: (
    result: { readonly clearedBytes: number },
    variables: Record<string, never>,
    context: ClearLocalSnapshotsContext,
  ) => void;
}

interface CapturedHostMutationArgs {
  readonly method: string;
  readonly client: TestHostClient | null;
  readonly options: CapturedClearLocalSnapshotsOptions;
}

interface HostQueryMocks {
  /** What `useHostBinding` answers: none unless a test signs one in. */
  binding: {
    readonly hostId: string;
    readonly auth: {
      readonly getVoiceAvailability: () => Promise<unknown>;
    };
  } | null;
  queryResult: {
    data: { readonly bytes: number } | undefined;
    isPending: boolean;
    isError: boolean;
  };
  mutationResult: {
    mutate: Mock<(params: Record<string, never>) => void>;
    isPending: boolean;
  };
  capturedQueryArgs: CapturedHostQueryArgs | null;
  capturedMutationArgs: CapturedHostMutationArgs | null;
  getActiveHostId: Mock<() => string | null>;
  activeHostId: string;
  lastTransientTarget: { readonly hostId: string } | null;
  directoryEntries: ReadonlyArray<{
    readonly hostId: string;
    readonly label: string;
    readonly transportDialability: string;
    readonly websocketUrl: string;
  }>;
}

interface TestHostClient {
  readonly getActiveHostId: () => string | null;
}

interface TestPerWindowSnapshot {
  readonly epicTabs: readonly unknown[];
  readonly activeTabId: string | null;
  readonly canvasByTabId: Readonly<Record<string, unknown>>;
  readonly landingDrafts: readonly unknown[];
  readonly activeLandingDraftId: string | null;
}

interface TestWindowsBridge {
  readonly perWindowState: {
    clear?: () => Promise<void>;
    get?: () => Promise<TestPerWindowSnapshot>;
    update?: (patch: Record<string, unknown>) => Promise<void>;
  };
}

const windowsBridgeMock = vi.hoisted(
  (): { current: TestWindowsBridge | null } => ({ current: null }),
);

interface TestFeatureSettingsBridge {
  readonly get: Mock<() => Promise<TestFeatureSettings>>;
  readonly setAgentFeedbackEnabled: Mock<
    (enabled: boolean) => Promise<TestFeatureSettings>
  >;
}

interface TestFeatureSettings {
  readonly agentFeedback: boolean;
}

const hostQueryMocks = vi.hoisted((): HostQueryMocks => ({
  queryResult: {
    data: { bytes: 432 * 1024 * 1024 },
    isPending: false,
    isError: false,
  },
  mutationResult: {
    mutate: vi.fn(),
    isPending: false,
  },
  capturedQueryArgs: null,
  capturedMutationArgs: null,
  getActiveHostId: vi.fn(() => "host-test"),
  activeHostId: "host-test",
  lastTransientTarget: null,
  binding: null,
  directoryEntries: [
    {
      hostId: "host-test",
      label: "Local host",
      transportDialability: "dialable",
      websocketUrl: "ws://local.invalid",
    },
    {
      hostId: "remote-host",
      label: "Remote host",
      transportDialability: "dialable",
      websocketUrl: "ws://remote.invalid",
    },
  ],
}));

vi.mock("@/lib/host", () => ({
  useHostClient: () => ({
    getActiveHostId: hostQueryMocks.getActiveHostId,
  }),
  useHostBinding: () => hostQueryMocks.binding,
}));

vi.mock("@/hooks/host/use-addressable-host-id", () => ({
  useAddressableHostId: () => hostQueryMocks.activeHostId,
}));

vi.mock("@/hooks/host/use-host-directory-list-query", () => ({
  useHostDirectoryList: () => ({ data: hostQueryMocks.directoryEntries }),
}));

vi.mock("@/hooks/host/use-host-client-for", () => ({
  useHostClientFor: (target: { readonly hostId: string } | null) => {
    hostQueryMocks.lastTransientTarget = target;
    if (target === null) return null;
    return {
      getActiveHostId: () => target.hostId,
    };
  },
}));

vi.mock("@/hooks/host/use-host-query", () => ({
  useHostQuery: (args: CapturedHostQueryArgs) => {
    hostQueryMocks.capturedQueryArgs = args;
    return hostQueryMocks.queryResult;
  },
  useHostMutation: (args: CapturedHostMutationArgs) => {
    hostQueryMocks.capturedMutationArgs = args;
    return hostQueryMocks.mutationResult;
  },
}));

vi.mock("sonner", () => ({
  toast: {
    success: vi.fn(),
    error: vi.fn(),
  },
}));

vi.mock("@/lib/persist/wipe", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/persist/wipe")>();
  return {
    ...actual,
    clearAllPersistedStores: vi.fn(() => Promise.resolve()),
  };
});

vi.mock("@/providers/windows-bridge-context", () => ({
  useWindowsBridge: () => windowsBridgeMock.current,
}));

const clearAllPersistedStoresMock = vi.mocked(clearAllPersistedStores);

function makeBridgeWithClear(): TestWindowsBridge {
  return {
    perWindowState: { clear: vi.fn(() => Promise.resolve()) },
  };
}

function makeBridgeWithoutClear(snapshot: TestPerWindowSnapshot): {
  bridge: TestWindowsBridge;
  get: Mock<() => Promise<TestPerWindowSnapshot>>;
  update: Mock<(patch: Record<string, unknown>) => Promise<void>>;
} {
  const get = vi.fn(() => Promise.resolve(snapshot));
  const update = vi.fn(() => Promise.resolve());
  return { bridge: { perWindowState: { get, update } }, get, update };
}

describe("GeneralSettingsPanel", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    hostQueryMocks.queryResult = {
      data: { bytes: 432 * 1024 * 1024 },
      isPending: false,
      isError: false,
    };
    hostQueryMocks.mutationResult.isPending = false;
    hostQueryMocks.capturedQueryArgs = null;
    hostQueryMocks.capturedMutationArgs = null;
    hostQueryMocks.activeHostId = "host-test";
    hostQueryMocks.lastTransientTarget = null;
    hostQueryMocks.getActiveHostId.mockReturnValue("host-test");
    hostQueryMocks.binding = null;
    hostQueryMocks.directoryEntries = [
      {
        hostId: "host-test",
        label: "Local host",
        transportDialability: "dialable",
        websocketUrl: "ws://local.invalid",
      },
      {
        hostId: "remote-host",
        label: "Remote host",
        transportDialability: "dialable",
        websocketUrl: "ws://remote.invalid",
      },
    ];
    windowsBridgeMock.current = null;
    clearAllPersistedStoresMock.mockClear();
    clearAllPersistedStoresMock.mockResolvedValue(undefined);
    useAuthStore.setState({
      status: "signed-in",
      profile: {
        userId: "owner-test",
        userName: "Owner Test",
        email: "owner@example.com",
      },
      contextMetadata: {
        userId: "owner-test",
        username: "owner",
      },
    });
    useLocalSnapshotClearStore.setState({ clearedAtByScope: {} });
    useSettingsStore.setState({
      quoteReplyEnabled: true,
      mobileSwipeHistory: false,
      linkOpen: {
        default: "in-app",
        markdown: "in-app",
        terminal: "in-app",
        github: "in-app",
        image: "in-app",
      },
      browserDevOrigins: [],
    });
  });

  it("sets the default chat view and stays in sync with the New task eye", () => {
    const defaultView = renderHook(() => useDefaultDetailedView());
    render(
      <QueryClientProvider client={new QueryClient()}>
        <DefaultViewToggle />
        <GeneralSettingsPanel />
      </QueryClientProvider>,
    );

    choose("Default chat view", "Detailed view");
    expect(defaultView.result.current).toBe(true);
    expect(
      screen.getByRole("combobox", { name: "Default chat view" }).textContent,
    ).toContain("Detailed view");

    fireEvent.click(screen.getByTestId("courier-detailed-view-toggle"));
    expect(
      screen.getByRole("combobox", { name: "Default chat view" }).textContent,
    ).toContain("Focused view");

    act(() => setDefaultDetailedView(true));
    expect(
      screen.getByRole("combobox", { name: "Default chat view" }).textContent,
    ).toContain("Detailed view");
  });

  it("keeps a never-switched open bot eye in sync with the default chat view setting", () => {
    const chatId = "settings-panel-never-switched-bot";
    const epicId = "settings-panel-default-chat-view";
    const hostId = "host-settings-panel-default-chat-view";
    setDefaultDetailedView(false);
    warmEpic(epicId, [
      chatProjection(chatId, {
        hostId,
        chatKind: "bot",
        oldHistory: { version: 1, state: "new" },
      }),
    ]);
    const handle = __getOpenEpicRegistryForTests().peek(epicId);
    if (handle === null) throw new Error(`${epicId} is not warm`);
    handleHostIds.set(handle, hostId);

    const mounted = render(
      <QueryClientProvider client={new QueryClient()}>
        <EpicSessionContext value={handle}>
          <CourierViewEyeScope chatId={chatId} loaded hasMessages>
            <CourierFloatingEye hidden={false} dock={null} />
          </CourierViewEyeScope>
        </EpicSessionContext>
        <GeneralSettingsPanel />
      </QueryClientProvider>,
    );

    try {
      const eye = screen.getByTestId("courier-detailed-view-toggle");
      expect(eye.getAttribute("aria-pressed")).toBe("false");

      choose("Default chat view", "Detailed view");
      expect(eye.getAttribute("aria-pressed")).toBe("true");

      choose("Default chat view", "Focused view");
      expect(eye.getAttribute("aria-pressed")).toBe("false");
    } finally {
      mounted.unmount();
      coolAllEpics();
    }
  });

  it("offers the voice for calls where the server offers voices", async () => {
    hostQueryMocks.binding = {
      hostId: "host-test",
      auth: {
        getVoiceAvailability: () =>
          Promise.resolve({
            kind: "ok",
            available: true,
            voiceSelection: {
              version: 1,
              defaultVoice: "marin",
              voices: ["cedar", "marin"],
              exactVoiceRenewal: true,
            },
          }),
      },
    };
    renderPanel();

    const control = await screen.findByRole("combobox", {
      name: "Voice for calls",
    });

    expect(control.textContent).toBe("Default (Marin)");
  });

  afterEach(() => {
    cleanup();
    setDefaultDetailedView(false);
    vi.restoreAllMocks();
    setMobileApp(false);
    useAuthStore.getState().setSignedOut();
    useLocalSnapshotClearStore.setState({ clearedAtByScope: {} });
    delete (globalThis as { runnerHost?: unknown }).runnerHost;
  });

  it("reflects Agent feedback and calls setAgentFeedbackEnabled when toggled", async () => {
    const bridge: TestFeatureSettingsBridge = {
      get: vi.fn(() => Promise.resolve({ agentFeedback: true })),
      setAgentFeedbackEnabled: vi.fn((enabled) =>
        Promise.resolve({ agentFeedback: enabled }),
      ),
    };
    (globalThis as { runnerHost?: unknown }).runnerHost = {
      platform: { featureSettings: bridge },
    };

    renderPanel();

    const toggle = screen.getByRole("switch", {
      name: "Let agents draft feedback for you to review",
    });
    await waitFor(() => expect(toggle.hasAttribute("disabled")).toBe(false));
    expect(toggle.getAttribute("aria-checked")).toBe("true");
    fireEvent.click(toggle);
    await waitFor(() =>
      expect(bridge.setAgentFeedbackEnabled).toHaveBeenCalledWith(false),
    );
  });

  it("surfaces feature-settings read failures and keeps agent feedback disabled", async () => {
    const bridge: TestFeatureSettingsBridge = {
      get: vi.fn(() => Promise.reject(new Error("invalid config"))),
      setAgentFeedbackEnabled: vi.fn((enabled) =>
        Promise.resolve({ agentFeedback: enabled }),
      ),
    };
    (globalThis as { runnerHost?: unknown }).runnerHost = {
      platform: { featureSettings: bridge },
    };

    renderPanel();

    expect(
      (await screen.findAllByText(/Couldn't read feature settings/)).length,
    ).toBeGreaterThan(0);
    expect(
      screen
        .getByRole("switch", {
          name: "Let agents draft feedback for you to review",
        })
        .hasAttribute("disabled"),
    ).toBe(true);
    expect(bridge.setAgentFeedbackEnabled).not.toHaveBeenCalled();
  });

  it("no longer renders the rows that moved to the Layout page", () => {
    renderPanel();

    expect(
      screen.queryByRole("switch", { name: "Pin context usage breakdown" }),
    ).toBeNull();
    expect(
      screen.queryByRole("switch", { name: "Show global resources button" }),
    ).toBeNull();
    // Queried by the control the Layout page actually renders for it - the
    // name this ever had as a switch here was never the one the row used.
    expect(
      screen.queryByRole("group", { name: "Resource chips on sidebar rows" }),
    ).toBeNull();
    expect(screen.queryByRole("switch", { name: "Home tab" })).toBeNull();
    expect(screen.queryByText("Layout")).toBeNull();
  });

  it("saves the mobile swipe preference from General settings", async () => {
    setMobileApp(true);
    renderPanel();
    fireEvent.click(
      screen.getByRole("switch", { name: "Swipe for back and forward" }),
    );
    expect(useSettingsStore.getState().mobileSwipeHistory).toBe(true);
    const key = useSettingsStore.persist.getOptions().name;
    if (key === undefined) throw new Error("settings key is missing");
    const saved = localStorage.getItem(key);
    expect(saved).not.toBeNull();
    useSettingsStore.setState({ mobileSwipeHistory: false });
    if (saved === null) throw new Error("settings were not persisted");
    localStorage.setItem(key, saved);
    await useSettingsStore.persist.rehydrate();
    expect(useSettingsStore.getState().mobileSwipeHistory).toBe(true);
  });

  it("renders the quote reply row and toggles the setting", () => {
    renderPanel();

    expect(useSettingsStore.getState().quoteReplyEnabled).toBe(true);
    const toggle = screen.getByRole("switch", {
      name: "Quote reply on text selection",
    });

    fireEvent.click(toggle);

    expect(useSettingsStore.getState().quoteReplyEnabled).toBe(false);
  });

  it.each([
    { window: "archive" as const, name: "Ask before archiving a bot" },
    { window: "delete" as const, name: "Ask before deleting a bot" },
  ])(
    "brings the $window window back for this person only, and stores it",
    async ({ window: asks, name }) => {
      const other = asks === "archive" ? "delete" : "archive";
      setBotConfirmSkipped("owner-test", asks, true);
      setBotConfirmSkipped("owner-test", other, true);
      setBotConfirmSkipped("someone-else", asks, true);
      onTestFinished(() => {
        useBotRulesListStore.setState({ skipped: {} });
      });
      renderPanel();
      const toggle = screen.getByRole("switch", { name });
      expect(toggle.getAttribute("aria-checked")).toBe("false");

      fireEvent.click(toggle);

      await useBotRulesListStore.persist.rehydrate();
      expect(toggle.getAttribute("aria-checked")).toBe("true");
      expect(botConfirmSkipped("owner-test", asks)).toBe(false);
      expect(botConfirmSkipped("owner-test", other)).toBe(true);
      expect(botConfirmSkipped("someone-else", asks)).toBe(true);

      fireEvent.click(toggle);
      expect(botConfirmSkipped("owner-test", asks)).toBe(true);
    },
  );

  it("labels the steering chord with the platform modifier", () => {
    renderPanel();

    const chord = `${modLabel()}+Enter`;
    expect(
      screen.getByRole("switch", { name: `Steer with ${chord}` }),
    ).toBeTruthy();
    expect(
      screen.getByText(
        `While a turn is running on a supported harness, ${chord} sends the composer text as a same-turn steering message that jumps the queue. Plain Enter keeps queueing, except in a bot's or a thread's chat outside Detailed view, where Enter steers too.`,
      ),
    ).toBeTruthy();
  });

  // The Danger Zone used to mix three scopes in one red box: one machine's
  // snapshots, this device's installation, and this app's state. Only the last
  // is app-global, so it is the only one that stays; the other two live on the
  // machine's own page, where the title already names the target.
  it("keeps only the app-global destructive action", () => {
    renderPanel();

    expect(
      screen.getByRole("button", { name: "Clear local app state" }),
    ).toBeTruthy();
    expect(
      screen.queryByRole("button", { name: "Clear file edit snapshots" }),
    ).toBeNull();
    expect(screen.queryByRole("button", { name: "Remove Traycer" })).toBeNull();
  });

  it("opens the confirm dialog when clicking Clear local app state", () => {
    renderPanel();

    expect(clearAllPersistedStoresMock).not.toHaveBeenCalled();
    fireEvent.click(
      screen.getByRole("button", { name: "Clear local app state" }),
    );

    expect(screen.getByText("Clear local app state?")).toBeTruthy();
    // Opening the dialog must not trigger the wipe.
    expect(clearAllPersistedStoresMock).not.toHaveBeenCalled();
  });

  it("does nothing when the confirm dialog is cancelled", () => {
    renderPanel();

    fireEvent.click(
      screen.getByRole("button", { name: "Clear local app state" }),
    );
    fireEvent.click(getDialogButton("Cancel"));

    expect(clearAllPersistedStoresMock).not.toHaveBeenCalled();
  });

  it("calls clearAllPersistedStores with a hostClear function when the bridge exposes clear", async () => {
    const bridge = makeBridgeWithClear();
    windowsBridgeMock.current = bridge;

    renderPanel();

    fireEvent.click(
      screen.getByRole("button", { name: "Clear local app state" }),
    );
    fireEvent.click(getDialogButton("Clear local app state"));

    await waitFor(() => {
      expect(clearAllPersistedStoresMock).toHaveBeenCalledTimes(1);
    });
    const arg = clearAllPersistedStoresMock.mock.calls[0]?.[0];
    const hostClear = arg.hostClear;
    expect(typeof hostClear).toBe("function");

    if (hostClear !== null) {
      void hostClear();
    }
    expect(bridge.perWindowState.clear).toHaveBeenCalledTimes(1);
  });

  it("clears desktop per-window state via get + update when the bridge lacks clear", async () => {
    const { bridge, get, update } = makeBridgeWithoutClear({
      epicTabs: [{ id: "tab-1" }],
      activeTabId: "tab-1",
      canvasByTabId: { "tab-1": { foo: 1 }, "tab-2": { bar: 2 } },
      landingDrafts: [{ id: "draft-1" }],
      activeLandingDraftId: "draft-1",
    });
    windowsBridgeMock.current = bridge;

    renderPanel();

    fireEvent.click(
      screen.getByRole("button", { name: "Clear local app state" }),
    );
    fireEvent.click(getDialogButton("Clear local app state"));

    await waitFor(() => {
      expect(clearAllPersistedStoresMock).toHaveBeenCalledTimes(1);
    });
    // The fallback resolves a host clear function (NOT null) that degrades
    // through get + update instead of leaving host state intact.
    const hostClear = clearAllPersistedStoresMock.mock.calls[0]?.[0].hostClear;
    expect(typeof hostClear).toBe("function");

    if (hostClear !== null) {
      await hostClear();
    }
    expect(get).toHaveBeenCalledTimes(1);
    // Deletes every existing canvas key by sending `null`, and resets the rest.
    expect(update).toHaveBeenCalledWith({
      epicTabs: [],
      activeTabId: null,
      canvasByTabId: { "tab-1": null, "tab-2": null },
      landingDrafts: [],
      activeLandingDraftId: null,
    });
  });

  it("calls clearAllPersistedStores with hostClear null in web mode (no bridge)", async () => {
    windowsBridgeMock.current = null;

    renderPanel();

    fireEvent.click(
      screen.getByRole("button", { name: "Clear local app state" }),
    );
    fireEvent.click(getDialogButton("Clear local app state"));

    await waitFor(() => {
      expect(clearAllPersistedStoresMock).toHaveBeenCalledTimes(1);
    });
    expect(clearAllPersistedStoresMock.mock.calls[0]?.[0]).toEqual({
      hostClear: null,
    });
  });

  it("renders the three named section headers in order", () => {
    renderPanel();

    const chat = screen.getByText("Messages & composer");
    const agents = screen.getByText("Agents");
    const danger = screen.getByText("Danger Zone");

    expect(documentPosition(chat, agents)).toBe("before");
    expect(documentPosition(agents, danger)).toBe("before");
  });

  // Both rows moved to the scoped host's Overview: each acts on ONE machine's
  // local data, and this page is app-wide and names no machine.
  it("no longer carries the import or data-migration rows", () => {
    renderPanel();

    expect(screen.queryByTestId("settings-import-sessions")).toBeNull();
    expect(screen.queryByTestId("settings-reattempt-migration")).toBeNull();
    expect(screen.queryByText("Setup & migration")).toBeNull();
  });

  it("omits Prevent sleep in the installed mobile app and still draws the Agents group", () => {
    setMobileApp(true);

    renderPanel();

    // Prevent sleep hides with the power bridge; the branch prefix is drawn
    // in every shell, so Agents is never a heading over an empty card.
    expect(screen.queryByText("Running agents")).toBeNull();
    expect(screen.queryByText("Prevent sleep while running")).toBeNull();
    expect(
      screen.getByRole("heading", { level: 2, name: "Agents" }),
    ).not.toBeNull();
    expect(
      screen.getByRole("textbox", { name: "Branch prefix" }),
    ).not.toBeNull();
    expect(screen.getByText("Messages & composer")).not.toBeNull();
    expect(screen.getByText("Danger Zone")).not.toBeNull();
  });

  it("renders named sections as h2 headings outside separate bordered cards", () => {
    renderPanel();

    // SettingsGroup renders real <h2> labels, not row-shaped bands inside a
    // single shared card. Each group is its own <section>; the h2 and the
    // bordered rows-container are siblings.
    const sectionTitles = [
      "Messages & composer",
      "Agents",
      "Danger Zone",
    ] as const;

    const headings = sectionTitles.map((title) =>
      screen.getByRole("heading", { level: 2, name: title }),
    );

    for (const heading of headings) {
      const section = heading.closest("section");
      expect(section).not.toBeNull();
      // Heading sits outside the bordered card (sibling of the card div).
      expect(heading.closest("div.rounded-lg")).toBeNull();
      expect(section?.contains(heading)).toBe(true);
    }

    // Representative rows live inside each section's card, not the heading.
    const voice = screen.getByText("Voice input");
    const preventSleep = screen.getByText("Prevent sleep while running");
    const snapshots = screen.getByText("Local app state");

    const chatHeading = headings[0];
    const agentsHeading = headings[1];
    const dangerHeading = headings[2];

    // Heading and its rows do NOT share the closest bordered card.
    expect(chatHeading.closest("div.rounded-lg")).toBeNull();
    expect(voice.closest("div.rounded-lg")).not.toBeNull();
    expect(voice.closest("div.rounded-lg")).not.toBe(
      chatHeading.closest("div.rounded-lg"),
    );

    // Two rows in the same group DO share the bordered card.
    const quote = screen.getByText("Quote reply on text selection");
    expect(voice.closest("div.rounded-lg")).toBe(
      quote.closest("div.rounded-lg"),
    );

    // Rows from different groups do NOT share a card.
    expect(voice.closest("div.rounded-lg")).not.toBe(
      preventSleep.closest("div.rounded-lg"),
    );
    expect(preventSleep.closest("div.rounded-lg")).not.toBe(
      snapshots.closest("div.rounded-lg"),
    );

    // Each heading's section owns its representative row.
    expect(chatHeading.closest("section")).toBe(voice.closest("section"));
    expect(agentsHeading.closest("section")).toBe(
      preventSleep.closest("section"),
    );
    expect(dangerHeading.closest("section")).toBe(snapshots.closest("section"));
    // Distinct sections per group.
    expect(chatHeading.closest("section")).not.toBe(
      agentsHeading.closest("section"),
    );
  });

  it("places representative rows under the correct section headers", () => {
    renderPanel();

    const chat = screen.getByText("Messages & composer");
    const agents = screen.getByText("Agents");
    const danger = screen.getByText("Danger Zone");

    const voice = screen.getByText("Voice input");
    const quote = screen.getByText("Quote reply on text selection");
    const preventSleep = screen.getByText("Prevent sleep while running");
    const snapshots = screen.getByText("Local app state");

    // Messages & composer rows sit between that header and Agents.
    expect(documentPosition(chat, voice)).toBe("before");
    expect(documentPosition(voice, quote)).toBe("before");
    expect(documentPosition(quote, agents)).toBe("before");

    // Agents rows sit between that header and Danger Zone.
    expect(documentPosition(agents, preventSleep)).toBe("before");
    expect(documentPosition(preventSleep, danger)).toBe("before");
    // Prevent sleep is not still in Messages & composer.
    expect(documentPosition(chat, preventSleep)).toBe("before");
    expect(documentPosition(preventSleep, agents)).not.toBe("before");

    // Danger Zone content after its header.
    expect(documentPosition(danger, snapshots)).toBe("before");
  });

  it("no longer renders the default-permission row - it moved to Permissions ▸ Modes", () => {
    renderPanel();

    expect(screen.queryByText("New conversations start in")).toBeNull();
    expect(screen.queryByText("Default permission mode")).toBeNull();
  });

  it("renders the Worktree branch prefix editor (moved from Worktrees)", () => {
    renderPanel();

    // The global default now lives on General (the Worktrees page is
    // inventory-only). Assert the actual editor mounted, not just its label
    // text, so a regression that drops `WorktreeBranchPrefixSection` fails
    // loudly here.
    screen.getByRole("textbox", { name: "Branch prefix" });
    screen.getByText("Worktree branch prefix");
  });

  it("puts the Agents rows in order and draws no old group headings or radios", () => {
    const featureSettings: TestFeatureSettingsBridge = {
      get: vi.fn(() => Promise.resolve({ agentFeedback: true })),
      setAgentFeedbackEnabled: vi.fn((enabled) =>
        Promise.resolve({ agentFeedback: enabled }),
      ),
    };
    const view = lifecycleView();
    const hostLifecycle: IHostLifecycleHost = {
      get: () => Promise.resolve(view),
      set: () =>
        Promise.resolve({
          kind: "applied",
          view,
        } satisfies HostLifecycleSetResult),
      onChange: () => ({ dispose: () => undefined }),
      quit: null,
    };
    const runnerHost = createFakeRunnerHost({ hostLifecycle });
    (globalThis as { runnerHost?: unknown }).runnerHost = {
      platform: { featureSettings },
    };

    render(
      <QueryClientProvider
        client={
          new QueryClient({
            defaultOptions: { queries: { retry: false, gcTime: 0 } },
          })
        }
      >
        <RunnerHostProvider runnerHost={runnerHost}>
          <GeneralSettingsPanel />
        </RunnerHostProvider>
      </QueryClientProvider>,
    );

    const agents = screen.getByTestId("settings-general-agents");
    expect(
      within(agents).getByRole("heading", { level: 2, name: "Agents" }),
    ).not.toBeNull();

    const preventSleep = within(agents).getByText(
      "Prevent sleep while running",
    );
    const lifecycle = within(agents).getByText("When you quit Traycer");
    const prefix = within(agents).getByText("Worktree branch prefix");
    expect(within(agents).queryByText("Agent roles")).toBeNull();

    expect(documentPosition(preventSleep, lifecycle)).toBe("before");
    expect(documentPosition(lifecycle, prefix)).toBe("before");

    expect(
      screen.queryByRole("heading", { name: "Running agents" }),
    ).toBeNull();
    expect(screen.queryByRole("heading", { name: "Worktrees" })).toBeNull();
    expect(screen.queryByRole("heading", { name: "Experimental" })).toBeNull();
    expect(screen.queryByRole("radiogroup")).toBeNull();
    expect(screen.queryByTestId("host-lifecycle-card")).toBeNull();
    expect(screen.queryByTestId("host-lifecycle-options")).toBeNull();
    expect(
      screen.getByRole("combobox", { name: "When you quit Traycer" }),
    ).not.toBeNull();
  });

  // Every anchored General entry the search index offers must land on exactly
  // one element in the shell that offers it, and on none where it is
  // withheld. Each case turns on ONE gate, so an entry left always-available
  // while its row is gated fails the case whose gate is off.
  describe("search targets", () => {
    afterEach(() => {
      setMobileApp(false);
    });

    it("matches the index with every bridge absent", () => {
      const context: SettingsAvailabilityContext = {
        runnerHost: null,
        featureSettings: null,
        mobileApp: false,
        phoneLayout: false,
        soundtrackOffered: false,
        soundtrackRecordingOffered: false,
        soundtrackSetPiecesOffered: false,
        soundtrackOn: false,
        tracyOn: false,
      };
      expect(isAgentFeedbackRowAvailable(context)).toBe(false);
      const { container } = render(panelTree());

      assertSettingsSearchTargets("general", context, container);
    });

    it("matches the index with only the feature-settings bridge", () => {
      const featureSettings: TestFeatureSettingsBridge = {
        get: vi.fn(() => Promise.resolve({ agentFeedback: true })),
        setAgentFeedbackEnabled: vi.fn((enabled) =>
          Promise.resolve({ agentFeedback: enabled }),
        ),
      };
      (globalThis as { runnerHost?: unknown }).runnerHost = {
        platform: { featureSettings },
      };
      const context: SettingsAvailabilityContext = {
        runnerHost: null,
        featureSettings,
        mobileApp: false,
        phoneLayout: false,
        soundtrackOffered: false,
        soundtrackRecordingOffered: false,
        soundtrackSetPiecesOffered: false,
        soundtrackOn: false,
        tracyOn: false,
      };
      expect(isAgentFeedbackRowAvailable(context)).toBe(true);
      const { container } = render(panelTree());

      assertSettingsSearchTargets("general", context, container);
    });

    it("matches the index in the installed mobile app", () => {
      setMobileApp(true);
      const context: SettingsAvailabilityContext = {
        runnerHost: null,
        featureSettings: null,
        mobileApp: true,
        phoneLayout: true,
        soundtrackOffered: false,
        soundtrackRecordingOffered: false,
        soundtrackSetPiecesOffered: false,
        soundtrackOn: false,
        tracyOn: false,
      };
      expect(isVoiceInputRowAvailable(context)).toBe(false);
      expect(isPreventSleepRowAvailable(context)).toBe(false);
      const { container } = render(panelTree());

      assertSettingsSearchTargets("general", context, container);
    });

    it("offers the voice input row in the installed mobile app with a recognizer of its own", () => {
      setMobileApp(true);
      const runnerHost = createFakeRunnerHost({
        deviceDictation: {
          isAvailable: () => Promise.resolve(true),
          open: () => {
            throw new Error("the settings page opens no session");
          },
        },
      });
      const context: SettingsAvailabilityContext = {
        runnerHost,
        featureSettings: null,
        mobileApp: true,
        phoneLayout: true,
        soundtrackOffered: false,
        soundtrackRecordingOffered: false,
        soundtrackSetPiecesOffered: false,
        soundtrackOn: false,
        tracyOn: false,
      };
      expect(isVoiceInputRowAvailable(context)).toBe(true);
      const { container } = render(
        <RunnerHostProvider runnerHost={runnerHost}>
          {panelTree()}
        </RunnerHostProvider>,
      );

      assertSettingsSearchTargets("general", context, container);
      expect(
        container.querySelector(
          `[data-settings-anchor="${GENERAL.definitions.voiceInput.anchor}"]`,
        ),
      ).not.toBeNull();
    });
  });
});

function choose(control: string, option: string): void {
  fireEvent.keyDown(screen.getByRole("combobox", { name: control }), {
    key: "ArrowDown",
  });
  const item = screen.getByRole("option", { name: option });
  fireEvent.focus(item);
  fireEvent.keyDown(item, { key: "Enter" });
}

function documentPosition(
  earlier: HTMLElement,
  later: HTMLElement,
): "before" | "after" | "unrelated" {
  const relation = earlier.compareDocumentPosition(later);
  if ((relation & Node.DOCUMENT_POSITION_FOLLOWING) !== 0) return "before";
  if ((relation & Node.DOCUMENT_POSITION_PRECEDING) !== 0) return "after";
  return "unrelated";
}

function getDialogButton(name: string): HTMLElement {
  return within(screen.getByRole("dialog")).getByRole("button", { name });
}

function renderPanel(): QueryClient {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false, gcTime: 0 } },
  });
  render(
    <QueryClientProvider client={queryClient}>
      <span
        aria-hidden
        data-testid="active-host-probe"
        data-bound-host-id={hostQueryMocks.activeHostId}
      />
      <GeneralSettingsPanel />
    </QueryClientProvider>,
  );
  return queryClient;
}

function lifecycleView(): HostLifecycleView {
  return {
    desired: { mode: "background", rev: 1, updatedBy: null, updatedAt: null },
    applied: {
      localHostCapability: "managed",
      supervisor: "enforcing",
      admittedAs: null,
    },
    pending: "none",
  };
}

/** The panel alone, with no runner host above it. */
function panelTree(): ReactNode {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false, gcTime: 0 } },
  });
  return (
    <QueryClientProvider client={queryClient}>
      <GeneralSettingsPanel />
    </QueryClientProvider>
  );
}
