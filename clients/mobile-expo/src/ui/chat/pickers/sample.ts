import type { HostRpcRegistry } from "@traycer/protocol/host/registry";
import type {
  RequestOfMethod,
  ResponseOfMethod,
} from "@traycer/protocol/host-transport/remote/rpc-types";

type Read =
  | "agent.gui.listHarnesses"
  | "agent.gui.listModels"
  | "providers.list"
  | "autoJudge.get";
type Harness = ResponseOfMethod<
  HostRpcRegistry,
  "agent.gui.listHarnesses"
>["harnesses"][number];
type Model = ResponseOfMethod<
  HostRpcRegistry,
  "agent.gui.listModels"
>["models"][number];

function harness(id: Harness["id"], label: string): Harness {
  return {
    id,
    label,
    enabled: true,
    available: true,
    availabilityPending: false,
    error: null,
    modes: ["gui"],
    requiresApiKey: false,
    supportedPermissionModes: ["full_access", "auto"],
    nativeAutoJudge: false,
  };
}
function model(harnessId: Model["harnessId"], label: string): Model {
  return {
    harnessId,
    slug: label.toLowerCase().replaceAll(" ", "-"),
    label,
    description: null,
    contextWindow: 200_000,
    maxOutputTokens: null,
    defaultReasoningEffort: "medium",
    supportedReasoningEfforts: ["Low", "Medium", "High"].map((level) => ({
      id: level.toLowerCase(),
      label: level,
      description: null,
    })),
    defaultServiceTier: null,
    supportedServiceTiers: [],
    metadata: { supportsImages: true },
  };
}
const models = [
  model("codex", "GPT-5.4"),
  model("codex", "GPT-5.4 mini"),
  model("claude", "Sonnet 4.6"),
  model("claude", "Opus 4.6"),
];

/** What the pickers list in the sample workspace, which has no computer. */
export const samples: {
  readonly [M in Read]: (
    params: RequestOfMethod<HostRpcRegistry, M>,
  ) => ResponseOfMethod<HostRpcRegistry, M>;
} = {
  "agent.gui.listHarnesses": () => ({
    harnesses: [harness("codex", "Codex"), harness("claude", "Claude Code")],
  }),
  "agent.gui.listModels": ({ harnessId }) => ({
    harnessId,
    models: models.filter((row) => row.harnessId === harnessId),
  }),
  "providers.list": () => ({ providers: [], native: null }),
  "autoJudge.get": () => ({ selection: null }),
};
