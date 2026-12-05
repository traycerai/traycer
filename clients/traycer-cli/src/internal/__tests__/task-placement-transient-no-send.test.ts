import { afterEach, describe, expect, it, vi } from "vitest";
import { createEpicRequestSchemaV15 } from "@traycer/protocol/host/epic/unary-schemas";
import type { IStreamWebSocketFactory } from "../../../../shared/host-transport/ws-stream-factory";
import { FakeRelayHost } from "../../../../shared/host-transport/remote/__tests__/fake-relay-host";
import { PLAIN_DISPATCH, hostRpcWroteNoRequest } from "../host-rpc";
import { openTaskPlacement, type TaskCloud } from "../task-placement";
import { CLI_ERROR_CODES, CliError } from "../../runner/errors";
import {
  hostRow,
  TASK_CLOUD_EMAIL,
  taskCloudWithState,
} from "./task-cloud-test-support";

const relayFactory = vi.hoisted(() => ({
  current: null as IStreamWebSocketFactory | null,
}));

vi.mock("../host-rpc", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../host-rpc")>();
  return { ...actual, resolveEndpoint: vi.fn(async () => null) };
});

vi.mock("../cli-websocket", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../cli-websocket")>();
  return {
    ...actual,
    createCliStreamWebSocketFactory: () => {
      const factory = relayFactory.current;
      if (factory === null)
        throw new Error("synthetic relay factory is missing");
      return factory;
    },
  };
});

const USER_ID = "synthetic-task-user";
const SIGN_IN = "synthetic-task-sign-in";
let relay: FakeRelayHost;

afterEach(() => {
  relayFactory.current = null;
});

describe("remote task placement transient preflight", () => {
  it("marks a transient credential-store read as no-request before remote dispatch", async () => {
    let syncCount = 0;
    const cloud: TaskCloud = taskCloudWithState(
      TASK_CLOUD_EMAIL,
      () => SIGN_IN,
      async () => {
        syncCount += 1;
        return syncCount <= 2 ? "valid" : "transient";
      },
      () => undefined,
      undefined,
    );
    relay = new FakeRelayHost();
    relayFactory.current = relay.factory;
    const placement = await openTaskPlacement(
      cloud,
      hostRow("remote-host", "Synthetic host", {
        publicKey: Buffer.from(relay.hostStaticPublicKey).toString("base64url"),
        pqPublicKey: relay.hostPqPublicKeyWire,
      }),
    );
    const request = createEpicRequestSchemaV15.parse({
      epic: {
        id: "synthetic-epic",
        title: "Synthetic task",
        initialUserPrompt: "No request should be sent",
        ticketCount: 0,
        specCount: 0,
        storyCount: 0,
        reviewCount: 0,
        status: "active",
        createdAt: 0,
        updatedAt: 0,
        createdBy: "synthetic@example.test",
        version: "1",
      },
      repoIdentifiers: [],
      workspaces: [],
      chat: {
        chatId: "synthetic-chat",
        parentId: null,
        hostId: "remote-host",
        title: "Synthetic task",
        workspaceMode: "inherit",
        worktreeIntent: null,
        initialMessage: {
          messageId: "synthetic-message",
          clientActionId: "synthetic-action",
          content: {
            type: "doc",
            content: [
              {
                type: "paragraph",
                content: [{ type: "text", text: "No request should be sent" }],
              },
            ],
          },
          sender: { type: "user", userId: USER_ID },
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

    try {
      let caught: unknown;
      try {
        await placement.request("epic.create", request, PLAIN_DISPATCH);
      } catch (error) {
        caught = error;
      }

      expect(caught).toBeInstanceOf(CliError);
      expect(caught).toMatchObject({ code: CLI_ERROR_CODES.AUTH_NETWORK });
      expect(hostRpcWroteNoRequest(caught)).toBe(true);
      expect(relay.unaryRequests).toEqual([]);
      expect(syncCount).toBeGreaterThanOrEqual(3);
    } finally {
      placement.close();
    }
  });
});
