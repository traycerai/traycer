import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { writeCredentialsFile } from "@traycer/protocol/config/credentials";
import { createEpicRequestSchemaV15 } from "@traycer/protocol/host/epic/unary-schemas";
import {
  splitConnectionManifest,
  SERVES_EVERY_INSTALLED_MAJOR,
} from "@traycer/protocol/framework/capability-manifest";
import { RELEASED_FLOOR_METHOD_NAMES } from "@traycer/protocol/host/released-floor";
import { hostRpcRegistry } from "@traycer/protocol/host/registry";
import type { IStreamWebSocketFactory } from "../../../../shared/host-transport/ws-stream-factory";
import { FakeRelayHost } from "../../../../shared/host-transport/remote/__tests__/fake-relay-host";
import { createAuthenticatedUserFixture } from "../../../../shared/test-fixtures/authenticated-user";
import { unsignedJwt } from "../../../../shared/test-fixtures/unsigned-jwt";
import { CliError, CLI_ERROR_CODES } from "../../runner/errors";
import { PLAIN_DISPATCH, hostRpcWroteNoRequest } from "../host-rpc";
import { openTaskPlacement, readTaskCloud } from "../task-placement";
import { taskHost } from "./task-cloud-test-support";
import { disposeAndRemoveCredentialsDirectory } from "./credentials-reserve-test-support";

const paths = vi.hoisted(() => ({ credentials: "" }));
const relayFactory = vi.hoisted(() => ({
  current: null as IStreamWebSocketFactory | null,
}));
const USER_ID = "placement-no-send-user";
const TOKEN_A = "opaque-placement-sign-in";
const TOKEN_B = unsignedJwt({ familyId: "replacement-family", generation: 2 });
let home = "";

vi.mock("../../store/paths", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../store/paths")>();
  return { ...actual, cliCredentialsPath: () => paths.credentials };
});
vi.mock("@traycer/protocol/config/paths", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@traycer/protocol/config/paths")>();
  return { ...actual, cliCredentialsPath: () => paths.credentials };
});
vi.mock("../../../../shared/auth/auth-validation", async (importOriginal) => {
  const actual =
    await importOriginal<
      typeof import("../../../../shared/auth/auth-validation")
    >();
  return {
    ...actual,
    validateAuthTokenIdentityAccessOnly: async () => {
      const fixture = createAuthenticatedUserFixture({});
      return {
        kind: "valid" as const,
        user: { ...fixture, user: { ...fixture.user, id: USER_ID } },
      };
    },
  };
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
      if (relayFactory.current === null)
        throw new Error("synthetic relay factory missing");
      return relayFactory.current;
    },
  };
});

async function saveToken(token: string): Promise<void> {
  await writeCredentialsFile(
    paths.credentials,
    {
      token,
      refreshToken: `refresh-${token}`,
      savedAt: "2026-01-01T00:00:00.000Z",
      user: {
        id: USER_ID,
        email: "placement-no-send@example.test",
        name: "No Send",
      },
    },
    0,
  );
}

function createRequest() {
  return createEpicRequestSchemaV15.parse({
    epic: {
      id: "placement-no-send-epic",
      title: "No-send regression",
      initialUserPrompt: "Sign-in changed before create",
      ticketCount: 0,
      specCount: 0,
      storyCount: 0,
      reviewCount: 0,
      status: "active",
      createdAt: 0,
      updatedAt: 0,
      createdBy: "placement-no-send@example.test",
      version: "1",
    },
    repoIdentifiers: [],
    workspaces: [],
    chat: {
      chatId: "placement-no-send-chat",
      parentId: null,
      hostId: "placement-no-send-host",
      title: "No-send regression",
      workspaceMode: "inherit",
      worktreeIntent: null,
      initialMessage: {
        messageId: "placement-no-send-message",
        clientActionId: "placement-no-send-action",
        content: {
          type: "doc",
          content: [
            {
              type: "paragraph",
              content: [
                { type: "text", text: "Sign-in changed before create" },
              ],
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
}

beforeEach(async () => {
  relayFactory.current = null;
  home = await mkdtemp(join(tmpdir(), "task-placement-sign-in-no-send-"));
  paths.credentials = join(home, "credentials.json");
  await saveToken(TOKEN_A);
});

afterEach(async () => {
  vi.unstubAllGlobals();
  relayFactory.current = null;
  const dir = home;
  home = "";
  await disposeAndRemoveCredentialsDirectory(dir, []);
});

describe("task placement sign-in rejection before create dispatch", () => {
  it("preserves no-request evidence when relay recovery finds a new login", async () => {
    const relay = new FakeRelayHost();
    const manifests = splitConnectionManifest(
      hostRpcRegistry,
      RELEASED_FLOOR_METHOD_NAMES,
      SERVES_EVERY_INSTALLED_MAJOR,
    );
    relay.floorRpcManifest = manifests.manifest;
    relay.optionalRpcManifest = manifests.optionalManifest;
    relayFactory.current = relay.factory;
    const attachBearers: string[] = [];
    const refreshBearers: string[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL, init: RequestInit | undefined) => {
        const url = new URL(String(input));
        const bearer = new Headers(init?.headers).get("authorization") ?? "";
        if (url.pathname.endsWith("/attach-grant")) {
          attachBearers.push(bearer);
          if (bearer === `Bearer ${TOKEN_A}`)
            return Response.json({ error: "expired" }, { status: 401 });
          return Response.json({
            grant: "placement-no-send-relay-grant",
            role: "client",
            expires_in: 3600,
            session_grant: "placement-no-send-host-token",
            session_grant_expires_in: 3600,
          });
        }
        if (url.pathname === "/api/v3/auth/refresh") {
          refreshBearers.push(bearer);
          return Response.json({
            token: TOKEN_B,
            refreshToken: `refresh-${TOKEN_B}`,
          });
        }
        return Response.json({}, { status: 404 });
      }),
    );

    const cloud = await readTaskCloud({
      token: TOKEN_A,
      userId: USER_ID,
      authnBaseUrl: "https://authn.test",
    });
    const placement = await openTaskPlacement(
      cloud,
      taskHost("placement-no-send-host", "No Send", {
        publicKey: Buffer.from(relay.hostStaticPublicKey).toString("base64url"),
      }),
    );
    try {
      let caught: unknown;
      try {
        await placement.request("epic.create", createRequest(), PLAIN_DISPATCH);
      } catch (error) {
        caught = error;
      }

      expect(caught).toBeInstanceOf(CliError);
      expect(caught).toMatchObject({
        code: CLI_ERROR_CODES.AUTH_REJECTED,
        message: "traycer: sign in again with `traycer login`, then retry.",
      });
      expect(hostRpcWroteNoRequest(caught)).toBe(true);
      expect(attachBearers).toEqual([`Bearer ${TOKEN_A}`]);
      expect(refreshBearers).toEqual([`Bearer ${TOKEN_A}`]);
      expect(relay.openDecisions).toEqual([]);
      expect(relay.unaryRequests).toEqual([]);
    } finally {
      placement.close();
    }
  });
});
