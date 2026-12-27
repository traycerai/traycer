/** The lists the chat tile's message box asks its host for, and what a test sees of the calls. */
import { renderHook } from "@testing-library/react";
import {
  guiAgentModelOptionSchema,
  guiHarnessOptionSchema,
} from "@traycer/protocol/host/agent/gui/unary-schemas";
import { vi } from "vitest";
import { useTabHostClient } from "@/hooks/host/use-tab-host-client";
import { QUEUED_SETTINGS } from "./chat-tile-queue-edit-harness";

/** What the message box names the chat's agent, model and account from. */
export const BOX_LISTS = new Map<string, unknown>([
  [
    "agent.gui.listHarnesses",
    {
      harnesses: [
        guiHarnessOptionSchema.parse({
          id: "claude",
          label: "Claude",
          available: true,
          error: null,
          modes: ["gui"],
          requiresApiKey: false,
        }),
      ],
    },
  ],
  ["providers.list", { providers: [], native: null }],
  [
    "agent.gui.listModels",
    {
      harnessId: "claude",
      models: [
        guiAgentModelOptionSchema.parse({
          harnessId: "claude",
          slug: QUEUED_SETTINGS.model,
          label: "Sonnet",
          description: null,
          contextWindow: null,
          maxOutputTokens: null,
          defaultReasoningEffort: null,
          supportedReasoningEfforts: [],
          defaultServiceTier: null,
          supportedServiceTiers: [],
          metadata: {},
        }),
      ],
    },
  ],
]);

/**
 * What the tile asks its host's client for from now on, by method. The host
 * answers the lists `answered` names, once `ready` has resolved.
 */
export function watchHostCalls(
  answered: ReadonlyMap<string, unknown>,
  ready: Promise<void>,
): readonly string[] {
  const asked: string[] = [];
  const client = renderHook(useTabHostClient).result.current;
  if (client === null) throw new Error("expected the tab's host client");
  const answer = async (method: string): Promise<never> => {
    asked.push(method);
    if (!answered.has(method)) return new Promise(() => undefined);
    await ready;
    // The client's answer is typed by its method, which this stands in for all of.
    return answered.get(method) as never;
  };
  vi.spyOn(client, "request").mockImplementation(answer);
  vi.spyOn(client, "requestWithOptions").mockImplementation(answer);
  return asked;
}
