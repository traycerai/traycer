import { heldComposerDraftKeyPrefix } from "@/lib/persist";
import {
  openHeldComposerDraft,
  storeHeldComposerDraft,
} from "@/stores/composer/held-composer-draft";
import {
  readComposerDraftSnapshot,
  useComposerDraftStore,
} from "@/stores/composer/composer-draft-store";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  createHostTokenSource,
  createMemoryHostTokenPersistence,
} from "@traycer-clients/shared/auth/host-token-source";
import { MutableBearerLease } from "@traycer-clients/shared/auth/bearer-source";
import { clearHostKeyPinStore } from "@traycer-clients/shared/host-client/host-key-pin";
import type { DialPriority } from "@traycer-clients/shared/host-transport/dial-priority";
import {
  hasOpenRemoteSession,
  retireAllRemoteSessions,
  tryAcquireReadyRemoteSession,
} from "@traycer-clients/shared/host-transport/remote/active-remote-sessions";
import { echoRegistry } from "@traycer-clients/shared/host-transport/__tests__/__fixtures__/echo-registry";
import { FakeRelayHost } from "@traycer-clients/shared/host-transport/remote/__tests__/fake-relay-host";
import { createAuthenticatedUserFixture } from "@traycer-clients/shared/test-fixtures/authenticated-user";
import {
  LIST_CHECK_HEADER,
  listAnswerDigest,
} from "@traycer/protocol/common/list-check";
import { HOST_REGISTRATION_INCLUDE } from "@traycer/protocol/framework/host-registration";
import type { HostListItem } from "@traycer/protocol/host/host-status";
import { createStreamAuthRevalidator } from "@/lib/auth/stream-auth-revalidator";
import { AuthService } from "@/lib/auth/auth-service";
import {
  createAuthBoundHostDirectory,
  seedRememberedHosts,
} from "@/lib/host/auth-bound-host-directory";
import { buildRuntimeHostMessenger } from "@/lib/host/host-messenger";
import { installSavedHosts, rememberHosts } from "@/lib/host/remembered-hosts";
import { appLogger } from "@/lib/logger";
import { setMobileApp } from "@/lib/mobile-app";
import { phoneTargetsKey, rememberedHostsKey } from "@/lib/persist";
import { startAccountPreferenceEdge } from "@/providers/account-preference-edge";
import { useAuthStore } from "@/stores/auth/auth-store";
import { MobileRunnerHost } from "../src/mobile-runner-host";

// The installed app's own pieces over its real storage: the runner host, the
// sign-in, the directory and the messenger. Only the registry's answers and
// the computers at the far end are made up.

const world = vi.hoisted(() => ({
  native: true,
  credentials: new Map<string, string>(),
  /** What answers a dial, by the computer its relay pass was asked for. */
  dial: null as
    | null
    | ((hostId: string, url: string, priority: DialPriority) => unknown),
}));

