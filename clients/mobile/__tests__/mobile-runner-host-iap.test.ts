import {
  createPublicKey,
  createVerify,
  generateKeyPairSync,
} from "node:crypto";
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
  type MockInstance,
} from "vitest";
import type { HttpOptions } from "@capacitor/core";
import type { StoredCredentials } from "@traycer-clients/shared/platform/runner-host";
import type { VoiceAnswerRequest } from "@traycer-clients/shared/host-client/voice-sessions";
import { MobileRunnerHost } from "../src/mobile-runner-host";
import { SANDBOX_MAC_ROW_WIRE } from "@traycer/protocol/host/__tests__/__fixtures__/sandbox-macos-routes";
import {
  BOOKED_MAC_ROW,
  BOOKING_CATALOGUE,
  BOOKING_LIST,
  EMPTY_BOOKING,
  PENDING_BOOKING,
  REUSE_OFFER,
  TERM_OFFER,
} from "@traycer/protocol/host/__tests__/__fixtures__/sandbox-booking";

const nativeMocks = vi.hoisted(() => ({
  httpRequests: new Array<HttpOptions>(),
  storage: new Map<string, string>(),
}));

vi.mock("@capacitor/core", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@capacitor/core")>();
  return {
    ...actual,
    CapacitorHttp: {
      ...actual.CapacitorHttp,
      request: async (options: HttpOptions) => {
        nativeMocks.httpRequests.push(options);
        return { status: 302, data: "", headers: {}, url: options.url };
      },
    },
    Capacitor: {
      ...actual.Capacitor,
      getPlatform: () => "ios",
      isNativePlatform: () => true,
    },
  };
});
vi.mock("@capacitor/app", () => ({
  App: {
    addListener: () => Promise.resolve({ remove: () => Promise.resolve() }),
  },
}));
vi.mock("@capacitor/network", () => ({
  Network: {
    getStatus: () =>
      Promise.resolve({ connected: true, connectionType: "wifi" }),
    addListener: () => Promise.resolve({ remove: () => Promise.resolve() }),
  },
}));
vi.mock("@capacitor/app-launcher", () => ({
  AppLauncher: { openUrl: vi.fn() },
}));
vi.mock("capacitor-secure-storage-plugin", () => ({
  SecureStoragePlugin: {
    keys: async () => ({ value: [...nativeMocks.storage.keys()] }),
    get: async ({ key }: { readonly key: string }) => ({
      value: nativeMocks.storage.get(key) ?? "",
    }),
    set: async ({
      key,
      value,
    }: {
      readonly key: string;
      readonly value: string;
    }) => {
      nativeMocks.storage.set(key, value);
    },
    remove: async ({ key }: { readonly key: string }) => {
      nativeMocks.storage.delete(key);
    },
  },
}));

const TOKEN_URL = "https://oauth2.googleapis.com/token";
const AUDIENCE = "1234567890-fixture.apps.googleusercontent.com";
const CLIENT_EMAIL = "fixture-iap@fixture-project.iam.gserviceaccount.com";
const IAP_TOKEN = "fixture-iap-id-token-value";
const BEARER = "bearer-user-1";
const STAGING_SERVER = "https://server.staging.example.test";
const PRODUCTION_SERVER = "https://server.production.example.test";
const TOKEN_TTL_MS = 55 * 60 * 1000;
const REFRESH_LEEWAY_MS = 5 * 60 * 1000;

// Generated at run time: the repo's detect-private-key hook rejects a literal.
const KEY_PAIR = generateKeyPairSync("rsa", {
  modulusLength: 2048,
  privateKeyEncoding: { type: "pkcs8", format: "pem" },
  publicKeyEncoding: { type: "spki", format: "pem" },
});
const PEM_BODY = KEY_PAIR.privateKey
  .split("\n")
  .filter((line) => !line.startsWith("-----") && line.length > 0)
  .join("");
