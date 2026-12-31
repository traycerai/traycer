import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ReactElement, ReactNode } from "react";
import { HostClient } from "@traycer-clients/shared/host-client/host-client";
import { mockLocalHostEntry } from "@traycer-clients/shared/host-client/mock/mock-host-directory";
import { MockHostMessenger } from "@traycer-clients/shared/host-client/mock/mock-host-messenger";
import { HostRpcError } from "@traycer-clients/shared/host-transport/host-messenger";
import { createRequestContextFixture } from "@traycer-clients/shared/test-fixtures/request-context";
import {
  recordNegotiatedHostMethods,
  resetNegotiatedManifests,
} from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import type { ChatRunSettings } from "@traycer/protocol/persistence/epic/foundation";
import {
  useCourierWorkerLists,
  type CourierWorker,
} from "@/components/courier/courier-worker-lists";
import type { GuiHarnessId } from "@traycer/protocol/host/index";
import { hostRpcRegistry, type HostRpcRegistry } from "@/lib/host";
import { createHostQueryInvalidator } from "@/lib/host/query-invalidator";
import { hostRpcSchedulingPolicy } from "@/lib/host-rpc-policy/host-method-policy-table";
import { CourierWorkingLine } from "@/components/courier/courier-working-line";
import {
  CourierLineContext,
  CourierSkinContext,
} from "@/components/courier/courier-skin-context";
import { CourierWorkersProvider } from "@/components/courier/courier-workers";
import {
  chatProjection,
  coolAllEpics,
  warmEpic,
} from "@/components/layout/tabs/side-strip/__tests__/warm-epic-fixture";
import {
  createNotificationIndicatorsStore,
  NotificationIndicatorsContext,
} from "@/components/notifications/notification-indicator-context";
import {
  __getOpenEpicRegistryForTests,
  EpicSessionContext,
} from "@/lib/registries/epic-session-registry";
import { __setAgentActivityStateForTests } from "@/stores/agent-activity-store";
import { useChatRunSettings } from "@/hooks/chats/use-chat-run-settings-query";
import { TabHostProvider } from "@/components/epic-canvas/tab-host-provider";
import { TooltipProvider } from "@/components/ui/tooltip";
import { useAuthStore } from "@/stores/auth/auth-store";
import { setWorkerListOpen } from "@/stores/task-bots/working-agents-open-store";
import { courierWorker } from "./courier-workers-fixture";

const HOST_ID = mockLocalHostEntry.hostId;
const EPIC_ID = "model-list-epic";
const CHAT_ID = "model-list-bot";
const clientsByHost = vi.hoisted(
  () => new Map<string, HostClient<HostRpcRegistry>>(),
);
vi.mock("@/hooks/host/use-host-client-for-host-id", () => ({
  useHostClientForHostId: (hostId: string | null) =>
    hostId === null ? null : (clientsByHost.get(hostId) ?? null),
}));
vi.mock("@/hooks/notifications/use-fleet-notification-indicators", () => ({
  useFleetNotificationIndicators: () => [],
}));
vi.mock("@/components/chat/agent-stop-button", () => ({
  AgentStopButton: (props: {
    readonly label: string;
    readonly testId: string | undefined;
  }) => (
    <button data-testid={props.testId ?? "worker-stop"}>{props.label}</button>
  ),
}));
const HARNESSES: ReadonlyArray<GuiHarnessId> = [
  "codex",
  "claude",
  "opencode",
  "grok",
  "traycer",
];
const LABELS: Readonly<Record<string, string>> = {
  "gpt-6.3-astra": "GPT-6.3-Astra",
  "gpt-5.6-terra": "GPT-5.6-Terra",
  opus: "Claude Opus 5.5",
  "kimi-k3": "Kimi K3",
  "grok-4.7": "Grok 4.7",
  "deepseek-v4.1-flash": "DeepSeek V4.1 Flash",
};
const DEFAULT_MODELS: ReadonlyMap<GuiHarnessId, string> = new Map<
  GuiHarnessId,
  string
