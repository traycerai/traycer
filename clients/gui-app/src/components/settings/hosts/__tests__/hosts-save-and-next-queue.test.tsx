import {
  queueHostMocks,
  installVirtualLayout,
  makeQueueOverride,
  mountRealEditorsQueue,
  holdEditorRequest,
} from "./hosts-save-and-next-queue-test-support";
import { afterEach, describe, expect, it, onTestFinished, vi } from "vitest";
import { Toaster, toast } from "sonner";
import { useMemo, type ReactNode } from "react";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  HostsListNavigationContext,
  type HostsListNavigation,
} from "@/components/settings/hosts/hosts-list-navigation";
import { SaveAndNextButton } from "@/components/settings/hosts/save-and-next";
import { HostsListPane } from "@/components/settings/hosts/hosts-list";
import {
  buildHostsListPresentation,
  type HostListRowItem,
  type HostsListPresentation,
} from "@/components/settings/hosts/hosts-page-model";
import {
  configurationItem,
  resetTeamPageHarness,
  TEAM_TEST_VIEWER,
} from "@/components/settings/environment/__tests__/team-configuration-test-support";
import { altLabel, altSpokenLabel } from "@/lib/keybindings/platform";
import { hostOverrideQueryKeys } from "@/lib/query-keys/host-override-keys";
import { useHostsPageStore } from "@/stores/settings/hosts-page-store";
import { useSettingsHostScopeStore } from "@/stores/settings/settings-host-scope-store";
import { jsonEnvironmentAnswer } from "../../../../../__tests__/create-fake-runner-host";

function renderWithQuery(node: ReactNode): void {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  render(<QueryClientProvider client={client}>{node}</QueryClientProvider>);
}

function QueueHarness(props: {
  readonly save: () => Promise<boolean>;
  readonly selectHost: (hostId: string) => void;
  readonly readNextHostId: (hostId: string) => string | null;
  readonly registerAdvance: (advance: () => void) => () => void;
  readonly readCurrentHostId: () => string | null;
}): ReactNode {
  const navigation = useMemo<HostsListNavigation>(
    () => ({
      currentHostId: "host-a",
      readCurrentHostId: props.readCurrentHostId,
      readNextHostId: props.readNextHostId,
      hostLabel: (hostId) => hostId,
      selectHost: props.selectHost,
      registerAdvance: props.registerAdvance,
    }),
    [
      props.readCurrentHostId,
      props.readNextHostId,
      props.registerAdvance,
      props.selectHost,
    ],
  );
  return (
    <HostsListNavigationContext.Provider value={navigation}>
      <select aria-label="Unrelated choice">
        <option value="one">one</option>
      </select>
      <SaveAndNextButton
        hasField={() => true}
        disabled={false}
        save={props.save}
      />
    </HostsListNavigationContext.Provider>
  );
}

function computerRow(hostId: string): HostListRowItem {
  return {
    hostId,
    name: hostId,
    shortId: hostId.slice(0, 4),
    isDuplicateName: false,
    displayLabel: hostId,
    kind: "computer",
    isStillLocal: false,
    localLabel: null,
    platformLabel: "macOS",
    dotTone: "online",
    isOnline: true,
    statusWord: null,
    sandboxState: null,
    sandboxBucket: null,
    isAutomationSandbox: false,
    sandboxSummary: null,
    currentVersion: "1.0.0",
    desiredVersion: null,
    latestAvailableVersion: null,
    updatesExternallyManaged: false,
    policyRoute: { kind: "registry" },
    canUpdate: false,
    isQueuedForUpdate: false,
    versionFacts: null,
    hasDifferences: false,
  };
}

function presentation(count: number): HostsListPresentation {
  const envHosts: HostListRowItem[] = [];
  for (let index = 0; index < count; index += 1) {
    envHosts.push(computerRow(`h${String(index).padStart(3, "0")}`));
  }
  return buildHostsListPresentation({
    envName: "Personal",
    envHosts,
    stillLocalHosts: [],
    query: "",
    differs: false,
    hostFilter: null,
    hostFilterLabel: null,
    stickHostId: null,
    summaryByHostId: new Map(),
    listSegment: "computers",
    suspendedExpanded: false,
    offlineShown: 0,
    localOfflineShown: false,
  });
}

