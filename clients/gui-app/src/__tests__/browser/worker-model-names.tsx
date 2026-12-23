import { useEffect, useState, type ReactNode } from "react";
import type { ChatRunSettings } from "@traycer/protocol/persistence/epic/foundation";
import type { GuiHarnessId } from "@traycer/protocol/host/index";
import { MockRunnerHost } from "@traycer-clients/shared/host-client/mock/mock-runner-host";
import { createRendererContextFixture } from "@traycer-clients/shared/test-fixtures/request-context";
import { CourierWorkingLine } from "@/components/courier/courier-working-line";
import { TabHostContext } from "@/components/epic-canvas/hooks/use-tab-host-id";
import {
  CourierBotDoingContext,
  CourierWorkingContext,
} from "@/components/courier/courier-skin-context";
import type { CourierWorker } from "@/components/courier/courier-worker-lists";
import { recordNegotiatedHostMethods } from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import { useHostBinding } from "@/lib/host";
import { useAuthStore } from "@/stores/auth/auth-store";
import { useSettingsStore } from "@/stores/settings/settings-store";
import { setWorkerListOpen } from "@/stores/task-bots/working-agents-open-store";
import { FixtureProviders } from "./chat-tree-fixture-providers";
import {
  mountFixturePage,
  createFixtureMessengerFactory,
} from "./chat-tree-fixture-session";
import {
  BOT_ID,
  EPIC_ID,
  HOST_ID,
  queryClient,
  seedWorkingLine,
  SESSION,
} from "./courier-working-line-seed";
import { EpicSessionContext } from "@/lib/registries/epic-session-registry";
import "@/lib/theme-applier";
import "@/index.css";
import "@/components/layout/shell/mobile-shell-touch-targets.css";

const runnerHost = new MockRunnerHost({
  signInUrl: "http://127.0.0.1:9/sign-in",
  authnBaseUrl: "http://127.0.0.1:9",
  localHost: {
    hostId: HOST_ID,
    websocketUrl: "ws://127.0.0.1:9/worker-model-names",
    version: "2.0.0",
    pid: 1,
    systemHostName: "worker-model-names",
    displayName: "Ada's MacBook Pro",
    availability: "available",
  },
  hosts: [],
  workspaceFolderPickerPaths: undefined,
  hasLocalHost: undefined,
  traycerCli: undefined,
});
const QUERY = new URLSearchParams(window.location.search);
const MODELS: ReadonlyMap<GuiHarnessId, readonly [string, string]> = new Map([
  ["codex", ["gpt-6.3-astra", "GPT-6.3-Astra"]],
  ["claude", ["opus", "Claude Opus 5.5"]],
  ["opencode", ["kimi-k3", "Kimi K3"]],
  ["grok", ["grok-4.7", "Grok 4.7"]],
  ["traycer", ["deepseek-v4.1-flash", "DeepSeek V4.1 Flash"]],
]);
const HARNESS_IDS: ReadonlyArray<GuiHarnessId> = [
  "codex",
  "claude",
  "opencode",
  "grok",
  "traycer",
];
function isFixtureHarness(value: string | null): value is GuiHarnessId {
  return value !== null && HARNESS_IDS.some((harnessId) => harnessId === value);
}
interface WorkerDefinition {
  readonly id: string;
  readonly title: string;
  readonly harnessId: GuiHarnessId;
}
const WORKER_DEFINITIONS: ReadonlyArray<WorkerDefinition> = [
  { id: "wm-1", title: "Cloud page SQL", harnessId: "codex" },
  { id: "wm-2", title: "Fix the login redirect", harnessId: "claude" },
  {
    id: "wm-3",
    title: "Write the release notes for the spring update",
    harnessId: "opencode",
  },
  { id: "wm-4", title: "Check the mobile layout", harnessId: "grok" },
  {
    id: "wm-5",
    title:
      "Migrate the billing service to the new ledger schema and backfill every invoice",
    harnessId: "traycer",
  },
];
const FIVE_WORKERS: ReadonlyArray<CourierWorker> = WORKER_DEFINITIONS.map(
  (definition): CourierWorker => ({
    ...definition,
    hostId: HOST_ID,
    updatedAt: 1,
    pendingMove: false,
    activity: "working",
    failed: false,
  }),
);
const NO_MODEL_WORKER: CourierWorker = {
  id: "wm-6",
  title: "No model available",
  harnessId: "codex",
  hostId: HOST_ID,
  updatedAt: 1,
  pendingMove: false,
  activity: "working",
  failed: false,
};
const WORKERS: ReadonlyArray<CourierWorker> =
  QUERY.get("nomodel") === "1"
    ? [...FIVE_WORKERS, NO_MODEL_WORKER]
    : FIVE_WORKERS;