>([
  ["codex", "gpt-6.3-astra"],
  ["claude", "opus"],
  ["opencode", "kimi-k3"],
  ["grok", "grok-4.7"],
  ["traycer", "deepseek-v4.1-flash"],
]);
const METHODS: ReadonlyArray<string> = [
  "epic.getChatRunSettings",
  "epic.getChatRunSettingsBatch",
  "agent.gui.listHarnesses",
  "agent.gui.listModels",
];

type SettingsForWorker = (chatId: string) => ChatRunSettings | null;

interface FixtureOptions {
  readonly workers: ReadonlyArray<CourierWorker>;
  readonly settingsFor: SettingsForWorker | undefined;
  readonly unsupported: boolean;
  readonly batchError: boolean;
  readonly failBatchForChatId: string | undefined;
}

interface RecordedCall {
  readonly method: string;
  readonly hostId: string;
  readonly chatIds: ReadonlyArray<string> | null;
  readonly profileId: string | null;
}

interface NoModelCase {
  readonly name: string;
  readonly settingsFor: SettingsForWorker | undefined;
  readonly unsupported: boolean;
  readonly batchError: boolean;
  readonly failBatchForChatId: string | undefined;
}

const NO_MODEL_CASES: ReadonlyArray<NoModelCase> = [
  {
    name: "batch errors",
    settingsFor: undefined,
    unsupported: false,
    batchError: true,
    failBatchForChatId: undefined,
  },
  {
    name: "unsupported hosts",
    settingsFor: undefined,
    unsupported: true,
    batchError: false,
    failBatchForChatId: undefined,
  },
  {
    name: "null settings",
    settingsFor: (chatId) =>
      chatId === "one"
        ? null
        : {
            ultracode: false,
            harnessId: "codex",
            model: "gpt-6.3-astra",
            permissionMode: "full_access",
            reasoningEffort: null,
            serviceTier: null,
            agentMode: "regular",
            profileId: null,
          },
    unsupported: false,
    batchError: false,
    failBatchForChatId: undefined,
  },
  {
    name: "unknown slugs",
    settingsFor: (chatId) =>
      chatId === "one"
        ? {
            ultracode: false,
            harnessId: "codex",
            model: "unlisted-model",
            permissionMode: "full_access",
            reasoningEffort: null,
            serviceTier: null,
            agentMode: "regular",
            profileId: null,
          }
        : {
            ultracode: false,
            harnessId: "codex",
            model: "gpt-6.3-astra",
            permissionMode: "full_access",
            reasoningEffort: null,
            serviceTier: null,
            agentMode: "regular",
            profileId: null,
          },
    unsupported: false,
    batchError: false,
    failBatchForChatId: undefined,
  },
];

interface FixtureResult {
  readonly calls: Array<RecordedCall>;
  readonly renderLine: (
    list: "working" | null,
    workers: ReadonlyArray<CourierWorker>,
  ) => void;
  readonly setSettings: (next: SettingsForWorker) => void;
  readonly queryClient: QueryClient;
  readonly removeClient: (hostId: string) => void;
  readonly renderObserver: () => () => void;
}

