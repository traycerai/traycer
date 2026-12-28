import "../../../../../__tests__/test-browser-apis";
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
import type { EnvironmentConfigurationItem } from "@traycer/protocol/host/environment/configuration-contracts";
import type { EnvironmentTransportAnswer } from "@traycer-clients/shared/environment/environment-cloud";
import type { HostOverrideRow } from "@traycer-clients/shared/environment/host-overrides";
import {
  hostOptionsFixture,
  hostScopeOptionFixture,
} from "@/components/settings/host-scope/host-scope-fixture";
import type { HostScopeOption } from "@/components/settings/host-scope/host-scope-model";
import {
  HostsListNavigationContext,
  type HostsListNavigation,
} from "@/components/settings/hosts/hosts-list-navigation";
import { HostsPage } from "@/components/settings/hosts/hosts-page";
import { SaveAndNextButton } from "@/components/settings/hosts/save-and-next";
import { HostsListPane } from "@/components/settings/hosts/hosts-list";
import {
  buildHostsListPresentation,
  type HostListRowItem,
  type HostsListPresentation,
} from "@/components/settings/hosts/hosts-page-model";
import { reachableHost } from "@/components/settings/environment/__tests__/mcp-skills-test-support";
import {
  admitCurrentUserToTeamWindow,
  configurationItem,
  mountSignedInTeamPage,
  poolSource,
  requireTeamEnvironmentAuthnBinding,
  requireTeamHostClient,
  resetTeamPageHarness,
  TEAM_TEST_VIEWER,
  teamPageSignedIn,
  type TeamPageHarness,
} from "@/components/settings/environment/__tests__/team-configuration-test-support";
import { handlers as providerHandlers } from "@/components/settings/environment/__tests__/team-providers-test-support";
import { altLabel, altSpokenLabel } from "@/lib/keybindings/platform";
import { hostOverrideQueryKeys } from "@/lib/query-keys/host-override-keys";
import { useHostsPageStore } from "@/stores/settings/hosts-page-store";
import { useSettingsEnvironmentPickStore } from "@/stores/settings/settings-environment-pick-store";
import { useSettingsHostScopeStore } from "@/stores/settings/settings-host-scope-store";
import { jsonEnvironmentAnswer } from "../../../../../__tests__/create-fake-runner-host";

const queueHostMocks = vi.hoisted((): { hosts: HostScopeOption[] } => ({
  hosts: [],
}));

vi.mock("@/components/settings/host-scope/use-host-options", () => ({
  useHostOptions: () =>
    hostOptionsFixture({
      hosts: queueHostMocks.hosts,
      listsFailed: false,
    }),
}));
vi.mock("@/hooks/host/use-host-client-for", () => ({
  useHostClientFor: () => null,
}));
vi.mock("@/lib/host", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/host")>()),
  useHostClient: () => requireTeamHostClient(),
  useHostBinding: () => requireTeamEnvironmentAuthnBinding(),
}));
vi.mock("@/lib/host/runtime", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/host/runtime")>()),
  useHostClient: () => requireTeamHostClient(),
  useHostBinding: () => requireTeamEnvironmentAuthnBinding(),
}));
vi.mock("@/hooks/chats/use-cloud-chat-queries", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@/hooks/chats/use-cloud-chat-queries")
  >()),
  useCloudChatViewerId: () => TEAM_TEST_VIEWER,
}));
vi.mock("@/hooks/host/use-host-client-for-host-id", () => ({
  useHostClientForHostId: () => null,
}));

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
    isThisMac: false,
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

function restoreProperty(
  target: object,
  key: string,
  previous: PropertyDescriptor | undefined,
): void {
  if (previous === undefined) {
    Reflect.deleteProperty(target, key);
    return;
  }
  Object.defineProperty(target, key, previous);
}

function readScrollTop(parts: readonly unknown[]): number | null {
  const first = parts[0];
  if (typeof first === "object" && first !== null && "top" in first) {
    const top = first.top;
    return typeof top === "number" ? top : null;
  }
  const second = parts[1];
  return typeof second === "number" ? second : null;
}

function isScrollPane(element: HTMLElement): boolean {
  return element.getAttribute("data-testid") === "hosts-virtual-scroll";
}

function elementExtent(element: HTMLElement, axis: "width" | "height"): number {
  if (axis === "width") {
    return 280;
  }
  return isScrollPane(element) ? 640 : 36;
}

function contentHeight(element: HTMLElement): number {
  const child = element.firstElementChild;
  if (child instanceof HTMLElement) {
    const parsed = Number.parseFloat(child.style.height);
    if (Number.isFinite(parsed) && parsed > 0) {
      return parsed;
    }
  }
  return 640;
}

function installScrollExtent(
  key: "clientHeight" | "scrollHeight",
): PropertyDescriptor | undefined {
  const previous = Object.getOwnPropertyDescriptor(HTMLElement.prototype, key);
  Object.defineProperty(HTMLElement.prototype, key, {
    configurable: true,
    get(this: HTMLElement): number {
      if (!isScrollPane(this)) {
        return 36;
      }
      return key === "clientHeight" ? 640 : contentHeight(this);
    },
  });
  return previous;
}