const KEY_JSON = JSON.stringify({
  type: "service_account",
  client_email: CLIENT_EMAIL,
  private_key: KEY_PAIR.privateKey,
});

interface SentRequest {
  readonly url: string;
  readonly headers: ReadonlyMap<string, string>;
  readonly body: string | null;
}

function headerMap(headers: unknown): ReadonlyMap<string, string> {
  const map = new Map<string, string>();
  if (headers instanceof Headers) {
    headers.forEach((value, name) => map.set(name.toLowerCase(), value));
  } else if (Array.isArray(headers)) {
    for (const pair of headers) {
      if (Array.isArray(pair) && pair.length === 2) {
        map.set(String(pair[0]).toLowerCase(), String(pair[1]));
      }
    }
  } else if (typeof headers === "object" && headers !== null) {
    for (const [name, value] of Object.entries(headers)) {
      map.set(name.toLowerCase(), String(value));
    }
  }
  return map;
}

/** Every request the host sent: through the native transport and through `fetch`. */
class Wire {
  readonly fetched: SentRequest[] = [];
  readonly tokenSignals: AbortSignal[] = [];
  /** Runs when the token request arrives; `signal` is the request's own. */
  tokenAnswer: (
    signal: AbortSignal | undefined,
  ) => Response | Promise<Response> = () =>
    new Response(JSON.stringify({ id_token: IAP_TOKEN }), { status: 200 });

  install(): void {
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL, init: RequestInit | undefined) => {
        const url = String(input);
        this.fetched.push({
          url,
          headers: headerMap(init?.headers),
          body: typeof init?.body === "string" ? init.body : null,
        });
        if (url !== TOKEN_URL) return new Response("{}", { status: 500 });
        if (init?.signal) this.tokenSignals.push(init.signal);
        return this.tokenAnswer(init?.signal ?? undefined);
      }),
    );
  }

  tokenRequests(): SentRequest[] {
    return this.fetched.filter((request) => request.url === TOKEN_URL);
  }

  /** The calls that went to traycer-server, whichever transport carried them. */
  serverRequests(): SentRequest[] {
    const native = nativeMocks.httpRequests.map((request) => ({
      url: request.url,
      headers: headerMap(request.headers),
      body: null,
    }));
    return [
      ...this.fetched.filter((request) => request.url !== TOKEN_URL),
      ...native,
    ].filter(
      (request) =>
        request.url.startsWith(STAGING_SERVER) ||
        request.url.startsWith(PRODUCTION_SERVER),
    );
  }

  clearServerRequests(): void {
    nativeMocks.httpRequests.length = 0;
    this.fetched.length = 0;
  }
}

const readKey = vi.fn(async () => KEY_JSON);

function host(options: {
  readonly staging: boolean;
  readonly iapKey?: (() => Promise<string>) | null;
}): MobileRunnerHost {
  return new MobileRunnerHost({
    signInUrl: "http://localhost:32352/sign-in",
    authnBaseUrl: "http://localhost:32350",
    hostLabel: "test-slot",
    relayBaseUrl: "ws://localhost:8787/attach",
    poolBaseUrl: "",
    serverBaseUrl: options.staging ? STAGING_SERVER : PRODUCTION_SERVER,
    iapKey: options.iapKey === undefined ? readKey : options.iapKey,
    iapAudience: options.staging ? AUDIENCE : "",
    fleetHostIds: null,
    pushRegistration: null,
    openPushSettings: null,
    returnScheme: null,
    authSheet: null,
    linkCodeScanner: null,
    deviceDescriber: null,
    linkLoginDeepLinks: null,
    webhookLinks: null,
    connectorReturns: null,
    connectorAppLinks: null,
    connectorLinks: null,
    fileSave: null,
    canCopyImages: true,
    systemBack: null,
    statusBarTap: null,
    haptics: null,
    deviceDictation: null,
    appBadge: null,
    hostPageView: null,
    deliveredNotifications: null,
    voiceAudio: null,
  });
}