function fixture(options: FixtureOptions): FixtureResult {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  const calls: Array<RecordedCall> = [];
  let settingsFor: SettingsForWorker =
    options.settingsFor ??
    ((chatId) => {
      const currentWorker = options.workers.find((item) => item.id === chatId);
      const harnessId = currentWorker?.harnessId;
      const model = HARNESSES.find((candidate) => candidate === harnessId);
      const selectedHarness = model ?? "codex";
      const modelSlug = DEFAULT_MODELS.get(selectedHarness);
      if (modelSlug === undefined)
        throw new Error(`missing default model for ${selectedHarness}`);
      return {
        ultracode: false,
        harnessId: selectedHarness,
        model: modelSlug,
        permissionMode: "full_access",
        reasoningEffort: null,
        serviceTier: null,
        agentMode: "regular",
        profileId: null,
      };
    });
  const hostIds = [
    ...new Set(options.workers.map((item) => item.hostId ?? HOST_ID)),
  ];
  let requestId = 0;
  clientsByHost.clear();
  for (const hostId of hostIds) {
    const hostUnsupported = options.unsupported && hostId === HOST_ID;
    const entry =
      hostId === HOST_ID
        ? mockLocalHostEntry
        : { ...mockLocalHostEntry, hostId };
    const messenger = new MockHostMessenger<HostRpcRegistry>({
      registry: hostRpcRegistry,
      requestId: () => `worker-model-${String(++requestId)}`,
      handlers: {
        "epic.getChatRunSettingsBatch": (params) => {
          calls.push({
            method: "epic.getChatRunSettingsBatch",
            hostId,
            chatIds: params.chatIds,
            profileId: null,
          });
          if (
            options.batchError ||
            (options.failBatchForChatId !== undefined &&
              params.chatIds.includes(options.failBatchForChatId))
          )
            throw new Error("read failed");
          return {
            entries: params.chatIds.map((chatId) => ({
              chatId,
              settings: settingsFor(chatId),
            })),
          };
        },
        "epic.getChatRunSettings": (params) => {
          calls.push({
            method: "epic.getChatRunSettings",
            hostId,
            chatIds: null,
            profileId: null,
          });
          if (hostUnsupported)
            throw new HostRpcError({
              code: "E_HOST_UNSUPPORTED",
              message: "unsupported",
              requestId: "unsupported",
              method: "epic.getChatRunSettings",
              fatalDetails: null,
            });
          return { settings: settingsFor(params.chatId) };
        },
        "agent.gui.listHarnesses": () => {
          calls.push({
            method: "agent.gui.listHarnesses",
            hostId,
            chatIds: null,
            profileId: null,
          });
          return {
            harnesses: HARNESSES.map((id) => ({
              id,
              label: id,
              enabled: true,
              available: true,
              error: null,
              modes: ["gui"],
              requiresApiKey: false,
              supportedPermissionModes: ["full_access"],
              nativeAutoJudge: false,
              availabilityPending: false,
            })),
          };
        },
        "agent.gui.listModels": (params) => {
          calls.push({
            method: "agent.gui.listModels",
            hostId,
            chatIds: null,
            profileId: params.profileId ?? null,
          });
          return {
            harnessId: params.harnessId,
            models: Object.entries(LABELS)
              .filter(
                ([slug]) =>
                  params.profileId !== undefined || slug !== "gpt-5.6-terra",
              )
              .map(([slug, label]) => ({
                harnessId: params.harnessId,
                slug,
                label:
                  params.profileId === "work" && slug === "gpt-5.6-terra"
                    ? "Profile Terra"
                    : label,
                description: null,
                contextWindow: null,
                maxOutputTokens: null,
                defaultReasoningEffort: null,
                supportedReasoningEfforts: [],
                defaultServiceTier: null,
                supportedServiceTiers: [],
                deprecationNotice: null,
                metadata: {},
              })),
          };
        },
      },
    });
    const spine = new HostClient<HostRpcRegistry>({
      registry: hostRpcRegistry,
      schedulingPolicy: hostRpcSchedulingPolicy,
      invalidator: createHostQueryInvalidator(queryClient),
      findHostById: (candidate) => (candidate === hostId ? entry : null),
      messenger,
    });
    spine.setRequestContext(
      createRequestContextFixture({
        origin: "renderer",
        bearerToken: "test-token",
      }),
    );
    clientsByHost.set(hostId, spine.createRequester(entry));
    recordNegotiatedHostMethods(
      hostId,
      hostUnsupported
        ? [
            "epic.getChatRunSettings",
            "agent.gui.listHarnesses",
            "agent.gui.listModels",
          ]
        : METHODS,
    );
  }
  const Wrapper = (props: { readonly children: ReactNode }) => (
    <QueryClientProvider client={queryClient}>
      <TabHostProvider hostId={HOST_ID}>
        <TooltipProvider>{props.children}</TooltipProvider>
      </TabHostProvider>
    </QueryClientProvider>
  );
  let rerender: ((ui: ReactElement) => void) | null = null;
  const renderLine = (
    list: "working" | null,
    workers: ReadonlyArray<CourierWorker>,
  ) => {
    setWorkerListOpen(EPIC_ID, CHAT_ID, list);
    const tree = (
      <Wrapper>
        <CourierWorkingLine
          epicId={EPIC_ID}
          chatId={CHAT_ID}
          self={{
            id: CHAT_ID,
            title: "Bot",
            activity: "turn",
            hostId: HOST_ID,
          }}
          workers={{ working: workers, failed: [] }}
          stopTargets={workers.map((item) => ({
            id: item.id,
            title: item.title,
            activity: "turn",
            hostId: item.hostId ?? HOST_ID,
          }))}
          working
          stepShown
        />
      </Wrapper>
    );
    if (rerender === null) rerender = render(tree).rerender;
    else rerender(tree);
  };
  return {
    calls,
    renderLine,
    setSettings: (next: SettingsForWorker) => {
      settingsFor = next;
    },
    queryClient,
    removeClient: (hostId: string) => {
      clientsByHost.delete(hostId);
    },
    renderObserver: () => {
      const observer = render(
        <Wrapper>
          <SettingsObserver client={clientsByHost.get(HOST_ID) ?? null} />
        </Wrapper>,
      );
      return () => observer.unmount();
    },
  };
}

