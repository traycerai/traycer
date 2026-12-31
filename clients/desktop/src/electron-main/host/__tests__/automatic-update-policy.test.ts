import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { VerifiedDesktopAuthSessionSnapshot } from "../../auth/desktop-auth-session";
import type { HostListItem } from "@traycer/protocol/host/host-status";
import { getHostFsLayout } from "../host-paths";

const state = vi.hoisted(() => ({
  hostId: "local-host",
  generation: "generation-1",
  pinCurrent: true,
}));

vi.mock("../local-host-identity", () => ({
  readLastKnownLocalHostId: vi.fn(async () => state.hostId),
}));
vi.mock("../host-state", () => ({
  attestedInstallGenerationFromDisk: () => state.generation,
  readDesktopHostInstallRecord: vi.fn(async () => ({ version: "1.0.0" })),
}));
vi.mock("@traycer-clients/shared/host-client/host-key-pin", () => ({
  applyHostKeyPinsGuarded: vi.fn(
    async (hosts: readonly HostListItem[], current: () => boolean) => ({
      hosts: state.pinCurrent && current() ? hosts : [],
      notify: vi.fn(),
    }),
  ),
}));

const { automaticUpdatePermission, duringHostPolicyWrite } =
  await import("../automatic-update-policy");

function row(updatePolicy: "auto" | "manual"): HostListItem {
  return {
    hostId: "local-host",
    displayName: "Desk",
    platform: "Linux",
    kind: "machine",
    publicKey: "pk",
    createdAt: "2026-01-01T00:00:00.000Z",
    status: {
      connectivity: "connectable",
      viewerReachability: "unknown",
      clientCloud: "ok",
      updateState: "current",
      appVersion: "1.0.0",
      lastSeenAt: null,
    },
    owner: { kind: "team", id: "team-1", name: "Team" },
    updatePolicy,
  };
}

function response(hosts: readonly HostListItem[]): Response {
  return new Response(JSON.stringify({ hosts }), {
    status: 200,
    headers: { "content-type": "application/json" },
  });
}

function auth() {
  let snapshot: VerifiedDesktopAuthSessionSnapshot = {
    verified: true,
    status: "signed-in",
    token: "token-1",
    profile: { userId: "user-1", userName: "User", email: "user@example.test" },
    credentialVersion: 1,
  };
  return {
    get: () => snapshot,
    replace: (next: VerifiedDesktopAuthSessionSnapshot) => {
      snapshot = next;
    },
  };
}

const layout = getHostFsLayout("production");
const baseUrl = "https://authn.example.test";

beforeEach(() => {
  state.hostId = "local-host";
  state.generation = "generation-1";
  state.pinCurrent = true;
});
afterEach(() => {
  vi.unstubAllGlobals();
});

describe("automatic update permission", () => {
  it("reads team computers from the real registry URL and grants the matching machine", async () => {
    const fetchMock = vi.fn<typeof fetch>(async (input) => {
      expect(String(input)).toContain(
        "include=sandboxState%2Cowner%2CpqKey%2Cmachine",
      );
      return response([row("auto")]);
    });
    vi.stubGlobal("fetch", fetchMock);
    const permission = automaticUpdatePermission(auth(), baseUrl, layout);
    await expect(permission("generation-1")).resolves.toBe(true);
    expect(fetchMock).toHaveBeenCalledOnce();
  });

  it("requires the local computer's manual policy even when another row is automatic", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        response([{ ...row("auto"), hostId: "remote-host" }, row("manual")]),
      ),
    );
    await expect(
      automaticUpdatePermission(auth(), baseUrl, layout)(null),
    ).resolves.toBe(false);
  });

  it("fails closed when the registry request exceeds the decision deadline", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(() => new Promise<Response>(() => undefined)),
    );
    await expect(
      automaticUpdatePermission(auth(), baseUrl, layout)(null),
    ).resolves.toBe(false);
  });

  it("discards a registry reply after the signed-in account changes", async () => {
    let release: ((value: Response) => void) | undefined;
    vi.stubGlobal(
      "fetch",
      vi.fn(
        () =>
          new Promise<Response>((resolve) => {
            release = resolve;
          }),
      ),
    );
    const session = auth();
    const pending = automaticUpdatePermission(session, baseUrl, layout)(null);
    await vi.waitFor(() => expect(release).toBeDefined());
    session.replace({
      ...session.get(),
      token: "token-2",
      credentialVersion: 2,
    });
    release?.(response([row("auto")]));
    await expect(pending).resolves.toBe(false);
  });

  it("discards a registry reply after the installed generation changes", async () => {
    let release: ((value: Response) => void) | undefined;
    vi.stubGlobal(
      "fetch",
      vi.fn(
        () =>
          new Promise<Response>((resolve) => {
            release = resolve;
          }),
      ),
    );
    const pending = automaticUpdatePermission(auth(), baseUrl, layout)(null);
    await vi.waitFor(() => expect(release).toBeDefined());
    state.generation = "generation-2";
    release?.(response([row("auto")]));
    await expect(pending).resolves.toBe(false);
  });

  it("refuses a decision while a Settings policy write is in flight", async () => {
    let finish: (() => void) | undefined;
    const write = duringHostPolicyWrite(
      () =>
        new Promise<void>((resolve) => {
          finish = resolve;
        }),
    );
    try {
      vi.stubGlobal(
        "fetch",
        vi.fn(async () => response([row("auto")])),
      );
      await expect(
        automaticUpdatePermission(auth(), baseUrl, layout)(null),
      ).resolves.toBe(false);
    } finally {
      finish?.();
      await write;
    }
  });
});
