/**
 * A window whose registry view may be stale from being hidden reads the
 * registry again before its remote attach carries the person's sign-in
 * (`confirmRowWhenHidden`), through the real host directory service and the
 * app's real runtime messenger, against a fake released relay host: the host
 * refuses the host-only token the released way and admits the sign-in.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import type { DialPriority } from "@traycer-clients/shared/host-transport/dial-priority";
import type { IStreamWebSocketFactory } from "@traycer/protocol/host-transport/stream-websocket";
import { MutableBearerLease } from "@traycer-clients/shared/auth/bearer-source";
import {
  createHostTokenSource,
  createMemoryHostTokenPersistence,
} from "@traycer-clients/shared/auth/host-token-source";
import { remoteEntry } from "@traycer-clients/shared/host-client/__tests__/routing-entry-fixtures";
import type {
  RemoteHostDirectoryEntry,
  RemoteHostFetchOutcome,
} from "@traycer-clients/shared/host-client/remote-fetcher";
import type { HostDirectoryEntry } from "@traycer-clients/shared/host-client/host-directory";
import { MockRunnerHost } from "@traycer-clients/shared/host-client/mock/mock-runner-host";
import type { RegisteredHostsChange } from "@traycer-clients/shared/platform/runner-host";
import {
  ROW_CONFIRM_CEILING_MS,
  type RowConfirmationAttach,
} from "@traycer-clients/shared/host-transport/row-confirmation";
import { processReleasedHosts } from "@traycer-clients/shared/host-transport/released-sign-on";
import { retireAllRemoteSessions } from "@traycer-clients/shared/host-transport/remote/active-remote-sessions";
import { FakeRelayHost } from "@traycer-clients/shared/host-transport/remote/__tests__/fake-relay-host";
import { AUTHENTICATED_USER_FIXTURE_ID } from "@traycer-clients/shared/test-fixtures/authenticated-user";
import {
  CLIENT_CAPABILITY_NOBODY_SIGNED_IN_V1,
  CLIENT_CAPABILITY_PROFILE_REFUSAL_CODES_V1,
  defineRpcContract,
  defineVersionedRpcRegistry,
  type FatalErrorDetails,
} from "@traycer/protocol/framework/index";
import { SESSION_CAPABILITY_CREDENTIAL_UPDATE } from "@traycer/protocol/host-transport/mux";
import { SESSION_OPEN_ACK_TIMEOUT_MS } from "@traycer/protocol/host-transport/remote/config";
import { buildRuntimeHostMessenger } from "@/lib/host/host-messenger";
import { confirmRowWhenHidden } from "@/lib/host/hidden-window-row-confirm";
import { HostDirectoryService } from "@/lib/host/host-directory-service";
import {
  __resetDocumentVisibilitySubscribersForTests,
  __setBrowserDocumentHiddenForTests,
} from "@/lib/dom/document-visibility";
import { useAuthStore } from "@/stores/auth/auth-store";
import {
  clearHostDoorState,
  hostDoorStateFor,
} from "@/stores/host/host-door-state-store";

// The relay's handshake runs on WebCrypto, so it needs real event-loop turns
// while the fake clock stands still: `until` takes those turns and never moves
// the clock, so the row-confirmation ceiling cannot rescue a read that does not
// settle. The one case that crosses the ceiling advances the clock itself.

// The real turn, taken before `vi.useFakeTimers` replaces `setImmediate`.
const realSetImmediate = setImmediate;

/** Runs `check` on real event-loop turns until it stops throwing; the test's own timeout is its bound. */
async function until(check: () => void): Promise<void> {
  for (;;) {
    try {
      check();
      return;
    } catch {
      await new Promise<void>((resolve) => realSetImmediate(resolve));
    }
  }
}

/** The redial after a refusal waits out a reconnect backoff of under a second on the fake clock. */
const BACKOFF_STEP_MS = 100;

/**
 * As `until`, for a wait that rests on that backoff: the fake clock advances
 * one step with each turn. It stands still while a row confirmation is
 * pending, so the confirmation's ceiling is never what answers a wait. The
 * clock can pass the open's acknowledgement timeout while the relay is still
 * encrypting its answer, so an open may be retried before the attach parks:
 * the cases below assert on which bearer each open carries, not on how many
 * unauthenticated opens came first.
 */