function installAxis(
  key: "offsetWidth" | "offsetHeight",
  axis: "width" | "height",
): PropertyDescriptor | undefined {
  const previous = Object.getOwnPropertyDescriptor(HTMLElement.prototype, key);
  Object.defineProperty(HTMLElement.prototype, key, {
    configurable: true,
    get(this: HTMLElement): number {
      return elementExtent(this, axis);
    },
  });
  return previous;
}

function installVirtualLayout(scrollTops: number[]): () => void {
  const previousRect = Object.getOwnPropertyDescriptor(
    Element.prototype,
    "getBoundingClientRect",
  );
  const previousScrollTo = Object.getOwnPropertyDescriptor(
    HTMLElement.prototype,
    "scrollTo",
  );
  const previousWidth = installAxis("offsetWidth", "width");
  const previousHeight = installAxis("offsetHeight", "height");
  const previousClientHeight = installScrollExtent("clientHeight");
  const previousScrollHeight = installScrollExtent("scrollHeight");
  Object.defineProperty(Element.prototype, "getBoundingClientRect", {
    configurable: true,
    writable: true,
    value(this: Element): DOMRect {
      const height =
        this.getAttribute("data-testid") === "hosts-virtual-scroll" ? 640 : 36;
      return new DOMRect(0, 0, 280, height);
    },
  });
  Object.defineProperty(HTMLElement.prototype, "scrollTo", {
    configurable: true,
    writable: true,
    value(this: HTMLElement, ...parts: readonly unknown[]): void {
      const top = readScrollTop(parts);
      if (top === null || this.scrollTop === top) {
        return;
      }
      scrollTops.push(top);
      this.scrollTop = top;
      this.dispatchEvent(new Event("scroll"));
    },
  });
  return () => {
    restoreProperty(Element.prototype, "getBoundingClientRect", previousRect);
    restoreProperty(HTMLElement.prototype, "scrollTo", previousScrollTo);
    restoreProperty(HTMLElement.prototype, "offsetWidth", previousWidth);
    restoreProperty(HTMLElement.prototype, "offsetHeight", previousHeight);
    restoreProperty(
      HTMLElement.prototype,
      "clientHeight",
      previousClientHeight,
    );
    restoreProperty(
      HTMLElement.prototype,
      "scrollHeight",
      previousScrollHeight,
    );
  };
}

interface RealQueueHostSpec {
  readonly hostId: string;
  readonly label: string;
  readonly platform: "linux" | "macos";
}

function makeQueueOverride(input: {
  readonly hostId: string;
  readonly kind: HostOverrideRow["kind"];
  readonly key: string;
  readonly value: string;
  readonly revision: string;
}): HostOverrideRow {
  return {
    hostId: input.hostId,
    kind: input.kind,
    key: input.key,
    value: { value: input.value },
    revision: input.revision,
    updatedAt: "2026-12-19T00:00:00.000Z",
  };
}

function effectiveEnvOsForKind(kind: HostOverrideRow["kind"]): "any" | null {
  return kind === "variable" || kind === "shell" || kind === "env_override"
    ? "any"
    : null;
}

