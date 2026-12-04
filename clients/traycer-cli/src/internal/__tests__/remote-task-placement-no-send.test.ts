import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { writeCredentialsFile } from "@traycer/protocol/config/credentials";
import { createEpicRequestSchemaV15 } from "@traycer/protocol/host/epic/unary-schemas";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { IStreamWebSocketFactory } from "../../../../shared/host-transport/ws-stream-factory";
import { FakeRelayHost } from "../../../../shared/host-transport/remote/__tests__/fake-relay-host";
import { createAuthenticatedUserFixture } from "../../../../shared/test-fixtures/authenticated-user";
import { PLAIN_DISPATCH, hostRpcWroteNoRequest } from "../host-rpc";
import { openTaskPlacement, type TaskCloud } from "../task-placement";
import { hostRow } from "./task-cloud-test-support";
import { CLI_ERROR_CODES, CliError } from "../../runner/errors";

const paths = vi.hoisted(() => ({ credentials: "" }));
const relayFactory = vi.hoisted(() => ({
  current: null as IStreamWebSocketFactory | null,
}));

vi.mock("../../store/paths", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../store/paths")>();
  return { ...actual, cliCredentialsPath: () => paths.credentials };
});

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
let home = "";
let relay: FakeRelayHost;

beforeEach(async () => {
  home = await mkdtemp(join(tmpdir(), "remote-task-no-send-"));
  paths.credentials = join(home, "credentials.json");
  await writeCredentialsFile(
    paths.credentials,
    {
      token: SIGN_IN,
      refreshToken: "synthetic-refresh-token",
      savedAt: "2026-01-01T00:00:00.000Z",
      user: {
        id: USER_ID,
        email: "synthetic@example.test",
        name: "Synthetic",
      },
    },
    0,
  );
  relay = new FakeRelayHost();
  relayFactory.current = relay.factory;
});

afterEach(async () => {
  relayFactory.current = null;
  await rm(home, { recursive: true, force: true });
});

describe("remote task placement before request dispatch", () => {
  it("marks a transient pre-send failure and writes no epic.create request", async () => {
    let syncCount = 0;
    const fixtureUser = createAuthenticatedUserFixture({});
    const cloud: TaskCloud = {
      authnBaseUrl: "https://authn.invalid.test",
      user: {
        ...fixtureUser,
        user: {
          ...fixtureUser.user,
          id: USER_ID,
          email: "synthetic@example.test",
        },
      },
      environment: {
        authnBaseUrl: "https://authn.invalid.test",
        bearer: { kind: "cloud", getBearerToken: () => SIGN_IN },
        transport: async () => ({ status: 503, text: null }),
        onOriginSignIn: () => true,
      },
      bearer: () => SIGN_IN,
      bearerState: () => ({ kind: "valid", token: SIGN_IN }),
      synchronize: async () => {
        syncCount += 1;
        return syncCount <= 2 ? "valid" : "transient";
      },
      accountPresent: () => true,
      accountStable: () => true,
      bindLease: () => undefined,
      refreshSignIn: async () => "unreachable",
    };
    const row = hostRow("remote-host", "Synthetic host", {
      publicKey: Buffer.from(relay.hostStaticPublicKey).toString("base64url"),
    });
    const placement = await openTaskPlacement(cloud, row);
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