async function untilAfterBackoff(
  confirmation: { readonly asked: number; readonly answered: number },
  check: () => void,
): Promise<void> {
  for (;;) {
    try {
      check();
      return;
    } catch {
      await new Promise<void>((resolve) => realSetImmediate(resolve));
      if (confirmation.asked === confirmation.answered)
        await vi.advanceTimersByTimeAsync(BACKOFF_STEP_MS);
    }
  }
}

const relayHolder = vi.hoisted(() => ({
  factory: null as null | IStreamWebSocketFactory,
}));
vi.mock(
  "@traycer-clients/shared/host-transport/whatwg-stream-ws-factory",
  () => ({
    createWhatwgStreamWebSocketFactory: () => ({
      create: (url: string, priority: DialPriority) => {
        if (relayHolder.factory === null) throw new Error("no relay host");
        return relayHolder.factory.create(url, priority);
      },
    }),
  }),
);

const mintedHostToken = vi.hoisted(
  () => (mint: number) => `relay-minted-host-token-${mint}`,
);
/** Asked for the number of each attach's mint, which runs after the row confirmation and before the handshake. */
const mintHolder = vi.hoisted(() => ({
  onMint: null as null | (() => number),
}));
vi.mock(
  "@traycer-clients/shared/host-transport/remote/grant-client",
  async (importOriginal) => {
    const actual =
      await importOriginal<
        typeof import("@traycer-clients/shared/host-transport/remote/grant-client")
      >();
    return {
      ...actual,
      mintRelayPassWithHostTokenViaHttp: () => {
        const mint = mintHolder.onMint?.() ?? 0;
        const grant = `grant-jws-${mint}`;
        return Promise.resolve({
          kind: "ok" as const,
          grant: { grant, expiresInSeconds: 300 },
          hostToken: {
            token: mintedHostToken(mint),
            expiresAtMs: Date.now() + 3_600_000,
          },
        });
      },
    };
  },
);

const USER_ID = AUTHENTICATED_USER_FIXTURE_ID;
const SIGN_IN = "person-sign-in";

const echoV10 = defineRpcContract({
  method: "host.echo",
  schemaVersion: { major: 1, minor: 0 } as const,
  requestSchema: z.object({ message: z.string() }),
  responseSchema: z.object({ echoed: z.string() }),
});
const registry = defineVersionedRpcRegistry({
  "host.echo": {
    1: {
      latestMinor: 0,
      versions: {
        0: { contract: echoV10, upgradeFromPreviousVersion: null },
      },
      downgradePathsFromLatest: {},
    },
  },
});

function releasedRefusal(): FatalErrorDetails {
  return {
    code: "UNAUTHORIZED",
    reason: "released-host-token-refusal",
    incompatibleMethods: null,
    upgradeGuidance: null,
  };
}

/** A released host: it refuses the host-only token and admits the sign-in. Each open it decides is recorded in `events`. */
function releasedHost(relay: FakeRelayHost, events: string[]): void {
  relay.openAckCapabilities = [SESSION_CAPABILITY_CREDENTIAL_UPDATE];
  relay.decideOpen = (_grant, openIndex) => {
    // The probe presents an empty bearer; the sign-in's open presents the sign-in.
    events.push(
      relay.openBearers[openIndex] === "" ? "probe open" : "sign-in open",
    );
    return relay.openAuthz[openIndex] === null
      ? { kind: "ack" }
      : { kind: "fatal", details: releasedRefusal() };
  };
}

function hex(bytes: Uint8Array): string {
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join(
    "",
  );
}

/** Each of `names` happened, and in this order, among `events`. */
function expectInOrder(
  events: readonly string[],
  names: readonly string[],
): void {
  const at = names.map((name) => events.indexOf(name));
  expect(at).not.toContain(-1);
  expect(at).toEqual([...at].sort((left, right) => left - right));
}

let hostCounter = 0;