vi.mock("@capacitor/core", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@capacitor/core")>();
  return {
    ...actual,
    Capacitor: {
      ...actual.Capacitor,
      getPlatform: () => (world.native ? "ios" : "web"),
      isNativePlatform: () => world.native,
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
vi.mock("capacitor-secure-storage-plugin", () => ({
  SecureStoragePlugin: {
    keys: async () => ({ value: [...world.credentials.keys()] }),
    get: async ({ key }: { readonly key: string }) => {
      const value = world.credentials.get(key);
      if (value === undefined) throw new Error("no such item");
      return { value };
    },
    set: async (item: { readonly key: string; readonly value: string }) => {
      world.credentials.set(item.key, item.value);
      return { value: true };
    },
    remove: async ({ key }: { readonly key: string }) => {
      world.credentials.delete(key);
      return { value: true };
    },
  },
}));
vi.mock(
  "@traycer-clients/shared/host-transport/whatwg-stream-ws-factory",
  () => ({
    createWhatwgStreamWebSocketFactory: () => ({
      create: (url: string, priority: DialPriority) =>
        world.dial?.(
          new URL(url).searchParams.get("grant") ?? "",
          url,
          priority,
        ),
    }),
  }),
);
vi.mock(
  "@traycer-clients/shared/host-transport/remote/grant-client",
  async (importOriginal) => {
    const actual =
      await importOriginal<
        typeof import("@traycer-clients/shared/host-transport/remote/grant-client")
      >();
    return {
      ...actual,
      mintRelayPassWithHostTokenViaHttp: async (
        _service: string,
        hostId: string,
      ) => ({
        kind: "ok" as const,
        grant: { grant: hostId, expiresInSeconds: 300 },
        hostToken: {
          token: "host-token",
          expiresAtMs: Date.now() + 3_600_000,
        },
      }),
    };
  },
);

const SERVICE = "http://localhost:32350";
const HOSTS_QUERY = {
  include: `sandboxState,owner,pqKey,${HOST_REGISTRATION_INCLUDE}`,
};
const KEYLESS_MESSAGE = 48;
const HYBRID_MESSAGE = 2384;

/** One installation of a computer: a reinstall is another one of these. */
class Computer extends FakeRelayHost {
  constructor(readonly hostId: string) {
    super();
    this.optionalRpcManifest = { "host.echo": { major: 1, minor: 0 } };
    this.unaryResponseFor = ({ params }) => ({
      result: {
        echoed:
          typeof params === "object" && params !== null && "message" in params
            ? params.message
            : null,
      },
      error: null,
    });
  }

  /** Each connection made to it, as the size of its first message. */
  get handshakes(): readonly number[] {
    return this.firstMessageLengths;
  }

  /** As the registry lists it under `revision`, or with no number at all. */
  listed(revision: string | null): HostListItem {
    return {
      hostId: this.hostId,
      displayName: this.hostId,
      platform: "Linux",
      kind: "personal",
      publicKey: Buffer.from(this.hostStaticPublicKey).toString("hex"),
      pqPublicKey: this.hostPqPublicKeyWire,
      ...(revision === null ? {} : { registrationRevision: revision }),
      owner: { kind: "user", id: "user-1" },
      createdAt: "2026-01-01T00:00:00.000Z",
      updatePolicy: "manual",
      status: {
        connectivity: "connectable",
        viewerReachability: "ok",
        clientCloud: "ok",
        updateState: "current",
        appVersion: null,
        lastSeenAt: null,
      },
    };
  }
}

function withoutSecondKey(row: HostListItem): HostListItem {
  return { ...row, pqPublicKey: null };
}

/** The registry, by account: what each of its reads answers from now on. */
class Registry {
  private readonly lists = new Map<string, readonly HostListItem[]>();
  private gate: Promise<void> | null = null;
  private nextGate: Promise<void> | null = null;
  private previous: object | null = null;
  /** Answers through the list check the phone uses once it has a listing. */
  checks = false;
  /** How many of the next reads fail. */
  failures = 0;
  reads = 0;

  list(userId: string, hosts: readonly HostListItem[]): void {
    this.lists.set(userId, hosts);
  }

  /** Every read waits until the returned function is called. */
  hold(): () => void {
    const held = Promise.withResolvers<void>();
    this.gate = held.promise;
    return () => {
      this.gate = null;
      held.resolve();
    };
  }

  /** Only the next read waits until the returned function is called. */
  holdNext(): () => void {
    const held = Promise.withResolvers<void>();
    this.nextGate = held.promise;
    return held.resolve;
  }

  readonly fetch = async (
    input: RequestInfo | URL,
    init: RequestInit | undefined,
  ): Promise<Response> => {
    const url = String(input instanceof Request ? input.url : input);
    const bearer = new Headers(init?.headers).get("authorization") ?? "";
    const userId = bearer.replace(/^Bearer bearer-/, "");
    if (url.includes("/api/v3/user")) return person(userId);
    if (!url.includes("/api/v3/hosts"))
      return new Response(null, { status: 404 });
    this.reads += 1;
    if (this.failures > 0) {
      this.failures -= 1;
      return new Response(null, { status: 503 });
    }
    // What a read says was settled when it was asked, however late it lands.
    const data = { hosts: this.lists.get(userId) ?? [] };
    const gate = this.nextGate ?? this.gate;
    this.nextGate = null;
    await gate;
    if (!this.checks) return Response.json(data);
    const base = this.previous;
    this.previous = data;
    if (!url.includes("/list-check") || base === null)
      return Response.json(data, {
        headers: { [LIST_CHECK_HEADER]: "hosts/1" },
      });
    return Response.json({
      rev: 1,
      kind: "whole",
      base: listAnswerDigest("hosts", HOSTS_QUERY, base),
      digest: listAnswerDigest("hosts", HOSTS_QUERY, data),
      data,
    });
  };
}

function person(userId: string): Response {
  const fixture = createAuthenticatedUserFixture(undefined);
  return Response.json(
    { ...fixture, user: { ...fixture.user, id: userId } },
    { headers: { "x-traycer-user-record-version": "2.0" } },
  );
}

const running: Array<() => void> = [];

/** One run of the app, on whatever the last one left in storage. */
async function launch(userId: string | null) {
  const host = new MobileRunnerHost({
    signInUrl: "http://localhost:32352/sign-in",
    webAppBaseUrl: null,
    authnBaseUrl: SERVICE,
    hostLabel: "test-slot",
    relayBaseUrl: "ws://localhost:8787/attach",
    poolBaseUrl: "",
    serverBaseUrl: "http://localhost:5010",
    iapKey: null,
    iapAudience: "",
    fleetHostIds: null,
    savedHosts: world.native ? installSavedHosts(SERVICE) : null,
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
  if (userId !== null) await signIn(host, userId);
  const auth = new AuthService({ runnerHost: host });
  const stopPreferences = startAccountPreferenceEdge({
    onLaterEdge: () => undefined,
  });
  await auth.start();
  await vi.waitFor(() => {
    expect(useAuthStore.getState().status).toBe("signed-in");
  });
  const directory = createAuthBoundHostDirectory({
    auth,
    runnerHost: host,
    remoteFetcher: null,
    localHostIdSeeder: () => Promise.resolve(null),
    onRegistryPollTick: null,
  });
  const binding = buildRuntimeHostMessenger({
    registry: echoRegistry,
    resolveTarget: (id) => directory.findById(id),
    registrationOf: (row) => directory.registrationOf(row),
    confirmRowBeforeSignIn: () => Promise.resolve(true),
    auth: createStreamAuthRevalidator(auth),
    authnBaseUrl: SERVICE,
    hostTokens: createHostTokenSource({
      persistence: createMemoryHostTokenPersistence(),
      mint: () => Promise.resolve({ kind: "no-sign-in" }),
      signIn: null,
      now: () => Date.now(),
    }),
    credentialRenewal: null,
    requestId: (() => {
      let id = 0;
      return () => `phone-${++id}`;
    })(),
    onRemoteAvailabilityRecovered: () => undefined,
    onRemoteSessionTerminal: () => undefined,
  });
  // One sign-in for the whole run: a new lease would be a new session.
  const bearer = new MutableBearerLease("bearer-user-1", "user-1");
  let ended = false;
  const end = (): void => {
    if (ended) return;
    ended = true;
    binding.dispose();
    directory.dispose();
    auth.dispose();
    stopPreferences();
    retireAllRemoteSessions();
    clearHostKeyPinStore();
    useAuthStore.setState({ status: "signed-out", profile: null });
  };
  running.push(end);
  return {
    host,
    auth,
    directory,
    /** The system ends the app: only its storage is left. */
    end,
    /** The start that shows the saved computers before the registry answers. */
    async startFromSaved(): Promise<void> {
      await directory.startSeeded();
      await seedRememberedHosts(auth, host, directory);
    },
    async ids(): Promise<readonly string[]> {
      return (await directory.list()).map((entry) => entry.hostId);
    },
    say(hostId: string, message: string): Promise<{ readonly echoed: string }> {
      return binding.messenger.request(
        "host.echo",
        { message },
        {
          idempotencyKey: null,
          replayMustBeKeyed: false,
          requiredHostMethodVersion: null,
          authority: {
            endpoint: {
              hostId,
              websocketUrl: directory.findById(hostId)?.websocketUrl ?? "",
            },
            bearer,
            abortSignal: new AbortController().signal,
          },
        },
      );
    },
  };
}

async function signIn(host: MobileRunnerHost, userId: string): Promise<void> {
  await host.tokenStore.signIn(
    { token: `bearer-${userId}`, refreshToken: `refresh-${userId}` },
    { id: userId, email: `${userId}@example.test`, name: userId },
  );
  await vi.waitFor(() => {
    expect(host.selectionIdentity.current().identityKey).toBe(userId);
  });
}

function savedLists(userId: string): readonly (string | null)[] {
  return [phoneTargetsKey(userId), rememberedHostsKey(userId)].map((key) =>
    window.localStorage.getItem(key),
  );
}

describe("a phone and the computers that register again", () => {
  let service: Registry;
  let atTheRelay: Map<string, Computer>;
  const acceptedKeyLines: string[] = [];

  /** Puts a computer online, in place of whatever had its id. */
  function online(computer: Computer): Computer {
    atTheRelay.set(computer.hostId, computer);
    return computer;
  }

  beforeEach(() => {
    world.native = true;
    setMobileApp(true);
    window.localStorage.clear();
    world.credentials.clear();
    clearHostKeyPinStore();
    acceptedKeyLines.length = 0;
    service = new Registry();
    atTheRelay = new Map();
    world.dial = (hostId, url, priority) => {
      const computer = atTheRelay.get(hostId);
      if (computer === undefined) throw new Error(`${hostId} is not online`);
      return computer.factory.create(url, priority);
    };
    vi.stubGlobal("fetch", service.fetch);
    vi.spyOn(appLogger, "info").mockImplementation((line) => {
      if (line.startsWith("[host-key-pin]")) acceptedKeyLines.push(line);
    });
  });

  afterEach(() => {
    for (const end of running.splice(0)) end();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    setMobileApp(false);
    window.localStorage.clear();
  });

  it.each([
    { read: "a full read", checks: false },
    { read: "a list check", checks: true },
  ])(
    "reconnects to new keys under a higher number beside a healthy computer ($read)",
    async ({ checks }) => {
      service.checks = checks;
      const studio = online(new Computer("studio"));
      const laptop = online(new Computer("laptop"));
      service.list("user-1", [studio.listed("7"), laptop.listed("3")]);
      const phone = await launch("user-1");
      await phone.directory.start();
      await phone.say("studio", "before");
      await phone.say("laptop", "before");

      const again = online(new Computer("studio"));
      service.list("user-1", [again.listed("15"), laptop.listed("3")]);
      await phone.directory.refresh();

      await expect(phone.say("studio", "after")).resolves.toEqual({
        echoed: "after",
      });
      await phone.say("laptop", "after");
      expect(studio.handshakes).toEqual([HYBRID_MESSAGE]);
      expect(again.handshakes).toEqual([HYBRID_MESSAGE]);
      expect(laptop.handshakes).toEqual([HYBRID_MESSAGE]);
      expect(acceptedKeyLines).toEqual([
        "[host-key-pin] accepted changed key host=studio",
      ]);

      // The answer from before the registration, delivered late.
      service.list("user-1", [studio.listed("11"), laptop.listed("3")]);
      await phone.directory.refresh();
      expect(await phone.ids()).toEqual(["laptop"]);
      await expect(phone.say("studio", "stale")).rejects.toThrow();
      service.list("user-1", [again.listed("15"), laptop.listed("3")]);
      await phone.directory.refresh();
      await phone.say("studio", "current");
      expect(studio.handshakes).toHaveLength(1);
      expect(acceptedKeyLines).toHaveLength(1);
    },
  );

  it("keeps an ordinary refresh issued in the same turn as a probe", async () => {
    const studio = online(new Computer("studio"));
    const laptop = online(new Computer("laptop"));
    service.list("user-1", [studio.listed("7")]);
    const phone = await launch("user-1");
    await phone.directory.start();
    await vi.waitFor(() => expect(savedLists("user-1")[0]).not.toBeNull());

    service.list("user-1", [studio.listed("7"), laptop.listed("1")]);
    const release = service.hold();
    const before = service.reads;
    expect(phone.directory.refreshIf(() => false)).toBe(true);
    const wanted = phone.directory.refresh("registry-directory:ring");
    await vi.waitFor(() => expect(service.reads).toBeGreaterThan(before));
    release();
    await wanted;
    expect(phone.directory.findById("laptop")).not.toBeNull();
  });

  it.each([false, true])(
    "publishes and remembers a speculative listing only after acceptance (accepted %s)",
    async (accepted) => {
      const studio = online(new Computer("studio"));
      const laptop = online(new Computer("laptop"));
      service.list("user-1", [studio.listed("7")]);
      const phone = await launch("user-1");
      await phone.directory.start();
      await vi.waitFor(() => expect(savedLists("user-1")[0]).not.toBeNull());
      const saved = savedLists("user-1")[0];
      service.list("user-1", [studio.listed("7"), laptop.listed("1")]);
      const decided = Promise.withResolvers<boolean>();
      const decide = vi.fn(() => {
        decided.resolve(
          phone.directory.findById("laptop") === null &&
            savedLists("user-1")[0] === saved,
        );
        return accepted;
      });
      expect(phone.directory.refreshIf(decide)).toBe(true);
      expect(await decided.promise).toBe(true);
      expect(decide).toHaveBeenCalledOnce();
      if (accepted)
        await vi.waitFor(() =>
          expect(savedLists("user-1")[0] !== saved).toBe(true),
        );
      const live = !!phone.directory.findById("laptop");
      phone.end();
      const answer = service.hold();
      const next = await launch(null);
      await next.startFromSaved();
      const restarted = !!next.directory.findById("laptop");
      answer();

      expect({ live, restarted }).toEqual({
        live: accepted,
        restarted: accepted,
      });
    },
  );

  it("asks the registry once when a launch needs its computers twice", async () => {
    const studio = online(new Computer("studio"));
    service.list("user-1", [studio.listed("7")]);
    const answer = service.hold();
    const phone = await launch("user-1");
    const started = phone.directory.start();
    await vi.waitFor(() => {
      expect(service.reads).toBeGreaterThan(0);
    });
    answer();
    await started;
    expect(await phone.ids()).toEqual(["studio"]);
    expect(service.reads).toBe(1);
  });

  it.each([
    { platform: "phone", toTeam: true },
    { platform: "phone", toTeam: false },
    { platform: "web", toTeam: true },
    { platform: "web", toTeam: false },
  ])(
    "keeps the highest registration during an incomplete transfer on $platform (to team $toTeam)",
    async ({ platform, toTeam }) => {
      world.native = platform === "phone";
      setMobileApp(world.native);
      const team = { kind: "team", id: "team-1", name: "Team" } as const;
      const before = new Computer("studio").listed("7");
      service.list("user-1", [toTeam ? before : { ...before, owner: team }]);
      const app = await launch("user-1");
      await app.directory.start();
      expect(await app.ids()).toEqual(["studio"]);
      const next = online(new Computer("studio"));
      const replacement = next.listed("15");
      const owner = toTeam ? team : replacement.owner;
      service.list("user-1", [withoutSecondKey({ ...replacement, owner })]);
      await app.directory.refresh();
      expect(await app.ids()).toEqual([]);
      service.list("user-1", [
        { ...new Computer("studio").listed("11"), owner },
      ]);
      await app.directory.refresh();
      expect(await app.ids()).toEqual([]);
      service.list("user-1", [{ ...replacement, owner }]);
      await app.directory.refresh();
      await expect(app.say("studio", "complete")).resolves.toEqual({
        echoed: "complete",
      });
      expect(next.handshakes).toEqual([HYBRID_MESSAGE]);
    },
  );

  it("waits for the second key of a new registration, also across a restart, then completes", async () => {
    const before = online(new Computer("studio"));
    service.list("user-1", [before.listed("7")]);
    const first = await launch("user-1");
    await first.directory.start();
    await first.say("studio", "before");

    const again = online(new Computer("studio"));
    service.list("user-1", [withoutSecondKey(again.listed("15"))]);
    await first.directory.refresh();
    expect(await first.ids()).toEqual([]);
    await expect(first.say("studio", "too early")).rejects.toThrow();
    first.end();

    const answer = service.hold();
    const second = await launch(null);
    await second.startFromSaved();
    expect(await second.ids()).toEqual([]);
    service.list("user-1", [before.listed("11")]);
    answer();
    await second.directory.refresh();
    expect(await second.ids()).toEqual([]);
    service.list("user-1", [again.listed("15")]);
    await second.directory.refresh();
    await second.say("studio", "complete");
    expect(before.handshakes).toHaveLength(1);
    expect(again.handshakes).toEqual([HYBRID_MESSAGE]);
  });

  describe("starting from the saved list", () => {
    /**
     * A phone that listed `computer` at 7, ended, and is starting again. Its
     * first read is out, and will answer `now`.
     */
    async function restarted(computer: Computer, now: HostListItem) {
      service.list("user-1", [computer.listed("7")]);
      const first = await launch("user-1");
      await first.directory.start();
      await vi.waitFor(() => {
        expect(savedLists("user-1")[0]).not.toBeNull();
      });
      first.end();
      service.list("user-1", [now]);
      const answer = service.hold();
      const phone = await launch(null);
      await phone.startFromSaved();
      return { phone, answer };
    }

    it("connects before the registry answers, and keeps that one connection when the listing agrees", async () => {
      const studio = online(new Computer("studio"));
      const { phone, answer } = await restarted(studio, studio.listed("7"));
      await expect(phone.say("studio", "at once")).resolves.toEqual({
        echoed: "at once",
      });
      expect(phone.directory.awaitsFirstListing()).toBe(true);
      const access = phone.directory.findById("studio")?.access;
      expect(access).toBeTypeOf("number");

      answer();
      await phone.directory.refresh();
      expect(phone.directory.awaitsFirstListing()).toBe(false);
      await phone.say("studio", "listed");
      expect(phone.directory.findById("studio")?.access).toBe(access);
      expect(studio.handshakes).toEqual([HYBRID_MESSAGE]);
    });

    it("ends that connection once when the listing says the computer registered again", async () => {
      const studio = online(new Computer("studio"));
      const again = new Computer("studio");
      const { phone, answer } = await restarted(studio, again.listed("15"));
      await phone.say("studio", "at once");
      const saved = phone.directory.findById("studio");
      if (saved === null) throw new Error("the saved computer is not shown");
      const opened = phone.directory.registrationOf(saved);

      online(again);
      answer();
      await phone.directory.refresh();
      expect(opened?.admission.status()).toBe("stale");
      await phone.say("studio", "moved");
      await phone.say("studio", "once more");
      expect(studio.handshakes).toHaveLength(1);
      expect(again.handshakes).toEqual([HYBRID_MESSAGE]);
    });

    it("ends that connection while the new registration still lacks its second key", async () => {
      const studio = online(new Computer("studio"));
      const again = new Computer("studio");
      const { phone, answer } = await restarted(
        studio,
        withoutSecondKey(again.listed("15")),
      );
      await phone.say("studio", "at once");
      expect(hasOpenRemoteSession("studio", "user-1")).toBe(true);

      online(again);
      answer();
      await phone.directory.refresh();
      expect(hasOpenRemoteSession("studio", "user-1")).toBe(false);
      expect(await phone.ids()).toEqual([]);

      service.list("user-1", [again.listed("15")]);
      await phone.directory.refresh();
      await phone.say("studio", "complete");
      expect(studio.handshakes).toHaveLength(1);
      expect(again.handshakes).toEqual([HYBRID_MESSAGE]);
    });

    it("ends the access of a saved computer the listing gives to someone else", async () => {
      const studio = online(new Computer("studio"));
      const { phone, answer } = await restarted(studio, {
        ...studio.listed("15"),
        owner: { kind: "team", id: "team-1", name: "Team" },
      });
      await phone.say("studio", "at once");
      const access = phone.directory.findById("studio")?.access;

      answer();
      await phone.directory.refresh();
      expect(phone.directory.findById("studio")?.access).not.toBe(access);
      await phone.say("studio", "for the team");
      expect(studio.handshakes).toHaveLength(2);
    });

    it("works from the saved list until the first listing gives the computer to the person's team, and sends nothing under it after", async () => {
      const studio = online(new Computer("studio"));
      const { phone, answer } = await restarted(studio, {
        ...studio.listed("7"),
        owner: { kind: "team", id: "team-1", name: "Team" },
      });
      // As the released app does: the saved list is where a start dials from.
      await phone.say("studio", "at once");
      const saved = phone.directory.findById("studio");
      if (saved === null) throw new Error("the saved computer is not shown");
      const opened = phone.directory.registrationOf(saved);
      expect(opened?.admission.status()).toBe("current");

      answer();
      await phone.directory.refresh();
      expect(await phone.ids()).toEqual(["studio"]);
      expect(opened?.admission.access()).toBe(false);
      expect(opened?.admission.status()).toBe("stale");
      expect(phone.directory.registrationOf(saved)).toBeNull();
      expect(hasOpenRemoteSession("studio", "user-1")).toBe(false);
    });

    it("sends nothing on the saved connection once an answer that overlaps another read leaves the computer out, and works again when it is listed", async () => {
      const studio = online(new Computer("studio"));
      service.list("user-1", [studio.listed("7")]);
      const first = await launch("user-1");
      await first.directory.start();
      await vi.waitFor(() => {
        expect(savedLists("user-1")[0]).not.toBeNull();
      });
      first.end();

      // The first read of this start fails, the next one is still out.
      const reads = service.reads;
      service.failures = 1;
      const answer = service.holdNext();
      const phone = await launch(null);
      await phone.startFromSaved();
      await vi.waitFor(() => {
        expect(service.reads).toBe(reads + 2);
      });
      await phone.say("studio", "at once");
      const saved = phone.directory.findById("studio");
      if (saved === null) throw new Error("the saved computer is not shown");
      const opened = phone.directory.registrationOf(saved);
      expect(opened?.admission.status()).toBe("current");
      // Some callers only borrow a session that is already open.
      const borrow = (): boolean => {
        const session = tryAcquireReadyRemoteSession("studio");
        session?.release();
        return session !== null;
      };
      expect(borrow()).toBe(true);

      // Back in the app, the failed read is tried again.
      service.list("user-1", []);
      await phone.host.refreshHostFleet();
      expect(service.reads).toBe(reads + 3);
      expect(opened?.admission.status()).toBe("stale");
      expect(borrow()).toBe(false);

      answer();
      service.list("user-1", [studio.listed("7")]);
      await phone.directory.refresh();
      // The refresh above joined the read that was still out.
      await phone.directory.refresh();
      await expect(phone.say("studio", "listed")).resolves.toEqual({
        echoed: "listed",
      });
    });

    it.each([
      {
        answers: "other keys under the same number",
        listed: () => new Computer("studio").listed("7"),
      },
      {
        answers: "no number any more",
        listed: (studio: Computer) => studio.listed(null),
      },
    ])(
      "ends the saved entry together with its row when the first listing has $answers",
      async ({ listed }) => {
        const studio = online(new Computer("studio"));
        const { phone, answer } = await restarted(studio, listed(studio));
        await phone.say("studio", "at once");
        const saved = phone.directory.findById("studio");
        if (saved === null) throw new Error("the saved computer is not shown");
        const opened = phone.directory.registrationOf(saved);

        answer();
        await phone.directory.refresh();
        expect(await phone.ids()).toEqual([]);
        expect(opened?.admission.status()).toBe("stale");
        expect(hasOpenRemoteSession("studio", "user-1")).toBe(false);
        await expect(phone.say("studio", "after")).rejects.toThrow();

        service.list("user-1", [studio.listed("7")]);
        await phone.directory.refresh();
        await expect(phone.say("studio", "listed")).resolves.toEqual({
          echoed: "listed",
        });
      },
    );

    it.each([
      { saved: "without a second key", second: false },
      { saved: "with both keys", second: true },
    ])(
      "reconnects after replacing the keys a released phone saved $saved",
      async ({ second }) => {
        const studio = online(new Computer("studio"));
        const again = online(new Computer("studio"));
        const old = studio.listed(null);
        leaveDraft();
        rememberHosts("user-1", [second ? old : withoutSecondKey(old)]);

        service.list("user-1", [again.listed(null)]);
        const phone = await launch("user-1");
        await phone.startFromSaved();
        await phone.directory.refresh();
        expect(await phone.ids()).toEqual(["studio"]);
        await phone.say("studio", "changed");
        await restartWithDraft(phone, again);
      },
    );

    it("takes the second key of a computer a released version saved without one", async () => {
      const studio = online(new Computer("studio"));
      rememberHosts("user-1", [withoutSecondKey(studio.listed(null))]);
      service.list("user-1", [studio.listed(null)]);
      const phone = await launch("user-1");
      await phone.startFromSaved();
      await phone.directory.refresh();
      await phone.say("studio", "both keys");
      expect(studio.handshakes).toEqual([HYBRID_MESSAGE]);
    });

    it("ignores a list a released version wrote over the saved one", async () => {
      const studio = online(new Computer("studio"));
      service.list("user-1", [studio.listed("7")]);
      const first = await launch("user-1");
      await first.directory.start();
      const again = online(new Computer("studio"));
      service.list("user-1", [again.listed("15")]);
      await first.directory.refresh();
      await first.say("studio", "current");
      first.end();
      // The older app keeps its own list and knows nothing of the other one.
      rememberHosts("user-1", [studio.listed(null)]);
      window.localStorage.removeItem(phoneTargetsKey("user-1"));

      const answer = service.hold();
      const phone = await launch(null);
      await phone.startFromSaved();
      expect(await phone.ids()).toEqual([]);
      answer();
      await phone.directory.refresh();
      await phone.say("studio", "listed");
      expect(studio.handshakes).toHaveLength(0);
      expect(again.handshakes).toHaveLength(2);
    });

    it("never goes back to the old keys when a full phone could not save the new ones", async () => {
      const studio = online(new Computer("studio"));
      service.list("user-1", [studio.listed("7")]);
      const first = await launch("user-1");
      await first.directory.start();
      await first.say("studio", "before");

      const full = vi
        .spyOn(Storage.prototype, "setItem")
        .mockImplementation(() => {
          throw new DOMException("quota", "QuotaExceededError");
        });
      const again = online(new Computer("studio"));
      service.list("user-1", [again.listed("15")]);
      await first.directory.refresh();
      await first.say("studio", "after");
      service.list("user-1", [studio.listed("11")]);
      await first.directory.refresh();
      await expect(first.say("studio", "stale")).rejects.toThrow();
      full.mockRestore();
      first.end();

      service.list("user-1", [again.listed("15")]);
      const answer = service.hold();
      const phone = await launch(null);
      await phone.startFromSaved();
      expect(await phone.ids()).toEqual([]);
      answer();
      await phone.directory.refresh();
      await phone.say("studio", "listed");
      expect(studio.handshakes).toHaveLength(1);
      expect(again.handshakes).toHaveLength(2);
    });
  });

  const chat = { epicId: "studio-epic", chatId: "chat" };
  const content = {
    type: "doc",
    content: [
      { type: "paragraph", content: [{ type: "text", text: "unfinished" }] },
    ],
  };
  function leaveDraft() {
    window.localStorage.setItem(
      heldComposerDraftKeyPrefix("user-1", chat) + "previous",
      JSON.stringify({
        content,
        selection: null,
        from: { type: "doc", content: [] },
        heldAt: 1,
      }),
    );
  }
  async function restartWithDraft(first: { end(): void }, again: Computer) {
    await vi.waitFor(() =>
      expect(savedLists("user-1")[0]).toContain(again.listed(null).publicKey),
    );
    first.end();
    const answer = service.hold();
    const phone = await launch(null);
    try {
      await phone.startFromSaved();
      expect(phone.directory.findById("studio")).toMatchObject({
        publicKey: again.listed(null).publicKey,
        pqPublicKey: again.listed(null).pqPublicKey,
      });
      await expect(phone.say("studio", "back")).resolves.toEqual({
        echoed: "back",
      });
      expect(openHeldComposerDraft(chat)?.content).toEqual(content);
      expect(storeHeldComposerDraft(chat, "studio")).toBe(true);
      expect(readComposerDraftSnapshot(chat).content).toEqual(content);
    } finally {
      answer();
      await phone.directory.refresh();
      useComposerDraftStore.setState({ drafts: {} });
    }
  }
  it("keeps the computer and draft when its main key changes before numbering", async () => {
    const studio = online(new Computer("studio"));
    service.list("user-1", [studio.listed(null)]);
    const phone = await launch("user-1");
    await phone.directory.start();
    await phone.say("studio", "before");
    leaveDraft();
    const again = online(new Computer("studio"));
    service.list("user-1", [again.listed(null)]);
    await phone.directory.refresh();
    expect(await phone.ids()).toEqual(["studio"]);
    await phone.say("studio", "changed");
    expect(studio.handshakes).toHaveLength(1);
    expect(again.handshakes).toHaveLength(1);
    await restartWithDraft(phone, again);
  });
  it.each(["complete", "pending"])(
    "never accepts an omission after the first %s zero",
    async (kind) => {
      const old = new Computer("studio");
      service.list("user-1", [old.listed(null)]);
      const phone = await launch("user-1");
      await phone.directory.start();
      const again = online(new Computer("studio"));
      const zero = again.listed("0");
      service.list("user-1", [
        kind === "pending" ? withoutSecondKey(zero) : zero,
      ]);
      await phone.directory.refresh();
      expect(await phone.ids()).toEqual(kind === "pending" ? [] : ["studio"]);
      phone.end();
      service.list("user-1", [new Computer("studio").listed(null)]);
      const next = await launch(null);
      await next.directory.start();
      expect(await next.ids()).toEqual([]);
      service.list("user-1", [zero]);
      await next.directory.refresh();
      await next.say("studio", "numbered");
    },
  );
  it("refuses a different second key under the same unnumbered main key", async () => {
    const old = online(new Computer("studio")).listed(null);
    service.list("user-1", [old]);
    const phone = await launch("user-1");
    await phone.directory.start();
    service.list("user-1", [
      { ...old, pqPublicKey: new Computer("studio").listed(null).pqPublicKey },
    ]);
    await phone.directory.refresh();
    expect(await phone.ids()).toEqual([]);
    service.list("user-1", [old]);
    await phone.directory.refresh();
    await phone.say("studio", "original");
  });
  it.each(["sign-out", "newer read"])(
    "rejects a replacement overtaken by a %s",
    async (kind) => {
      const old = online(new Computer("studio")).listed(null);
      service.list("user-1", [old]);
      const phone = await launch("user-1");
      await phone.directory.start();
      const release = service.holdNext();
      service.list("user-1", [new Computer("studio").listed(null)]);
      const reads = service.reads;
      const late = phone.directory.refresh();
      await vi.waitFor(() => expect(service.reads).toBe(reads + 1));
      service.list("user-1", [old]);
      if (kind === "sign-out") await phone.auth.signOut();
      else await phone.host.refreshHostFleet();
      release();
      await late;
      expect(acceptedKeyLines).toEqual([]);
      expect(await phone.ids()).toEqual(kind === "sign-out" ? [] : ["studio"]);
    },
  );

  it("works as before with a service that sends no numbers", async () => {
    const studio = online(new Computer("studio"));
    service.list("user-1", [withoutSecondKey(studio.listed(null))]);
    const phone = await launch("user-1");
    await phone.directory.start();
    await phone.say("studio", "one key");
    service.list("user-1", [studio.listed(null)]);
    await phone.directory.refresh();
    await phone.say("studio", "both keys");
    expect(studio.handshakes).toEqual([KEYLESS_MESSAGE, HYBRID_MESSAGE]);
    service.list("user-1", []);
    await phone.directory.refresh();
    expect(await phone.ids()).toEqual([]);
  });

  it.each(["sign-out", "account change"])(
    "publishes and saves nothing of a read that a %s overtook",
    async (change) => {
      const studio = online(new Computer("studio"));
      const desk = { ...online(new Computer("desk")).listed("2") };
      service.list("user-1", [studio.listed("7")]);
      service.list("user-2", [
        { ...desk, owner: { kind: "user", id: "user-2" } },
      ]);
      const phone = await launch("user-1");
      await phone.directory.start();
      const saved = savedLists("user-1");

      const late = new Computer("late");
      service.list("user-1", [studio.listed("7"), late.listed("1")]);
      const answer = service.hold();
      const reads = [phone.directory.refresh(), phone.host.refreshHostFleet()];
      if (change === "sign-out") await phone.auth.signOut();
      else await signIn(phone.host, "user-2");
      answer();
      await Promise.all(reads);

      if (change === "sign-out") {
        expect(await phone.ids()).toEqual([]);
        expect(savedLists("user-1")).toEqual([null, null]);
      } else {
        await vi.waitFor(async () => {
          expect(await phone.ids()).toEqual(["desk"]);
        });
        // A keeps what it had. B has its own list and none of A's computers.
        expect(savedLists("user-1")).toEqual(saved);
        expect(savedLists("user-2").join()).toContain("desk");
        expect(savedLists("user-2").join()).not.toContain("studio");
      }
      expect(
        phone.host.selectionFleet.snapshot().hosts.map((row) => row.hostId),
      ).toEqual(change === "sign-out" ? [] : ["desk"]);
      expect(savedLists("user-1").join()).not.toContain("late");
      expect(
        Object.keys(window.localStorage).filter((key) => key.includes("late")),
      ).toEqual([]);
    },
  );

  it("saves nothing once the sign-in ended while the save was waiting", async () => {
    const studio = online(new Computer("studio"));
    service.list("user-1", []);
    const phone = await launch("user-1");
    await phone.directory.start();
    window.localStorage.removeItem(phoneTargetsKey("user-1"));
    window.localStorage.removeItem(rememberedHostsKey("user-1"));
    const turns: Array<() => void> = [];
    vi.stubGlobal("navigator", {
      ...navigator,
      userAgent: navigator.userAgent,
      locks: {
        request: (_name: string, run: () => unknown) =>
          new Promise((resolve) => {
            turns.push(() => resolve(run()));
          }),
      },
    });
    service.list("user-1", [studio.listed("7")]);
    const refresh = phone.directory.refresh();
    // The registration first, then the list that names it.
    await vi.waitFor(() => expect(turns).toHaveLength(1));
    turns.shift()?.();
    await refresh;
    await vi.waitFor(() => expect(turns.length).toBeGreaterThan(0));
    const signedOut = phone.auth.signOut();
    for (let round = 0; round < 5; round += 1) {
      for (const turn of turns.splice(0)) turn();
      await Promise.resolve();
    }
    await vi.waitFor(async () => {
      for (const turn of turns.splice(0)) turn();
      expect(useAuthStore.getState().status).toBe("signed-out");
    });
    for (const turn of turns.splice(0)) turn();
    await signedOut;
    expect(savedLists("user-1")).toEqual([null, null]);
  });

  it("keeps a browser tab to its own memory, also through an account change during a read", async () => {
    world.native = false;
    setMobileApp(false);
    const studio = online(new Computer("studio"));
    const desk = new Computer("desk");
    service.list("user-1", [studio.listed("7")]);
    service.list("user-2", [
      { ...desk.listed("2"), owner: { kind: "user", id: "user-2" } },
    ]);
    const tab = await launch("user-1");
    await tab.directory.start();
    await tab.say("studio", "before");
    const again = online(new Computer("studio"));
    service.list("user-1", [again.listed("15")]);
    await tab.directory.refresh();
    await tab.say("studio", "after");
    expect(again.handshakes).toEqual([HYBRID_MESSAGE]);

    const answer = service.hold();
    const read = tab.directory.refresh();
    await signIn(tab.host, "user-2");
    answer();
    await read;
    await vi.waitFor(async () => {
      expect(await tab.ids()).toEqual(["desk"]);
    });
    expect(
      Object.keys(window.localStorage).filter(
        (key) =>
          key.includes("phone-") ||
          key.includes("remembered-hosts") ||
          key.includes("studio"),
      ),
    ).toEqual([]);
  });

  it("saves no connection counter with a computer", async () => {
    const studio = online(new Computer("studio"));
    service.list("user-1", [studio.listed("7")]);
    const phone = await launch("user-1");
    await phone.directory.start();
    expect(phone.directory.findById("studio")?.access).toEqual(
      expect.any(Number),
    );
    await vi.waitFor(() => {
      expect(savedLists("user-1").join()).toContain("studio");
    });
    expect(savedLists("user-1").join()).not.toContain('"access"');
  });
});