const ID = "00000000-0000-4000-8000-000000000001";

const VOICE_ANSWER = {
  card: {
    kind: "approval",
    title: "Run the tests",
    fields: [],
    summary: null,
    candidate: null,
  },
  said: "yes",
} as const satisfies VoiceAnswerRequest;

/** Every traycer-server call the host makes, by method. */
const SERVER_CALLS: ReadonlyArray<{
  readonly name: string;
  readonly call: (host: MobileRunnerHost) => Promise<unknown>;
}> = [
  { name: "listEnvironments", call: (h) => h.listEnvironments(BEARER) },
  { name: "listSandboxes", call: (h) => h.listSandboxes(BEARER) },
  { name: "getSandbox", call: (h) => h.getSandbox(BEARER, ID) },
  { name: "getSandboxCost", call: (h) => h.getSandboxCost(BEARER, ID, null) },
  { name: "getSandboxCosts", call: (h) => h.getSandboxCosts(BEARER, null) },
  {
    name: "getSandboxBookings",
    call: (h) => h.getSandboxBookings(BEARER, "env_personal"),
  },
  {
    name: "getSandboxBookingOffers",
    call: (h) => h.getSandboxBookingOffers(BEARER, "env_personal"),
  },
  {
    name: "getSandboxCatalogue",
    call: (h) => h.getSandboxCatalogue(BEARER, null),
  },
  { name: "getTraycerModels", call: (h) => h.getTraycerModels(BEARER) },
  {
    name: "getNotificationEntryStates",
    call: (h) => h.getNotificationEntryStates(BEARER, [ID]),
  },
  { name: "getVoiceAvailability", call: (h) => h.getVoiceAvailability(BEARER) },
  {
    name: "mintVoiceSession",
    call: (h) =>
      h.mintVoiceSession(BEARER, {
        offerSdp: "v=0",
        input: "hello",
        voice: null,
        voicePolicy: null,
      }),
  },
  {
    name: "answerVoiceCard",
    call: (h) => h.answerVoiceCard(BEARER, ID, VOICE_ANSWER),
  },
  { name: "endVoiceSession", call: (h) => h.endVoiceSession(BEARER, ID) },
  {
    name: "createSandbox",
    call: (h) =>
      h.createSandbox(BEARER, {
        os: "linux",
        cpus: 2,
        memoryMb: 4096,
        diskMb: null,
        region: null,
        displayName: "fixture",
        idleMinutes: null,
        burst: false,
        createdByHostId: null,
        createdByAgentId: null,
        environmentId: null,
        destroyAfterRestingMinutes: null,
        createdByTaskId: null,
        clientRequestId: null,
      }),
  },
  {
    name: "destroySandbox",
    call: (h) => h.destroySandbox(BEARER, ID, false),
  },
  {
    name: "patchSandbox",
    call: (h) =>
      h.patchSandbox(BEARER, ID, {
        displayName: "renamed",
        idleMinutes: null,
        destroyAfterRestingMinutes: null,
      }),
  },
  { name: "keepSandbox", call: (h) => h.keepSandbox(BEARER, ID) },
  {
    name: "runSandboxVerb",
    call: (h) => h.runSandboxVerb(BEARER, ID, "stop", null, 5000),
  },
  {
    name: "updateSandboxVersionPolicy",
    call: (h) =>
      h.updateSandboxVersionPolicy(BEARER, ID, {
        updatePolicy: undefined,
        desiredVersion: "1.2.3",
        force: undefined,
      }),
  },
  {
    name: "getSandboxAutomation",
    call: (h) => h.getSandboxAutomation(BEARER, ID),
  },
  {
    name: "openSandboxAutomation",
    call: (h) =>
      h.openSandboxAutomation(BEARER, { environmentId: ID, ordinal: null }),
  },
  {
    name: "saveAutoPolicy",
    call: (h) => h.saveAutoPolicy(BEARER, JSON.stringify({ mode: "off" })),
  },
  {
    name: "attachTaskEnvironment",
    call: (h) =>
      h.attachTaskEnvironment(BEARER, { taskId: ID, environmentId: ID }),
  },
  {
    name: "listSandboxSetupBuilds",
    call: (h) => h.listSandboxSetupBuilds(BEARER, ID),
  },
  {
    name: "readSandboxSetupBuildLog",
    call: (h) => h.readSandboxSetupBuildLog(BEARER, ID, ID, null),
  },
  {
    name: "rebuildSandboxSetup",
    call: (h) =>
      h.rebuildSandboxSetup(BEARER, ID, {
        os: "linux",
        turnOnCount: 1,
        approvalNumber: 1,
      }),
  },
  {
    name: "cancelSandboxSetupBuild",
    call: (h) =>
      h.cancelSandboxSetupBuild(BEARER, ID, {
        os: "linux",
        turnOnCount: 1,
        approvalNumber: 1,
      }),
  },
  {
    name: "useSandboxSetupBuild",
    call: (h) => h.useSandboxSetupBuild(BEARER, ID, ID, 1),
  },
];