const SETTINGS = new Map<string, ChatRunSettings>();
for (const worker of WORKERS) {
  if (!isFixtureHarness(worker.harnessId))
    throw new Error(`Unknown harness ${String(worker.harnessId)}`);
  const model = MODELS.get(worker.harnessId);
  if (model === undefined) throw new Error("Missing fixture model");
  SETTINGS.set(worker.id, {
    ultracode: false,
    harnessId: worker.harnessId,
    model:
      QUERY.get("nomodel") === "1" && worker.id === "wm-6"
        ? "missing-catalog-model"
        : model[0],
    permissionMode: "full_access",
    reasoningEffort: null,
    serviceTier: null,
    agentMode: "regular",
    profileId: null,
  });
}

const messengerFactory = createFixtureMessengerFactory({
  requestIdPrefix: "worker-model-names",
  extra: {
    "epic.getChatRunSettingsBatch": (params) => ({
      entries: params.chatIds.map((chatId) => ({
        chatId,
        settings:
          QUERY.get("models") === "0" ? null : (SETTINGS.get(chatId) ?? null),
      })),
    }),
    "agent.gui.listHarnesses": () => ({
      harnesses: HARNESS_IDS.map((id) => ({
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
    }),
    "agent.gui.listModels": (params) => {
      const model = MODELS.get(params.harnessId);
      return {
        harnessId: params.harnessId,
        models:
          model === undefined
            ? []
            : [
                {
                  harnessId: params.harnessId,
                  slug: model[0],
                  label: model[1],
                  description: null,
                  contextWindow: null,
                  maxOutputTokens: null,
                  defaultReasoningEffort: null,
                  supportedReasoningEfforts: [],
                  defaultServiceTier: null,
                  supportedServiceTiers: [],
                  deprecationNotice: null,
                  metadata: {},
                },
              ],
      };
    },
  },
});

seedWorkingLine();
useAuthStore.setState({
  contextMetadata: {
    userId: "worker-model-viewer",
    username: "worker-model-viewer",
  },
});
recordNegotiatedHostMethods(HOST_ID, [
  "epic.getChatRunSettings",
  "epic.getChatRunSettingsBatch",
  "agent.gui.listHarnesses",
  "agent.gui.listModels",
]);
const root = Number(QUERY.get("root") ?? "15");
document.documentElement.style.fontSize = `${String(root)}px`;
const theme = QUERY.get("theme");
if (theme === "light" || theme === "dark")
  useSettingsStore.getState().setTheme(theme);
setWorkerListOpen(EPIC_ID, BOT_ID, "working");
const tileWidth = Number(QUERY.get("tile") ?? "0");

function RequestContext(props: { readonly children: ReactNode }): ReactNode {
  const binding = useHostBinding();
  const [ready, setReady] = useState(false);
  useEffect(() => {
    if (ready || binding === null) return;
    const unsubscribe = binding.hostClient.onChange(() => setReady(true));
    binding.hostClient.setRequestContext(
      createRendererContextFixture({ bearerToken: "fixture" }),
    );
    return unsubscribe;
  }, [binding, ready]);
  return ready ? props.children : null;
}

export function WorkerModelNamesFixture(): ReactNode {
  return (
    <FixtureProviders
      queryClient={queryClient}
      runnerHost={runnerHost}
      messengerFactory={messengerFactory}
    >
      <RequestContext>
        <EpicSessionContext value={SESSION}>
          <TabHostContext value={HOST_ID}>
            <div className="flex h-safe-dvh w-full flex-col justify-end bg-canvas text-foreground">
              <div
                data-testid="wm-tile"
                className="flex flex-wrap items-center gap-1 px-2 pb-2"
                style={
                  tileWidth > 0
                    ? { width: `${String(tileWidth)}px` }
                    : undefined
                }
              >
                <CourierWorkingContext value>
                  <CourierBotDoingContext value="thinking">
                    <CourierWorkingLine
                      epicId={EPIC_ID}
                      chatId={BOT_ID}
                      self={{
                        id: BOT_ID,
                        title: "Bot",
                        activity: "turn",
                        hostId:
                          QUERY.get("otherhost") === "1" ? "bot-host" : HOST_ID,
                      }}
                      working
                      stepShown
                      stopTargets={WORKERS.map((worker) => ({
                        id: worker.id,
                        title: worker.title,
                        activity: "turn",
                        hostId: HOST_ID,
                      }))}
                      workers={{ working: WORKERS, failed: [] }}
                    />
                  </CourierBotDoingContext>
                </CourierWorkingContext>
              </div>
            </div>
          </TabHostContext>
        </EpicSessionContext>
      </RequestContext>
    </FixtureProviders>
  );
}
mountFixturePage(() => <WorkerModelNamesFixture />);
