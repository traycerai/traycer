import { once } from "node:events";
import { createServer } from "node:http";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { FatalErrorDetails } from "@traycer/protocol/framework/index";
import {
  splitConnectionManifest,
  SERVES_EVERY_INSTALLED_MAJOR,
} from "@traycer/protocol/framework/capability-manifest";
import { writeCredentialsFile } from "@traycer/protocol/config/credentials";
import { createEpicRequestSchemaV15 } from "@traycer/protocol/host/epic/unary-schemas";
import { RELEASED_FLOOR_METHOD_NAMES } from "@traycer/protocol/host/released-floor";
import { hostRpcRegistry } from "@traycer/protocol/host/registry";
import type { IStreamWebSocketFactory } from "../../../../shared/host-transport/ws-stream-factory";
import { FakeRelayHost } from "../../../../shared/host-transport/remote/__tests__/fake-relay-host";
import { processReleasedHosts } from "../../../../shared/host-transport/released-sign-on";
import { createAuthenticatedUserFixture } from "../../../../shared/test-fixtures/authenticated-user";
import { CliError, CLI_ERROR_CODES } from "../../runner/errors";
import { PLAIN_DISPATCH, hostRpcWroteNoRequest } from "../host-rpc";
import {
  openTaskPlacement,
  readTaskCloud,
  readTaskHosts,
  selectTaskHost,
} from "../task-placement";
import { hostRow, taskHost } from "./task-cloud-test-support";

import { disposeAndRemoveCredentialsDirectory } from "./credentials-reserve-test-support";

const paths = vi.hoisted(() => ({ credentials: "" }));
const relayFactory = vi.hoisted(() => ({
  current: null as IStreamWebSocketFactory | null,
}));
const USER_ID = "released-row-confirmation-user";
const SIGN_IN = "released-row-confirmation-sign-in";
const RELEASED_REFUSAL: FatalErrorDetails = {
  code: "UNAUTHORIZED",
  reason: "released-host-token-refusal",
  incompatibleMethods: null,
  upgradeGuidance: null,
};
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

async function saveSignIn(): Promise<void> {
  await writeCredentialsFile(
    paths.credentials,
    {
      token: SIGN_IN,
      refreshToken: "released-row-refresh-token",
      savedAt: "2026-01-01T00:00:00.000Z",
      user: {
        id: USER_ID,
        email: "released-row@example.test",
        name: "Released Row",
      },
    },
    0,
  );
}