const PROXY_HEADER = "proxy-authorization";

let wire = new Wire();
let logSpies: Array<MockInstance<(...data: unknown[]) => void>> = [];

function loggedText(): string {
  return logSpies
    .flatMap((spy) => spy.mock.calls)
    .map((args) => args.map((arg) => String(arg)).join(" "))
    .join("\n");
}

function expectNothingSecretLogged(): void {
  const logged = loggedText();
  expect(logged).not.toContain(IAP_TOKEN);
  expect(logged).not.toContain("PRIVATE KEY");
  expect(logged).not.toContain(PEM_BODY.slice(10, 50));
  expect(logged).not.toContain(PEM_BODY.slice(-50));
  expect(logged).not.toContain(CLIENT_EMAIL);
}

beforeEach(() => {
  wire = new Wire();
  wire.install();
  nativeMocks.httpRequests.length = 0;
  nativeMocks.storage.clear();
  readKey.mockClear();
  const stored: StoredCredentials = {
    token: BEARER,
    refreshToken: "refresh-user-1",
    savedAt: "2026-08-05T00:00:00.000Z",
    user: { id: "user-1", email: "user-1@example.com", name: "user-1" },
  };
  nativeMocks.storage.set("traycer.credentials", JSON.stringify(stored));
  logSpies = [
    vi.spyOn(console, "warn").mockImplementation(() => undefined),
    vi.spyOn(console, "error").mockImplementation(() => undefined),
    vi.spyOn(console, "log").mockImplementation(() => undefined),
    vi.spyOn(console, "info").mockImplementation(() => undefined),
  ];
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("a phone's answer to a voice card", () => {
  it("POSTs the card and words to the session's answer route with the bearer", async () => {
    await host({ staging: false }).answerVoiceCard(BEARER, ID, VOICE_ANSWER);

    const sent = wire.serverRequests();
    expect(sent.map((request) => request.url)).toEqual([
      `${PRODUCTION_SERVER}/api/voice/sessions/${ID}/answer`,
    ]);
    expect(sent[0]?.headers.get("authorization")).toBe(`Bearer ${BEARER}`);
    expect(JSON.parse(sent[0]?.body ?? "null")).toEqual(VOICE_ANSWER);
  });
});

describe("a staging phone's traycer-server calls", () => {
  it.each(SERVER_CALLS)("$name sends the IAP proxy token", async ({ call }) => {
    await call(host({ staging: true })).catch(() => undefined);

    const sent = wire.serverRequests();
    expect(sent.length).toBeGreaterThan(0);
    for (const request of sent) {
      expect(request.headers.get(PROXY_HEADER)).toBe(`Bearer ${IAP_TOKEN}`);
    }
  });

  it("sends the token on the environment list's native request, ahead of the bearer", async () => {
    await host({ staging: true }).listEnvironments(BEARER);

    expect(nativeMocks.httpRequests).toHaveLength(1);
    expect(
      headerMap(nativeMocks.httpRequests[0]?.headers).get(PROXY_HEADER),
    ).toBe(`Bearer ${IAP_TOKEN}`);
  });
});

const SANDBOX_ROUTE_CALLS: ReadonlySet<string> = new Set([
  "listSandboxes",
  "getSandbox",
  "getSandboxCost",
  "getSandboxBookings",
  "getSandboxBookingOffers",
  "getSandboxCatalogue",
  "createSandbox",
  "destroySandbox",
  "patchSandbox",
  "keepSandbox",
  "runSandboxVerb",
  "updateSandboxVersionPolicy",
  "getSandboxAutomation",
  "openSandboxAutomation",
]);

describe("a phone's sandbox calls", () => {
  it.each(SERVER_CALLS.filter((call) => SANDBOX_ROUTE_CALLS.has(call.name)))(
    "$name asks for Macs",
    async ({ call }) => {
      await call(host({ staging: false })).catch(() => undefined);

      const sent = wire.serverRequests();
      expect(sent.length).toBeGreaterThan(0);
      for (const request of sent) {
        expect(request.headers.get("x-traycer-sandbox-macos")).toBe("1");
      }
    },
  );

  // A failed cost read is held per server, account and timezone, so this one
  // names a timezone no other test here reads.
  it("getSandboxCosts asks for Macs", async () => {
    await host({ staging: false })
      .getSandboxCosts(BEARER, "Europe/Paris")
      .catch(() => undefined);

    const sent = wire.serverRequests();
    expect(sent.length).toBeGreaterThan(0);
    for (const request of sent) {
      expect(request.headers.get("x-traycer-sandbox-macos")).toBe("1");
    }
  });
});

describe("a phone reading a Mac", () => {
  it("decodes a Mac row from a successful answer", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(
        async () =>
          new Response(JSON.stringify({ sandbox: SANDBOX_MAC_ROW_WIRE }), {
            status: 200,
            headers: { "content-type": "application/json" },
          }),
      ),
    );

    const result = await host({ staging: false }).getSandbox(
      BEARER,
      SANDBOX_MAC_ROW_WIRE.id,
    );

    expect(result).toMatchObject({
      kind: "ok",
      sandbox: {
        id: SANDBOX_MAC_ROW_WIRE.id,
        hostId: SANDBOX_MAC_ROW_WIRE.hostId,
        provider: "daytona-mac",
        os: "macos",
        displayName: "mac-box",
        priceMcPerHour: null,
      },
    });
  });
});