describe("Save and next queue", () => {
  let restoreVirtual: (() => void) | null = null;

  afterEach(() => {
    cleanup();
    restoreVirtual?.();
    restoreVirtual = null;
    queueHostMocks.hosts = [];
    useHostsPageStore.getState().reset();
    useSettingsHostScopeStore.getState().reset();
    resetTeamPageHarness();
  });

  it("stays on the host when the save returns false or throws", async () => {
    const selectHost = vi.fn();
    const pending = Promise.withResolvers<boolean>();
    const save = vi.fn(() => pending.promise);
    const readNextHostId = vi.fn(() => "host-b");
    renderWithQuery(
      <QueueHarness
        save={save}
        selectHost={selectHost}
        readNextHostId={readNextHostId}
        readCurrentHostId={() => "host-a"}
        registerAdvance={() => () => undefined}
      />,
    );
    const user = userEvent.setup();
    const button = screen.getByTestId("hosts-save-and-next");
    button.focus();
    await user.keyboard("{Enter}");
    expect(button.getAttribute("aria-disabled")).toBe("true");
    expect(button).toHaveProperty("disabled", false);
    expect(document.activeElement).toBe(button);
    await user.keyboard("{Enter}");
    await act(async () => {
      pending.resolve(false);
      await pending.promise;
    });
    await waitFor(() =>
      expect(button.hasAttribute("aria-disabled")).toBe(false),
    );
    expect(document.activeElement).toBe(button);
    expect(save).toHaveBeenCalledTimes(1);
    expect(selectHost).not.toHaveBeenCalled();
    cleanup();

    const thrown = vi.fn(() => Promise.reject(new Error("network")));
    const selectAfterThrow = vi.fn();
    renderWithQuery(
      <QueueHarness
        save={thrown}
        selectHost={selectAfterThrow}
        readNextHostId={() => "host-b"}
        readCurrentHostId={() => "host-a"}
        registerAdvance={() => () => undefined}
      />,
    );
    await act(() => {
      fireEvent.click(screen.getByTestId("hosts-save-and-next"));
      return Promise.resolve();
    });
    expect(thrown).toHaveBeenCalledTimes(1);
    expect(selectAfterThrow).not.toHaveBeenCalled();
  });

  it("advances to the next host captured when the press started", async () => {
    const next = { id: "host-b" };
    let resolveSave: (saved: boolean) => void = () => undefined;
    const save = vi.fn(
      () =>
        new Promise<boolean>((resolve) => {
          resolveSave = resolve;
        }),
    );
    const selectHost = vi.fn();
    renderWithQuery(
      <QueueHarness
        save={save}
        selectHost={selectHost}
        readNextHostId={() => next.id}
        readCurrentHostId={() => "host-a"}
        registerAdvance={() => () => undefined}
      />,
    );
    await act(() => {
      fireEvent.click(screen.getByTestId("hosts-save-and-next"));
      return Promise.resolve();
    });
    next.id = "host-c";
    await act(() => {
      resolveSave(true);
      return Promise.resolve();
    });
    expect(selectHost).toHaveBeenCalledTimes(1);
    expect(selectHost).toHaveBeenCalledWith("host-b");
  });

  it("names the platform chord and presses through the registered advance", async () => {
    const registered: { current: (() => void) | null } = { current: null };
    const save = vi.fn(() => Promise.resolve(false));
    renderWithQuery(
      <QueueHarness
        save={save}
        selectHost={() => undefined}
        readNextHostId={() => "host-b"}
        readCurrentHostId={() => "host-a"}
        registerAdvance={(advance) => {
          registered.current = advance;
          return () => {
            registered.current = null;
          };
        }}
      />,
    );
    const button = screen.getByTestId("hosts-save-and-next");
    expect(button.textContent).toContain(`${altLabel()}↓`);
    expect(button.getAttribute("aria-keyshortcuts")).toBe("Alt+ArrowDown");
    expect(button.getAttribute("aria-label")).toBe(
      `Save and next, host-b, ${altSpokenLabel()} Down`,
    );
    const select = screen.getByRole("combobox", { name: "Unrelated choice" });
    fireEvent.keyDown(select, { key: "ArrowDown", altKey: true });
    fireEvent.keyDown(document, { key: "ArrowDown", altKey: true });
    expect(save).not.toHaveBeenCalled();
    await act(() => {
      registered.current?.();
      return Promise.resolve();
    });
    expect(save).toHaveBeenCalledTimes(1);
  });

  it("asks the list virtualizer to scroll the next host into view", () => {
    const scrollTops: number[] = [];
    restoreVirtual = installVirtualLayout(scrollTops);
    const rows = presentation(80);
    const pane = (
      reveal: { readonly hostId: string; readonly at: number } | null,
    ) => (
      <HostsListPane
        presentation={rows}
        selectedHostId={null}
        query=""
        differs={false}
        listSegment="computers"
        reveal={reveal}
        onQueryChange={() => undefined}
        onToggleDiffers={() => undefined}
        onClearHostFilter={() => undefined}
        onSelectListSegment={() => undefined}
        onSelectHost={() => undefined}
        onExpandSuspended={() => undefined}
        onShowMoreOffline={() => undefined}
        onShowLocalOffline={() => undefined}
        onFoldGroup={() => undefined}
        onOpenRemoveOffline={() => undefined}
      />
    );
    const view = render(pane(null));
    expect(screen.queryByTestId("hosts-list-row-h079")).toBeNull();
    view.rerender(pane({ hostId: "h079", at: 1 }));
    expect(scrollTops.some((top) => top >= 36 * 40)).toBe(true);
    expect(screen.getByTestId("hosts-list-row-h079")).toBeTruthy();
    expect(screen.queryByTestId("hosts-list-row-h000")).toBeNull();
  });

  it("advances through filtered hosts focusing and selecting the arrived value, and shows Saved on H on the final row without wrapping", async () => {
    const scrollTops: number[] = [];
    restoreVirtual = installVirtualLayout(scrollTops);
    const user = userEvent.setup();

    const { harness } = await mountRealEditorsQueue({
      hosts: [
        {
          hostId: "0101-runner",
          label: "bot-connectors-runner-74",
          platform: "linux",
        },
        {
          hostId: "0150-runner",
          label: "bot-connectors-runner-75",
          platform: "linux",
        },
        {
          hostId: "0202-runner",
          label: "bot-connectors-runner-74",
          platform: "linux",
        },
        {
          hostId: "0203-runner",
          label: "bot-connectors-runner-74",
          platform: "linux",
        },
      ],
      items: [
        configurationItem({
          kind: "variable",
          key: "NODE_ENV",
          os: "any",
          value: { value: "production" },
          revision: 1,
        }),
      ],
      initialOverrides: {
        "0101-runner": [],
        "0202-runner": [
          makeQueueOverride({
            hostId: "0202-runner",
            kind: "variable",
            key: "NODE_ENV",
            value: "development",
            revision: "1",
          }),
        ],
        "0203-runner": [
          makeQueueOverride({
            hostId: "0203-runner",
            kind: "variable",
            key: "NODE_ENV",
            value: "qa",
            revision: "1",
          }),
        ],
      },
      initialQuery: "runner-74",
      initialDiffers: false,
      initialTab: "variables",
      initialProviderId: null,
      initialSegment: null,
      onPut: null,
    });

    const input0101 = await screen.findByLabelText(
      "Value for NODE_ENV on bot-connectors-runner-74 · 0101",
    );
    await user.clear(input0101);
    await user.type(input0101, "staging-1");

    const nextTo0202 = await screen.findByTestId("hosts-save-and-next");
    expect(nextTo0202.textContent).toContain("bot-connectors-runner-74 · 0202");
    await user.click(nextTo0202);

    const input0202 = await screen.findByLabelText(
      "Value for NODE_ENV on bot-connectors-runner-74 · 0202",
    );
    await waitFor(() => {
      expect(document.activeElement).toBe(input0202);
    });
    if (!(input0202 instanceof HTMLInputElement)) {
      throw new Error("expected HTMLInputElement on 0202");
    }
    expect(input0202.value).toBe("development");
    expect(input0202.selectionStart).toBe(0);
    expect(input0202.selectionEnd).toBe("development".length);

    await user.clear(input0202);
    await user.type(input0202, "staging-2");
    const nextTo0203 = await screen.findByTestId("hosts-save-and-next");
    expect(nextTo0203.textContent).toContain("bot-connectors-runner-74 · 0203");
    input0202.focus();
    fireEvent.keyDown(input0202, { key: "ArrowDown", altKey: true });

    const input0203 = await screen.findByLabelText(
      "Value for NODE_ENV on bot-connectors-runner-74 · 0203",
    );
    await waitFor(() => {
      expect(document.activeElement).toBe(input0203);
    });
    if (!(input0203 instanceof HTMLInputElement)) {
      throw new Error("expected HTMLInputElement on 0203");
    }
    expect(input0203.value).toBe("qa");
    expect(input0203.selectionStart).toBe(0);
    expect(input0203.selectionEnd).toBe("qa".length);

    await user.clear(input0203);
    await user.type(input0203, "staging-3");
    expect(screen.queryByTestId("hosts-save-and-next")).toBeNull();

    const putCount = () =>
      harness.cloudRequests.filter((req) => req.method === "PUT").length;
    const beforeShortcut = putCount();
    vi.useFakeTimers();
    try {
      fireEvent.keyDown(input0203, { key: "ArrowDown", altKey: true });
      await act(async () => {
        await vi.advanceTimersByTimeAsync(500);
      });
      expect(putCount()).toBe(beforeShortcut);
    } finally {
      vi.useRealTimers();
    }
    expect(
      screen.getByLabelText(
        "Value for NODE_ENV on bot-connectors-runner-74 · 0203",
      ),
    ).toBeTruthy();

    await user.click(screen.getByRole("button", { name: /^Save for / }));
    await waitFor(() => {
      expect(
        screen.getByText("Saved on bot-connectors-runner-74 · 0203"),
      ).toBeTruthy();
    });
    expect(putCount()).toBe(beforeShortcut + 1);
    expect(
      screen.getByLabelText(
        "Value for NODE_ENV on bot-connectors-runner-74 · 0203",
      ),
    ).toBeTruthy();
  });

  it("checks next-host effective OS projection and confirmed additions across Variables and provider Env", async () => {
    const scrollTops: number[] = [];
    restoreVirtual = installVirtualLayout(scrollTops);
    const user = userEvent.setup();

    await mountRealEditorsQueue({
      hosts: [
        { hostId: "host-a", label: "Alpha", platform: "linux" },
        { hostId: "host-b", label: "Beta", platform: "macos" },
      ],
      items: [
        configurationItem({
          kind: "variable",
          key: "LINUX_ONLY",
          os: "linux",
          value: { value: "linux-default" },
          revision: 1,
        }),
        configurationItem({
          kind: "env_override",
          key: "codex:OPENAI_BASE_URL",
          os: "any",
          value: { value: "https://api.openai.com/v1" },
          revision: 1,
        }),
      ],
      initialOverrides: {
        "host-a": [
          makeQueueOverride({
            hostId: "host-a",
            kind: "host_variable",
            key: "HOST_A_ONLY",
            value: "alpha-only",
            revision: "1",
          }),
          makeQueueOverride({
            hostId: "host-a",
            kind: "host_variable",
            key: "SHARED_ADD",
            value: "alpha-shared",
            revision: "1",
          }),
          makeQueueOverride({
            hostId: "host-a",
            kind: "host_env_override",
            key: "codex:CODEX_ONLY_A",
            value: "codex-alpha",
            revision: "1",
          }),
        ],
        "host-b": [
          makeQueueOverride({
            hostId: "host-b",
            kind: "host_variable",
            key: "SHARED_ADD",
            value: "beta-shared",
            revision: "1",
          }),
        ],
      },
      initialQuery: "a",
      initialDiffers: false,
      initialTab: "variables",
      initialProviderId: "codex",
      initialSegment: null,
      onPut: null,
    });

    // 1. Host-only variable absent on Beta offers Save only, no Save and next.
    const hostOnlyInput = await screen.findByLabelText(
      "Value for HOST_A_ONLY on Alpha",
    );
    await user.clear(hostOnlyInput);
    await user.type(hostOnlyInput, "alpha-only-2");
    expect(screen.queryByTestId("hosts-save-and-next")).toBeNull();
    await user.click(screen.getByRole("button", { name: /^Save for / }));
    await waitFor(() => {
      expect(screen.getByText("Saved on Alpha")).toBeTruthy();
    });

    // 2. Linux-only environment variable absent on macOS Beta offers no Save and next.
    const linuxOnlyInput = await screen.findByLabelText(
      "Value for LINUX_ONLY on Alpha",
    );
    await user.clear(linuxOnlyInput);
    await user.type(linuxOnlyInput, "linux-custom");
    expect(screen.queryByTestId("hosts-save-and-next")).toBeNull();
    await user.clear(linuxOnlyInput);
    await user.type(linuxOnlyInput, "linux-default");

    // 3. Host-only variable confirmed on both Alpha and Beta offers Save and next.
    const sharedAddInput = await screen.findByLabelText(
      "Value for SHARED_ADD on Alpha",
    );
    await user.clear(sharedAddInput);
    await user.type(sharedAddInput, "alpha-shared-2");
    const saveAndNextVar = await screen.findByTestId("hosts-save-and-next");
    expect(saveAndNextVar.textContent).toContain("Beta");

    // 4. Switch to Providers ▸ Codex ▸ Env and verify host-only vs projected provider Env.
    await user.click(
      within(screen.getByTestId("host-overview-tab-panel-variables")).getByRole(
        "button",
        { name: "Providers" },
      ),
    );
    await user.click(await screen.findByTestId("host-provider-segment-env"));

    const envSegment = await screen.findByTestId("host-env-segment");
    const codexOnlyInput = await screen.findByLabelText(
      "Value for CODEX_ONLY_A on Alpha",
    );
    await user.clear(codexOnlyInput);
    await user.type(codexOnlyInput, "codex-alpha-2");
    expect(within(envSegment).queryByTestId("hosts-save-and-next")).toBeNull();
    await user.clear(codexOnlyInput);
    await user.type(codexOnlyInput, "codex-alpha");

    const baseUrlInput = await screen.findByLabelText(
      "Value for OPENAI_BASE_URL on Alpha",
    );
    await user.clear(baseUrlInput);
    await user.type(baseUrlInput, "https://proxy-a.internal/v1");
    const saveAndNextEnv = await within(envSegment).findByTestId(
      "hosts-save-and-next",
    );
    expect(saveAndNextEnv.textContent).toContain("Beta");
    await user.click(saveAndNextEnv);

    const betaBaseUrlInput = await screen.findByLabelText(
      "Value for OPENAI_BASE_URL on Beta",
    );
    await waitFor(() => {
      expect(document.activeElement).toBe(betaBaseUrlInput);
    });
    if (!(betaBaseUrlInput instanceof HTMLInputElement)) {
      throw new Error("expected HTMLInputElement on Beta provider Env");
    }
    expect(betaBaseUrlInput.value).toBe("https://api.openai.com/v1");
    expect(betaBaseUrlInput.selectionStart).toBe(0);
    expect(betaBaseUrlInput.selectionEnd).toBe(
      "https://api.openai.com/v1".length,
    );
  });

  it("stays on Alpha if Beta loses the host-only field during save", async () => {
    restoreVirtual = installVirtualLayout([]);
    const user = userEvent.setup();
    const pending = holdEditorRequest();
    render(<Toaster />);
    onTestFinished(() => {
      toast.dismiss();
    });
    const alpha = makeQueueOverride({
      hostId: "host-a",
      kind: "host_variable",
      key: "REGION",
      value: "east",
      revision: "1",
    });
    const { harness, setHostOverrides } = await mountRealEditorsQueue({
      hosts: [
        { hostId: "host-a", label: "Alpha", platform: "linux" },
        { hostId: "host-b", label: "Beta", platform: "linux" },
      ],
      items: [],
      initialOverrides: {
        "host-a": [alpha],
        "host-b": [{ ...alpha, hostId: "host-b" }],
      },
      initialQuery: "a",
      initialDiffers: false,
      initialTab: "variables",
      initialProviderId: null,
      initialSegment: null,
      onPut: async ({ body, hostId, setHostOverrides: saveRows }) => {
        await pending.promise;
        const saved = { ...alpha, value: body.value, revision: "2" };
        saveRows(hostId, [saved]);
        return jsonEnvironmentAnswer({ override: saved });
      },
    });

    const input = await screen.findByLabelText("Value for REGION on Alpha");
    await user.clear(input);
    await user.type(input, "west");
    await user.click(await screen.findByTestId("hosts-save-and-next"));
    await screen.findByTestId("hosts-save-and-next-pending");

    setHostOverrides("host-b", []);
    await act(async () => {
      await harness.queryClient.invalidateQueries({
        queryKey: hostOverrideQueryKeys.summary("env-a", TEAM_TEST_VIEWER),
      });
    });
    await waitFor(() =>
      expect(screen.queryByTestId("hosts-save-and-next")).toBeNull(),
    );
    pending.resolve();
    expect(
      await screen.findByText(
        "Saved on Alpha. Stayed here because this setting is unavailable on Beta.",
      ),
    ).toBeTruthy();
    await waitFor(() => {
      expect(harness.queryClient.isMutating()).toBe(0);
      expect(screen.queryByRole("button", { name: /^Save for / })).toBeNull();
    });
    expect(screen.getByLabelText("Value for REGION on Alpha")).toHaveProperty(
      "value",
      "west",
    );
  });
});
