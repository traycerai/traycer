import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NOISE_V1_MESSAGE0_BYTES } from "@traycer/protocol/crypto/noise";
import { writeCredentialsFile } from "@traycer/protocol/config/credentials";
import { createEpicRequestSchemaV15 } from "@traycer/protocol/host/epic/unary-schemas";
import {
  splitConnectionManifest,
  SERVES_EVERY_INSTALLED_MAJOR,
} from "@traycer/protocol/framework/capability-manifest";
import { RELEASED_FLOOR_METHOD_NAMES } from "@traycer/protocol/host/released-floor";
import { hostRpcRegistry } from "@traycer/protocol/host/registry";
import { HostTransportFailureError } from "@traycer/protocol/host-transport/remote/rpc-types";
import type { IStreamWebSocketFactory } from "../../../../shared/host-transport/ws-stream-factory";
import { FakeRelayHost } from "../../../../shared/host-transport/remote/__tests__/fake-relay-host";
import { retireAllRemoteSessions } from "../../../../shared/host-transport/remote/active-remote-sessions";
import { createAuthenticatedUserFixture } from "../../../../shared/test-fixtures/authenticated-user";
import { unsignedJwt } from "../../../../shared/test-fixtures/unsigned-jwt";
import { PLAIN_DISPATCH } from "../host-rpc";
import { clearHostKeyPinStore } from "@traycer-clients/shared/host-client/host-key-pin";
import { HOST_UPDATE_COMPATIBILITY_HINT } from "../../host/compat-recovery";
import { CliError, CLI_ERROR_CODES } from "../../runner/errors";
import {
  openTaskPlacement,
  readTaskCloud,
  type TaskCloud,
} from "../task-placement";
import type { TaskBearerRequest } from "../cli-environment-cloud";
import * as credentialsStore from "../../store/credentials-store";
import { hostRow } from "./task-cloud-test-support";

const buildFloor = vi.hoisted(() => ({ enabled: true }));
vi.mock(
  "@traycer/protocol/host/minimum-host-version",
  async (importOriginal) => {
    const actual =
      await importOriginal<
        typeof import("@traycer/protocol/host/minimum-host-version")
      >();
    return {
      ...actual,
      get APP_BUILD_PQ_FLOOR() {
        return buildFloor.enabled;
      },
    };
  },
);
const paths = vi.hoisted(() => ({ credentials: "" }));
const USER_ID = "relay-grant-recovery-user";
const opaqueA = "opaque-sign-in-A";
const opaqueB = "opaque-sign-in-B";
const familylessOriginal = "opaque-sign-in-original";
const familyBearingB = unsignedJwt({
  familyId: "relay-recovery-family",
  generation: 2,
});
const relayFactory = vi.hoisted(() => ({
  current: null as IStreamWebSocketFactory | null,
}));
let home = "";
let relay: FakeRelayHost;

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
      user: { id: USER_ID, email: "relay@example.test", name: "Relay Test" },
    },
    0,
  );
}