describe("a production phone", () => {
  it.each(SERVER_CALLS)(
    "$name sends no proxy token and never reads the key",
    async ({ call }) => {
      await call(host({ staging: false })).catch(() => undefined);

      const sent = wire.serverRequests();
      expect(sent.length).toBeGreaterThan(0);
      for (const request of sent) {
        expect(request.headers.has(PROXY_HEADER)).toBe(false);
      }
      expect(wire.tokenRequests()).toHaveLength(0);
      expect(readKey).not.toHaveBeenCalled();
    },
  );
});

describe("the token's life", () => {
  it("is exchanged once while it lasts and again after it expires", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-08-05T10:00:00.000Z"));
    const phone = host({ staging: true });

    await phone.listSandboxes(BEARER);
    await phone.getSandbox(BEARER, ID);
    await phone.listEnvironments(BEARER);
    expect(wire.tokenRequests()).toHaveLength(1);

    vi.setSystemTime(
      new Date(
        Date.parse("2026-08-05T10:00:00.000Z") +
          TOKEN_TTL_MS -
          REFRESH_LEEWAY_MS -
          1000,
      ),
    );
    await phone.listSandboxes(BEARER);
    expect(wire.tokenRequests()).toHaveLength(1);

    vi.setSystemTime(
      new Date(
        Date.parse("2026-08-05T10:00:00.000Z") +
          TOKEN_TTL_MS -
          REFRESH_LEEWAY_MS +
          1000,
      ),
    );
    await phone.listSandboxes(BEARER);
    expect(wire.tokenRequests()).toHaveLength(2);
  });

  it("signs an assertion for the audience that verifies against the key's public half", async () => {
    await host({ staging: true }).listSandboxes(BEARER);

    const [exchange] = wire.tokenRequests();
    const assertion = new URLSearchParams(exchange?.body ?? "").get(
      "assertion",
    );
    if (assertion === null)
      throw new Error("the exchange carried no assertion");
    const [header, payload, signature] = assertion.split(".");
    expect(
      createVerify("RSA-SHA256")
        .update(`${header}.${payload}`)
        .verify(
          createPublicKey(KEY_PAIR.publicKey),
          Buffer.from(signature ?? "", "base64url"),
        ),
    ).toBe(true);
    const claims: unknown = JSON.parse(
      Buffer.from(payload ?? "", "base64url").toString("utf8"),
    );
    expect(claims).toMatchObject({
      iss: CLIENT_EMAIL,
      target_audience: AUDIENCE,
    });
  });
});