function createRequest() {
  return createEpicRequestSchemaV15.parse({
    epic: {
      id: "released-row-epic",
      title: "Released row",
      initialUserPrompt: "Test row confirmation",
      ticketCount: 0,
      specCount: 0,
      storyCount: 0,
      reviewCount: 0,
      status: "active",
      createdAt: 0,
      updatedAt: 0,
      createdBy: "released-row@example.test",
      version: "1",
    },
    repoIdentifiers: [],
    workspaces: [],
    chat: {
      chatId: "released-row-chat",
      parentId: null,
      hostId: "released-row-host",
      title: "Released row",
      workspaceMode: "inherit",
      worktreeIntent: null,
      initialMessage: {
        messageId: "released-row-message",
        clientActionId: "released-row-action",
        content: {
          type: "doc",
          content: [
            {
              type: "paragraph",
              content: [{ type: "text", text: "Test row confirmation" }],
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
  processReleasedHosts.forgetAll();
  home = await mkdtemp(join(tmpdir(), "task-released-row-confirmation-"));
  paths.credentials = join(home, "credentials.json");
  await saveSignIn();
});

afterEach(async () => {
  vi.unstubAllGlobals();
  relayFactory.current = null;
  processReleasedHosts.forgetAll();
  const dir = home;
  home = "";
  await disposeAndRemoveCredentialsDirectory(dir, []);
});

describe("released-row confirmation in remote task placement", () => {
  it("cancels the second directory GET when placement closes during confirmation", async () => {
    const relay = new FakeRelayHost();
    relayFactory.current = relay.factory;
    const hostId = "released-row-host";
    const row = hostRow(hostId, "Released Row", {
      owner: { kind: "user", id: USER_ID },
      publicKey: Buffer.from(relay.hostStaticPublicKey).toString("base64url"),
      registrationRevision: "7",
    });
    const urls: string[] = [];
    const waiting = Promise.withResolvers<void>();
    const disconnected = Promise.withResolvers<void>();
    const server = createServer((req, res) => {
      const url = new URL(req.url ?? "/", "http://localhost");
      urls.push(
        `${req.method} ${url.pathname} ${url.searchParams.get("include")}`,
      );
      if (urls.length === 1) res.end(JSON.stringify({ hosts: [row] }));
      else {
        res.once("close", () => disconnected.resolve());
        waiting.resolve();
      }
    });
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    try {
      const address = server.address();
      if (!address || typeof address === "string")
        throw new Error("Expected TCP");
      const cloud = await readTaskCloud({
        token: SIGN_IN,
        userId: USER_ID,
        authnBaseUrl: `http://127.0.0.1:${address.port}`,
      });
      const selected = selectTaskHost(await readTaskHosts(cloud), hostId);
      processReleasedHosts.signInAdmitted(
        USER_ID,
        processReleasedHosts.currentInstance(hostId),
      );
      const placement = await openTaskPlacement(cloud, selected);
      const sent = placement
        .request("epic.create", createRequest(), PLAIN_DISPATCH)
        .catch(() => undefined);
      try {
        await waiting.promise;
        expect(urls).toEqual(
          Array(2).fill(
            "GET /api/v3/hosts sandboxState,owner,pqKey,registrationRevision",
          ),
        );
      } finally {
        placement.close();
      }
      await disconnected.promise;
      await sent;
      expect(relay.openDecisions).toEqual([]);
    } finally {
      server.close();
      server.closeAllConnections();
      await once(server, "close");
    }
  });

  it("ends the attach before minting when the real confirmation read rejects sign-in", async () => {
    const relay = new FakeRelayHost();
    const manifests = splitConnectionManifest(
      hostRpcRegistry,
      RELEASED_FLOOR_METHOD_NAMES,
      SERVES_EVERY_INSTALLED_MAJOR,
    );
    relay.floorRpcManifest = manifests.manifest;
    relay.optionalRpcManifest = manifests.optionalManifest;
    relay.decideOpen = () => ({ kind: "fatal", details: RELEASED_REFUSAL });
    relayFactory.current = relay.factory;
    const attachBearers: string[] = [];
    const directoryBearers: string[] = [];
    const refreshBearers: string[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL, init: RequestInit | undefined) => {
        const url = new URL(String(input));
        const bearer = new Headers(init?.headers).get("authorization") ?? "";
        if (url.pathname.endsWith("/attach-grant")) {
          attachBearers.push(bearer);
          return Response.json({
            grant: "released-row-relay-grant",
            role: "client",
            expires_in: 3600,
            session_grant: "released-row-host-token",
            session_grant_expires_in: 3600,
          });
        }
        if (url.pathname === "/api/v3/hosts") {
          directoryBearers.push(bearer);
          return Response.json({ error: "sign-in rejected" }, { status: 401 });
        }
        if (url.pathname === "/api/v3/auth/refresh") {
          refreshBearers.push(bearer);
          return Response.json({ error: "refresh rejected" }, { status: 401 });
        }
        return Response.json({}, { status: 404 });
      }),
    );

    const cloud = await readTaskCloud({
      token: SIGN_IN,
      userId: USER_ID,
      authnBaseUrl: "https://authn.test",
    });
    const manifestsForRow = taskHost("released-row-host", "Released Row", {
      publicKey: Buffer.from(relay.hostStaticPublicKey).toString("base64url"),
      owner: { kind: "user", id: USER_ID },
    });
    processReleasedHosts.signInAdmitted(
      USER_ID,
      processReleasedHosts.currentInstance("released-row-host"),
    );
    const placement = await openTaskPlacement(cloud, manifestsForRow);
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
      expect(directoryBearers).toEqual([`Bearer ${SIGN_IN}`]);
      expect(refreshBearers).toEqual([`Bearer ${SIGN_IN}`]);
      expect(attachBearers).toEqual([]);
      expect(relay.openDecisions).toEqual([]);
      expect(relay.unaryRequests).toEqual([]);
    } finally {
      placement.close();
    }
  });

  it("keeps the last admitted row when directory confirmation returns 403", async () => {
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
    const directoryBearers: string[] = [];
    const refreshBearers: string[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL, init: RequestInit | undefined) => {
        const url = new URL(String(input));
        const bearer = new Headers(init?.headers).get("authorization") ?? "";
        if (url.pathname.endsWith("/attach-grant")) {
          attachBearers.push(bearer);
          return Response.json({
            grant: "released-row-relay-grant",
            role: "client",
            expires_in: 3600,
            session_grant: "released-row-host-token",
            session_grant_expires_in: 3600,
          });
        }
        if (url.pathname === "/api/v3/hosts") {
          directoryBearers.push(bearer);
          return Response.json({ error: "not permitted" }, { status: 403 });
        }
        if (url.pathname === "/api/v3/auth/refresh") {
          refreshBearers.push(bearer);
          return Response.json({ error: "refresh rejected" }, { status: 401 });
        }
        return Response.json({}, { status: 404 });
      }),
    );

    const cloud = await readTaskCloud({
      token: SIGN_IN,
      userId: USER_ID,
      authnBaseUrl: "https://authn.test",
    });
    const row = taskHost("released-row-host", "Released Row", {
      publicKey: Buffer.from(relay.hostStaticPublicKey).toString("base64url"),
      owner: { kind: "user", id: USER_ID },
    });
    processReleasedHosts.signInAdmitted(
      USER_ID,
      processReleasedHosts.currentInstance(row.row.hostId),
    );
    const placement = await openTaskPlacement(cloud, row);
    try {
      await placement
        .request("epic.create", createRequest(), PLAIN_DISPATCH)
        .catch(() => undefined);
      await relay.waitForOpenCount(1);

      expect(directoryBearers).toEqual([`Bearer ${SIGN_IN}`]);
      expect(refreshBearers).toEqual([]);
      expect(attachBearers).toEqual([`Bearer ${SIGN_IN}`]);
      expect(relay.openDecisions).toEqual([{ kind: "ack" }]);
      expect(relay.unaryRequests).toHaveLength(1);
    } finally {
      placement.close();
    }
  });
});