async function mountRealEditorsQueue(options: {
  readonly hosts: readonly RealQueueHostSpec[];
  readonly items: readonly EnvironmentConfigurationItem[];
  readonly initialOverrides: Readonly<
    Record<string, readonly HostOverrideRow[]>
  >;
  readonly initialQuery: string;
  readonly initialDiffers: boolean;
  readonly initialTab: "variables" | "providers";
  readonly initialProviderId: string | null;
  readonly initialSegment: "env" | null;
  readonly onPut:
    | ((args: {
        readonly hostId: string;
        readonly kind: string;
        readonly body: {
          readonly key: string;
          readonly value: { readonly value: string };
          readonly revision: string | null;
        };
        readonly setHostOverrides: (
          targetHostId: string,
          rows: readonly HostOverrideRow[],
        ) => void;
        readonly getHostOverrides: (
          targetHostId: string,
        ) => readonly HostOverrideRow[];
      }) => Promise<EnvironmentTransportAnswer>)
    | null;
}): Promise<{
  readonly harness: TeamPageHarness;
  readonly getHostOverrides: (hostId: string) => readonly HostOverrideRow[];
  readonly setHostOverrides: (
    hostId: string,
    rows: readonly HostOverrideRow[],
  ) => void;
}> {
  queueHostMocks.hosts = options.hosts.map((host) =>
    hostScopeOptionFixture({
      hostId: host.hostId,
      name: host.label,
      platform: host.platform === "macos" ? "darwin-arm64" : "linux-x64",
      isLocalMachine: false,
      isActive: false,
    }),
  );

  const overridesByHost = new Map<string, readonly HostOverrideRow[]>();
  for (const host of options.hosts) {
    overridesByHost.set(
      host.hostId,
      options.initialOverrides[host.hostId] ?? [],
    );
  }
  const getHostOverrides = (hostId: string): readonly HostOverrideRow[] =>
    overridesByHost.get(hostId) ?? [];
  const setHostOverrides = (
    hostId: string,
    rows: readonly HostOverrideRow[],
  ): void => {
    overridesByHost.set(hostId, rows);
  };

  const harness = mountSignedInTeamPage(poolSource("editor"), {
    ...providerHandlers(() => [...options.items]),
    "environment.host.list": () => ({
      hosts: options.hosts.map((host) => ({
        ...reachableHost,
        hostId: host.hostId,
        hostLabel: host.label,
        hostPlatform: host.platform === "macos" ? "darwin" : "linux",
      })),
    }),
  });
  await teamPageSignedIn();
  admitCurrentUserToTeamWindow();

  const firstHost = options.hosts.at(0);
  if (firstHost === undefined) {
    throw new Error("expected at least one host");
  }
  useSettingsEnvironmentPickStore.setState({
    pick: { kind: "team", environmentId: "env-a" },
  });
  useSettingsHostScopeStore.setState({
    hostByEnvironment: {
      "team:env-a": { hostId: firstHost.hostId, name: firstHost.label },
    },
  });
  useHostsPageStore.setState({
    tab: options.initialTab,
    providerId: options.initialProviderId,
    segment: options.initialSegment,
    focusKey: null,
    query: options.initialQuery,
    differs: options.initialDiffers,
  });

  harness.cloudResponses.set(
    "GET /api/v3/environments/env-a/host-overrides/summary",
    () =>
      jsonEnvironmentAnswer({
        hosts: Array.from(overridesByHost.entries())
          .filter(([, rows]) => rows.length > 0)
          .map(([hostId, rows]) => ({
            hostId,
            overrideRevision: "1",
            entries: rows.map((row) => ({
              kind: row.kind,
              key: row.key,
              effectiveEnvOs: effectiveEnvOsForKind(row.kind),
            })),
          })),
      }),
  );
  harness.cloudResponses.set(
    "GET /api/v3/environments/env-a/host-overrides",
    (request) => {
      const url = new URL(request.url);
      const hostId = url.searchParams.get("hostId") ?? "";
      return jsonEnvironmentAnswer({
        overrides: overridesByHost.get(hostId) ?? [],
      });
    },
  );

  for (const host of options.hosts) {
    for (const kind of [
      "variable",
      "host_variable",
      "env_override",
      "host_env_override",
    ] as const) {
      harness.cloudResponses.set(
        `PUT /api/v3/environments/env-a/host-overrides/${host.hostId}/${kind}`,
        async (request) => {
          const parsed: unknown =
            typeof request.body === "string"
              ? JSON.parse(request.body)
              : request.body;
          if (
            typeof parsed !== "object" ||
            parsed === null ||
            !("key" in parsed) ||
            typeof parsed.key !== "string" ||
            !("value" in parsed) ||
            typeof parsed.value !== "object" ||
            parsed.value === null ||
            !("value" in parsed.value) ||
            typeof parsed.value.value !== "string"
          ) {
            throw new Error("unexpected override put body");
          }
          const body = {
            key: parsed.key,
            value: { value: parsed.value.value },
            revision:
              "revision" in parsed && typeof parsed.revision === "string"
                ? parsed.revision
                : null,
          };
          if (options.onPut !== null) {
            return options.onPut({
              hostId: host.hostId,
              kind,
              body,
              setHostOverrides,
              getHostOverrides,
            });
          }
          const existing = getHostOverrides(host.hostId).filter(
            (row) => !(row.kind === kind && row.key === body.key),
          );
          const nextRow = makeQueueOverride({
            hostId: host.hostId,
            kind,
            key: body.key,
            value: body.value.value,
            revision: String((Number(body.revision ?? "0") || 0) + 1),
          });
          setHostOverrides(host.hostId, [...existing, nextRow]);
          return jsonEnvironmentAnswer({ override: nextRow });
        },
      );
    }
  }

  render(<HostsPage />, { wrapper: harness.Wrapper });
  return { harness, getHostOverrides, setHostOverrides };
}