describe("on a WebView without AbortSignal.timeout (iOS 15)", () => {
  const original = Object.getOwnPropertyDescriptor(AbortSignal, "timeout");

  beforeEach(() => {
    Reflect.deleteProperty(AbortSignal, "timeout");
  });

  afterEach(() => {
    if (original !== undefined) {
      Object.defineProperty(AbortSignal, "timeout", original);
    }
  });

  it("still fetches the token and sends it", async () => {
    expect("timeout" in AbortSignal).toBe(false);

    await host({ staging: true }).listSandboxes(BEARER);

    const sent = wire.serverRequests();
    expect(sent.length).toBeGreaterThan(0);
    for (const request of sent) {
      expect(request.headers.get(PROXY_HEADER)).toBe(`Bearer ${IAP_TOKEN}`);
    }
  });

  it("gives up on a token endpoint that never answers after 15 seconds, by class, and sends without the header", async () => {
    vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] });
    let requestArrived = (): void => undefined;
    const arrived = new Promise<void>((resolve) => {
      requestArrived = resolve;
    });
    wire.tokenAnswer = (signal) =>
      new Promise<Response>((_resolve, reject) => {
        requestArrived();
        signal?.addEventListener("abort", () => {
          reject(signal.reason);
        });
      });

    const call = host({ staging: true }).listSandboxes(BEARER);
    await arrived;
    expect(wire.tokenSignals).toHaveLength(1);
    expect(wire.tokenSignals[0]?.aborted).toBe(false);
    await vi.advanceTimersByTimeAsync(14_000);
    expect(wire.tokenSignals[0]?.aborted).toBe(false);
    await vi.advanceTimersByTimeAsync(1_000);
    await call;

    const signal = wire.tokenSignals[0];
    expect(signal?.aborted).toBe(true);
    expect(signal?.reason).toMatchObject({ name: "TimeoutError" });
    const sent = wire.serverRequests();
    expect(sent.length).toBeGreaterThan(0);
    expect(sent.every((request) => !request.headers.has(PROXY_HEADER))).toBe(
      true,
    );
    expect(loggedText()).toContain("IAP proxy token unavailable:");
    expectNothingSecretLogged();
  });
});