function createRequest() {
  return createEpicRequestSchemaV15.parse({
    epic: {
      id: "relay-epic",
      title: "Relay regression",
      initialUserPrompt: "Open a remote host",
      ticketCount: 0,
      specCount: 0,
      storyCount: 0,
      reviewCount: 0,
      status: "active",
      createdAt: 0,
      updatedAt: 0,
      createdBy: "relay@example.test",
      version: "1",
    },
    repoIdentifiers: [],
    workspaces: [],
    chat: {
      chatId: "relay-chat",
      parentId: null,
      hostId: "remote-host",
      title: "Relay regression",
      workspaceMode: "inherit",
      worktreeIntent: null,
      initialMessage: {
        messageId: "relay-message",
        clientActionId: "relay-action",
        content: {
          type: "doc",
          content: [
            {
              type: "paragraph",
              content: [{ type: "text", text: "Open a remote host" }],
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

const dispatch = PLAIN_DISPATCH;

beforeEach(async () => {
  relayFactory.current = null;
  home = await mkdtemp(join(tmpdir(), "relay-grant-recovery-"));
  paths.credentials = join(home, "credentials.json");
});
afterEach(async () => {
  buildFloor.enabled = true;
  clearHostKeyPinStore();
  vi.unstubAllGlobals();
  relayFactory.current = null;
  await rm(home, { recursive: true, force: true });
});

describe("remote placement attach-grant recovery", () => {
  it("refuses a keyless row before mint or dial with the floor on, then opens it with the floor off", async () => {
    await saveToken(opaqueA);
    relay = new FakeRelayHost();
    const manifests = splitConnectionManifest(
      hostRpcRegistry,
      RELEASED_FLOOR_METHOD_NAMES,
      SERVES_EVERY_INSTALLED_MAJOR,
    );
    relay.floorRpcManifest = manifests.manifest;
    relay.optionalRpcManifest = manifests.optionalManifest;
    relayFactory.current = relay.factory;
    const grants = vi.fn();
    vi.stubGlobal(
      "fetch",
      vi.fn<typeof fetch>(async (input) => {
        if (!new URL(String(input)).pathname.endsWith("/attach-grant"))
          return Response.json({}, { status: 404 });
        grants();
        return Response.json({
          grant: "keyless-relay-grant",
          role: "client",
          expires_in: 3600,
          session_grant: "keyless-host-token",
          session_grant_expires_in: 3600,
        });
      }),
    );
    const cloud = await readTaskCloud({
      token: opaqueA,
      userId: USER_ID,
      authnBaseUrl: "https://authn.test",
    });
    const row = hostRow("floor-keyless", "Keyless host", {
      publicKey: Buffer.from(relay.hostStaticPublicKey).toString("base64url"),
      pqPublicKey: null,
    });
    await expect(openTaskPlacement(cloud, row)).rejects.toMatchObject({
      code: CLI_ERROR_CODES.HOST_INCOMPATIBLE,
      message: `traycer: ${HOST_UPDATE_COMPATIBILITY_HINT}.`,
    });
    expect(grants).not.toHaveBeenCalled();
    expect(relay.attachGrants).toEqual([]);
    expect(relay.firstMessageLengths).toEqual([]);

    buildFloor.enabled = false;
    const placement = await openTaskPlacement(cloud, row);
    try {
      // The peer's default RPC result need not match epic.create's schema.
      await placement
        .request("epic.create", createRequest(), dispatch)
        .catch(() => undefined);
      expect(grants).toHaveBeenCalledTimes(1);
      expect(relay.attachGrants).toEqual(["keyless-relay-grant"]);
      expect(relay.firstMessageLengths).toEqual([NOISE_V1_MESSAGE0_BYTES]);
      expect(relay.unaryRequests).toHaveLength(1);
    } finally {
      placement.close();
    }
  });

  it("returns unavailable without starting the grant request when retirement wins before send", async () => {
    await saveToken(opaqueA);
    relay = new FakeRelayHost();
    relayFactory.current = relay.factory;
    const manifests = splitConnectionManifest(
      hostRpcRegistry,
      RELEASED_FLOOR_METHOD_NAMES,
      SERVES_EVERY_INSTALLED_MAJOR,
    );
    relay.floorRpcManifest = manifests.manifest;
    relay.optionalRpcManifest = manifests.optionalManifest;
    let releaseSend: () => void = () => undefined;
    let beforeSend: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => {
      releaseSend = resolve;
    });
    const entered = new Promise<void>((resolve) => {
      beforeSend = resolve;
    });
    const requests: string[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL) => {
        requests.push(String(input));
        return Response.json(
          { error: "unexpected grant request" },
          { status: 500 },
        );
      }),
    );
    const cloud = await readTaskCloud({
      token: opaqueA,
      userId: USER_ID,
      authnBaseUrl: "https://authn.test",
    });
    const gatedCloud: TaskCloud = {
      ...cloud,
      sendTask: <T>(request: TaskBearerRequest<T>) =>
        cloud.sendTask({
          ...request,
          send: async (bearer) => {
            beforeSend();
            await gate;
            return request.send(bearer);
          },
        }),
    };
    const row = hostRow("remote-host", "Synthetic host", {
      publicKey: Buffer.from(relay.hostStaticPublicKey).toString("base64url"),
      pqPublicKey: relay.hostPqPublicKeyWire,
    });
    const placement = await openTaskPlacement(gatedCloud, row);
    try {
      const request = placement
        .request("epic.create", createRequest(), dispatch)
        .then(
          (answer) => ({ kind: "fulfilled" as const, answer }),
          (error: unknown) => ({ kind: "rejected" as const, error }),
        );
      await entered;
      retireAllRemoteSessions();
      releaseSend();
      const result = await request;
      expect(result.kind).toBe("rejected");
      if (result.kind === "fulfilled")
        throw new Error("retired attach unexpectedly completed");
      expect(result.error).toBeInstanceOf(HostTransportFailureError);
      expect(requests).toEqual([]);
      expect(relay.attachGrants).toEqual([]);
      expect(relay.unaryRequests).toEqual([]);
    } finally {
      placement.close();
    }
  });

  it("does not refresh or retry a held grant after its relay session is retired", async () => {
    await saveToken(opaqueA);
    relay = new FakeRelayHost();
    relayFactory.current = relay.factory;
    const manifests = splitConnectionManifest(
      hostRpcRegistry,
      RELEASED_FLOOR_METHOD_NAMES,
      SERVES_EVERY_INSTALLED_MAJOR,
    );
    relay.floorRpcManifest = manifests.manifest;
    relay.optionalRpcManifest = manifests.optionalManifest;
    let releaseAttach: (response: Response) => void = () => undefined;
    let attachEntered: () => void = () => undefined;
    const entered = new Promise<void>((resolve) => {
      attachEntered = resolve;
    });
    const held = new Promise<Response>((resolve) => {
      releaseAttach = resolve;
    });
    const attachBearers: string[] = [];
    const otherRequests: string[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL, init: RequestInit | undefined) => {
        const url = new URL(String(input));
        const bearer = new Headers(init?.headers).get("authorization") ?? "";
        if (url.pathname.endsWith("/attach-grant")) {
          attachBearers.push(bearer);
          attachEntered();
          return held;
        }
        otherRequests.push(url.pathname);
        return Response.json({ error: "unexpected request" }, { status: 500 });
      }),
    );
    const cloud = await readTaskCloud({
      token: opaqueA,
      userId: USER_ID,
      authnBaseUrl: "https://authn.test",
    });
    let senderSettled: () => void = () => undefined;
    const senderSettlement = new Promise<void>((resolve) => {
      senderSettled = resolve;
    });
    let senderAnswer: unknown;
    const observedCloud: TaskCloud = {
      ...cloud,
      sendTask: <T>(request: TaskBearerRequest<T>) => {
        const pending = cloud.sendTask(request);
        void pending.then(
          (answer) => {
            senderAnswer = answer;
            senderSettled();
          },
          () => senderSettled(),
        );
        return pending;
      },
    };
    const row = hostRow("remote-host", "Synthetic host", {
      publicKey: Buffer.from(relay.hostStaticPublicKey).toString("base64url"),
      pqPublicKey: relay.hostPqPublicKeyWire,
    });
    const placement = await openTaskPlacement(observedCloud, row);
    const storeReads = vi.spyOn(credentialsStore, "createCliCredentialsStore");
    try {
      const request = placement
        .request("epic.create", createRequest(), dispatch)
        .then(
          (answer) => ({ kind: "fulfilled" as const, answer }),
          (error: unknown) => ({ kind: "rejected" as const, error }),
        );
      await entered;
      retireAllRemoteSessions();
      releaseAttach(Response.json({ error: "expired" }, { status: 401 }));
      const [result] = await Promise.all([request, senderSettlement]);
      expect(result.kind).toBe("rejected");
      if (result.kind === "fulfilled")
        throw new Error("retired grant unexpectedly completed");
      expect(result.error).toBeInstanceOf(Error);
      expect(senderAnswer).toMatchObject({ kind: "sign-in-rejected" });
      expect(attachBearers).toEqual([`Bearer ${opaqueA}`]);
      expect(storeReads).toHaveBeenCalledTimes(2);
      expect(otherRequests).toEqual([]);
      expect(relay.attachGrants).toEqual([]);
      expect(relay.unaryRequests).toEqual([]);
    } finally {
      placement.close();
    }
  });

  it.each([
    {
      label: "opaque successor",
      original: opaqueA,
      successor: opaqueB,
      expectedAttachBearers: [`Bearer ${opaqueA}`, `Bearer ${opaqueB}`],
      expectedRefreshBearers: [`Bearer ${opaqueA}`],
      refusalStatus: null,
      rotateBeforePlacement: false,
      expectSignInRejection: false,
    },
    {
      label: "family-bearing successor after first 401",
      original: familylessOriginal,
      successor: familyBearingB,
      expectedAttachBearers: [`Bearer ${familylessOriginal}`],
      expectedRefreshBearers: [`Bearer ${familylessOriginal}`],
      refusalStatus: null,
      rotateBeforePlacement: false,
      expectSignInRejection: true,
    },
    {
      label: "family-bearing successor adopted before placement",
      original: familylessOriginal,
      successor: familyBearingB,
      expectedAttachBearers: [`Bearer ${familyBearingB}`],
      expectedRefreshBearers: [],
      refusalStatus: null,
      rotateBeforePlacement: true,
      expectSignInRejection: true,
    },
    {
      label: "typed membership refusal",
      original: opaqueA,
      successor: null,
      expectedAttachBearers: [`Bearer ${opaqueA}`],
      expectedRefreshBearers: [],
      refusalStatus: 403,
      rotateBeforePlacement: false,
      expectSignInRejection: false,
    },
  ])(
    "handles the actual relay grant with $label",
    async ({
      original,
      successor,
      expectedAttachBearers,
      expectedRefreshBearers,
      refusalStatus,
      rotateBeforePlacement,
      expectSignInRejection,
    }) => {
      await saveToken(original);
      relay = new FakeRelayHost();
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
        vi.fn(
          async (input: RequestInfo | URL, init: RequestInit | undefined) => {
            const url = new URL(String(input));
            const bearer =
              new Headers(init?.headers).get("authorization") ?? "";
            if (url.pathname.endsWith("/attach-grant")) {
              attachBearers.push(bearer);
              if (refusalStatus !== null)
                return Response.json(
                  { code: "team_membership_required" },
                  { status: refusalStatus },
                );
              if (bearer === `Bearer ${original}`)
                return Response.json({ error: "expired" }, { status: 401 });
              return Response.json({
                grant: "synthetic-relay-grant",
                role: "client",
                expires_in: 3600,
                session_grant: "synthetic-host-token",
                session_grant_expires_in: 3600,
              });
            }
            if (url.pathname === "/api/v3/auth/refresh") {
              refreshBearers.push(bearer);
              if (successor === null)
                return Response.json(
                  { error: "unexpected refresh" },
                  { status: 500 },
                );
              return Response.json({
                token: successor,
                refreshToken: `refresh-${successor}`,
              });
            }
            return Response.json({}, { status: 404 });
          },
        ),
      );

      const cloud = await readTaskCloud({
        token: original,
        userId: USER_ID,
        authnBaseUrl: "https://authn.test",
      });
      if (rotateBeforePlacement && successor !== null)
        await saveToken(successor);
      const row = hostRow("remote-host", "Synthetic host", {
        publicKey: Buffer.from(relay.hostStaticPublicKey).toString("base64url"),
        pqPublicKey: relay.hostPqPublicKeyWire,
      });
      if (rotateBeforePlacement) {
        const placementError = await openTaskPlacement(cloud, row).then(
          () => null,
          (error: unknown) => error,
        );
        expect(placementError).toBeInstanceOf(CliError);
        if (!(placementError instanceof CliError))
          throw new Error("family change did not return a CLI sign-in error");
        expect(placementError.code).toBe(CLI_ERROR_CODES.AUTH_REJECTED);
        expect(placementError.message).toBe(
          "traycer: sign in again with `traycer login`, then retry.",
        );
        expect(attachBearers).toEqual([]);
        expect(refreshBearers).toEqual([]);
        return;
      }
      const placement = await openTaskPlacement(cloud, row);
      try {
        let requestError: unknown;
        try {
          await placement.request("epic.create", createRequest(), dispatch);
        } catch (error) {
          requestError = error;
          // The fake host's default response need not satisfy this RPC's result schema.
        }
        if (refusalStatus !== null)
          if (!(requestError instanceof HostTransportFailureError)) {
            throw new Error(
              "membership refusal did not preserve transport error details",
            );
          } else {
            expect(requestError.fatalDetails?.code).toBe(
              "TEAM_MEMBERSHIP_REQUIRED",
            );
          }
        if (expectSignInRejection) {
          expect(requestError).toBeInstanceOf(CliError);
          if (!(requestError instanceof CliError))
            throw new Error("family change did not return a CLI sign-in error");
          expect(requestError.code).toBe(CLI_ERROR_CODES.AUTH_REJECTED);
          expect(requestError.message).toBe(
            "traycer: sign in again with `traycer login`, then retry.",
          );
        }
        expect(attachBearers).toEqual(expectedAttachBearers);
        expect(refreshBearers).toEqual(expectedRefreshBearers);
        expect(relay.attachGrants).toEqual(
          refusalStatus === null && !expectSignInRejection
            ? ["synthetic-relay-grant"]
            : [],
        );
        expect(relay.unaryRequests).toHaveLength(
          refusalStatus === null && !expectSignInRejection ? 1 : 0,
        );
      } finally {
        placement.close();
      }
    },
  );
});
