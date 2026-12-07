import type { GuiAgentModelOption } from "@traycer/protocol/host/agent/gui/unary-schemas";
import { environmentStatusResponseSchemaV13 } from "@traycer/protocol/host/environment-schemas";
import type { MockHandlerMap } from "@traycer-clients/shared/host-client/mock/mock-host-messenger";
import type { HostRpcRegistry } from "@/lib/host";
import {
  harnessRow,
  providerRow,
} from "@/lib/sandboxes/__tests__/pending-send-fixtures";

/**
 * What a fixture page's host must answer for the landing composer to reach a
 * sendable state: one installed harness with one model, an environment that
 * is ready, and a blob store.
 */
export const sendableCodexModel: GuiAgentModelOption = {
  harnessId: "codex",
  slug: "gpt-6.1-sol",
  label: "GPT-6.1-Sol",
  description: null,
  contextWindow: null,
  maxOutputTokens: null,
  defaultReasoningEffort: "medium",
  supportedReasoningEfforts: [
    { id: "low", label: "Low", description: null },
    { id: "medium", label: "Medium", description: null },
    { id: "high", label: "High", description: null },
  ],
  defaultServiceTier: null,
  supportedServiceTiers: [],
  metadata: {},
};

export const readyEnvironmentStatus = environmentStatusResponseSchemaV13.parse({
  principal: { kind: "personal" },
  reachability: "connected",
  bindingGeneration: 1,
  desiredRevision: 1,
  receivedRevision: 1,
  appliedRevision: 1,
  receiptAgeMs: 0,
  items: [],
  pendingUploads: [],
  setup: { stage: "done", state: "done" },
  remoteAccess: "off",
  sandboxSettingsOperationId: "setup-operation",
  consent: null,
  planes: { records: "moved", broker: "moved", room: "moved" },
  returnedFromTeam: null,
  stoppedAt: null,
});

export const sendableCodexHandlers: MockHandlerMap<HostRpcRegistry> = {
  "agent.gui.listHarnesses": () => ({ harnesses: [harnessRow("codex", {})] }),
  "agent.gui.listModels": ({ harnessId }) => ({
    harnessId,
    models: [sendableCodexModel],
  }),
  "agent.gui.listCommands": ({ harnessId }) => ({ harnessId, commands: [] }),
  "providers.list": () => ({
    providers: [providerRow("codex", { status: "installed" })],
    native: null,
  }),
  "environment.status": () => readyEnvironmentStatus,
  "drafts.putBlob": () => ({ ok: true }),
};