describe("what the phone logs", () => {
  it("never holds the token, the key or any slice of it after a successful run", async () => {
    const phone = host({ staging: true });
    await phone.listSandboxes(BEARER);
    await phone.listEnvironments(BEARER);

    expectNothingSecretLogged();
  });

  it.each([
    {
      name: "the token endpoint answers 500",
      iapKey: readKey,
      endpoint: () =>
        new Response("server error " + IAP_TOKEN, { status: 500 }),
    },
    {
      name: "the key cannot be read",
      iapKey: async (): Promise<string> => {
        throw new Error(`unreadable ${KEY_JSON}`);
      },
      endpoint: () => new Response("{}", { status: 200 }),
    },
  ])(
    "warns by class and sends without the header when $name",
    async ({ iapKey, endpoint }) => {
      wire.tokenAnswer = endpoint;
      const phone = host({ staging: true, iapKey });

      await phone.listSandboxes(BEARER);

      const sent = wire.serverRequests();
      expect(sent.length).toBeGreaterThan(0);
      expect(sent.every((request) => !request.headers.has(PROXY_HEADER))).toBe(
        true,
      );
      expect(loggedText()).toContain("IAP proxy token unavailable:");
      expectNothingSecretLogged();
    },
  );
});

describe("a phone reading bookings", () => {
  function answer(status: number, body: unknown) {
    const fetchMock = vi.fn<typeof fetch>(
      async () =>
        new Response(JSON.stringify(body), {
          status,
          headers: { "content-type": "application/json" },
        }),
    );
    vi.stubGlobal("fetch", fetchMock);
    return fetchMock;
  }

  it("reads scoped availability independently of the sandbox list and catalogue", async () => {
    const phone = host({ staging: false });
    answer(200, { bookings: [EMPTY_BOOKING] });
    expect(await phone.getSandboxBookings(BEARER, "env_personal")).toEqual({
      kind: "ok",
      bookings: [EMPTY_BOOKING],
    });
    answer(200, { offers: [REUSE_OFFER], prices: [] });
    expect(await phone.getSandboxBookingOffers(BEARER, "env_personal")).toEqual(
      { kind: "ok", offers: [REUSE_OFFER] },
    );
  });

  it("reads the booked and empty bookings in a list", async () => {
    answer(200, BOOKING_LIST);

    const result = await host({ staging: false }).listSandboxes(BEARER);

    expect(result).toMatchObject({
      kind: "ok",
      response: {
        sandboxes: [{ booking: BOOKED_MAC_ROW.booking }],
        bookings: [EMPTY_BOOKING],
      },
    });
  });

  it("reads a term offer in the catalogue", async () => {
    answer(200, BOOKING_CATALOGUE);

    const result = await host({ staging: false }).getSandboxCatalogue(
      BEARER,
      null,
    );

    expect(result).toMatchObject({
      kind: "ok",
      catalogue: { termOffers: [TERM_OFFER, REUSE_OFFER] },
    });
  });

  it("takes a pending booking for no sandbox, and asks once", async () => {
    const fetchMock = answer(202, PENDING_BOOKING);

    const result = await host({ staging: false }).createSandbox(BEARER, {
      os: "macos",
      cpus: 12,
      memoryMb: 32_768,
      diskMb: null,
      region: null,
      displayName: "build-mac",
      idleMinutes: null,
      burst: false,
      createdByHostId: null,
      createdByAgentId: null,
      environmentId: null,
      destroyAfterRestingMinutes: null,
      createdByTaskId: null,
      clientRequestId: PENDING_BOOKING.operation.clientRequestId,
    });

    expect(result.kind).toBe("network-error");
    // The signed-in phone also reads its host fleet from authn on start, so
    // count only what reaches the server: one create, and no other write.
    const serverRequests = fetchMock.mock.calls
      .map(([input, init]) => ({
        method: init?.method ?? "GET",
        url: String(input),
      }))
      .filter(({ url }) => url.startsWith(PRODUCTION_SERVER));
    expect(serverRequests).toEqual([
      { method: "POST", url: `${PRODUCTION_SERVER}/api/sandboxes` },
    ]);
  });
});