function holdEditorRequest(): PromiseWithResolvers<void> {
  const gate = Promise.withResolvers<void>();
  onTestFinished(() => gate.resolve());
  return gate;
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

  it("keeps the pre-save next host when A drops out of Differs, and aborts late advance on manual reselection or view change", async () => {
    const scrollTops: number[] = [];
    restoreVirtual = installVirtualLayout(scrollTops);
    const user = userEvent.setup();
    let holdHostId: string | null = null;
    let releaseHeldPut: (() => void) | null = null;

    const { harness } = await mountRealEditorsQueue({
      hosts: [
        { hostId: "host-a", label: "Alpha", platform: "linux" },
        { hostId: "host-b", label: "Beta", platform: "linux" },
        { hostId: "host-c", label: "Gamma", platform: "linux" },
        { hostId: "host-d", label: "Delta", platform: "linux" },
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
        "host-a": [
          makeQueueOverride({
            hostId: "host-a",
            kind: "variable",
            key: "NODE_ENV",
            value: "alpha-diff",
            revision: "1",
          }),
        ],
        "host-b": [
          makeQueueOverride({
            hostId: "host-b",
            kind: "variable",
            key: "NODE_ENV",
            value: "beta-diff",
            revision: "1",
          }),
        ],
        "host-c": [
          makeQueueOverride({
            hostId: "host-c",
            kind: "variable",
            key: "NODE_ENV",
            value: "gamma-diff",
            revision: "1",
          }),
        ],
        "host-d": [
          makeQueueOverride({
            hostId: "host-d",
            kind: "variable",
            key: "NODE_ENV",
            value: "delta-diff",
            revision: "1",
          }),
        ],
      },
      initialQuery: "",
      initialDiffers: true,
      initialTab: "variables",
      initialProviderId: null,
      initialSegment: null,
      onPut: async ({ hostId, body, setHostOverrides }) => {
        if (holdHostId === hostId) {
          const gate = holdEditorRequest();
          releaseHeldPut = gate.resolve;
          await gate.promise;
        }
        if (hostId === "host-a" && body.value.value === "production") {
          // Simulate host-a matching Personal and dropping out of summary differences.
          setHostOverrides("host-a", []);
          return jsonEnvironmentAnswer({
            override: makeQueueOverride({
              hostId: "host-a",
              kind: "variable",
              key: body.key,
              value: body.value.value,
              revision: "2",
            }),
          });
        }
        const saved = makeQueueOverride({
          hostId,
          kind: "variable",
          key: body.key,
          value: body.value.value,
          revision: String((Number(body.revision ?? "0") || 0) + 1),
        });
        setHostOverrides(hostId, [saved]);
        return jsonEnvironmentAnswer({ override: saved });
      },
    });

    // 1. Alpha drops out of Differs on save and still advances to pre-save Beta.
    const alphaInput = await screen.findByLabelText(
      "Value for NODE_ENV on Alpha",
    );
    await user.clear(alphaInput);
    await user.type(alphaInput, "production");
    await user.click(await screen.findByTestId("hosts-save-and-next"));

    const betaInput = await screen.findByLabelText(
      "Value for NODE_ENV on Beta",
    );
    await waitFor(() => {
      expect(document.activeElement).toBe(betaInput);
    });
    if (!(betaInput instanceof HTMLInputElement)) {
      throw new Error("expected HTMLInputElement on Beta");
    }
    expect(betaInput.value).toBe("beta-diff");
    expect(betaInput.selectionStart).toBe(0);
    expect(betaInput.selectionEnd).toBe("beta-diff".length);

    // 2. On Beta (aimed at Gamma), hold Beta's PUT, manually click Delta (not Gamma!),
    // focus Delta's input, and release: stays on Delta with focus preserved through settlement.
    holdHostId = "host-b";
    releaseHeldPut = null;
    await user.clear(betaInput);
    await user.type(betaInput, "beta-held-1");
    const betaSaveNext = await screen.findByTestId("hosts-save-and-next");
    expect(betaSaveNext.textContent).toContain("Gamma");
    await user.click(betaSaveNext);
    await waitFor(() => {
      expect(releaseHeldPut).not.toBeNull();
    });

    await user.click(screen.getByTestId("hosts-list-row-host-d"));
    const deltaInput = await screen.findByLabelText(
      "Value for NODE_ENV on Delta",
    );
    deltaInput.focus();

    await act(async () => {
      releaseHeldPut?.();
      await Promise.resolve();
    });
    await waitFor(() => {
      expect(harness.queryClient.isMutating()).toBe(0);
    });
    expect(screen.getByLabelText("Value for NODE_ENV on Delta")).toBe(
      deltaInput,
    );
    expect(document.activeElement).toBe(deltaInput);
    expect(screen.queryByLabelText("Value for NODE_ENV on Gamma")).toBeNull();

    // 3. Hold Beta's PUT aimed at Gamma, click Delta then click Beta again, then release.
    await user.click(screen.getByTestId("hosts-list-row-host-b"));
    const betaInput2 = await screen.findByLabelText(
      "Value for NODE_ENV on Beta",
    );
    releaseHeldPut = null;
    await user.clear(betaInput2);
    await user.type(betaInput2, "beta-held-2");
    await user.click(await screen.findByTestId("hosts-save-and-next"));
    await waitFor(() => {
      expect(releaseHeldPut).not.toBeNull();
    });

    await user.click(screen.getByTestId("hosts-list-row-host-d"));
    await screen.findByLabelText("Value for NODE_ENV on Delta");
    await user.click(screen.getByTestId("hosts-list-row-host-b"));
    const betaReturned = await screen.findByLabelText(
      "Value for NODE_ENV on Beta",
    );

    await act(async () => {
      releaseHeldPut?.();
      await Promise.resolve();
    });
    await waitFor(() => {
      expect(harness.queryClient.isMutating()).toBe(0);
    });
    await waitFor(() => {
      expect(betaReturned).toHaveProperty("value", "beta-held-2");
    });
    expect(screen.queryByLabelText("Value for NODE_ENV on Gamma")).toBeNull();

    // 4. Hold Beta's PUT aimed at Gamma, switch Beta to Overview tab, then release.
    releaseHeldPut = null;
    await user.clear(betaReturned);
    await user.type(betaReturned, "beta-held-3");
    await user.click(await screen.findByTestId("hosts-save-and-next"));
    await waitFor(() => {
      expect(releaseHeldPut).not.toBeNull();
    });

    await user.click(screen.getByTestId("host-overview-tab-overview"));
    expect(
      screen
        .getByTestId("host-overview-tab-panel-overview")
        .getAttribute("data-state"),
    ).toBe("active");

    await act(async () => {
      releaseHeldPut?.();
      await Promise.resolve();
    });
    await waitFor(() => {
      expect(harness.queryClient.isMutating()).toBe(0);
    });
    expect(
      screen
        .getByTestId("host-overview-tab-panel-overview")
        .getAttribute("data-state"),
    ).toBe("active");
    expect(screen.queryByLabelText("Value for NODE_ENV on Gamma")).toBeNull();
  });

  it("cancels both a pending advance and a pending arrival focus when search is edited nonempty to nonempty", async () => {
    const scrollTops: number[] = [];
    restoreVirtual = installVirtualLayout(scrollTops);
    const user = userEvent.setup();
    let holdPut = true;
    let releasePut: (() => void) | null = null;

    const { harness, getHostOverrides } = await mountRealEditorsQueue({
      hosts: [
        { hostId: "host-a", label: "runner-alpha", platform: "linux" },
        { hostId: "host-b", label: "runner-beta", platform: "linux" },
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
        "host-a": [],
        "host-b": [
          makeQueueOverride({
            hostId: "host-b",
            kind: "variable",
            key: "NODE_ENV",
            value: "beta-override",
            revision: "1",
          }),
        ],
      },
      initialQuery: "runner-",
      initialDiffers: false,
      initialTab: "variables",
      initialProviderId: null,
      initialSegment: null,
      onPut: async ({ hostId, body, setHostOverrides }) => {
        if (holdPut) {
          const gate = holdEditorRequest();
          releasePut = gate.resolve;
          await gate.promise;
        }
        const saved = makeQueueOverride({
          hostId,
          kind: "variable",
          key: body.key,
          value: body.value.value,
          revision: String((Number(body.revision ?? "0") || 0) + 1),
        });
        setHostOverrides(hostId, [saved]);
        return jsonEnvironmentAnswer({ override: saved });
      },
    });

    // 1. Held PUT: edit search "runner-" -> "runner" (both hosts still match).
    const alphaInput = await screen.findByLabelText(
      "Value for NODE_ENV on runner-alpha",
    );
    await user.clear(alphaInput);
    await user.type(alphaInput, "alpha-held");
    const saveNext1 = await screen.findByTestId("hosts-save-and-next");
    expect(saveNext1.textContent).toContain("runner-beta");
    await user.click(saveNext1);
    await waitFor(() => {
      expect(releasePut).not.toBeNull();
    });

    const searchInput = screen.getByTestId("hosts-search-input");
    await user.click(searchInput);
    await user.keyboard("{Backspace}");
    expect(searchInput).toHaveProperty("value", "runner");
    expect(screen.getByTestId("hosts-list-row-host-a")).toBeTruthy();
    expect(screen.getByTestId("hosts-list-row-host-b")).toBeTruthy();
    expect(document.activeElement).toBe(searchInput);

    await act(async () => {
      releasePut?.();
      await Promise.resolve();
    });
    await waitFor(() => {
      expect(harness.queryClient.isMutating()).toBe(0);
    });
    await waitFor(() => {
      expect(
        screen.getByLabelText("Value for NODE_ENV on runner-alpha"),
      ).toHaveProperty("value", "alpha-held");
    });
    expect(
      screen.queryByLabelText("Value for NODE_ENV on runner-beta"),
    ).toBeNull();
    expect(document.activeElement).toBe(searchInput);

    // 2. Held destination GET: Beta is selected, then search is edited "runner-" -> "runner".
    await user.type(searchInput, "-");
    expect(searchInput).toHaveProperty("value", "runner-");

    let releaseBetaGet: (() => void) | null = null;
    harness.cloudResponses.set(
      "GET /api/v3/environments/env-a/host-overrides",
      async (request) => {
        const url = new URL(request.url);
        const hostId = url.searchParams.get("hostId") ?? "";
        if (hostId === "host-b") {
          const gate = holdEditorRequest();
          releaseBetaGet = gate.resolve;
          await gate.promise;
        }
        return jsonEnvironmentAnswer({
          overrides: getHostOverrides(hostId),
        });
      },
    );

    holdPut = false;
    const alphaInput2 = screen.getByLabelText(
      "Value for NODE_ENV on runner-alpha",
    );
    await user.clear(alphaInput2);
    await user.type(alphaInput2, "alpha-phase-2");
    await user.click(await screen.findByTestId("hosts-save-and-next"));
    await waitFor(() => {
      expect(releaseBetaGet).not.toBeNull();
    });

    const searchAfterAdvance = screen.getByTestId("hosts-search-input");
    await user.click(searchAfterAdvance);
    await user.keyboard("{Backspace}");
    expect(searchAfterAdvance).toHaveProperty("value", "runner");
    expect(screen.getByTestId("hosts-list-row-host-a")).toBeTruthy();
    expect(screen.getByTestId("hosts-list-row-host-b")).toBeTruthy();
    expect(document.activeElement).toBe(searchAfterAdvance);

    await act(async () => {
      releaseBetaGet?.();
      await Promise.resolve();
    });
    await waitFor(() => {
      expect(
        screen.getByLabelText("Value for NODE_ENV on runner-beta"),
      ).toHaveProperty("value", "beta-override");
    });
    await waitFor(() => {
      expect(harness.queryClient.isFetching()).toBe(0);
    });
    expect(document.activeElement).toBe(searchAfterAdvance);
  });

  it("expires Saved on H on filter clear or change, including late saves from an old filter, without dropping drafts or errors", async () => {
    const scrollTops: number[] = [];
    restoreVirtual = installVirtualLayout(scrollTops);
    const user = userEvent.setup();
    let holdNextPut = false;
    let releasePut: (() => void) | null = null;

    const { harness } = await mountRealEditorsQueue({
      hosts: [
        { hostId: "host-a", label: "Alpha", platform: "linux" },
        { hostId: "host-b", label: "Beta", platform: "linux" },
        { hostId: "host-c", label: "Gamma", platform: "linux" },
        { hostId: "host-d", label: "Delta", platform: "linux" },
        { hostId: "host-e", label: "Echo", platform: "linux" },
        { hostId: "host-f", label: "Foxtrot", platform: "linux" },
        { hostId: "host-g", label: "Golf", platform: "linux" },
        { hostId: "host-h", label: "Hotel", platform: "linux" },
        { hostId: "host-i", label: "India", platform: "linux" },
      ],
      items: [
        configurationItem({
          kind: "variable",
          key: "DB_HOST",
          os: "any",
          value: { value: "db.internal" },
          revision: 1,
        }),
        configurationItem({
          kind: "variable",
          key: "NODE_ENV",
          os: "any",
          value: { value: "production" },
          revision: 1,
        }),
      ],
      initialOverrides: {
        "host-a": [],
        "host-b": [],
        "host-c": [],
        "host-d": [],
        "host-e": [],
        "host-f": [],
        "host-g": [],
        "host-h": [],
        "host-i": [],
      },
      initialQuery: "Alpha",
      initialDiffers: false,
      initialTab: "variables",
      initialProviderId: null,
      initialSegment: null,
      onPut: async ({
        hostId,
        kind,
        body,
        setHostOverrides,
        getHostOverrides,
      }) => {
        if (holdNextPut) {
          const gate = holdEditorRequest();
          releasePut = gate.resolve;
          await gate.promise;
        }
        const existing = getHostOverrides(hostId).filter(
          (row) => !(row.kind === kind && row.key === body.key),
        );
        const saved = makeQueueOverride({
          hostId,
          kind: kind === "host_variable" ? "host_variable" : "variable",
          key: body.key,
          value: body.value.value,
          revision: String((Number(body.revision ?? "0") || 0) + 1),
        });
        setHostOverrides(hostId, [...existing, saved]);
        return jsonEnvironmentAnswer({ override: saved });
      },
    });

    // Leave DB_HOST dirty, save NODE_ENV on Alpha in the Alpha-only filter.
    const dbInput = await screen.findByLabelText("Value for DB_HOST on Alpha");
    await user.clear(dbInput);
    await user.type(dbInput, "db.unsaved");

    const nodeInput = await screen.findByLabelText(
      "Value for NODE_ENV on Alpha",
    );
    await user.clear(nodeInput);
    await user.type(nodeInput, "staging-a");
    const nodeRow = nodeInput.closest("li");
    if (nodeRow === null) throw new Error("missing NODE_ENV row");
    await user.click(
      within(nodeRow).getByRole("button", { name: /^Save for / }),
    );
    await waitFor(() => {
      expect(screen.getByText("Saved on Alpha")).toBeTruthy();
    });

    // Clear search: badge expires, unrelated dirty draft stays intact.
    const searchInput = screen.getByTestId("hosts-search-input");
    await user.clear(searchInput);
    expect(screen.queryByText("Saved on Alpha")).toBeNull();
    expect(screen.getByLabelText("Value for DB_HOST on Alpha")).toHaveProperty(
      "value",
      "db.unsaved",
    );

    // Search "a" (matches Alpha and Beta with Alpha still selected): stale badge does NOT reappear.
    await user.type(searchInput, "a");
    expect(screen.queryByText("Saved on Alpha")).toBeNull();
    expect(screen.getByLabelText("Value for DB_HOST on Alpha")).toHaveProperty(
      "value",
      "db.unsaved",
    );

    // Late save started in Alpha-only filter must not show Saved on Alpha after switching filter to "a".
    await user.clear(searchInput);
    await user.type(searchInput, "Alpha");
    await user.clear(nodeInput);
    await user.type(nodeInput, "staging-late");
    holdNextPut = true;
    releasePut = null;
    await user.click(
      within(nodeRow).getByRole("button", { name: /^Save for / }),
    );
    await waitFor(() => {
      expect(releasePut).not.toBeNull();
    });

    await user.clear(searchInput);
    await user.type(searchInput, "a");
    await act(async () => {
      releasePut?.();
      await Promise.resolve();
    });
    await waitFor(() => {
      expect(harness.queryClient.isMutating()).toBe(0);
    });
    expect(screen.queryByText("Saved on Alpha")).toBeNull();
  });

  it("locks submitted add forms while pending and clears add errors on correction in Variables and provider Env", async () => {
    const scrollTops: number[] = [];
    restoreVirtual = installVirtualLayout(scrollTops);
    const user = userEvent.setup();
    let putMode: "409" | "403" | "ok" = "409";
    let releasePut: (() => void) | null = null;

    const { harness } = await mountRealEditorsQueue({
      hosts: [
        { hostId: "host-a", label: "Alpha", platform: "linux" },
        { hostId: "host-b", label: "Beta", platform: "linux" },
      ],
      items: [],
      initialOverrides: { "host-a": [], "host-b": [] },
      initialQuery: "a",
      initialDiffers: false,
      initialTab: "variables",
      initialProviderId: "codex",
      initialSegment: null,
      onPut: async ({
        hostId,
        kind,
        body,
        setHostOverrides,
        getHostOverrides,
      }) => {
        const gate = holdEditorRequest();
        releasePut = gate.resolve;
        await gate.promise;
        if (putMode === "409") {
          return {
            status: 409,
            text: JSON.stringify({ code: "revision_conflict", current: null }),
          };
        }
        if (putMode === "403") {
          return {
            status: 403,
            text: JSON.stringify({ error: "Forbidden add" }),
          };
        }
        const saved = makeQueueOverride({
          hostId,
          kind:
            kind === "host_env_override"
              ? "host_env_override"
              : "host_variable",
          key: body.key,
          value: body.value.value,
          revision: "1",
        });
        setHostOverrides(hostId, [...getHostOverrides(hostId), saved]);
        return jsonEnvironmentAnswer({ override: saved });
      },
    });

    // 1. HostVariablesTab add form: locked while pending, delayed refusal, correction, delayed success.
    await user.click(
      await screen.findByRole("button", { name: "Add a variable" }),
    );
    const varNameInput = screen.getByLabelText("New variable name");
    const varValInput = screen.getByLabelText("Value");
    await user.type(varNameInput, "ADD_ONE");
    await user.type(varValInput, "val-1");

    releasePut = null;
    await user.click(screen.getByRole("button", { name: "Apply variable" }));
    await waitFor(() => {
      expect(releasePut).not.toBeNull();
    });
    expect(varNameInput).toHaveProperty("disabled", true);
    expect(varValInput).toHaveProperty("disabled", true);
    expect(
      screen.getByRole("button", { name: "Apply variable" }),
    ).toHaveProperty("disabled", true);
    expect(
      screen.getByRole("button", { name: "Discard variable" }),
    ).toHaveProperty("disabled", true);

    await act(async () => {
      releasePut?.();
      await Promise.resolve();
    });
    expect(
      await screen.findByText("Changed by another member a moment ago"),
    ).toBeTruthy();
    expect(varNameInput).toHaveProperty("disabled", false);
    expect(varNameInput).toHaveProperty("value", "ADD_ONE");

    await user.type(varNameInput, "_FIXED");
    expect(
      screen.queryByText("Changed by another member a moment ago"),
    ).toBeNull();

    putMode = "ok";
    releasePut = null;
    await user.click(screen.getByRole("button", { name: "Apply variable" }));
    await waitFor(() => {
      expect(releasePut).not.toBeNull();
    });
    expect(varNameInput).toHaveProperty("disabled", true);
    await act(async () => {
      releasePut?.();
      await Promise.resolve();
    });
    await waitFor(() => {
      expect(harness.queryClient.isMutating()).toBe(0);
    });
    expect(
      await screen.findByLabelText("Value for ADD_ONE_FIXED on Alpha"),
    ).toBeTruthy();

    // 2. HostEnvSegment add form: locked while pending, delayed refusal, correction, delayed success.
    await user.click(
      within(screen.getByTestId("host-overview-tab-panel-variables")).getByRole(
        "button",
        { name: "Providers" },
      ),
    );
    await user.click(await screen.findByTestId("host-provider-segment-env"));
    const envSegment = await screen.findByTestId("host-env-segment");
    await user.click(
      within(envSegment).getByRole("button", { name: "Add a variable" }),
    );
    const envNameInput = within(envSegment).getByLabelText("New variable name");
    const envValInput = within(envSegment).getByLabelText("Value");
    await user.type(envNameInput, "ENV_ONE");
    await user.type(envValInput, "env-val-1");

    putMode = "403";
    releasePut = null;
    await user.click(
      within(envSegment).getByRole("button", { name: "Apply variable" }),
    );
    await waitFor(() => {
      expect(releasePut).not.toBeNull();
    });
    expect(envNameInput).toHaveProperty("disabled", true);
    expect(envValInput).toHaveProperty("disabled", true);
    expect(
      within(envSegment).getByRole("button", { name: "Apply variable" }),
    ).toHaveProperty("disabled", true);
    expect(
      within(envSegment).getByRole("button", { name: "Discard variable" }),
    ).toHaveProperty("disabled", true);

    await act(async () => {
      releasePut?.();
      await Promise.resolve();
    });
    expect(
      await within(envSegment).findByText(
        "You no longer have access to change these settings.",
      ),
    ).toBeTruthy();
    expect(envNameInput).toHaveProperty("disabled", false);
    expect(envNameInput).toHaveProperty("value", "ENV_ONE");

    await user.type(envNameInput, "_FIXED");
    expect(
      within(envSegment).queryByText(
        "You no longer have access to change these settings.",
      ),
    ).toBeNull();

    putMode = "ok";
    releasePut = null;
    await user.click(
      within(envSegment).getByRole("button", { name: "Apply variable" }),
    );
    await waitFor(() => {
      expect(releasePut).not.toBeNull();
    });
    expect(envNameInput).toHaveProperty("disabled", true);
    await act(async () => {
      releasePut?.();
      await Promise.resolve();
    });
    await waitFor(() => {
      expect(harness.queryClient.isMutating()).toBe(0);
    });
    expect(
      await within(envSegment).findByLabelText(
        "Value for ENV_ONE_FIXED on Alpha",
      ),
    ).toBeTruthy();
  });

  it("surfaces safe feedback without raw values on 403, 409, and offline failures in Variables and provider Env, clearing only on correction, success, or scope change", async () => {
    const scrollTops: number[] = [];
    restoreVirtual = installVirtualLayout(scrollTops);
    const user = userEvent.setup();
    let mode: "409" | "403" | "offline" | "ok" = "409";
    let attempts = 0;

    await mountRealEditorsQueue({
      hosts: [
        { hostId: "host-a", label: "Alpha", platform: "linux" },
        { hostId: "host-b", label: "Beta", platform: "linux" },
      ],
      items: [
        configurationItem({
          kind: "variable",
          key: "NODE_ENV",
          os: "any",
          value: { value: "production" },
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
      initialOverrides: { "host-a": [], "host-b": [] },
      initialQuery: "a",
      initialDiffers: false,
      initialTab: "variables",
      initialProviderId: "codex",
      initialSegment: null,
      onPut: ({ hostId, kind, body, setHostOverrides }) => {
        attempts += 1;
        if (mode === "409") {
          return Promise.resolve({
            status: 409,
            text: JSON.stringify({ code: "revision_conflict", current: null }),
          });
        }
        if (mode === "403") {
          return Promise.resolve({
            status: 403,
            text: JSON.stringify({ error: "Forbidden secret-canary-771" }),
          });
        }
        if (mode === "offline") {
          return Promise.reject(new Error("ECONNREFUSED secret-canary-772"));
        }
        const overrideKind =
          kind === "env_override" ? "env_override" : "variable";
        const saved = makeQueueOverride({
          hostId,
          kind: overrideKind,
          key: body.key,
          value: body.value.value,
          revision: "2",
        });
        setHostOverrides(hostId, [saved]);
        return Promise.resolve(jsonEnvironmentAnswer({ override: saved }));
      },
    });

    // 1. 409 on HostVariablesTab: no advance, draft retained, safe conflict notice, clears on edit.
    const varInput = await screen.findByLabelText(
      "Value for NODE_ENV on Alpha",
    );
    await user.clear(varInput);
    await user.type(varInput, "secret-canary-771");
    await user.click(await screen.findByTestId("hosts-save-and-next"));

    expect(
      await screen.findByText("Changed by another member a moment ago"),
    ).toBeTruthy();
    expect(attempts).toBe(1);
    expect(varInput).toHaveProperty("value", "secret-canary-771");
    expect(document.body.textContent).not.toContain("secret-canary-771");
    expect(screen.queryByLabelText("Value for NODE_ENV on Beta")).toBeNull();

    // Correction clears 409 feedback.
    await user.type(varInput, "x");
    expect(
      screen.queryByText("Changed by another member a moment ago"),
    ).toBeNull();

    // 2. 403 on HostVariablesTab: safe forbidden notice without raw values, clears on subsequent success.
    mode = "403";
    await user.click(await screen.findByTestId("hosts-save-and-next"));
    expect(
      await screen.findByText(
        "You no longer have access to change these settings.",
      ),
    ).toBeTruthy();
    expect(attempts).toBe(2);
    expect(varInput).toHaveProperty("value", "secret-canary-771x");
    expect(document.body.textContent).not.toContain("secret-canary-771");

    mode = "ok";
    await user.click(screen.getByRole("button", { name: /^Save for / }));
    await waitFor(() => {
      expect(
        screen.queryByText(
          "You no longer have access to change these settings.",
        ),
      ).toBeNull();
    });

    // 3. Offline failure on HostEnvSegment: safe connection notice without raw error/draft, clears on scope change.
    await user.click(
      within(screen.getByTestId("host-overview-tab-panel-variables")).getByRole(
        "button",
        { name: "Providers" },
      ),
    );
    await user.click(await screen.findByTestId("host-provider-segment-env"));
    const envInput = await screen.findByLabelText(
      "Value for OPENAI_BASE_URL on Alpha",
    );
    await user.clear(envInput);
    await user.type(envInput, "secret-canary-772");

    mode = "offline";
    envInput.focus();
    fireEvent.keyDown(envInput, { key: "ArrowDown", altKey: true });

    expect(await screen.findByText("Connect to manage settings.")).toBeTruthy();
    expect(attempts).toBe(4);
    expect(envInput).toHaveProperty("value", "secret-canary-772");
    expect(document.body.textContent).not.toContain("secret-canary-772");
    expect(document.body.textContent).not.toContain("ECONNREFUSED");
    expect(
      screen.queryByLabelText("Value for OPENAI_BASE_URL on Beta"),
    ).toBeNull();

    // Switching host clears the scope's feedback.
    await user.click(screen.getByTestId("hosts-list-row-host-b"));
    await screen.findByLabelText("Value for OPENAI_BASE_URL on Beta");
    expect(screen.queryByText("Connect to manage settings.")).toBeNull();
  });
});