function personalRow(
  hostId: string,
  relay: FakeRelayHost,
  owner: RemoteHostDirectoryEntry["owner"],
): RemoteHostDirectoryEntry {
  return {
    ...remoteEntry(hostId, null),
    version: "9.9.9",
    publicKey: hex(relay.hostStaticPublicKey),
    pqPublicKey: relay.hostPqPublicKeyWire,
    owner,
    remoteStatus: {
      ...remoteEntry(hostId, null).remoteStatus,
      appVersion: "9.9.9",
    },
  };
}

/** One `host.echo` call to `hostId`, through the real runtime messenger, reading its row from `resolveTarget`. */
function callThroughMessenger(input: {
  readonly hostId: string;
  readonly resolveTarget: (hostId: string) => HostDirectoryEntry | null;
  readonly confirm: (attach: RowConfirmationAttach) => Promise<unknown>;
  readonly disposers: Array<() => void>;
}): void {
  const { hostId, resolveTarget, confirm, disposers } = input;
  const binding = buildRuntimeHostMessenger({
    registry,
    registrationOf: () => undefined,
    resolveTarget,
    confirmRowBeforeSignIn: confirm,
    auth: null,
    authnBaseUrl: "https://authn.test",
    hostTokens: createHostTokenSource({
      persistence: createMemoryHostTokenPersistence(),
      mint: () => Promise.resolve({ kind: "no-sign-in" }),
      signIn: null,
      now: () => Date.now(),
    }),
    credentialRenewal: null,
    requestId: () => "req-1",
    onRemoteAvailabilityRecovered: () => undefined,
    onRemoteSessionTerminal: () => undefined,
  });
  disposers.push(() => {
    binding.dispose();
    clearHostDoorState(hostId);
  });
  void binding.messenger
    .request(
      "host.echo",
      { message: "hi" },
      {
        idempotencyKey: null,
        replayMustBeKeyed: false,
        requiredHostMethodVersion: null,
        authority: {
          endpoint: {
            hostId,
            websocketUrl: resolveTarget(hostId)?.websocketUrl ?? "",
          },
          bearer: new MutableBearerLease(SIGN_IN, USER_ID),
          abortSignal: new AbortController().signal,
        },
      },
    )
    .catch(() => undefined);
}