function SettingsObserver(props: {
  readonly client: HostClient<HostRpcRegistry> | null;
}) {
  const settings = useChatRunSettings({
    client: props.client,
    epicId: EPIC_ID,
    chatId: "one",
    enabled: true,
  });
  return <output data-testid="settings-observer">{settings.status}</output>;
}

function worker(
  id: string,
  harnessId: string,
  overrides: Partial<CourierWorker>,
): CourierWorker {
  return courierWorker(id, {
    title: `Worker ${id}`,
    harnessId,
    hostId: HOST_ID,
    ...overrides,
  });
}
function row(id: string): HTMLElement {
  const found = screen
    .getAllByTestId("courier-worker-row")
    .find((item) => item.textContent.includes(`Worker ${id}`));
  if (found === undefined) throw new Error(`missing row ${id}`);
  return found;
}
function callsFor(view: FixtureResult, method: string) {
  return view.calls.filter((call) => call.method === method);
}

beforeEach(() =>
  useAuthStore.setState({
    contextMetadata: {
      userId: "viewer-model-test",
      username: "viewer-model-test",
    },
  }),
);
afterEach(() => {
  cleanup();
  setWorkerListOpen(EPIC_ID, CHAT_ID, null);
  resetNegotiatedManifests();
  clientsByHost.clear();
  useAuthStore.setState(useAuthStore.getInitialState(), true);
});

interface PreloadWorker {
  readonly id: string;
  readonly harnessId: string;
}

function taskChats(workers: ReadonlyArray<PreloadWorker>) {
  return [
    chatProjection(CHAT_ID, { chatKind: "bot", hostId: HOST_ID }),
    ...workers.map(({ id, harnessId }) =>
      chatProjection(id, {
        chatKind: "agent",
        parentId: CHAT_ID,
        hostId: HOST_ID,
        title: `Worker ${id}`,
        runSettingsSummary: harnessId,
      }),
    ),
  ];
}

function allWorking(ids: ReadonlyArray<string>): void {
  __setAgentActivityStateForTests(
    { [EPIC_ID]: { working: [...ids], turn: [...ids] } },
    "local",
    "connected",
  );
}

function ProvidedLine(): ReactNode {
  return (
    <CourierWorkingLine
      epicId={EPIC_ID}
      chatId={CHAT_ID}
      self={{ id: CHAT_ID, title: "Bot", activity: "turn", hostId: HOST_ID }}
      workers={useCourierWorkerLists()}
      stopTargets={[]}
      working
      stepShown
    />
  );
}

