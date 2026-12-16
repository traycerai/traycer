/**
 * Synthetic rows and one synthetic create request for the tests that prove a
 * sandbox wake again before the first `epic.create` frame. No credentials, no
 * machine state: every value is made up.
 */
import { createEpicRequestSchemaV15 } from "@traycer/protocol/host/epic/unary-schemas";
import type { SandboxSummary } from "@traycer/protocol/host/sandbox-control";
import { summary } from "./task-cloud-test-support";

export const WAKE_A = "0b1f6a52-9d0e-4c53-8a57-2f4f2d7a9c11";
export const WAKE_B = "5c0d3e8a-7a52-4f0b-9e1d-6a3b2c1d0e9f";
const BASE_AT = 1_791_000_010_000;

export interface WakeChange {
  readonly name: string;
  readonly row: SandboxSummary;
}

/** A's ready row for a host, and the ways the wake can be lost. */
export function wakeRows(hostId: string): {
  readonly readyWake: SandboxSummary;
  readonly changes: readonly WakeChange[];
} {
  const readyWake = summary({
    id: "sbx_1",
    hostId,
    state: "awake",
    wakeOperationId: WAKE_A,
    guestConfigured: true,
    capacityWaitSupported: true,
    lastTransitionAt: BASE_AT,
  });
  const later = BASE_AT + 1;
  return {
    readyWake,
    changes: [
      {
        name: "a cancellation back to rest",
        row: {
          ...readyWake,
          state: "stopped",
          failureCode: "capacity-wait-cancelled",
          lastTransitionAt: later,
        },
      },
      {
        name: "a suspension during connection, with no cancellation code",
        row: {
          ...readyWake,
          state: "suspended",
          failureCode: null,
          lastTransitionAt: later,
        },
      },
      {
        name: "a replacement wake B",
        row: { ...readyWake, wakeOperationId: WAKE_B, lastTransitionAt: later },
      },
      {
        name: "a guest setup reversal",
        row: { ...readyWake, guestConfigured: false, lastTransitionAt: later },
      },
      {
        name: "a lost wake identity",
        row: {
          ...readyWake,
          wakeOperationId: undefined,
          lastTransitionAt: later,
        },
      },
    ],
  };
}

export function createWakeRequest(input: {
  readonly userId: string;
  readonly hostId: string;
  readonly label: string;
}) {
  const { userId, hostId, label } = input;
  return createEpicRequestSchemaV15.parse({
    epic: {
      id: `${label}-epic`,
      title: "No-send regression",
      initialUserPrompt: "The wake changed before create",
      ticketCount: 0,
      specCount: 0,
      storyCount: 0,
      reviewCount: 0,
      status: "active",
      createdAt: 0,
      updatedAt: 0,
      createdBy: `${label}@example.test`,
      version: "1",
    },
    repoIdentifiers: [],
    workspaces: [],
    chat: {
      chatId: `${label}-chat`,
      parentId: null,
      hostId,
      title: "No-send regression",
      workspaceMode: "inherit",
      worktreeIntent: null,
      initialMessage: {
        messageId: `${label}-message`,
        clientActionId: `${label}-action`,
        content: {
          type: "doc",
          content: [
            {
              type: "paragraph",
              content: [
                { type: "text", text: "The wake changed before create" },
              ],
            },
          ],
        },
        sender: { type: "user", userId },
        settings: {
          ultracode: false,
          harnessId: "claude",
          model: "claude-sonnet-4-5",
          permissionMode: "full_access",
          reasoningEffort: null,
          serviceTier: null,
          agentMode: "regular",
          profileId: null,
        },
        accountContext: { type: "PERSONAL" },
      },
    },
    owner: null,
  });
}