describe("a window's remote sign-in with the real host directory", () => {
  const disposers: Array<() => void> = [];
  const TEAM = { kind: "team", id: "team-1", name: "Team" } as const;

  beforeEach(() => {
    processReleasedHosts.forgetAll();
    useAuthStore.setState({ status: "signed-in" });
    vi.useFakeTimers();
  });

  afterEach(() => {
    for (const dispose of disposers.splice(0)) dispose();
    vi.useRealTimers();
    retireAllRemoteSessions();
    __setBrowserDocumentHiddenForTests(false);
    __resetDocumentVisibilitySubscribersForTests();
    relayHolder.factory = null;
    mintHolder.onMint = null;
  });

  /**
   * The real directory service riding the shell's registry pushes, with the
   * registry read the test controls: the first read (at start) lists the
   * person's own computer; each later read waits for `answerRead`.
   */
  async function startWithDirectory(mode: "push" | "poll"): Promise<{
    readonly relay: FakeRelayHost;
    readonly hostId: string;
    readonly directory: HostDirectoryService;
    readonly push: () => void;
    readonly reads: () => number;
    readonly answerRead: (outcome: RemoteHostFetchOutcome) => void;
    readonly rowOwnedBy: (
      owner: RemoteHostDirectoryEntry["owner"],
    ) => RemoteHostDirectoryEntry;
    readonly call: (
      confirm: (attach: RowConfirmationAttach) => Promise<unknown>,
    ) => void;
    /** The confirmation the attach asked for: how often, and how many of those answered. */
    readonly confirmation: {
      asked: number;
      answered: number;
      /** The monotonic time the confirmation began: its ceiling is measured from it. */
      askedAt: number;
    };
    /** The host token each mint returned, and how many mints there were when the confirmation answered. */
    readonly mints: { readonly tokens: string[]; atAnswer: number | null };
    /** What happened, in order: each registry read asked and answered, and each open the relay decided. */
    readonly events: string[];
  }> {
    hostCounter += 1;
    const hostId = `hidden-row-confirm-directory-${hostCounter}`;
    const relay = new FakeRelayHost();
    const events: string[] = [];
    releasedHost(relay, events);
    relayHolder.factory = relay.factory;
    const mints: { readonly tokens: string[]; atAnswer: number | null } = {
      tokens: [],
      atAnswer: null,
    };
    // Each mint's host token is its own, so the open that presents it names the attach that minted it.
    mintHolder.onMint = () => {
      mints.tokens.push(mintedHostToken(mints.tokens.length));
      return mints.tokens.length - 1;
    };
    const rowOwnedBy = (owner: RemoteHostDirectoryEntry["owner"]) =>
      personalRow(hostId, relay, owner);
    const host = new MockRunnerHost({
      signInUrl: "https://auth.traycer.invalid/sign-in",
      authnBaseUrl: "http://localhost:5005",
      localHost: null,
      hosts: [],
      workspaceFolderPickerPaths: undefined,
      hasLocalHost: undefined,
      traycerCli: undefined,
    });
    const handlers = new Set<(change: RegisteredHostsChange) => void>();
    // Without this override the mock shell has no registry push, and the
    // directory polls on its own interval instead.
    if (mode === "push")
      host.onRegisteredHostsChange = (handler) => {
        handlers.add(handler);
        return { dispose: () => handlers.delete(handler) };
      };
    const pending: Array<{
      readonly read: number;
      readonly resolve: (outcome: RemoteHostFetchOutcome) => void;
    }> = [];
    const confirmation = { asked: 0, answered: 0, askedAt: 0 };
    let reads = 0;
    const directory = new HostDirectoryService({
      authContextId: () => USER_ID,
      credentialGeneration: null,
      runnerHost: host,
      localHostIdSeeder: null,
      onRegistryPollTick: null,
      remoteFetcher: () => {
        reads += 1;
        if (reads === 1)
          return Promise.resolve({
            kind: "hosts",
            entries: [rowOwnedBy({ kind: "user", id: USER_ID })],
          });
        const read = reads;
        events.push(`read ${read} asked`);
        return new Promise<RemoteHostFetchOutcome>((resolve) => {
          pending.push({ read, resolve });
        });
      },
    });
    disposers.push(() => directory.dispose());
    await directory.start();
    expect(reads).toBe(1);
    return {
      relay,
      hostId,
      directory,
      push: () => {
        for (const handler of handlers)
          handler({ identityKey: USER_ID, response: { hosts: [] } });
      },
      reads: () => reads,
      answerRead: (outcome) => {
        const answer = pending.shift();
        if (answer === undefined) throw new Error("no registry read pending");
        events.push(`read ${answer.read} answered`);
        answer.resolve(outcome);
      },
      rowOwnedBy,
      confirmation,
      mints,
      events,
      call: (confirm) => {
        callThroughMessenger({
          hostId,
          resolveTarget: (id) => directory.findById(id),
          confirm: (attach) => {
            confirmation.asked += 1;
            confirmation.askedAt = performance.now();
            return confirm(attach).finally(() => {
              confirmation.answered += 1;
              mints.atAnswer = mints.tokens.length;
            });
          },
          disposers,
        });
      },
    };
  }

  /** The window was hidden when a push arrived: the directory skipped it. */
  function skipPushWhileHidden(setup: { readonly push: () => void }): void {
    __setBrowserDocumentHiddenForTests(true);
    setup.push();
  }

  /** The grants minted when the attach parked on its confirmation. */
  interface Parked {
    readonly mints: number;
  }

  /**
   * The redial's attach has asked for the row confirmation and is parked on
   * it: it mints its grant, and reads its open, only once that answers. Opens
   * of earlier attempts may still be arriving, so none is counted here; the
   * parked attach's own open is told by the host token it presents.
   */
  async function attachParkedOnConfirmation(run: {
    readonly relay: FakeRelayHost;
    readonly mints: { readonly tokens: readonly string[] };
    readonly confirmation: {
      readonly asked: number;
      readonly answered: number;
    };
  }): Promise<Parked> {
    await untilAfterBackoff(run.confirmation, () =>
      expect(run.confirmation.asked).toBe(1),
    );
    expect(run.confirmation.answered).toBe(0);
    // An open retried on the acknowledgement timeout is a probe too: none
    // carries the sign-in while the confirmation is pending.
    expectOnlyProbes(run.relay);
    return { mints: run.mints.tokens.length };
  }

  /** The confirmation is unanswered and the attach has minted nothing since it parked. */
  function expectStillParked(
    run: {
      readonly mints: { readonly tokens: readonly string[] };
      readonly confirmation: { readonly answered: number };
    },
    parked: Parked,
  ): void {
    expect(run.confirmation.answered).toBe(0);
    expect(run.mints.tokens).toHaveLength(parked.mints);
  }

  /** The fake clock turns while the confirmation's read is held: the parked attach starts nothing. */
  async function holdAcrossClockTurn(
    run: Parameters<typeof expectStillParked>[0],
    parked: Parked,
  ): Promise<void> {
    await vi.advanceTimersByTimeAsync(1_000);
    expectStillParked(run, parked);
  }

  /** Every open so far presented the host-only token's empty bearer, and there is at least one. */
  function expectOnlyProbes(relay: FakeRelayHost): void {
    expect(relay.openBearers.length).toBeGreaterThan(0);
    expect(relay.openBearers.every((bearer) => bearer === "")).toBe(true);
  }

  /**
   * The sign-in was presented exactly once, and every other open was a probe.
   * Opens of different sockets decode in no fixed order, so a probe of an
   * earlier attempt may be read after the sign-in's.
   */
  function signInSentOnce(relay: FakeRelayHost): void {
    const presented = relay.openBearers.filter((bearer) => bearer !== "");
    expect(presented).toEqual([SIGN_IN]);
  }

  /**
   * The attach that waited went on: it minted its grant after the answer, and
   * its open was read. A sign-in open is that attach's own, since no earlier
   * attempt could carry one; a probe is told by the host token it presents.
   */
  async function untilNextAttemptOpened(
    run: {
      readonly relay: FakeRelayHost;
      readonly mints: {
        readonly tokens: readonly string[];
        readonly atAnswer: number | null;
      };
    },
    opening: "probe" | "sign-in",
  ): Promise<void> {
    await until(() => {
      const { atAnswer, tokens } = run.mints;
      expect(atAnswer).not.toBeNull();
      const next = tokens[atAnswer ?? 0];
      expect(next).toBeDefined();
      if (opening === "probe") expect(run.relay.openGrants).toContain(next);
      else expect(run.relay.openBearers).toContain(SIGN_IN);
    });
  }

  /** The window is visible, and `visibilitychange` has not reached the directory's listener yet. */
  function showWithoutNotifying(): void {
    Object.defineProperty(document, "visibilityState", {
      configurable: true,
      get: () => "visible",
    });
    Object.defineProperty(document, "hidden", {
      configurable: true,
      get: () => false,
    });
  }

  it("waits for the read the listener started, and sends no sign-in once it commits a team row, though the window is visible again", async () => {
    const run = await startWithDirectory("push");
    skipPushWhileHidden(run);
    // The window shows: the listener acts on the skipped push, and its read is
    // still in flight when the attach begins.
    __setBrowserDocumentHiddenForTests(false);
    await until(() => expect(run.reads()).toBe(2));
    run.call(confirmRowWhenHidden(() => run.directory));
    const parked = await attachParkedOnConfirmation(run);
    await holdAcrossClockTurn(run, parked);

    expect(run.reads()).toBe(2);
    run.answerRead({ kind: "hosts", entries: [run.rowOwnedBy(TEAM)] });
    await untilNextAttemptOpened(run, "probe");
    expectOnlyProbes(run.relay);
  }, 20_000);

  it("does not send the sign-in after a retry when the confirmation returns a team row", async () => {
    const run = await startWithDirectory("push");
    skipPushWhileHidden(run);
    run.relay.stallOpenIndex = 0;
    run.call(confirmRowWhenHidden(() => run.directory));
    await until(() => expect(run.relay.openBearers.length).toBeGreaterThan(0));
    // The relay holds its answer to the first open past the time the open
    // waits for it, so the attach retries the host-only token's open.
    await vi.advanceTimersByTimeAsync(SESSION_OPEN_ACK_TIMEOUT_MS);
    const parked = await attachParkedOnConfirmation(run);
    // The stalled open's attach and its retry both minted before the attach parked.
    expect(parked.mints).toBeGreaterThan(1);
    // Wait for the relay to finish with the stalled open; the retry may already have closed its connection.
    await run.relay.releaseStalledOpens();
    await holdAcrossClockTurn(run, parked);

    run.answerRead({ kind: "hosts", entries: [run.rowOwnedBy(TEAM)] });
    await untilNextAttemptOpened(run, "probe");
    expectOnlyProbes(run.relay);
  }, 20_000);

  it("starts the one read itself when the window is visible but the listener has not yet run, and waits for it", async () => {
    const run = await startWithDirectory("push");
    skipPushWhileHidden(run);
    // Visible, with the push still skipped and no read: the listener has not run.
    showWithoutNotifying();
    run.call(confirmRowWhenHidden(() => run.directory));
    await untilAfterBackoff(run.confirmation, () =>
      expect(run.reads()).toBe(2),
    );
    const parked = await attachParkedOnConfirmation(run);
    await holdAcrossClockTurn(run, parked);

    run.answerRead({ kind: "hosts", entries: [run.rowOwnedBy(TEAM)] });
    await untilNextAttemptOpened(run, "probe");
    expectOnlyProbes(run.relay);
  }, 20_000);

  it("follows a read that started before its confirmation with one more read, after it and never beside it, and sends the sign-in once that one answers", async () => {
    const run = await startWithDirectory("push");
    skipPushWhileHidden(run);
    const running = run.directory.refresh();
    await until(() => expect(run.reads()).toBe(2));
    run.call(confirmRowWhenHidden(() => run.directory));
    const parked = await attachParkedOnConfirmation(run);
    // The running read began before this confirmation: it cannot answer it,
    // and no second read starts beside it.
    await holdAcrossClockTurn(run, parked);
    expect(run.reads()).toBe(2);

    run.answerRead({
      kind: "hosts",
      entries: [run.rowOwnedBy({ kind: "user", id: USER_ID })],
    });
    await running;
    // The one that follows starts after it settled; the sign-in still waits.
    await until(() => expect(run.reads()).toBe(3));
    expect(run.confirmation.answered).toBe(0);
    expectStillParked(run, parked);
    expectOnlyProbes(run.relay);
    run.answerRead({
      kind: "hosts",
      entries: [run.rowOwnedBy({ kind: "user", id: USER_ID })],
    });
    await untilNextAttemptOpened(run, "sign-in");
    signInSentOnce(run.relay);
    expect(run.reads()).toBe(3);
    // The sign-in went out after the follow-up read settled, never before it.
    expectInOrder(run.events, [
      "read 2 answered",
      "read 3 asked",
      "read 3 answered",
      "sign-in open",
    ]);
  }, 20_000);

  it("joins a read that started after its confirmation began, and starts no extra one", async () => {
    const run = await startWithDirectory("push");
    skipPushWhileHidden(run);
    run.call(confirmRowWhenHidden(() => run.directory));
    await untilAfterBackoff(run.confirmation, () =>
      expect(run.reads()).toBe(2),
    );
    const parked = await attachParkedOnConfirmation(run);
    await holdAcrossClockTurn(run, parked);
    // Another reader asks while the confirmation's own read runs.
    const refreshing = run.directory.refresh();
    expect(run.reads()).toBe(2);

    run.answerRead({
      kind: "hosts",
      entries: [run.rowOwnedBy({ kind: "user", id: USER_ID })],
    });
    await refreshing;
    await untilNextAttemptOpened(run, "sign-in");
    signInSentOnce(run.relay);
    expect(run.reads()).toBe(2);
    expectInOrder(run.events, ["read 2 answered", "sign-in open"]);
  }, 20_000);

  it("returns at once, reading nothing, in a visible window with no push skipped", async () => {
    const run = await startWithDirectory("push");
    run.call(confirmRowWhenHidden(() => run.directory));

    // Only the backoff needs fake time. Advancing it while the relay decodes
    // the sign-in can expire the open and cause an extra confirmation.
    await untilAfterBackoff(run.confirmation, () =>
      expect(run.confirmation.answered).toBeGreaterThan(0),
    );
    await untilNextAttemptOpened(run, "sign-in");
    signInSentOnce(run.relay);
    // The sign-in followed a host-only token's probe, and a confirmation that
    // answered without a read.
    expect(run.relay.openBearers).toContain("");
    expect(run.confirmation.answered).toBe(1);
    expect(run.reads()).toBe(1);
  }, 20_000);

  it("waits for the show's poll read, in a window with no shell push, and sends no sign-in once it commits a team row", async () => {
    const run = await startWithDirectory("poll");
    // The hidden span is a mark at both edges; showing the window starts the
    // poll's read, which is in flight when the attach begins.
    __setBrowserDocumentHiddenForTests(true);
    __setBrowserDocumentHiddenForTests(false);
    await until(() => expect(run.reads()).toBe(2));
    run.call(confirmRowWhenHidden(() => run.directory));
    const parked = await attachParkedOnConfirmation(run);
    await holdAcrossClockTurn(run, parked);

    expect(run.reads()).toBe(2);
    run.answerRead({ kind: "hosts", entries: [run.rowOwnedBy(TEAM)] });
    await untilNextAttemptOpened(run, "probe");
    expectOnlyProbes(run.relay);
  }, 20_000);

  it.each([
    { name: "fails", pastCeiling: false },
    { name: "does not answer within its ceiling", pastCeiling: true },
  ])(
    "keeps the row last confirmed, and sends the sign-in, when the read $name",
    async ({ pastCeiling }) => {
      const run = await startWithDirectory("push");
      skipPushWhileHidden(run);
      run.call(confirmRowWhenHidden(() => run.directory));
      await untilAfterBackoff(run.confirmation, () =>
        expect(run.reads()).toBe(2),
      );
      const parked = await attachParkedOnConfirmation(run);
      if (pastCeiling) {
        // A millisecond short of the ceiling, measured from the confirmation's
        // own start, the attach is still parked.
        const ceilingAt = run.confirmation.askedAt + ROW_CONFIRM_CEILING_MS;
        await vi.advanceTimersByTimeAsync(ceilingAt - 1 - performance.now());
        expect(run.confirmation.answered).toBe(0);
        expectStillParked(run, parked);
        run.events.push("ceiling passed");
        await vi.advanceTimersByTimeAsync(1);
      } else {
        run.answerRead({ kind: "failed" });
      }

      await untilNextAttemptOpened(run, "sign-in");
      signInSentOnce(run.relay);
      expect(hostDoorStateFor(run.hostId)).toBeNull();
      if (pastCeiling) {
        // Only the ceiling released the attach: the read never answered.
        expectInOrder(run.events, [
          "read 2 asked",
          "ceiling passed",
          "sign-in open",
        ]);
        expect(run.events).not.toContain("read 2 answered");
      } else {
        expectInOrder(run.events, ["read 2 answered", "sign-in open"]);
      }
    },
    20_000,
  );

  it("lists the nobody-signed-in capability on the open the runtime messenger's remote session sends", async () => {
    const run = await startWithDirectory("push");

    run.call(() => Promise.resolve(true));

    await until(() => expect(run.relay.openCapabilities).not.toHaveLength(0));
    expect(run.relay.openCapabilities[0]).toEqual(
      expect.arrayContaining([CLIENT_CAPABILITY_NOBODY_SIGNED_IN_V1]),
    );
  });

  it("lists the profile-refusal-codes capability on the open the runtime messenger's remote session sends", async () => {
    const run = await startWithDirectory("push");

    run.call(() => Promise.resolve(true));

    await until(() => expect(run.relay.openCapabilities).not.toHaveLength(0));
    expect(run.relay.openCapabilities[0]).toEqual(
      expect.arrayContaining([CLIENT_CAPABILITY_PROFILE_REFUSAL_CODES_V1]),
    );
  });
});