describe("worker model names read before the list opens", () => {
  afterEach(() => {
    coolAllEpics();
  });

  it("shows them as the list opens until a fresh read finds none, and asks for a joining worker alone", async () => {
    const one = worker("one", "codex", {});
    const two = worker("two", "claude", {});
    const view = fixture({
      workers: [one, two],
      settingsFor: undefined,
      unsupported: false,
      batchError: false,
      failBatchForChatId: undefined,
    });
    warmEpic(EPIC_ID, taskChats([{ id: "one", harnessId: "codex" }]));
    allWorking(["one"]);
    const handle = __getOpenEpicRegistryForTests().peek(EPIC_ID);
    if (handle === null) throw new Error("the task is not warm");
    render(
      <QueryClientProvider client={view.queryClient}>
        <NotificationIndicatorsContext.Provider
          value={createNotificationIndicatorsStore({ epics: {}, chats: {} })}
        >
          <EpicSessionContext value={handle}>
            <CourierLineContext value>
              <CourierSkinContext value>
                <TabHostProvider hostId={HOST_ID}>
                  <TooltipProvider>
                    <CourierWorkersProvider epicId={EPIC_ID} chatId={CHAT_ID}>
                      <ProvidedLine />
                    </CourierWorkersProvider>
                  </TooltipProvider>
                </TabHostProvider>
              </CourierSkinContext>
            </CourierLineContext>
          </EpicSessionContext>
        </NotificationIndicatorsContext.Provider>
      </QueryClientProvider>,
    );
    const asked = () =>
      callsFor(view, "epic.getChatRunSettingsBatch").map(
        (call) => call.chatIds,
      );
    await waitFor(() => {
      expect(callsFor(view, "agent.gui.listModels")).toHaveLength(1);
      expect(view.queryClient.isFetching()).toBe(0);
    });
    expect(asked()).toEqual([["one"]]);

    act(() => {
      setWorkerListOpen(EPIC_ID, CHAT_ID, "working");
    });
    expect(
      within(row("one")).getByTestId("courier-worker-model").textContent,
    ).toBe("GPT-6.3-Astra");

    view.setSettings(() => null);
    act(() => {
      setWorkerListOpen(EPIC_ID, CHAT_ID, null);
    });
    act(() => {
      setWorkerListOpen(EPIC_ID, CHAT_ID, "working");
    });
    expect(within(row("one")).queryByTestId("courier-worker-model")).not.toBe(
      null,
    );
    await waitFor(() => {
      expect(within(row("one")).queryByTestId("courier-worker-model")).toBe(
        null,
      );
    });

    act(() => {
      setWorkerListOpen(EPIC_ID, CHAT_ID, null);
    });
    const before = asked().length;
    const chats = taskChats([
      { id: "one", harnessId: "codex" },
      { id: "two", harnessId: "claude" },
    ]);
    act(() => {
      handle.store.setState({
        chats: {
          allIds: chats.map((chat) => chat.id),
          byId: Object.fromEntries(chats.map((chat) => [chat.id, chat])),
        },
      });
      allWorking(["one", "two"]);
    });
    await waitFor(() => {
      expect(asked().slice(before)).toEqual([["two"]]);
    });
  });
});

