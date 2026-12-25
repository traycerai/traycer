import "./browser-globals";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { DefaultRequestContextProvider } from "@traycer-clients/shared/auth/request-context-provider";
import { MockRunnerHost } from "@traycer-clients/shared/host-client/mock/mock-runner-host";
import type {
  HostConnectivity,
  HostListItem,
} from "@traycer/protocol/host/host-status";
import type { Account } from "../../client";
import { openAccount } from "../account";

vi.mock("react-native", () => ({
  AppState: {
    currentState: "active",
    addEventListener: () => ({ remove: () => undefined }),
  },
  Linking: {},
  Platform: { OS: "ios" },
}));
vi.mock("expo-network", () => ({}));
vi.mock("expo-secure-store", () => ({}));
vi.mock("expo-web-browser", () => ({}));
vi.mock("expo-file-system", () => ({
  Paths: { bundle: "", document: "", cache: "" },
  File: class {
    readonly exists = false;
  },
  Directory: class {
    readonly exists = false;
  },
}));
vi.mock("expo-notifications", () => ({}));

const userId = "person";
const url = "https://account.example.com";
const day = 86_400_000;

function row(
  hostId: string,
  connectivity: HostConnectivity,
  lastSeenAgo: number,
): HostListItem {
  const at = (ago: number) => new Date(Date.now() - ago).toISOString();
  return {
    hostId,
    displayName: hostId,
    platform: "darwin-arm64",
    kind: "personal",
    publicKey: btoa("k".repeat(32)),
    createdAt: at(30 * day),
    owner: { kind: "user", id: userId },
    updatePolicy: "manual",
    status: {
      connectivity,
      viewerReachability: "ok",
      clientCloud: "ok",
      updateState: "current",
      appVersion: "99.0.0",
      lastSeenAt: at(lastSeenAgo),
    },
  };
}

/** A computer that is dialled and never picks up. */
class SilentSocket extends EventTarget {
  readonly readyState = 0;
  send(): void {}
  close(): void {}
}

let accepted: string;
let token: string;
let hosts: readonly HostListItem[];
let reads: string[];
let ending: AbortController;

/** Renewing the sign-in gives it `renewed`. */
function open(renewed: string): Account {
  return openAccount({
    userId,
    authnBaseUrl: url,
    relayBaseUrl: "wss://relay.example.com",
    poolBaseUrl: "",
    signal: ending.signal,
    credentials: { getBearerToken: () => token, identity: { userId } },
    runnerHost: new MockRunnerHost({
      signInUrl: url,
      authnBaseUrl: url,
      localHost: null,
      hosts: [],
      workspaceFolderPickerPaths: undefined,
      hasLocalHost: undefined,
      traycerCli: undefined,
    }),
    revalidator: {
      revalidateForReconnect() {
        token = renewed;
        return Promise.resolve("rotated");
      },
    },
    onBearerRotated: () => () => undefined,
    signIn: new DefaultRequestContextProvider({ origin: "renderer" }),
    rereadSignIn: () => Promise.resolve(),
    signOut: () => Promise.resolve(),
  });
}

beforeEach(() => {
  accepted = "new";
  token = "old";
  hosts = [row("mac", "connectable", 0)];
  reads = [];
  ending = new AbortController();
  vi.stubGlobal("WebSocket", SilentSocket);
  vi.stubGlobal(
    "fetch",
    (input: string | URL | Request, init: RequestInit | undefined) => {
      const { pathname } = new URL(
        input instanceof Request ? input.url : String(input),
      );
      if (!pathname.endsWith("/api/v3/hosts"))
        return Promise.resolve(new Response("{}", { status: 404 }));
      const sent = new Headers(init?.headers).get("authorization") ?? "";
      reads.push(sent);
      return Promise.resolve(
        sent === `Bearer ${accepted}`
          ? Response.json({ hosts })
          : new Response("{}", { status: 401 }),
      );
    },
  );
});
afterEach(() => {
  ending.abort();
  vi.unstubAllGlobals();
});

it("renews the sign-in and reads the computers again when the list is refused", async () => {
  const computers = await open("new").computers();

  expect(computers.map(({ hostId }) => hostId)).toEqual(["mac"]);
  expect(reads).toEqual(["Bearer old", "Bearer new"]);
});

it("can read the computers later when the list is refused twice", async () => {
  accepted = "newest";
  const account = open("new");
  await expect(account.computers()).rejects.toMatchObject({
    code: "signed-out",
  });
  expect(reads).toHaveLength(2);

  accepted = "new";
  await expect(account.computers()).resolves.toHaveLength(1);
});

it("tries every computer except one the server is sure is away", async () => {
  token = "new";
  hosts = [
    row("on", "connectable", 0),
    row("unsure", "unknown", 3 * day),
    row("just-left", "offline", 0),
    row("away", "offline", 3 * day),
  ];
  const account = open("new");

  expect(
    (await account.computers())
      .filter(({ connectable }) => connectable)
      .map(({ hostId }) => hostId),
  ).toEqual(["on", "unsure", "just-left"]);
  await expect(account.connect("away")).rejects.toMatchObject({
    code: "unavailable",
  });
  for (const hostId of ["unsure", "just-left"]) {
    const { remote } = await account.connect(hostId);
    expect(remote?.connection.get().state).toBe("connecting");
  }
});