describe("worker model names", () => {
  it("shows the catalog label after its worker name", async () => {
    const view = fixture({
      workers: [worker("one", "codex", {})],
      settingsFor: undefined,
      unsupported: false,
      batchError: false,
      failBatchForChatId: undefined,
    });
    view.renderLine("working", [worker("one", "codex", {})]);
    const model = await screen.findByTestId("courier-worker-model");
    expect(model.textContent).toBe("GPT-6.3-Astra");
    expect(row("one").querySelector("button")?.textContent).toBe("Worker one");
    const rowText = row("one").textContent;
    expect(rowText.indexOf("GPT-6.3-Astra")).toBeGreaterThan(
      rowText.indexOf("Worker one"),
    );
    expect(callsFor(view, "epic.getChatRunSettingsBatch")).toHaveLength(1);
    expect(callsFor(view, "epic.getChatRunSettings")).toHaveLength(0);
    expect(callsFor(view, "agent.gui.listHarnesses")).toHaveLength(0);
    expect(callsFor(view, "agent.gui.listModels")).toHaveLength(1);
  });

  it.each(NO_MODEL_CASES)("renders no model for $name", async (scenario) => {
    const workers = [worker("one", "codex", {})];
    // A sibling whose label proves the outcome for "one" has settled: on the
    // same model list, or on another host that does answer.
    if (
      scenario.name === "unknown slugs" ||
      scenario.name === "null settings"
    ) {
      workers.push(worker("known", "codex", {}));
    }
    if (scenario.name === "unsupported hosts") {
      workers.push(worker("supported", "claude", { hostId: "host-b" }));
    }
    const view = fixture({
      workers,
      settingsFor: scenario.settingsFor,
      unsupported: scenario.unsupported,
      batchError: scenario.batchError,
      failBatchForChatId: scenario.failBatchForChatId,
    });
    view.renderLine("working", workers);
    if (
      scenario.name === "unknown slugs" ||
      scenario.name === "null settings"
    ) {
      await within(row("known")).findByText("GPT-6.3-Astra");
      expect(row("known").textContent).toContain("GPT-6.3-Astra");
      if (scenario.name === "unknown slugs") {
        expect(callsFor(view, "agent.gui.listModels")).toHaveLength(1);
        expect(row("one").textContent).not.toContain("unlisted-model");
      }
    } else if (scenario.name === "unsupported hosts") {
      await within(row("supported")).findByText("Claude Opus 5.5");
      expect(
        within(row("one")).queryByTestId("courier-worker-model"),
      ).toBeNull();
      expect(
        callsFor(view, "epic.getChatRunSettingsBatch").filter(
          (call) => call.hostId === HOST_ID,
        ),
      ).toHaveLength(0);
      expect(
        callsFor(view, "epic.getChatRunSettings").filter(
          (call) => call.hostId === HOST_ID,
        ),
      ).toHaveLength(0);
      expect(
        callsFor(view, "epic.getChatRunSettingsBatch").filter(
          (call) => call.hostId === "host-b",
        ),
      ).toHaveLength(1);
    } else {
      await waitFor(() => {
        expect(
          callsFor(view, "epic.getChatRunSettingsBatch").length,
        ).toBeGreaterThanOrEqual(1);
        expect(
          view.queryClient
            .getQueryCache()
            .getAll()
            .some((query) => query.state.status === "error"),
        ).toBe(true);
      });
    }
    expect(within(row("one")).queryByTestId("courier-worker-model")).toBeNull();
    expect(row("one").textContent.replace(/\s/g, "")).toBe(
      "CodexWorkeroneWorkingStop",
    );
    expect(within(row("one")).getByTestId("worker-stop").textContent).toContain(
      "Stop",
    );
    expect(callsFor(view, "epic.getChatRunSettings")).toHaveLength(0);
    expect(callsFor(view, "agent.gui.listHarnesses")).toHaveLength(0);
    if (scenario.name !== "unsupported hosts")
      expect(callsFor(view, "epic.getChatRunSettingsBatch")).toHaveLength(1);
  });

  it("reads once per opening and makes no extra reads when closed", async () => {
    const workers = [worker("one", "codex", {})];
    const view = fixture({
      workers,
      settingsFor: undefined,
      unsupported: false,
      batchError: false,
      failBatchForChatId: undefined,
    });
    view.renderLine(null, workers);
    await act(async () => {
      await Promise.resolve();
    });
    expect(
      view.calls.filter((call) =>
        call.method.startsWith("epic.getChatRunSettings"),
      ),
    ).toHaveLength(0);
    expect(view.calls).toHaveLength(0);
    fireEvent.click(screen.getByRole("button", { name: "Workers, 1 working" }));
    await screen.findByTestId("courier-worker-model");
    expect(callsFor(view, "epic.getChatRunSettingsBatch")).toHaveLength(1);
    expect(callsFor(view, "epic.getChatRunSettings")).toHaveLength(0);
    expect(callsFor(view, "agent.gui.listHarnesses")).toHaveLength(0);
    expect(callsFor(view, "agent.gui.listModels")).toHaveLength(1);
    fireEvent.click(screen.getByRole("button", { name: "Workers, 1 working" }));
    expect(callsFor(view, "epic.getChatRunSettingsBatch")).toHaveLength(1);
    expect(callsFor(view, "epic.getChatRunSettings")).toHaveLength(0);
    expect(callsFor(view, "agent.gui.listHarnesses")).toHaveLength(0);
    expect(callsFor(view, "agent.gui.listModels")).toHaveLength(1);
    fireEvent.click(screen.getByRole("button", { name: "Workers, 1 working" }));
    await waitFor(() =>
      expect(callsFor(view, "epic.getChatRunSettingsBatch")).toHaveLength(2),
    );
    await waitFor(() =>
      expect(callsFor(view, "agent.gui.listModels")).toHaveLength(1),
    );
    expect(callsFor(view, "epic.getChatRunSettings")).toHaveLength(0);
    expect(callsFor(view, "agent.gui.listHarnesses")).toHaveLength(0);
  });

  it("batches ten workers once and splits fifty one into two calls", async () => {
    for (const size of [10, 51]) {
      cleanup();
      setWorkerListOpen(EPIC_ID, CHAT_ID, null);
      const workers = Array.from({ length: size }, (_unused, index) =>
        worker(`item-${String(index)}`, "codex", {}),
      );
      const view = fixture({
        workers,
        settingsFor: undefined,
        unsupported: false,
        batchError: false,
        failBatchForChatId: undefined,
      });
      view.renderLine("working", workers);
      await screen.findAllByTestId("courier-worker-model");
      const calls = view.calls.filter(
        (call) => call.method === "epic.getChatRunSettingsBatch",
      );
      expect(calls).toHaveLength(size === 10 ? 1 : 2);
      expect(calls.flatMap((call) => call.chatIds ?? []).sort()).toEqual(
        workers.map((item) => item.id).sort(),
      );
    }
  });

  it("batches separately by worker host", async () => {
    const workers = [
      worker("host-a-1", "codex", {}),
      worker("host-a-2", "codex", {}),
      worker("host-b-1", "claude", { hostId: "host-b" }),
    ];
    const view = fixture({
      workers,
      settingsFor: undefined,
      unsupported: false,
      batchError: false,
      failBatchForChatId: undefined,
    });
    view.renderLine("working", workers);
    await screen.findAllByTestId("courier-worker-model");
    await waitFor(() =>
      expect(
        view.calls.filter(
          (call) => call.method === "epic.getChatRunSettingsBatch",
        ),
      ).toHaveLength(2),
    );
    const calls = view.calls.filter(
      (call) => call.method === "epic.getChatRunSettingsBatch",
    );
    expect(
      calls
        .map((call) => [call.hostId, call.chatIds])
        .sort(([left], [right]) => String(left).localeCompare(String(right))),
    ).toEqual(
      [
        [HOST_ID, ["host-a-1", "host-a-2"]],
        ["host-b", ["host-b-1"]],
      ].sort(([left], [right]) => String(left).localeCompare(String(right))),
    );
    expect(callsFor(view, "epic.getChatRunSettings")).toHaveLength(0);
    expect(callsFor(view, "agent.gui.listHarnesses")).toHaveLength(0);
    await waitFor(() =>
      expect(callsFor(view, "agent.gui.listModels")).toHaveLength(2),
    );
  });

  it("keeps successful first chunk labels when the second chunk fails", async () => {
    const workers = Array.from({ length: 51 }, (_unused, index) =>
      worker(`item-${String(index)}`, "codex", {}),
    );
    const view = fixture({
      workers,
      settingsFor: undefined,
      unsupported: false,
      batchError: false,
      failBatchForChatId: "item-50",
    });
    view.renderLine("working", workers);
    await waitFor(() => {
      expect(callsFor(view, "epic.getChatRunSettingsBatch")).toHaveLength(2);
      expect(screen.getAllByTestId("courier-worker-model")).toHaveLength(50);
    });
    expect(row("item-0").textContent).toContain("GPT-6.3-Astra");
    expect(
      within(row("item-50")).queryByTestId("courier-worker-model"),
    ).toBeNull();
    expect(callsFor(view, "epic.getChatRunSettings")).toHaveLength(0);
    expect(callsFor(view, "agent.gui.listHarnesses")).toHaveLength(0);
  });

  it("uses the saved profile catalog for the worker", async () => {
    const profileWorker = worker("profile", "codex", {});
    const view = fixture({
      workers: [profileWorker],
      settingsFor: () => ({
        ultracode: false,
        harnessId: "codex",
        model: "gpt-5.6-terra",
        permissionMode: "full_access",
        reasoningEffort: null,
        serviceTier: null,
        agentMode: "regular",
        profileId: "work",
      }),
      unsupported: false,
      batchError: false,
      failBatchForChatId: undefined,
    });
    view.renderLine("working", [profileWorker]);
    expect(await screen.findByText("Profile Terra")).toBeTruthy();
    expect(callsFor(view, "agent.gui.listModels")).toEqual([
      expect.objectContaining({ profileId: "work" }),
    ]);
  });

  it("does not refetch a separate settings observer when opening the list", async () => {
    const workers = [worker("one", "codex", {})];
    const view = fixture({
      workers,
      settingsFor: undefined,
      unsupported: false,
      batchError: false,
      failBatchForChatId: undefined,
    });
    const unmountObserver = view.renderObserver();
    await waitFor(() =>
      expect(screen.getByTestId("settings-observer").textContent).toBe(
        "success",
      ),
    );
    expect(callsFor(view, "epic.getChatRunSettings")).toHaveLength(1);
    view.renderLine("working", workers);
    await screen.findByText("GPT-6.3-Astra");
    expect(callsFor(view, "epic.getChatRunSettings")).toHaveLength(1);
    expect(callsFor(view, "epic.getChatRunSettingsBatch")).toHaveLength(1);
    unmountObserver();
  });

  it("clears a label when its host client disappears or viewer changes", async () => {
    const workers = [worker("one", "codex", {})];
    const view = fixture({
      workers,
      settingsFor: undefined,
      unsupported: false,
      batchError: false,
      failBatchForChatId: undefined,
    });
    view.renderLine("working", workers);
    await screen.findByText("GPT-6.3-Astra");
    view.removeClient(HOST_ID);
    view.renderLine("working", workers);
    await waitFor(() =>
      expect(
        within(row("one")).queryByTestId("courier-worker-model"),
      ).toBeNull(),
    );
    expect(callsFor(view, "epic.getChatRunSettingsBatch")).toHaveLength(1);
  });

  it("clears a label when the viewer changes", async () => {
    const workers = [worker("one", "codex", {})];
    const view = fixture({
      workers,
      settingsFor: undefined,
      unsupported: false,
      batchError: false,
      failBatchForChatId: undefined,
    });
    view.renderLine("working", workers);
    await screen.findByText("GPT-6.3-Astra");
    act(() => {
      useAuthStore.setState({
        contextMetadata: { userId: "new-viewer", username: "new-viewer" },
      });
    });
    await waitFor(() =>
      expect(
        within(row("one")).queryByTestId("courier-worker-model"),
      ).toBeNull(),
    );
  });

  it("does not read again for state changes, reorder, or a joining worker", async () => {
    const view = fixture({
      workers: [worker("one", "codex", {})],
      settingsFor: undefined,
      unsupported: false,
      batchError: false,
      failBatchForChatId: undefined,
    });
    view.renderLine("working", [worker("one", "codex", {})]);
    await screen.findByText("GPT-6.3-Astra");
    const changed = [worker("one", "codex", { activity: "waiting" })];
    view.renderLine("working", changed);
    view.renderLine("working", [worker("two", "claude", {}), ...changed]);
    await waitFor(() => expect(row("one").textContent).toContain("Worker one"));
    expect(callsFor(view, "epic.getChatRunSettingsBatch")).toHaveLength(1);
    expect(callsFor(view, "epic.getChatRunSettings")).toHaveLength(0);
    expect(callsFor(view, "agent.gui.listHarnesses")).toHaveLength(0);
    expect(callsFor(view, "agent.gui.listModels")).toHaveLength(1);
  });

  it("re-reads when the list is reopened", async () => {
    const view = fixture({
      workers: [worker("one", "codex", {})],
      settingsFor: undefined,
      unsupported: false,
      batchError: false,
      failBatchForChatId: undefined,
    });
    view.renderLine("working", [worker("one", "codex", {})]);
    await screen.findByTestId("courier-worker-model");
    fireEvent.click(screen.getByRole("button", { name: "Workers, 1 working" }));
    await waitFor(() =>
      expect(
        view.calls.filter(
          (call) => call.method === "epic.getChatRunSettingsBatch",
        ),
      ).toHaveLength(1),
    );
    fireEvent.click(screen.getByRole("button", { name: "Workers, 1 working" }));
    await waitFor(() =>
      expect(
        view.calls.filter(
          (call) => call.method === "epic.getChatRunSettingsBatch",
        ),
      ).toHaveLength(2),
    );
  });
});
