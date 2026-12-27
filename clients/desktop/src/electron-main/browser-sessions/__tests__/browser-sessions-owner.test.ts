import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
vi.mock(
  "@traycer-clients/shared/host-client/minimum-host-version",
  async (importOriginal) => {
    const actual =
      await importOriginal<
        typeof import("@traycer-clients/shared/host-client/minimum-host-version")
      >();
    return { ...actual, MINIMUM_HOST_VERSION: "2.0.0" };
  },
);

import type {
  BrowserPrimaryProfileDelta,
  BrowserSessionsServerFrame,
  BrowserStorageState,
} from "@traycer/protocol/host/browser/contracts";
import type {
  BrowserSessionsStreamEventEnvelope,
  BrowserViewNativeTabCapability,
  BrowserViewNativeTabStatusChange,
} from "@traycer-clients/shared/platform/browser-view";
import type { HostDirectoryEntry } from "@traycer-clients/shared/host-client/host-directory";
import type { HostOwnerPrincipal } from "@traycer/protocol/host/host-status";
import {
  hostListItemToDirectoryEntry,
  isRemoteHostDirectoryEntry,
  type HostListFetchResult,
  type RemoteHostDirectoryEntry,
} from "@traycer-clients/shared/host-client/remote-fetcher";
import { log } from "../../app/logger";
import { createBrowserSessionsHostDirectory } from "../browser-sessions-transport";
import {
  BrowserSessionsRegistry,
  FINAL_PRIMARY_PROFILE_FLUSH_TIMEOUT_MS,
} from "../browser-sessions-owner";
import {
  isSiteJustUsed,
  noteSiteUsed,
} from "../../browser-view/storage/site-use";
import type {
  BrowserSessionsNativeCapturePort,
  BrowserSessionsTabPort,
} from "../browser-sessions-electron-tabs";
import {
  createRegistryHarness,
  hostListResultForOwner,
  LOCAL_HOST_ENTRY,
  type FakeStreamSession,
  type RegistryHarness,
} from "./browser-sessions-stream-fixture";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { credentialAccountHash } from "@traycer/protocol/config/credentials-wal";
import {
  BROWSER_FORGET_LEDGER_MAX_DOMAINS,
  browserForgetLedgerSchema,
  type BrowserForgetLedger,
} from "@traycer/protocol/host/browser/contracts";
import {
  keepLegacyBrowserForgetsIn,
  legacyForgetsForHost,
  recordLegacyForgetAck,
  retireLegacyBrowserJarOnce,
  selectLegacyForgetsAccount,
} from "../../browser-view/storage/browser-legacy-jar";
import { browserCookieValueDigest } from "@traycer/protocol/host/browser/cookie-value-digest";
import {
  BROWSER_COOKIE_DELTA_WINDOW_MS,
  BROWSER_COOKIE_REMOVAL_GRACE_MS,
  BrowserCookieChangeObserver,
} from "../../browser-view/storage/browser-cookie-change-observer";
import {
  FakeCookieChangeSource,
  makeCookie,
  makeSessionCookie,
} from "../../browser-view/storage/__tests__/cookie-jar-fixture";

/**
 * The jar plane in the main process (browser-security-hardening H10).
 *
 * What these pin is WHICH PROCESS each frame is handled in, so every arm below
 * checks two things at once: that main did the work, and that the renderer was
 * told nothing about it. The renderer's whole view of this stream is the
 * `emit` recorder - if a cookie can reach a renderer at all, it reaches it
 * there.
 */

vi.mock("../../app/logger", () => ({
  log: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
  describeLogError: (error: unknown) => String(error),
  isDebugEnabled: () => false,
  sanitizeLogFields: (fields: Record<string, unknown>) => fields,
}));
vi.mock("electron", () => ({
  app: { getPath: () => "/tmp/traycer-desktop-test" },
}));
vi.mock("../../browser-view/browser-session", () => ({
  clearLegacyBrowserViewJar: () => Promise.resolve(),
}));

const OPEN_REQUEST = {
  scope: { kind: "epic", epicId: "epic-1" } as const,
  hostId: "host-1",
  identityKey: "identity-1",
};

const SEED: BrowserStorageState = {
  cookies: [
    {
      name: "session",
      value: "s3cret",
      domain: ".example.com",
      path: "/",
      expires: 4102444800,
      httpOnly: true,
      secure: true,
      sameSite: "Lax",
      partitionKey: null,
    },
  ],
  origins: [],
};

function snapshotFrame(): BrowserSessionsServerFrame {
  return { kind: "snapshot", hasBinaryPayload: false, sessions: [] };
}

function desktopIdentityChallenge(
  requestId: string,
): BrowserSessionsServerFrame {
  return {
    kind: "desktopIdentityChallenge",
    hasBinaryPayload: false,
    requestId,
    nonce: "bm9uY2U=",
  };
}

function emitLegacyIdentityChallenge(
  session: FakeStreamSession,
  requestId: string,
): void {
  session.negotiatedSchemaVersion = { major: 2, minor: 7 };
  session.emit(desktopIdentityChallenge(requestId), null);
}

function emitHybridIdentityChallenge(
  session: FakeStreamSession,
  requestId: string,
): void {
  session.negotiatedSchemaVersion = { major: 2, minor: 8 };
  session.emit(
    {
      kind: "desktopIdentityHybridChallenge",
      hasBinaryPayload: false,
      requestId,
      nonce: "bm9uY2U=",
    },
    null,
  );
}

function deferred<T>() {
  const controls: {
    resolve: (value: T) => void;
    reject: (cause: unknown) => void;
  } = {
    resolve: () => undefined,
    reject: () => undefined,
  };
  const promise = new Promise<T>((resolve, reject) => {
    controls.resolve = resolve;
    controls.reject = reject;
  });
  return {
    promise,
    resolve: (value: T) => controls.resolve(value),
    reject: (cause: unknown) => controls.reject(cause),
  };
}

const DESKTOP_IDENTITY_FIXTURE = {
  publicKey: "fixture-public-key",
  keystoreId: "fixture-keystore-id",
  signature: "fixture-signature",
  jarEligible: true,
};

const HYBRID_DESKTOP_IDENTITY_FIXTURE = {
  ...DESKTOP_IDENTITY_FIXTURE,
  mlDsaPublicKey: Buffer.alloc(1952, 0x11).toString("base64"),
  mlDsaSignature: Buffer.alloc(3309, 0x22).toString("base64"),
};

function observedProfileFrame(): BrowserSessionsServerFrame {
  return {
    kind: "primaryProfileObserved",
    hasBinaryPayload: false,
    domain: "example.com",
    cookies: SEED.cookies,
  };
}

const PERSONAL_OWNER: HostOwnerPrincipal = { kind: "user", id: "user-1" };
const TEAM_OWNER: HostOwnerPrincipal = {
  kind: "team",
  id: "team-1",
  name: "Team One",
};

function createTabFrame(): BrowserSessionsServerFrame {
  return {
    kind: "createElectronTab",
    hasBinaryPayload: false,
    requestId: "create-1",
    sessionId: "session-1",
    tabId: "tab-1",
    requestedUrl: "https://example.com/",
    reason: "session-bootstrap",
    profile: "primary",
    seedStorageState: SEED,
  };
}

/** Opens one stream and drives it to `open` with its snapshot delivered. */
async function openLiveStream(
  harness: RegistryHarness,
  registry: BrowserSessionsRegistry,
  windowId: string,
): Promise<FakeStreamSession> {
  return openLiveStreamForHost(
    harness,
    registry,
    windowId,
    OPEN_REQUEST.hostId,
  );
}

async function openLiveStreamForHost(
  harness: RegistryHarness,
  registry: BrowserSessionsRegistry,
  windowId: string,
  hostId: string,
): Promise<FakeStreamSession> {
  registry.open(windowId, { ...OPEN_REQUEST, hostId });
  // The directory read is a promise, so the subscription exists a microtask
  // after `open` returns.
  await Promise.resolve();
  await Promise.resolve();
  const client = harness.clients[harness.clients.length - 1];
  if (client === undefined) throw new Error("no transport was opened");
  const session = client.sessions[0];
  if (session === undefined) throw new Error("no stream was subscribed");
  session.emitStatus("open");
  session.emit(snapshotFrame(), null);
  return session;
}

function renderedFrameKinds(
  emitted: ReadonlyArray<{
    readonly envelope: BrowserSessionsStreamEventEnvelope;
  }>,
): readonly string[] {
  return emitted
    .map((entry) => entry.envelope.event)
    .filter((event) => event.kind === "frame")
    .map((event) => event.frame.kind);
}

/** The directory read, plus the attach it schedules behind it. */
async function settle(): Promise<void> {
  await Promise.resolve();
  await Promise.resolve();
}

function lifecycles(
  emitted: ReadonlyArray<{
    readonly envelope: BrowserSessionsStreamEventEnvelope;
  }>,
): readonly string[] {
  return emitted
    .map((entry) => entry.envelope.event)
    .filter((event) => event.kind === "status")
    .map((event) => event.lifecycle);
}

/** One native-manager status report for the guest `createTabFrame` births. */
function tabStatus(viewed: boolean): BrowserViewNativeTabStatusChange {
  return {
    hostId: "host-1",
    sessionId: "session-1",
    tabId: "tab-1",
    registrationId: "registration-1",
    url: "https://example.com/",
    title: "Example",
    status: "ready",
    reason: null,
    canGoBack: false,
    canGoForward: false,
    zoomPercent: 100,
    navigationAttempt: 0,
    viewed,
    userActivated: false,
  };
}

describe("the browser.sessions jar plane lives in main", () => {
  let harness: RegistryHarness;
  let registry: BrowserSessionsRegistry;

  beforeEach(() => {
    vi.mocked(log.warn).mockClear();
    harness = createRegistryHarness();
    registry = new BrowserSessionsRegistry(harness.deps);
  });

  it("answers a capture request in main and shows the renderer nothing", async () => {
    const session = await openLiveStream(harness, registry, "window-1");

    session.emit(
      {
        kind: "capturePrimaryProfile",
        hasBinaryPayload: false,
        requestId: "capture-1",
        standing: false,
      },
      null,
    );
    await Promise.resolve();
    await Promise.resolve();

    expect(harness.jar.captures).toBe(1);
    const captured = session.framesOfKind("primaryProfileCaptured");
    expect(captured).toHaveLength(1);
    expect(captured[0]?.status).toBe("captured");
    // The renderer saw the snapshot and NOT the capture request, its answer,
    // or the storage state that answer carries.
    expect(renderedFrameKinds(harness.emitted)).toEqual(["snapshot"]);
  });

  it("routes resetNativeInput through the owner before the next CDP request", async () => {
    registry.dispose();
    const operations: string[] = [];
    const resets: BrowserViewNativeTabCapability[] = [];
    const tabs: BrowserSessionsTabPort = {
      ...harness.tabs.port,
      dispatchElectronTabCdp: (input) => {
        operations.push("cdpRequest");
        return harness.tabs.port.dispatchElectronTabCdp(input);
      },
    };
    const nativeCapture: BrowserSessionsNativeCapturePort = {
      createNativeCaptureSource: () => null,
      onNativeTabDialog: () => () => undefined,
      onNativeTabTakeover: () => () => undefined,
      setNativeTabDialogOwner: () => undefined,
      answerNativeTabDialog: () => false,
      resetNativeTabInput: (capability) => {
        operations.push("resetNativeInput");
        resets.push(capability);
      },
    };
    registry = new BrowserSessionsRegistry({
      ...harness.deps,
      tabs,
      nativeCapture,
    });
    const session = await openLiveStream(harness, registry, "window-1");
    session.negotiatedSchemaVersion = { major: 2, minor: 3 };
    session.emit(createTabFrame(), null);
    await vi.waitFor(() => {
      expect(
        session.framesOfKind("nativeCaptureBindingCapability"),
      ).toHaveLength(1);
    });
    session.emit(
      {
        kind: "electronTabAccepted",
        hasBinaryPayload: false,
        requestId: "create-1",
        sessionId: "session-1",
        tabId: "tab-1",
        registrationId: "registration-1",
      },
      null,
    );
    await vi.waitFor(() => expect(harness.tabs.accepted).toHaveLength(1));

    const resetFrame = {
      kind: "resetNativeInput",
      hasBinaryPayload: false,
      sessionId: "session-1",
      tabId: "tab-1",
      registrationId: "registration-1",
    } satisfies BrowserSessionsServerFrame;
    const cdpFrame = {
      kind: "cdpRequest",
      hasBinaryPayload: false,
      requestId: "cdp-after-reset",
      tabId: "tab-1",
      registrationId: "registration-1",
      target: { kind: "root" },
      command: { kind: "cdpGetFrameTree" },
    } satisfies BrowserSessionsServerFrame;
    session.emit(resetFrame, null);
    session.emit(cdpFrame, null);

    await vi.waitFor(() => {
      expect(session.framesOfKind("cdpResult")).toHaveLength(1);
    });
    expect(resets).toEqual([
      {
        hostId: "host-1",
        sessionId: "session-1",
        tabId: "tab-1",
        registrationId: "registration-1",
      },
    ]);
    expect(operations).toEqual(["resetNativeInput", "cdpRequest"]);
    registry.dispose();
  });

  it("forwards sendsFingerPairs from the stream client's negotiated version to CDP dispatch", async () => {
    const session = await openLiveStream(harness, registry, "window-1");
    session.emit(createTabFrame(), null);
    await vi.waitFor(() => expect(harness.tabs.ensured).toHaveLength(1));

    const request = (requestId: string): BrowserSessionsServerFrame => ({
      kind: "cdpRequest",
      hasBinaryPayload: false,
      requestId,
      tabId: "tab-1",
      registrationId: "registration-1",
      target: { kind: "root" },
      command: { kind: "cdpGetFrameTree" },
    });

    session.emit(request("cdp-unnegotiated"), null);
    session.negotiatedSchemaVersion = { major: 2, minor: 12 };
    session.emit(request("cdp-212"), null);
    session.negotiatedSchemaVersion = { major: 2, minor: 13 };
    session.emit(request("cdp-213"), null);

    await vi.waitFor(() => expect(harness.tabs.cdp).toHaveLength(3));
    expect(harness.tabs.cdp).toEqual([
      { tabId: "tab-1", sendsFingerPairs: false },
      { tabId: "tab-1", sendsFingerPairs: false },
      { tabId: "tab-1", sendsFingerPairs: true },
    ]);
  });

  it("keeps a STANDING capture request instead of answering it", async () => {
    const session = await openLiveStream(harness, registry, "window-1");

    session.emit(
      {
        kind: "capturePrimaryProfile",
        hasBinaryPayload: false,
        requestId: "standing-1",
        standing: true,
      },
      null,
    );
    await Promise.resolve();
    await Promise.resolve();

    // "Capture nothing now, keep this id" (H02): reading the jar here would be
    // a whole-jar read nobody asked for, and the answer would be refused.
    expect(harness.jar.captures).toBe(0);
    expect(session.framesOfKind("primaryProfileCaptured")).toHaveLength(0);
  });

  it("quotes the standing id on the quit flush, and sends nothing without one", async () => {
    const session = await openLiveStream(harness, registry, "window-1");

    // No standing id yet: this host has not authorized the jar plane for this
    // connection, so a capture would be dropped there anyway.
    await registry.captureFinalPrimaryProfiles("window-1");
    expect(harness.jar.captures).toBe(0);
    expect(session.framesOfKind("primaryProfileCaptured")).toHaveLength(0);

    session.emit(
      {
        kind: "capturePrimaryProfile",
        hasBinaryPayload: false,
        requestId: "standing-1",
        standing: true,
      },
      null,
    );
    const flushed = registry.captureFinalPrimaryProfiles("window-1");
    await Promise.resolve();
    await Promise.resolve();
    await Promise.resolve();

    const captured = session.framesOfKind("primaryProfileCaptured");
    expect(captured).toHaveLength(1);
    // The standing id, never a client-minted one - the host refuses a capture
    // that answers neither it nor an outstanding request.
    expect(captured[0]?.requestId).toBe("standing-1");
    session.emit(
      {
        kind: "primaryProfileCaptureAck",
        hasBinaryPayload: false,
        requestId: "standing-1",
      },
      null,
    );
    await flushed;
  });

  it("drops the standing id with the connection, so a reconnect must be re-issued one", async () => {
    const session = await openLiveStream(harness, registry, "window-1");
    session.emit(
      {
        kind: "capturePrimaryProfile",
        hasBinaryPayload: false,
        requestId: "standing-1",
        standing: true,
      },
      null,
    );

    session.emitStatus("reconnecting");
    session.emitStatus("open");
    await registry.captureFinalPrimaryProfiles("window-1");

    // A new incarnation has been issued nothing, and quoting the retired id
    // would answer a request this connection never received.
    expect(session.framesOfKind("primaryProfileCaptured")).toHaveLength(0);
  });

  describe("while the host holds the stream", () => {
    const standingCapture = {
      kind: "capturePrimaryProfile",
      hasBinaryPayload: false,
      requestId: "standing-1",
      standing: true,
    } as const;
    const ledgerAck = {
      kind: "primaryProfileForgetLedgerAck",
      hasBinaryPayload: false,
      revision: 4,
    } as const;

    it("keeps the incarnation, its digest ledger and the standing capture id across a held drop and a continued open", async () => {
      harness.jar.ledger = { forgetAllAt: null, domains: [], revision: 4 };
      const session = await openLiveStream(harness, registry, "window-1");
      session.emit(standingCapture, null);

      session.emitContinuityStatus("reconnecting", "held");
      session.emitContinuityStatus("open", "continued");

      // No new incarnation: nothing released and no second readiness.
      expect(harness.jar.releasedConnectionIds).toEqual([]);
      expect(session.framesOfKind("electronTabLifecycleReady")).toHaveLength(1);
      // The ack is priced against the digest this same connection was sent.
      session.emit(ledgerAck, null);
      expect(harness.jar.acks[0]?.sentRevision).toBe(4);
      // The standing capture request is still the one to quote.
      const flushed = registry.captureFinalPrimaryProfiles("window-1");
      await settle();
      await settle();
      expect(session.framesOfKind("primaryProfileCaptured")[0]?.requestId).toBe(
        "standing-1",
      );
      session.emit(
        {
          kind: "primaryProfileCaptureAck",
          hasBinaryPayload: false,
          requestId: "standing-1",
        },
        null,
      );
      await flushed;
    });

    it("queues a forget that lands while the stream is held right away, and a continued open does not send it again", async () => {
      harness.jar.ledger = { forgetAllAt: null, domains: [], revision: 4 };
      const session = await openLiveStream(harness, registry, "window-1");

      session.emitContinuityStatus("reconnecting", "held");
      harness.jar.ledger = { forgetAllAt: 99, domains: [], revision: 9 };
      harness.jar.emitLedgerChange();

      const digests = (): readonly unknown[] =>
        session
          .framesOfKind("primaryProfileForgetLedger")
          .map((frame) => frame.revision);
      expect(digests().at(-1)).toBe(9);
      const sent = digests().length;

      session.emitContinuityStatus("open", "continued");
      expect(digests()).toHaveLength(sent);
    });

    it("tells the renderer the continuity of each status it projects", async () => {
      const session = await openLiveStream(harness, registry, "window-1");

      session.emitContinuityStatus("reconnecting", "held");
      session.emitContinuityStatus("open", "continued");
      session.emitContinuityStatus("reconnecting", null);

      const statuses = harness.emitted
        .map((entry) => entry.envelope.event)
        .filter((event) => event.kind === "status")
        .map((event) => [event.lifecycle, event.continuity]);
      expect(statuses.slice(-3)).toEqual([
        ["reconnecting", "held"],
        ["live", "continued"],
        ["reconnecting", null],
      ]);
    });

    describe("a cookie delta", () => {
      const heldDelta = (issuedAt: number): BrowserPrimaryProfileDelta => ({
        domain: "example.com",
        cookies: SEED.cookies,
        removedKeys: [],
        issuedAt,
      });

      it("reaches a lifecycle-ready stream once while it is held, and a continued open adds no duplicate", async () => {
        const session = await openLiveStream(harness, registry, "window-1");

        session.emitContinuityStatus("reconnecting", "held");
        harness.jar.emitDelta(heldDelta(1));
        expect(session.framesOfKind("primaryProfileDelta")).toHaveLength(1);

        session.emitContinuityStatus("open", "continued");
        expect(session.framesOfKind("primaryProfileDelta")).toHaveLength(1);

        harness.jar.emitDelta(heldDelta(2));
        expect(session.framesOfKind("primaryProfileDelta")).toHaveLength(2);
      });

      it("is dropped once the hold ends, until the next open has a snapshot and lifecycle readiness", async () => {
        const session = await openLiveStream(harness, registry, "window-1");

        session.emitContinuityStatus("reconnecting", "held");
        session.emitContinuityStatus("reconnecting", null);
        session.emitContinuityStatus("open", null);
        harness.jar.emitDelta(heldDelta(1));
        expect(session.framesOfKind("primaryProfileDelta")).toHaveLength(0);

        session.emit(snapshotFrame(), null);
        harness.jar.emitDelta(heldDelta(2));
        expect(session.framesOfKind("primaryProfileDelta")).toHaveLength(1);
      });

      it("never reaches a held stream that was not lifecycle-ready", async () => {
        harness.localHostId = null;
        const session = await openLiveStream(harness, registry, "window-1");
        expect(session.sentFrames).toEqual([]);

        session.emitContinuityStatus("reconnecting", "held");
        harness.jar.emitDelta(heldDelta(1));

        expect(session.framesOfKind("primaryProfileDelta")).toHaveLength(0);
      });
    });

    describe("a held import", () => {
      const standing = {
        kind: "capturePrimaryProfile",
        hasBinaryPayload: false,
        requestId: "standing-1",
        standing: true,
      } as const;
      const captureAck = {
        kind: "primaryProfileCaptureAck",
        hasBinaryPayload: false,
        requestId: "standing-1",
      } as const;
      const turns = async (): Promise<void> => {
        for (let tick = 0; tick < 8; tick += 1) await Promise.resolve();
      };

      it("sends the forget digest before the captured jar, and counts the host only on the ack after the continued open", async () => {
        harness.jar.ledger = { forgetAllAt: null, domains: [], revision: 4 };
        const session = await openLiveStream(harness, registry, "window-1");
        session.emit(standing, null);
        const sentBefore = session.sentFrames.length;

        session.emitContinuityStatus("reconnecting", "held");
        harness.jar.ledger = { forgetAllAt: 99, domains: [], revision: 9 };
        harness.jar.emitLedgerChange();
        const pushed = registry.capturePrimaryProfileOnEveryHost([]);
        let counted: number | null = null;
        void pushed.then((count) => {
          counted = count;
        });
        await turns();

        expect(session.sentFrames.slice(sentBefore).map((f) => f.kind)).toEqual(
          ["primaryProfileForgetLedger", "primaryProfileCaptured"],
        );
        // Queued is not delivered: no ack has come, so no host is counted.
        expect(counted).toBeNull();

        session.emitContinuityStatus("open", "continued");
        await turns();
        expect(counted).toBeNull();

        session.emit(captureAck, null);
        expect(await pushed).toBe(1);
      });

      it("does not let the late ack of a capture queued while held satisfy the next capture", async () => {
        vi.useFakeTimers();
        try {
          const session = await openLiveStream(harness, registry, "window-1");
          session.emit(standing, null);

          session.emitContinuityStatus("reconnecting", "held");
          const firstPushed = registry.capturePrimaryProfileOnEveryHost([]);
          await turns();
          expect(session.framesOfKind("primaryProfileCaptured")).toHaveLength(
            1,
          );
          await vi.advanceTimersByTimeAsync(
            FINAL_PRIMARY_PROFILE_FLUSH_TIMEOUT_MS,
          );
          expect(await firstPushed).toBe(0);

          session.emitContinuityStatus("open", "continued");
          const secondPushed = registry.capturePrimaryProfileOnEveryHost([]);
          await turns();
          expect(session.framesOfKind("primaryProfileCaptured")).toHaveLength(
            2,
          );
          let secondSettled = false;
          void secondPushed.then(() => {
            secondSettled = true;
          });

          // The late ack belongs to the timed-out held capture.
          session.emit(captureAck, null);
          await turns();
          expect(secondSettled).toBe(false);

          session.emit(captureAck, null);
          expect(await secondPushed).toBe(1);
        } finally {
          vi.useRealTimers();
        }
      });

      it("counts no host for a capture queued while held once the hold ends", async () => {
        const session = await openLiveStream(harness, registry, "window-1");
        session.emit(standing, null);

        session.emitContinuityStatus("reconnecting", "held");
        const pushed = registry.capturePrimaryProfileOnEveryHost([]);
        await turns();
        expect(session.framesOfKind("primaryProfileCaptured")).toHaveLength(1);

        session.emitContinuityStatus("reconnecting", null);
        session.emitContinuityStatus("open", null);
        // The standing authorization went with the incarnation: this ack
        // answers nothing the new connection was sent.
        session.emit(captureAck, null);

        expect(await pushed).toBe(0);
        const again = registry.capturePrimaryProfileOnEveryHost([]);
        await turns();
        expect(session.framesOfKind("primaryProfileCaptured")).toHaveLength(1);
        expect(await again).toBe(0);
      });
    });

    it("keeps the acked stream as the delta carrier through a held drop", async () => {
      const a = await openLiveStream(harness, registry, "window-a");
      const b = await openLiveStream(harness, registry, "window-b");
      a.emit(ledgerAck, null);

      a.emitContinuityStatus("reconnecting", "held");
      a.emitContinuityStatus("open", "continued");
      harness.jar.emitDelta({
        domain: "example.com",
        cookies: SEED.cookies,
        removedKeys: [],
        issuedAt: 1,
      });

      expect(a.framesOfKind("primaryProfileDelta")).toHaveLength(1);
      expect(b.framesOfKind("primaryProfileDelta")).toHaveLength(0);
    });

    it("keeps a pending native tab so its acceptance still binds after a continued open", async () => {
      const session = await openLiveStream(harness, registry, "window-1");
      session.emit(createTabFrame(), null);
      await settle();

      session.emitContinuityStatus("reconnecting", "held");
      session.emitContinuityStatus("open", "continued");
      session.emit(
        {
          kind: "electronTabAccepted",
          hasBinaryPayload: false,
          requestId: "create-1",
          sessionId: "session-1",
          tabId: "tab-1",
          registrationId: "registration-1",
        },
        null,
      );
      await settle();

      expect(harness.tabs.accepted).toHaveLength(1);
      expect(harness.tabs.released).toEqual([]);
    });

    it("retires the incarnation once the hold ends, so the next open starts a new cycle", async () => {
      harness.jar.ledger = { forgetAllAt: null, domains: [], revision: 4 };
      const session = await openLiveStream(harness, registry, "window-1");
      session.emit(standingCapture, null);
      session.emit(ledgerAck, null);
      const connectionId = harness.jar.acks[0]?.connectionId;
      session.emitContinuityStatus("reconnecting", "held");

      session.emitContinuityStatus("reconnecting", null);
      expect(harness.jar.releasedConnectionIds).toEqual([connectionId]);
      session.emitContinuityStatus("open", null);
      session.emit(ledgerAck, null);
      await registry.captureFinalPrimaryProfiles("window-1");

      expect(harness.jar.acks[1]?.sentRevision).toBe(0);
      expect(harness.jar.acks[1]?.connectionId).not.toBe(connectionId);
      expect(session.framesOfKind("primaryProfileCaptured")).toHaveLength(0);
    });
  });

  it("a host-issued capture waits for the jar barrier before reading", async () => {
    const session = await openLiveStream(harness, registry, "window-1");
    harness.jar.deferBarrier = true;

    session.emit(
      {
        kind: "capturePrimaryProfile",
        hasBinaryPayload: false,
        requestId: "capture-1",
        standing: false,
      },
      null,
    );
    await Promise.resolve();
    await Promise.resolve();
    await Promise.resolve();

    // The barrier is held open: the read has not even started, so nothing
    // left yet.
    expect(harness.jar.captures).toBe(0);
    expect(session.framesOfKind("primaryProfileCaptured")).toHaveLength(0);

    harness.jar.releaseBarrier();
    await Promise.resolve();
    await Promise.resolve();
    await Promise.resolve();

    expect(harness.jar.captures).toBe(1);
    const captured = session.framesOfKind("primaryProfileCaptured");
    expect(captured).toHaveLength(1);
    expect(captured[0]?.status).toBe("captured");
  });

  it("the desktop's own push does not wait for the barrier", async () => {
    const session = await openLiveStream(harness, registry, "window-1");
    session.emit(
      {
        kind: "capturePrimaryProfile",
        hasBinaryPayload: false,
        requestId: "standing-1",
        standing: true,
      },
      null,
    );

    harness.jar.deferBarrier = true;
    const pushed = registry.capturePrimaryProfileOnEveryHost([]);
    await Promise.resolve();
    await Promise.resolve();
    await Promise.resolve();

    // Main's own push quotes "now" ordering, which never awaits the barrier -
    // the read runs and the frame leaves while the barrier is still held.
    expect(harness.jar.captures).toBe(1);
    const captured = session.framesOfKind("primaryProfileCaptured");
    expect(captured).toHaveLength(1);

    session.emit(
      {
        kind: "primaryProfileCaptureAck",
        hasBinaryPayload: false,
        requestId: "standing-1",
      },
      null,
    );
    expect(await pushed).toBe(1);

    // Nothing left held for a later test in this file.
    harness.jar.releaseBarrier();
  });

  it("the final capture at close/quit skips the read when the barrier is still held past its shutdown budget, sending no frame", async () => {
    vi.useFakeTimers();
    try {
      const session = await openLiveStream(harness, registry, "window-1");
      session.emit(
        {
          kind: "capturePrimaryProfile",
          hasBinaryPayload: false,
          requestId: "standing-1",
          standing: true,
        },
        null,
      );

      harness.jar.deferBarrier = true;
      const flushed = registry.captureFinalPrimaryProfiles("window-1");
      await vi.advanceTimersByTimeAsync(FINAL_PRIMARY_PROFILE_FLUSH_TIMEOUT_MS);
      await flushed;

      // The barrier was still held past the shutdown budget: nothing was
      // read, so no frame left and no ack was ever awaited - shipping a
      // hybrid jar is exactly what the bounded wait exists to avoid.
      expect(harness.jar.captures).toBe(0);
      expect(harness.jar.boundedWaitTimeouts).toBe(1);
      expect(session.framesOfKind("primaryProfileCaptured")).toHaveLength(0);
    } finally {
      vi.useRealTimers();
      harness.jar.releaseBarrier();
    }
  });

  it("sends the final capture once the barrier releases, and still awaits its ack", async () => {
    const session = await openLiveStream(harness, registry, "window-1");
    session.emit(
      {
        kind: "capturePrimaryProfile",
        hasBinaryPayload: false,
        requestId: "standing-1",
        standing: true,
      },
      null,
    );

    harness.jar.deferBarrier = true;
    let settled = false;
    const flushed = registry
      .captureFinalPrimaryProfiles("window-1")
      .then(() => {
        settled = true;
      });
    await Promise.resolve();
    await Promise.resolve();
    await Promise.resolve();

    // The barrier is held open: the read has not even started.
    expect(harness.jar.captures).toBe(0);
    expect(session.framesOfKind("primaryProfileCaptured")).toHaveLength(0);
    expect(settled).toBe(false);

    harness.jar.releaseBarrier();
    // The bounded-wait promise resolves through an extra microtask hop (it
    // adopts `readPrimaryProfile()`'s own promise rather than settling with
    // a plain value), so the ack waiter needs a few more ticks to register
    // than the frame needs to leave.
    for (let tick = 0; tick < 8; tick += 1) {
      await Promise.resolve();
    }

    expect(harness.jar.captures).toBe(1);
    const captured = session.framesOfKind("primaryProfileCaptured");
    expect(captured).toHaveLength(1);
    // Sent, but not yet acked - the quit flush still waits for the host's
    // ack, not merely for the socket write.
    expect(settled).toBe(false);

    session.emit(
      {
        kind: "primaryProfileCaptureAck",
        hasBinaryPayload: false,
        requestId: "standing-1",
      },
      null,
    );
    await flushed;
    expect(settled).toBe(true);
  });

  it("gives the final capture's ack the REMAINDER of its one shared deadline, not a fresh budget once the barrier releases", async () => {
    vi.useFakeTimers();
    try {
      const session = await openLiveStream(harness, registry, "window-1");
      session.emit(
        {
          kind: "capturePrimaryProfile",
          hasBinaryPayload: false,
          requestId: "standing-1",
          standing: true,
        },
        null,
      );

      harness.jar.deferBarrier = true;
      let settled = false;
      const flushed = registry
        .captureFinalPrimaryProfiles("window-1")
        .then(() => {
          settled = true;
        });

      // 4 of the 5-second shutdown budget spent waiting on the barrier.
      await vi.advanceTimersByTimeAsync(4_000);
      expect(harness.jar.captures).toBe(0);
      expect(settled).toBe(false);

      harness.jar.releaseBarrier();
      // Same extra-hop reasoning as the sibling test above: the bounded-wait
      // promise adopts `readPrimaryProfile()`'s own promise, which costs a
      // few more microtask ticks than the frame needs to leave.
      for (let tick = 0; tick < 8; tick += 1) {
        await Promise.resolve();
      }

      expect(harness.jar.captures).toBe(1);
      expect(session.framesOfKind("primaryProfileCaptured")).toHaveLength(1);
      // Sent, but the ack has not arrived - and this budget is what is under
      // test, not a socket write.
      expect(settled).toBe(false);

      // ONE budget for the whole capture: only the second left of the
      // original five is what the ack gets, not a fresh
      // FINAL_PRIMARY_PROFILE_FLUSH_TIMEOUT_MS on top of the barrier wait it
      // just spent four of. Advancing by exactly that remainder is enough to
      // time the flush out with no ack ever sent.
      await vi.advanceTimersByTimeAsync(1_000);
      await flushed;
      expect(settled).toBe(true);
    } finally {
      vi.useRealTimers();
      harness.jar.releaseBarrier();
    }
  });

  it("the final capture's deadline expires while the jar read is still pending, sending no frame even once the read resolves late", async () => {
    vi.useFakeTimers();
    try {
      const session = await openLiveStream(harness, registry, "window-1");
      session.emit(
        {
          kind: "capturePrimaryProfile",
          hasBinaryPayload: false,
          requestId: "standing-1",
          standing: true,
        },
        null,
      );

      // No barrier held - the jar read itself is what stays outstanding past
      // the deadline.
      harness.jar.deferCaptures = true;
      const flushed = registry.captureFinalPrimaryProfiles("window-1");
      await vi.advanceTimersByTimeAsync(FINAL_PRIMARY_PROFILE_FLUSH_TIMEOUT_MS);
      await flushed;

      // The deadline passed with the read still in flight: the flush settled
      // on `not-sent` without waiting for it.
      expect(session.framesOfKind("primaryProfileCaptured")).toHaveLength(0);

      harness.jar.resolvePendingCapture();
      for (let tick = 0; tick < 8; tick += 1) {
        await Promise.resolve();
      }

      // The read finished AFTER the deadline: `stillWanted` now also requires
      // `!expired()`, so no frame was sent and no ack waiter was ever
      // registered to satisfy.
      expect(session.framesOfKind("primaryProfileCaptured")).toHaveLength(0);
      session.emit(
        {
          kind: "primaryProfileCaptureAck",
          hasBinaryPayload: false,
          requestId: "standing-1",
        },
        null,
      );
      // An ack emitted afterwards changes nothing - there was never a waiter
      // for it to satisfy.
      expect(session.framesOfKind("primaryProfileCaptured")).toHaveLength(0);
    } finally {
      vi.useRealTimers();
    }
  });

  it("the final capture's one deadline covers the barrier wait too: a jar read still pending when it expires sends no frame", async () => {
    vi.useFakeTimers();
    try {
      const session = await openLiveStream(harness, registry, "window-1");
      session.emit(
        {
          kind: "capturePrimaryProfile",
          hasBinaryPayload: false,
          requestId: "standing-1",
          standing: true,
        },
        null,
      );

      harness.jar.deferBarrier = true;
      const flushed = registry.captureFinalPrimaryProfiles("window-1");

      // 3 of the 5-second shutdown budget spent waiting on the barrier.
      await vi.advanceTimersByTimeAsync(3_000);
      expect(harness.jar.captures).toBe(0);

      // The barrier releases with 2 seconds of the deadline left, but the
      // read it starts stays pending.
      harness.jar.deferCaptures = true;
      harness.jar.releaseBarrier();
      await vi.advanceTimersByTimeAsync(2_000);
      await flushed;

      expect(harness.jar.captures).toBe(1);
      // No fresh budget was granted once the barrier released - the read was
      // still in flight when the ONE shared deadline ran out.
      expect(session.framesOfKind("primaryProfileCaptured")).toHaveLength(0);

      harness.jar.resolvePendingCapture();
      for (let tick = 0; tick < 8; tick += 1) {
        await Promise.resolve();
      }
      expect(session.framesOfKind("primaryProfileCaptured")).toHaveLength(0);
    } finally {
      vi.useRealTimers();
      harness.jar.releaseBarrier();
    }
  });

  it("the import's own push still reads and sends immediately while the barrier is deferred, unblocked by a final capture waiting on the same gate", async () => {
    const session = await openLiveStream(harness, registry, "window-1");
    session.emit(
      {
        kind: "capturePrimaryProfile",
        hasBinaryPayload: false,
        requestId: "standing-1",
        standing: true,
      },
      null,
    );

    harness.jar.deferBarrier = true;
    // The final capture is queued behind the barrier first ...
    const flushed = registry.captureFinalPrimaryProfiles("window-1");
    // ... and the import's own push arrives while it is still waiting.
    const pushed = registry.capturePrimaryProfileOnEveryHost([]);
    await Promise.resolve();
    await Promise.resolve();
    await Promise.resolve();

    // The push quotes "now" ordering, which never awaits the barrier: it
    // read and sent its frame while the final capture is still held open.
    expect(harness.jar.captures).toBe(1);
    const captured = session.framesOfKind("primaryProfileCaptured");
    expect(captured).toHaveLength(1);

    session.emit(
      {
        kind: "primaryProfileCaptureAck",
        hasBinaryPayload: false,
        requestId: "standing-1",
      },
      null,
    );
    expect(await pushed).toBe(1);

    // The final capture has still sent nothing - the push did not release it.
    expect(session.framesOfKind("primaryProfileCaptured")).toHaveLength(1);

    harness.jar.releaseBarrier();
    // Same extra-hop reasoning as the previous test: the bounded-wait
    // promise adopts `readPrimaryProfile()`'s promise, which costs one more
    // microtask tick than the frame needing to leave.
    for (let tick = 0; tick < 8; tick += 1) {
      await Promise.resolve();
    }

    expect(harness.jar.captures).toBe(2);
    expect(session.framesOfKind("primaryProfileCaptured")).toHaveLength(2);

    session.emit(
      {
        kind: "primaryProfileCaptureAck",
        hasBinaryPayload: false,
        requestId: "standing-1",
      },
      null,
    );
    await flushed;
  });

  it("hands the createElectronTab seed straight to the native manager, and the renderer only learns a tab exists", async () => {
    const session = await openLiveStream(harness, registry, "window-1");

    session.emit(createTabFrame(), null);
    await Promise.resolve();
    await Promise.resolve();
    await Promise.resolve();

    expect(harness.tabs.ensured).toHaveLength(1);
    // The seed reached the one validated write path with its provenance, and
    // never transited a renderer: the frame that carries it is not projected.
    expect(harness.tabs.ensured[0]?.input.seedStorageState).toEqual({
      ...SEED,
      forgetLedgerAcked: 0,
      primaryJar: {
        userId: "user-1",
        unansweredRemovalSites: null,
        unsentRemovalSites: [],
        removalGeneration: 0,
      },
      homePartition: null,
    });
    expect(harness.tabs.ensured[0]?.input.connectionId).not.toBeNull();
    expect(harness.tabs.ensured[0]?.windowId).toBe("window-1");
    expect(renderedFrameKinds(harness.emitted)).toEqual(["snapshot"]);
    expect(session.framesOfKind("electronTabProvisioned")).toHaveLength(1);
  });

  it("publishes a bound tab to the renderer by identity only", async () => {
    const session = await openLiveStream(harness, registry, "window-1");
    session.emit(createTabFrame(), null);
    await Promise.resolve();
    await Promise.resolve();
    await Promise.resolve();

    session.emit(
      {
        kind: "electronTabAccepted",
        hasBinaryPayload: false,
        requestId: "create-1",
        sessionId: "session-1",
        tabId: "tab-1",
        registrationId: "registration-1",
      },
      null,
    );
    await Promise.resolve();

    const bound = harness.emitted
      .map((entry) => entry.envelope.event)
      .find((event) => event.kind === "tabBound");
    expect(bound).toEqual({
      kind: "tabBound",
      capability: {
        hostId: "host-1",
        sessionId: "session-1",
        tabId: "tab-1",
        registrationId: "registration-1",
      },
    });
    expect(harness.tabs.accepted).toHaveLength(1);
  });

  it("signs a desktop identity challenge in main, with no IPC hop", async () => {
    const session = await openLiveStream(harness, registry, "window-1");
    session.negotiatedSchemaVersion = { major: 2, minor: 7 };

    session.emit(
      {
        kind: "desktopIdentityChallenge",
        hasBinaryPayload: false,
        requestId: "challenge-1",
        nonce: "bm9uY2U=",
      },
      null,
    );
    await Promise.resolve();
    await Promise.resolve();

    expect(harness.jar.attested).toEqual([
      { hostId: "host-1", nonce: "bm9uY2U=" },
    ]);
    const attest = session.framesOfKind("desktopIdentityAttest");
    expect(attest).toHaveLength(1);
    expect(attest[0]?.signature).toBe("c2ln");
    // The challenge never reached a renderer, so there is no attest channel a
    // renderer could be asked to answer on.
    expect(renderedFrameKinds(harness.emitted)).toEqual(["snapshot"]);
  });

  it("uses the hybrid signer only for a v2.8 hybrid challenge and keeps the answer in main", async () => {
    const session = await openLiveStream(harness, registry, "window-1");
    session.negotiatedSchemaVersion = { major: 2, minor: 8 };
    const hybridSigner = vi.fn(() =>
      Promise.resolve(HYBRID_DESKTOP_IDENTITY_FIXTURE),
    );
    Object.assign(harness.jar.port, {
      attestHybridDesktopIdentity: hybridSigner,
    });

    session.emit(
      {
        kind: "desktopIdentityHybridChallenge",
        hasBinaryPayload: false,
        requestId: "hybrid-challenge-1",
        nonce: "bm9uY2U=",
      },
      null,
    );
    await vi.waitFor(() =>
      expect(session.framesOfKind("desktopIdentityHybridAttest")).toHaveLength(
        1,
      ),
    );

    expect(hybridSigner).toHaveBeenCalledWith({
      hostId: "host-1",
      nonce: "bm9uY2U=",
    });
    expect(harness.jar.attested).toEqual([]);
    expect(session.framesOfKind("desktopIdentityHybridAttest")).toEqual([
      {
        kind: "desktopIdentityHybridAttest",
        hasBinaryPayload: false,
        requestId: "hybrid-challenge-1",
        ...HYBRID_DESKTOP_IDENTITY_FIXTURE,
      },
    ]);
    expect(session.framesOfKind("desktopIdentityAttest")).toEqual([]);
    expect(renderedFrameKinds(harness.emitted)).toEqual(["snapshot"]);
  });

  it("ignores a legacy identity challenge on negotiated v2.8", async () => {
    const session = await openLiveStream(harness, registry, "window-1");
    session.negotiatedSchemaVersion = { major: 2, minor: 8 };
    const legacySigner = vi.spyOn(harness.jar.port, "attestDesktopIdentity");
    const hybridSigner = vi.spyOn(
      harness.jar.port,
      "attestHybridDesktopIdentity",
    );

    session.emit(
      {
        kind: "desktopIdentityChallenge",
        hasBinaryPayload: false,
        requestId: "legacy-on-v28",
        nonce: "bm9uY2U=",
      },
      null,
    );
    await settle();

    expect(legacySigner).not.toHaveBeenCalled();
    expect(hybridSigner).not.toHaveBeenCalled();
    expect(session.framesOfKind("desktopIdentityAttest")).toHaveLength(0);
    expect(session.framesOfKind("desktopIdentityHybridAttest")).toHaveLength(0);
  });

  it.each([0, 1, 2, 3, 4, 5, 6, 7])(
    "ignores a hybrid identity challenge on negotiated v2.%i",
    async (minor) => {
      const session = await openLiveStream(harness, registry, "window-1");
      session.negotiatedSchemaVersion = { major: 2, minor };
      const legacySigner = vi.spyOn(harness.jar.port, "attestDesktopIdentity");
      const hybridSigner = vi.spyOn(
        harness.jar.port,
        "attestHybridDesktopIdentity",
      );

      session.emit(
        {
          kind: "desktopIdentityHybridChallenge",
          hasBinaryPayload: false,
          requestId: `hybrid-on-v${minor}`,
          nonce: "bm9uY2U=",
        },
        null,
      );
      await settle();

      expect(legacySigner).not.toHaveBeenCalled();
      expect(hybridSigner).not.toHaveBeenCalled();
      expect(session.framesOfKind("desktopIdentityAttest")).toHaveLength(0);
      expect(session.framesOfKind("desktopIdentityHybridAttest")).toHaveLength(
        0,
      );
    },
  );

  it("answers the store-key handshake in main", async () => {
    const session = await openLiveStream(harness, registry, "window-1");

    session.emit(
      {
        kind: "storeKeyWrapRequest",
        hasBinaryPayload: false,
        requestId: "wrap-1",
        rawKey: "cmF3S2V5",
      },
      null,
    );
    session.emit(
      {
        kind: "storeKeyUnwrapRequest",
        hasBinaryPayload: false,
        requestId: "unwrap-1",
        wrappedKey: "d3JhcHBlZEtleQ==",
      },
      null,
    );

    // Both halves are priced against the account main opened the stream for,
    // and the wrap is matched on the host it opened to as well.
    expect(harness.jar.wrapped).toEqual(["user-1:host-1:cmF3S2V5"]);
    expect(harness.jar.unwrapped).toEqual(["user-1:d3JhcHBlZEtleQ=="]);
    expect(session.framesOfKind("storeKeyWrapped")).toHaveLength(1);
    expect(session.framesOfKind("storeKeyUnwrapped")).toHaveLength(1);
    expect(renderedFrameKinds(harness.emitted)).toEqual(["snapshot"]);
  });

  it("applies an observed sign-in in main with the connection's provenance", async () => {
    const session = await openLiveStream(harness, registry, "window-1");

    session.emit(observedProfileFrame(), null);
    await Promise.resolve();

    expect(harness.jar.observed).toHaveLength(1);
    expect(harness.jar.observed[0]?.hostId).toBe("host-1");
    expect(harness.jar.observed[0]?.domain).toBe("example.com");
    expect(harness.jar.observed[0]?.cookieNames).toEqual(["session"]);
    // Provenance is the connection's, and the connection is main's.
    expect(harness.jar.observed[0]?.connectionId).not.toBe("");
    expect(renderedFrameKinds(harness.emitted)).toEqual(["snapshot"]);
  });

  it("retires a jar stream when a trusted refresh changes its owner", async () => {
    const hostId = "remote-host-1";
    let owner: HostOwnerPrincipal = PERSONAL_OWNER;
    const listRegisteredHosts = vi.fn(
      (_authnBaseUrl: string, _bearer: string): Promise<HostListFetchResult> =>
        Promise.resolve(hostListResultForOwner(hostId, owner)),
    );
    const directory = createBrowserSessionsHostDirectory({
      authnBaseUrl: () => "https://authn.test",
      relayBaseUrl: "wss://relay.test/attach",
      localHost: () => null,
      bearerToken: () => "test-bearer",
      listRegisteredHosts,
      now: () => 1_000_000,
    });
    await directory.resolve(hostId);

    registry.dispose();
    registry = new BrowserSessionsRegistry({
      ...harness.deps,
      directory,
    });
    const nextClient = harness.nextClient();
    registry.open("window-1", { ...OPEN_REQUEST, hostId });
    const client = await nextClient;
    const session = client.sessions[0];
    if (session === undefined) throw new Error("no stream was subscribed");
    session.emitStatus("open");
    session.emit(snapshotFrame(), null);

    directory.invalidate(hostId);
    await directory.resolve(hostId);
    expect(harness.closedTransports).toEqual([]);
    expect(client.isClosed()).toBe(false);

    session.emit(
      {
        kind: "primaryProfileObserved",
        hasBinaryPayload: false,
        domain: "example.com",
        cookies: SEED.cookies,
      },
      null,
    );
    expect(harness.jar.observed).toHaveLength(1);

    owner = TEAM_OWNER;
    directory.invalidate(hostId);
    await directory.resolve(hostId);

    expect(harness.closedTransports).toEqual([0]);
    session.emit(observedProfileFrame(), null);
    expect(harness.jar.observed).toHaveLength(1);
    expect(listRegisteredHosts).toHaveBeenCalledTimes(3);
  });

  it("keeps an equal-floor browser owner and retires it after only appVersion drops below the floor", async () => {
    const hostId = "remote-floor-host";
    let appVersion = "2.0.0";
    const baseResult = hostListResultForOwner(hostId, PERSONAL_OWNER);
    if (baseResult.kind !== "ok") {
      throw new Error("expected the owner fixture to return a host list");
    }
    const baseRow = baseResult.response.hosts[0];
    if (baseRow === undefined) throw new Error("owner fixture row missing");
    const listRegisteredHosts = vi.fn(
      (_authnBaseUrl: string, _bearer: string): Promise<HostListFetchResult> =>
        Promise.resolve({
          kind: "ok",
          response: {
            hosts: [
              {
                ...baseRow,
                status: { ...baseRow.status, appVersion },
              },
            ],
          },
        }),
    );
    const directory = createBrowserSessionsHostDirectory({
      authnBaseUrl: () => "https://authn.test",
      relayBaseUrl: "wss://relay.test/attach",
      localHost: () => null,
      bearerToken: () => "test-bearer",
      listRegisteredHosts,
      now: () => 1_000_000,
    });
    await directory.resolve(hostId);

    registry.dispose();
    registry = new BrowserSessionsRegistry({ ...harness.deps, directory });
    const clientPromise = harness.nextClient();
    registry.open("window-floor", { ...OPEN_REQUEST, hostId });
    const client = await clientPromise;
    const session = client.sessions[0];
    if (session === undefined) throw new Error("no browser stream opened");
    session.emitStatus("open");
    session.emit(snapshotFrame(), null);

    directory.invalidate(hostId);
    await directory.resolve(hostId);
    expect(harness.closedTransports).toEqual([]);
    expect(client.isClosed()).toBe(false);

    appVersion = "1.5.4";
    directory.invalidate(hostId);
    await directory.resolve(hostId);

    expect(harness.closedTransports).toEqual([0]);

    const priorFailures = lifecycles(harness.emitted).filter(
      (lifecycle) => lifecycle === "failed",
    ).length;
    registry.open("window-floor", { ...OPEN_REQUEST, hostId });
    await vi.waitFor(() => {
      expect(
        lifecycles(harness.emitted).filter(
          (lifecycle) => lifecycle === "failed",
        ).length,
      ).toBeGreaterThan(priorFailures);
    });
    expect(harness.clients).toHaveLength(1);
    expect(harness.closedTransports).toEqual([0]);
  });

  it("reopens after same-user bearer rotation clears the trusted owner cache", async () => {
    const hostId = "remote-host-1";
    const listRegisteredHosts = vi.fn(
      (_authnBaseUrl: string, _bearer: string): Promise<HostListFetchResult> =>
        Promise.resolve(hostListResultForOwner(hostId, PERSONAL_OWNER)),
    );
    const directory = createBrowserSessionsHostDirectory({
      authnBaseUrl: () => "https://authn.test",
      relayBaseUrl: "wss://relay.test/attach",
      localHost: () => null,
      bearerToken: () => "test-bearer",
      listRegisteredHosts,
      now: () => 1_000_000,
    });
    await directory.resolve(hostId);

    registry.dispose();
    registry = new BrowserSessionsRegistry({
      ...harness.deps,
      directory,
    });
    const firstClientPromise = harness.nextClient();
    registry.open("window-1", { ...OPEN_REQUEST, hostId });
    const firstClient = await firstClientPromise;
    const firstSession = firstClient.sessions[0];
    if (firstSession === undefined) throw new Error("no stream was subscribed");
    firstSession.emitStatus("open");
    firstSession.emit(snapshotFrame(), null);
    firstSession.emit(observedProfileFrame(), null);
    expect(harness.jar.observed).toHaveLength(1);

    const refreshedClientPromise = harness.nextClient();
    harness.rotateBearer();

    expect(harness.closedTransports).toEqual([0]);
    const refreshedClient = await refreshedClientPromise;
    const refreshedSession = refreshedClient.sessions[0];
    if (refreshedSession === undefined)
      throw new Error("no refreshed stream was subscribed");
    refreshedSession.emitStatus("open");
    refreshedSession.emit(snapshotFrame(), null);
    expect(listRegisteredHosts).toHaveBeenCalledTimes(2);

    firstSession.emit(observedProfileFrame(), null);
    expect(harness.jar.observed).toHaveLength(1);

    refreshedSession.emit(observedProfileFrame(), null);
    expect(harness.jar.observed).toHaveLength(2);
  });

  it("sends a cookie delta from main and fans it out to no renderer", async () => {
    const session = await openLiveStream(harness, registry, "window-1");

    harness.jar.emitDelta({
      domain: "example.com",
      cookies: SEED.cookies,
      removedKeys: [],
      issuedAt: 1,
    });

    expect(session.framesOfKind("primaryProfileDelta")).toHaveLength(1);
    expect(renderedFrameKinds(harness.emitted)).toEqual(["snapshot"]);
  });

  it("bursts readiness then the forget-ledger digest, in that order, on one stream", async () => {
    harness.jar.ledger = {
      forgetAllAt: null,
      domains: [{ domain: "example.com", forgottenAt: 10 }],
      revision: 7,
    };

    const session = await openLiveStream(harness, registry, "window-1");

    const kinds = session.sentFrames.map((frame) => frame.kind);
    expect(kinds).toEqual([
      "electronTabLifecycleReady",
      "primaryProfileForgetLedger",
      "nativeGuestReleaseRouteCapability",
    ]);
    // Readiness declares two things: locality, and which window this stream
    // speaks for. The window travels again because native routes are elected
    // per scope AND window - one stream per window, so the id main keys the
    // stream by is the route identity the host elects.
    expect(session.sentFrames[0]?.coLocatedHostId).toBe("host-1");
    expect(session.sentFrames[0]?.desktopWindowId).toBe("window-1");
    expect(session.sentFrames[1]?.revision).toBe(7);
  });

  it("declares the stale-guest release route after readiness and ahead of the identity attest", async () => {
    const session = await openLiveStream(harness, registry, "window-1");
    emitLegacyIdentityChallenge(session, "challenge-1");
    await vi.waitFor(() =>
      expect(session.framesOfKind("desktopIdentityAttest")).toHaveLength(1),
    );

    const kinds = session.sentFrames.map((frame) => frame.kind);
    const capability = kinds.indexOf("nativeGuestReleaseRouteCapability");
    expect(capability).toBeGreaterThan(
      kinds.indexOf("electronTabLifecycleReady"),
    );
    expect(capability).toBeLessThan(kinds.indexOf("desktopIdentityAttest"));
  });

  it("routes a releaseStaleElectronGuest frame to the native tab port", async () => {
    const session = await openLiveStream(harness, registry, "window-1");
    session.negotiatedSchemaVersion = { major: 2, minor: 3 };
    session.emit(
      {
        kind: "releaseStaleElectronGuest",
        hasBinaryPayload: false,
        sessionId: "session-1",
        tabId: "tab-1",
      },
      null,
    );

    expect(harness.tabs.orphanReleases).toHaveLength(1);
    expect(harness.tabs.orphanReleases[0]).toMatchObject({
      windowId: "window-1",
      input: {
        hostId: "host-1",
        sessionId: "session-1",
        tabId: "tab-1",
        registrationId: null,
      },
    });
  });

  it("sends the attach burst once this machine's host appears, not only on a reconnect", async () => {
    harness.localHostId = null;
    const session = await openLiveStream(harness, registry, "window-1");

    // A null locality can never be elected, so nothing is declared yet.
    expect(session.sentFrames).toEqual([]);

    harness.publishLocalHost("host-1");

    expect(session.sentFrames.map((frame) => frame.kind)).toEqual([
      "electronTabLifecycleReady",
      "primaryProfileForgetLedger",
      "nativeGuestReleaseRouteCapability",
    ]);
  });

  it("prices a ledger ack against what THIS connection was sent, and re-earns it after a reconnect", async () => {
    harness.jar.ledger = { forgetAllAt: null, domains: [], revision: 4 };
    const session = await openLiveStream(harness, registry, "window-1");

    session.emit(
      {
        kind: "primaryProfileForgetLedgerAck",
        hasBinaryPayload: false,
        revision: 4,
      },
      null,
    );
    expect(harness.jar.acks[0]?.sentRevision).toBe(4);
    const firstConnectionId = harness.jar.acks[0]?.connectionId;

    // A reconnect is a new incarnation: it has been told nothing, so an ack
    // that arrives before any digest is worth nothing.
    session.emitStatus("reconnecting");
    expect(harness.jar.releasedConnectionIds).toEqual([firstConnectionId]);
    session.emitStatus("open");
    session.emit(
      {
        kind: "primaryProfileForgetLedgerAck",
        hasBinaryPayload: false,
        revision: 4,
      },
      null,
    );

    expect(harness.jar.acks[1]?.sentRevision).toBe(0);
    expect(harness.jar.acks[1]?.connectionId).not.toBe(firstConnectionId);
  });

  it("carries on each jar write the ack its connection had made when the frame arrived", async () => {
    harness.jar.ledger = { forgetAllAt: null, domains: [], revision: 4 };
    const session = await openLiveStream(harness, registry, "window-1");
    const ack: BrowserSessionsServerFrame = {
      kind: "primaryProfileForgetLedgerAck",
      hasBinaryPayload: false,
      revision: 4,
    };

    // A create and a sign-in the home sent before it pruned, then its ack,
    // then one of each it sent after.
    session.emit(createTabFrame(), null);
    session.emit(observedProfileFrame(), null);
    session.emit(ack, null);
    session.emit(
      { ...createTabFrame(), requestId: "create-2", tabId: "tab-2" },
      null,
    );
    session.emit(observedProfileFrame(), null);
    await vi.waitFor(() => {
      expect(harness.tabs.ensured).toHaveLength(2);
    });

    expect(
      harness.tabs.ensured.map(
        (entry) => entry.input.seedStorageState?.forgetLedgerAcked,
      ),
    ).toEqual([0, 4]);
    expect(
      harness.jar.observed.map((observed) => observed.forgetLedgerAcked),
    ).toEqual([0, 4]);
  });

  it("re-pushes the digest to a live stream when a forget lands in another window", async () => {
    const session = await openLiveStream(harness, registry, "window-1");
    harness.jar.ledger = { forgetAllAt: 99, domains: [], revision: 9 };

    harness.jar.emitLedgerChange();

    const pushes = session.framesOfKind("primaryProfileForgetLedger");
    expect(pushes).toHaveLength(2);
    expect(pushes[1]?.revision).toBe(9);
  });

  it("keeps two windows on one host as two subscribers, each declaring its own window", async () => {
    const first = await openLiveStream(harness, registry, "window-1");
    const second = await openLiveStream(harness, registry, "window-2");

    // Two sockets, therefore two subscribers, therefore two Electron
    // lifecycle owners - which is what keeps one window's native tabs off the
    // other window's route.
    expect(harness.clients).toHaveLength(2);
    expect(first).not.toBe(second);
    expect(first.framesOfKind("electronTabLifecycleReady")).toHaveLength(1);
    expect(second.framesOfKind("electronTabLifecycleReady")).toHaveLength(1);
  });

  it("closes only the streams of the window whose renderer went away", async () => {
    const first = await openLiveStream(harness, registry, "window-1");
    const second = await openLiveStream(harness, registry, "window-2");

    registry.closeWindow("window-1");

    expect(first.closed).toBe(true);
    expect(second.closed).toBe(false);
  });

  it("opens nothing while the desktop is signed out, and opens on the sign-in", async () => {
    harness.userId = null;
    registry.open("window-1", OPEN_REQUEST);
    await Promise.resolve();
    await Promise.resolve();

    // Main reads the signed-in user itself, so a renderer asking early gets
    // nothing rather than a stream opened for an identity it named.
    expect(harness.clients).toHaveLength(0);

    harness.userId = "user-1";
    harness.rotateBearer();
    await Promise.resolve();
    await Promise.resolve();

    expect(harness.clients).toHaveLength(1);
  });

  it("pushes a rotated bearer onto the live stream", async () => {
    const session = await openLiveStream(harness, registry, "window-1");

    harness.rotateBearer();

    // The host's request context would otherwise hold the credential this
    // connection opened with, and close at its expiry.
    expect(session.framesOfKind("credentialUpdate")).toHaveLength(1);
    // And the LIVE stream is pushed to, never restarted: every rotation
    // rebuilding a healthy socket would be a restart storm on a machine that
    // refreshes its token on a timer.
    expect(harness.clients).toHaveLength(1);
    expect(session.closed).toBe(false);
    // The cached registry was read for the PREVIOUS identity, and the rows are
    // per account, so a fresh bearer drops the whole cache before any restart
    // could resolve against it.
    expect(harness.directoryResets.count).toBe(1);
  });

  it("probes every open stream's transport once on system resume, and skips a stream that has none", async () => {
    registry.open("window-1", OPEN_REQUEST);
    await Promise.resolve();
    await Promise.resolve();
    registry.open("window-2", OPEN_REQUEST);
    await Promise.resolve();
    await Promise.resolve();
    expect(harness.clients).toHaveLength(2);
    const [firstClient, secondClient] = harness.clients;
    if (firstClient === undefined || secondClient === undefined) {
      throw new Error("expected two dialed clients");
    }
    const firstReconnect = vi.spyOn(firstClient, "reconnectAll");
    const secondReconnect = vi.spyOn(secondClient, "reconnectAll");

    // Signed out, so this stream never reaches a transport - it must not be
    // dialed, and it must not make the resume signal throw.
    harness.userId = null;
    registry.open("window-3", OPEN_REQUEST);
    await Promise.resolve();
    await Promise.resolve();
    expect(harness.clients).toHaveLength(2);

    expect(() => registry.notifySystemResumed()).not.toThrow();

    expect(firstReconnect).toHaveBeenCalledTimes(1);
    expect(firstReconnect).toHaveBeenCalledWith("system-resume", {
      probeFirst: true,
      wakeProbe: null,
    });
    expect(secondReconnect).toHaveBeenCalledTimes(1);
    expect(secondReconnect).toHaveBeenCalledWith("system-resume", {
      probeFirst: true,
      wakeProbe: null,
    });
    expect(harness.clients).toHaveLength(2);
  });

  it("closes its streams itself when the user signs out", async () => {
    const session = await openLiveStream(harness, registry, "window-1");

    harness.userId = null;
    harness.rotateBearer();

    // The jar plane speaks for an account: leaving the socket open on a
    // revoked credential and waiting for the host to notice is not a state
    // main should hold.
    await settle();

    expect(session.closed).toBe(true);
    expect(harness.closedTransports).toEqual([0]);
    // Torn down and NOT restarted: there is no identity to open a stream for.
    expect(harness.clients).toHaveLength(1);
  });

  describe("an accepted guest of an account that leaves", () => {
    async function acceptedGuest(): Promise<void> {
      const session = await openLiveStream(harness, registry, "window-1");
      session.emit(createTabFrame(), null);
      await settle();
      session.emit(
        {
          kind: "electronTabAccepted",
          hasBinaryPayload: false,
          requestId: "create-1",
          sessionId: "session-1",
          tabId: "tab-1",
          registrationId: "registration-1",
        },
        null,
      );
      await settle();
      expect(harness.tabs.accepted).toHaveLength(1);
    }

    it("closes when another account signs in", async () => {
      await acceptedGuest();

      harness.userId = "user-2";
      harness.rotateBearer();
      await settle();

      expect(harness.tabs.released.map((tab) => tab.tabId)).toEqual(["tab-1"]);
      // And what the account left in main beyond its births, once.
      expect(harness.departedAccountCloses.count).toBe(1);

      // The new account's own token refresh is no departure.
      harness.rotateBearer();
      await settle();
      expect(harness.departedAccountCloses.count).toBe(1);
    });

    it("closes when the person signs out", async () => {
      await acceptedGuest();

      harness.userId = null;
      harness.rotateBearer();
      await settle();

      expect(harness.tabs.released.map((tab) => tab.tabId)).toEqual(["tab-1"]);
      expect(harness.departedAccountCloses.count).toBe(1);

      // Signing in again from signed-out is no departure.
      harness.userId = "user-1";
      harness.rotateBearer();
      await settle();
      expect(harness.departedAccountCloses.count).toBe(1);
    });

    it("stays when the same account's token is refreshed", async () => {
      await acceptedGuest();

      harness.rotateBearer();
      await settle();

      expect(harness.tabs.released).toEqual([]);
      expect(harness.departedAccountCloses.count).toBe(0);
    });
  });

  it("restarts a stream the host closed on an expired bearer, on the next rotation", async () => {
    const session = await openLiveStream(harness, registry, "window-1");
    expect(harness.clients).toHaveLength(1);

    // What H08's per-connection expiry close looks like from here: a fatal
    // UNAUTHORIZED. Main holds no revalidator, so the transport is terminal
    // and nothing but a user-clicked Retry would ever reopen the jar plane.
    session.emitFatal("UNAUTHORIZED");
    expect(session.closed).toBe(false);

    harness.rotateBearer();
    await Promise.resolve();
    await Promise.resolve();

    expect(harness.clients).toHaveLength(2);
    const restarted = harness.clients[1]?.sessions[0];
    expect(restarted).toBeDefined();
    expect(session.closed).toBe(true);
  });

  it("drops the streams of a window that closed, so no dead window keeps its placement", async () => {
    const first = await openLiveStream(harness, registry, "window-1");
    const second = await openLiveStream(harness, registry, "window-2");

    registry.retainWindows(new Set(["window-2"]));

    expect(first.closed).toBe(true);
    expect(second.closed).toBe(false);
  });

  it("captures once per stream on the quit path, without a renderer, and waits for each host's ack", async () => {
    const first = await openLiveStream(harness, registry, "window-1");
    const second = await openLiveStream(harness, registry, "window-2");
    for (const session of [first, second]) {
      session.emit(
        {
          kind: "capturePrimaryProfile",
          hasBinaryPayload: false,
          requestId: "standing-1",
          standing: true,
        },
        null,
      );
    }

    let settled = false;
    const flushed = registry.captureFinalPrimaryProfiles(null).then(() => {
      settled = true;
    });
    await Promise.resolve();
    await Promise.resolve();
    await Promise.resolve();

    expect(harness.jar.captures).toBe(2);
    // The quit path waits for the host to say it stored the jar, not for the
    // socket write - so it is still outstanding until both hosts ack.
    expect(settled).toBe(false);
    for (const session of [first, second]) {
      const captured = session.framesOfKind("primaryProfileCaptured")[0];
      const requestId = captured?.requestId;
      if (typeof requestId !== "string") throw new Error("no capture went out");
      session.emit(
        {
          kind: "primaryProfileCaptureAck",
          hasBinaryPayload: false,
          requestId,
        },
        null,
      );
    }

    await flushed;
    expect(settled).toBe(true);
    // No renderer was asked for any of it.
    expect(renderedFrameKinds(harness.emitted)).toEqual([
      "snapshot",
      "snapshot",
    ]);
  });

  it("tells each host once when the user forgets every login", async () => {
    const first = await openLiveStream(harness, registry, "window-1");
    // A second stream on the SAME host: the frame speaks for the user's whole
    // slice there, so asking twice would only ask for the same work twice.
    const second = await openLiveStream(harness, registry, "window-2");

    const hosts = registry.prepareForgetLogins("user-1")();

    expect(hosts).toEqual(new Map([[OPEN_REQUEST.hostId, true]]));
    expect(first.framesOfKind("forgetLogins")).toHaveLength(1);
    expect(second.framesOfKind("forgetLogins")).toHaveLength(0);
  });

  it("keeps the original computers and rejects a reconnected main stream", async () => {
    const first = await openLiveStream(harness, registry, "first");
    const lost = await openLiveStreamForHost(
      harness,
      registry,
      "second",
      "gone",
    );
    const backup = await openLiveStream(harness, registry, "backup");
    const send = registry.prepareForgetLogins("user-1");
    for (const connection of [first, lost]) {
      connection.emitStatus("reconnecting");
      connection.emitStatus("open");
    }
    const later = await openLiveStreamForHost(
      harness,
      registry,
      "other",
      "later",
    );
    expect(send()).toEqual(
      new Map([
        [OPEN_REQUEST.hostId, true],
        ["gone", null],
      ]),
    );
    expect(backup.framesOfKind("forgetLogins")).toHaveLength(1);
    for (const connection of [first, lost, later])
      expect(connection.framesOfKind("forgetLogins")).toEqual([]);
  });

  it("keeps sending after a failed write and excludes offline computers", async () => {
    const failed = await openLiveStreamForHost(
      harness,
      registry,
      "window",
      "host-1",
    );
    const dropped = await openLiveStreamForHost(
      harness,
      registry,
      "window",
      "host-2",
    );
    const offline = await openLiveStreamForHost(
      harness,
      registry,
      "window",
      "host-3",
    );
    const live = await openLiveStreamForHost(
      harness,
      registry,
      "window",
      "host-4",
    );
    offline.emitStatus("reconnecting");
    vi.spyOn(failed, "sendClientFrame").mockImplementationOnce(() => {
      throw new Error("write failed");
    });
    vi.spyOn(dropped, "sendClientFrame").mockImplementationOnce(() => {
      dropped.emitStatus("reconnecting");
    });

    expect(registry.prepareForgetLogins("user-1")()).toEqual(
      new Map([
        ["host-1", false],
        ["host-2", false],
        ["host-4", true],
      ]),
    );
    expect(live.framesOfKind("forgetLogins")).toHaveLength(1);
    offline.emitStatus("open");
    expect(offline.framesOfKind("forgetLogins")).toEqual([]);
  });

  it("pushes the imported jar once per host, and counts the host that acked", async () => {
    const first = await openLiveStream(harness, registry, "window-1");
    // The same host again: the jar is the user's whole slice there, so a
    // second capture would read and send the identical jar twice.
    const second = await openLiveStream(harness, registry, "window-2");
    for (const session of [first, second]) {
      session.emit(
        {
          kind: "capturePrimaryProfile",
          hasBinaryPayload: false,
          requestId: "standing-1",
          standing: true,
        },
        null,
      );
    }

    const pushed = registry.capturePrimaryProfileOnEveryHost([]);
    await Promise.resolve();
    await Promise.resolve();
    await Promise.resolve();

    expect(harness.jar.captures).toBe(1);
    expect(first.framesOfKind("primaryProfileCaptured")).toHaveLength(1);
    expect(second.framesOfKind("primaryProfileCaptured")).toHaveLength(0);
    second.emit(
      {
        kind: "primaryProfileCaptureAck",
        hasBinaryPayload: false,
        requestId: "standing-1",
      },
      null,
    );
    first.emit(
      {
        kind: "primaryProfileCaptureAck",
        hasBinaryPayload: false,
        requestId: "standing-1",
      },
      null,
    );

    // One, not two: the ack that counts is the one from the stream the capture
    // actually went out on, so the host cannot be counted twice by a sibling
    // stream answering an id it was never sent.
    expect(await pushed).toBe(1);
  });

  it("does not count a host the imported jar reached but that never acked it", async () => {
    const session = await openLiveStream(harness, registry, "window-1");
    session.emit(
      {
        kind: "capturePrimaryProfile",
        hasBinaryPayload: false,
        requestId: "standing-1",
        standing: true,
      },
      null,
    );

    const pushed = registry.capturePrimaryProfileOnEveryHost([]);
    await Promise.resolve();
    await Promise.resolve();
    await Promise.resolve();
    // The capture DID go out - this is not the "nothing was sent" case.
    expect(session.framesOfKind("primaryProfileCaptured")).toHaveLength(1);
    // The connection dies before the host answers, which is the honest form of
    // an unanswered capture that needs no clock to reach.
    session.emitStatus("reconnecting");

    // Zero, not one: Done says how many hosts TOOK the jar, and a frame that
    // left is not a host that has it.
    expect(await pushed).toBe(0);
  });

  it("does not send a host's second stream after the first stream's capture left unacked", async () => {
    const first = await openLiveStream(harness, registry, "window-1");
    // A second window on the SAME host: the once-per-host rule tries this
    // sibling only when the first stream sent nothing at all.
    const second = await openLiveStream(harness, registry, "window-2");
    for (const session of [first, second]) {
      session.emit(
        {
          kind: "capturePrimaryProfile",
          hasBinaryPayload: false,
          requestId: "standing-1",
          standing: true,
        },
        null,
      );
    }

    const pushed = registry.capturePrimaryProfileOnEveryHost([]);
    await Promise.resolve();
    await Promise.resolve();
    await Promise.resolve();

    // The capture DID go out on the first stream - this is the "left but
    // unacked" case, not the "nothing was sent" case the once-per-host rule
    // treats differently.
    expect(first.framesOfKind("primaryProfileCaptured")).toHaveLength(1);

    // The connection dies before the host answers.
    first.emitStatus("reconnecting");

    expect(await pushed).toBe(0);
    // The sibling stream on the SAME host was never tried: a frame that LEFT
    // is this host's one capture, acked or not - trying a second stream
    // would risk a second whole jar reaching the same host.
    expect(second.framesOfKind("primaryProfileCaptured")).toHaveLength(0);
  });

  it("a capture whose stream closed during the jar read is not-sent, and the sibling stream is tried", async () => {
    const first = await openLiveStream(harness, registry, "window-1");
    // A second window on the SAME host, exactly as the other sibling tests set
    // up - the once-per-host rule only tries this sibling when the first
    // stream sent nothing at all.
    const second = await openLiveStream(harness, registry, "window-2");
    for (const session of [first, second]) {
      session.emit(
        {
          kind: "capturePrimaryProfile",
          hasBinaryPayload: false,
          requestId: "standing-1",
          standing: true,
        },
        null,
      );
    }

    harness.jar.deferCaptures = true;
    const pushed = registry.capturePrimaryProfileOnEveryHost([]);
    await Promise.resolve();
    await Promise.resolve();
    await Promise.resolve();

    // The first stream's jar read is in flight.
    expect(harness.jar.captures).toBe(1);

    // The stream closes while that read is still outstanding.
    first.emitStatus("closed");
    harness.jar.resolvePendingCapture();
    for (let tick = 0; tick < 8; tick += 1) {
      await Promise.resolve();
    }

    // Nothing left on the closed stream - the read finished after the
    // connection was no longer open to answer on.
    expect(first.framesOfKind("primaryProfileCaptured")).toHaveLength(0);

    // The once-per-host rule tries the healthy sibling next.
    expect(harness.jar.captures).toBe(2);
    harness.jar.resolvePendingCapture();
    for (let tick = 0; tick < 8; tick += 1) {
      await Promise.resolve();
    }

    expect(second.framesOfKind("primaryProfileCaptured")).toHaveLength(1);
    second.emit(
      {
        kind: "primaryProfileCaptureAck",
        hasBinaryPayload: false,
        requestId: "standing-1",
      },
      null,
    );

    // The host is counted once, through the sibling that actually answered.
    expect(await pushed).toBe(1);
  });

  it("a capture whose standing id was re-issued during the jar read is not-sent", async () => {
    const session = await openLiveStream(harness, registry, "window-1");
    session.emit(
      {
        kind: "capturePrimaryProfile",
        hasBinaryPayload: false,
        requestId: "standing-1",
        standing: true,
      },
      null,
    );

    harness.jar.deferCaptures = true;
    const pushed = registry.capturePrimaryProfileOnEveryHost([]);
    await Promise.resolve();
    await Promise.resolve();
    await Promise.resolve();

    expect(harness.jar.captures).toBe(1);

    // The host re-issues a fresh standing id while this read is still in
    // flight - e.g. it reconnected and re-sent its handshake.
    session.emit(
      {
        kind: "capturePrimaryProfile",
        hasBinaryPayload: false,
        requestId: "standing-2",
        standing: true,
      },
      null,
    );

    harness.jar.resolvePendingCapture();
    for (let tick = 0; tick < 8; tick += 1) {
      await Promise.resolve();
    }

    // Nothing leaves: a frame quoting "standing-1" would be refused by a host
    // whose standing id is now "standing-2", so the read's answer is dropped
    // once the id is seen to have moved, and no frame names either id.
    expect(session.framesOfKind("primaryProfileCaptured")).toHaveLength(0);

    // Not-sent, so no host is counted, and there is no sibling stream on
    // this host to try instead.
    expect(await pushed).toBe(0);
  });

  it("the ack budget starts when the frame leaves, not when the jar read starts", async () => {
    vi.useFakeTimers();
    try {
      const session = await openLiveStream(harness, registry, "window-1");
      session.emit(
        {
          kind: "capturePrimaryProfile",
          hasBinaryPayload: false,
          requestId: "standing-1",
          standing: true,
        },
        null,
      );

      harness.jar.deferCaptures = true;
      const firstPushed = registry.capturePrimaryProfileOnEveryHost([]);
      await Promise.resolve();
      await Promise.resolve();
      await Promise.resolve();

      // The jar read is in flight. The ack waiter - and its timer - are only
      // registered once the frame has LEFT, so nothing has been sent yet.
      expect(harness.jar.captures).toBe(1);
      expect(session.framesOfKind("primaryProfileCaptured")).toHaveLength(0);

      // Advancing past the whole ack budget while the read is still pending
      // must consume nothing: there is no timer running yet to expire.
      await vi.advanceTimersByTimeAsync(FINAL_PRIMARY_PROFILE_FLUSH_TIMEOUT_MS);

      harness.jar.resolvePendingCapture();
      for (let tick = 0; tick < 8; tick += 1) {
        await Promise.resolve();
      }

      const captured = session.framesOfKind("primaryProfileCaptured");
      expect(captured).toHaveLength(1);
      const requestId = captured[0]?.requestId;
      if (typeof requestId !== "string") {
        throw new Error("no capture went out");
      }

      session.emit(
        {
          kind: "primaryProfileCaptureAck",
          hasBinaryPayload: false,
          requestId,
        },
        null,
      );

      // Acked: the budget only started once the frame left, and the ack
      // arrived well inside it.
      expect(await firstPushed).toBe(1);

      // Control: a second run, this time with no ack at all. Its OWN budget
      // starts only once ITS frame leaves, and expires normally from there.
      harness.jar.deferCaptures = true;
      const secondPushed = registry.capturePrimaryProfileOnEveryHost([]);
      await Promise.resolve();
      await Promise.resolve();
      await Promise.resolve();

      expect(harness.jar.captures).toBe(2);
      harness.jar.resolvePendingCapture();
      for (let tick = 0; tick < 8; tick += 1) {
        await Promise.resolve();
      }
      expect(session.framesOfKind("primaryProfileCaptured")).toHaveLength(2);

      await vi.advanceTimersByTimeAsync(FINAL_PRIMARY_PROFILE_FLUSH_TIMEOUT_MS);

      expect(await secondPushed).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });

  it("a late ack for a timed-out frame does not satisfy the next capture", async () => {
    vi.useFakeTimers();
    try {
      const session = await openLiveStream(harness, registry, "window-1");
      session.emit(
        {
          kind: "capturePrimaryProfile",
          hasBinaryPayload: false,
          requestId: "standing-1",
          standing: true,
        },
        null,
      );

      // The first capture's frame leaves and is never acked - it times out.
      const firstPushed = registry.capturePrimaryProfileOnEveryHost([]);
      await Promise.resolve();
      await Promise.resolve();
      await Promise.resolve();
      expect(session.framesOfKind("primaryProfileCaptured")).toHaveLength(1);

      await vi.advanceTimersByTimeAsync(FINAL_PRIMARY_PROFILE_FLUSH_TIMEOUT_MS);
      expect(await firstPushed).toBe(0);

      // A second capture on the SAME standing id: its frame leaves too, so
      // there are now two frames outstanding under "standing-1" - the timed
      // out one (settled, but still queued to absorb its own late ack) and
      // this live one.
      const secondPushed = registry.capturePrimaryProfileOnEveryHost([]);
      await Promise.resolve();
      await Promise.resolve();
      await Promise.resolve();
      expect(session.framesOfKind("primaryProfileCaptured")).toHaveLength(2);

      let secondSettled = false;
      void secondPushed.then(() => {
        secondSettled = true;
      });

      // One ack: absorbed by the OLDEST slot, the already timed-out first
      // frame's - not by the live second one.
      session.emit(
        {
          kind: "primaryProfileCaptureAck",
          hasBinaryPayload: false,
          requestId: "standing-1",
        },
        null,
      );
      for (let tick = 0; tick < 8; tick += 1) {
        await Promise.resolve();
      }
      expect(secondSettled).toBe(false);

      // A second ack now reaches the second capture's own slot.
      session.emit(
        {
          kind: "primaryProfileCaptureAck",
          hasBinaryPayload: false,
          requestId: "standing-1",
        },
        null,
      );

      expect(await secondPushed).toBe(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it("an ack absorbed by a timed-out frame before the next frame leaves is not counted either", async () => {
    vi.useFakeTimers();
    try {
      const session = await openLiveStream(harness, registry, "window-1");
      session.emit(
        {
          kind: "capturePrimaryProfile",
          hasBinaryPayload: false,
          requestId: "standing-1",
          standing: true,
        },
        null,
      );

      // The first capture's frame leaves and is never acked - it times out.
      const firstPushed = registry.capturePrimaryProfileOnEveryHost([]);
      await Promise.resolve();
      await Promise.resolve();
      await Promise.resolve();
      expect(session.framesOfKind("primaryProfileCaptured")).toHaveLength(1);

      await vi.advanceTimersByTimeAsync(FINAL_PRIMARY_PROFILE_FLUSH_TIMEOUT_MS);
      expect(await firstPushed).toBe(0);

      // The second capture's jar read is held open, so its frame has not
      // left yet - no ack waiter for it exists.
      harness.jar.deferCaptures = true;
      const secondPushed = registry.capturePrimaryProfileOnEveryHost([]);
      await Promise.resolve();
      await Promise.resolve();
      await Promise.resolve();
      expect(harness.jar.captures).toBe(2);
      expect(session.framesOfKind("primaryProfileCaptured")).toHaveLength(1);

      // The ack arrives now, while only the timed-out first frame's slot is
      // queued - it is absorbed there, harmlessly.
      session.emit(
        {
          kind: "primaryProfileCaptureAck",
          hasBinaryPayload: false,
          requestId: "standing-1",
        },
        null,
      );

      // The jar read finishes and the second frame leaves, registering its
      // OWN ack waiter fresh.
      harness.jar.resolvePendingCapture();
      for (let tick = 0; tick < 8; tick += 1) {
        await Promise.resolve();
      }
      expect(session.framesOfKind("primaryProfileCaptured")).toHaveLength(2);

      // No further ack arrives for the second frame - its own budget runs
      // out and it is unacked, not satisfied by the ack absorbed earlier.
      await vi.advanceTimersByTimeAsync(FINAL_PRIMARY_PROFILE_FLUSH_TIMEOUT_MS);
      expect(await secondPushed).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });

  it("a jar read that throws answers a closed reason and logs the cause, never the raw path", async () => {
    const session = await openLiveStream(harness, registry, "window-1");
    harness.jar.failNextCapture = new Error("EACCES /Users/x/Library/Cookies");

    session.emit(
      {
        kind: "capturePrimaryProfile",
        hasBinaryPayload: false,
        requestId: "capture-1",
        standing: false,
      },
      null,
    );
    await Promise.resolve();
    await Promise.resolve();

    const captured = session.framesOfKind("primaryProfileCaptured");
    expect(captured).toHaveLength(1);
    expect(captured[0]?.status).toBe("failed");
    expect(captured[0]?.reason).toBe("capture-failed");
    // The raw path text never crosses into the frame the host receives.
    expect(JSON.stringify(captured[0])).not.toContain("EACCES");
    expect(JSON.stringify(captured[0])).not.toContain(
      "/Users/x/Library/Cookies",
    );

    const warnCalls = vi.mocked(log.warn).mock.calls;
    expect(
      warnCalls.some((call) =>
        /primary profile capture failed/.test(String(call[0])),
      ),
    ).toBe(true);
  });

  it("a capture whose jar read failed is sent but counts no host", async () => {
    const session = await openLiveStream(harness, registry, "window-1");
    session.emit(
      {
        kind: "capturePrimaryProfile",
        hasBinaryPayload: false,
        requestId: "standing-1",
        standing: true,
      },
      null,
    );

    harness.jar.failNextCapture = new Error("EACCES /Users/x/Library/Cookies");
    const firstPushed = registry.capturePrimaryProfileOnEveryHost([]);
    await Promise.resolve();
    await Promise.resolve();
    await Promise.resolve();

    // The frame LEFT - this is not the "nothing was sent" case - but it
    // carried no jar: the read failed, so it answers `failed` rather than
    // `captured`.
    const firstCaptured = session.framesOfKind("primaryProfileCaptured");
    expect(firstCaptured).toHaveLength(1);
    expect(firstCaptured[0]?.status).toBe("failed");

    session.emit(
      {
        kind: "primaryProfileCaptureAck",
        hasBinaryPayload: false,
        requestId: "standing-1",
      },
      null,
    );

    // Acked or not, a frame with no jar in it never counts as a host that
    // took the jar - `sent-no-jar` is not `acked`.
    expect(await firstPushed).toBe(0);

    // A second capture on the SAME standing id, this time with a healthy jar
    // read: its own ack must satisfy its own slot - proving the first
    // frame's ack did not spuriously satisfy this next slot in the
    // ack-in-send-order sequence.
    const secondPushed = registry.capturePrimaryProfileOnEveryHost([]);
    await Promise.resolve();
    await Promise.resolve();
    await Promise.resolve();

    const captured = session.framesOfKind("primaryProfileCaptured");
    expect(captured).toHaveLength(2);
    expect(captured[1]?.status).toBe("captured");

    session.emit(
      {
        kind: "primaryProfileCaptureAck",
        hasBinaryPayload: false,
        requestId: "standing-1",
      },
      null,
    );

    expect(await secondPushed).toBe(1);
  });

  it("runs the import's push and the final capture independently on one stream, since the final capture bypasses capturePrimaryProfileNow's lane", async () => {
    const session = await openLiveStream(harness, registry, "window-1");
    session.emit(
      {
        kind: "capturePrimaryProfile",
        hasBinaryPayload: false,
        requestId: "standing-1",
        standing: true,
      },
      null,
    );

    // Two callers overlapping on the SAME stream - a login import's push
    // beside the quit-path flush. The final capture is deliberately NOT
    // routed through `capturePrimaryProfileNow`'s in-flight/trailing lane
    // (the import's own push takes that lane from inside its barrier, and a
    // final capture queued ahead of it there would have the push wait on the
    // capture that waits on the push) - so both read the jar and send their
    // own frame independently, quoting the one standing id.
    const pushed = registry.capturePrimaryProfileOnEveryHost([]);
    const flushed = registry.captureFinalPrimaryProfiles("window-1");
    await Promise.resolve();
    await Promise.resolve();
    await Promise.resolve();

    expect(harness.jar.captures).toBe(2);
    expect(session.framesOfKind("primaryProfileCaptured")).toHaveLength(2);

    // Acks are attributed in SEND order under the standing id: the first ack
    // satisfies the push's frame, sent first.
    session.emit(
      {
        kind: "primaryProfileCaptureAck",
        hasBinaryPayload: false,
        requestId: "standing-1",
      },
      null,
    );
    expect(await pushed).toBe(1);

    // The second ack satisfies the final capture's own slot.
    session.emit(
      {
        kind: "primaryProfileCaptureAck",
        hasBinaryPayload: false,
        requestId: "standing-1",
      },
      null,
    );
    await flushed;
  });

  it("a third caller during the same in-flight capture shares the one trailing capture", async () => {
    const session = await openLiveStream(harness, registry, "window-1");
    session.emit(
      {
        kind: "capturePrimaryProfile",
        hasBinaryPayload: false,
        requestId: "standing-1",
        standing: true,
      },
      null,
    );

    // Three back-to-back callers on the same stream, all arriving while the
    // first capture is still in flight. The second and third must share ONE
    // trailing capture rather than each minting their own - a burst of
    // overlapping callers costs two frames total on this stream, never one
    // per caller.
    const first = registry.capturePrimaryProfileOnEveryHost([]);
    const second = registry.capturePrimaryProfileOnEveryHost([]);
    const third = registry.capturePrimaryProfileOnEveryHost([]);
    await Promise.resolve();
    await Promise.resolve();
    await Promise.resolve();

    expect(harness.jar.captures).toBe(1);
    expect(session.framesOfKind("primaryProfileCaptured")).toHaveLength(1);

    session.emit(
      {
        kind: "primaryProfileCaptureAck",
        hasBinaryPayload: false,
        requestId: "standing-1",
      },
      null,
    );
    for (let tick = 0; tick < 8; tick += 1) {
      await Promise.resolve();
    }

    // Exactly ONE more frame for the shared trailing capture - not two.
    expect(harness.jar.captures).toBe(2);
    expect(session.framesOfKind("primaryProfileCaptured")).toHaveLength(2);

    session.emit(
      {
        kind: "primaryProfileCaptureAck",
        hasBinaryPayload: false,
        requestId: "standing-1",
      },
      null,
    );

    expect(await first).toBe(1);
    expect(await second).toBe(1);
    expect(await third).toBe(1);
  });

  it("counts no host for an import push when none issued a standing capture request", async () => {
    const session = await openLiveStream(harness, registry, "window-1");

    const notified = await registry.capturePrimaryProfileOnEveryHost([]);

    // Zero is the ordinary opportunistic outcome the Done step reports as
    // "saved on this machine", not a failure - and the jar is never even read,
    // because a capture answering no standing id would be refused there.
    expect(notified).toBe(0);
    expect(harness.jar.captures).toBe(0);
    expect(session.framesOfKind("primaryProfileCaptured")).toHaveLength(0);
  });

  it("relays a renderer's tab request onto the stream verbatim", async () => {
    const session = await openLiveStream(harness, registry, "window-1");

    registry.send("window-1", OPEN_REQUEST, {
      kind: "openTab",
      hasBinaryPayload: false,
      requestId: "open-1",
      sessionId: null,
      url: "https://example.com/",
    });

    expect(session.framesOfKind("openTab")).toHaveLength(1);
  });

  it("refuses a window's streams past the per-window cap, and bounds only that window", async () => {
    for (let index = 0; index < 13; index += 1) {
      registry.open("window-1", {
        ...OPEN_REQUEST,
        identityKey: `identity-${index}`,
      });
    }
    await settle();

    // Every distinct identity the renderer names costs a socket, a relay
    // attach, an attestation and a whole contributed-set replay, so a renderer
    // that loops the key is bounded rather than amplified.
    expect(harness.clients).toHaveLength(12);
    expect(vi.mocked(log.warn).mock.calls).toHaveLength(1);

    // The refused one is REPORTED, not dropped in silence: its renderer-side
    // session would otherwise sit in `connecting` for the life of the window.
    const refused = harness.emitted.filter(
      (entry) =>
        entry.envelope.key.identityKey === "identity-12" &&
        entry.envelope.event.kind === "status",
    );
    expect(lifecycles(refused)).toEqual(["failed"]);

    // The bound is per window, not per process: another window is untouched.
    registry.open("window-2", OPEN_REQUEST);
    await settle();

    expect(harness.clients).toHaveLength(13);
  });

  it("reports a stream that never reached a socket as failed and drops it, so the same key re-opens", async () => {
    harness.resolveHost = () => Promise.resolve(null);
    registry.open("window-1", OPEN_REQUEST);
    await settle();

    expect(lifecycles(harness.emitted)).toContain("failed");
    expect(harness.clients).toHaveLength(0);

    // Dropped from the registry entirely, so the re-open is not deduped
    // against a dead entry - the renderer's own retry is the recovery.
    harness.resolveHost = () => Promise.resolve(LOCAL_HOST_ENTRY);
    registry.open("window-1", OPEN_REQUEST);
    await settle();

    expect(harness.clients).toHaveLength(1);
  });

  it("charges the per-window cap only for streams that reached a socket", async () => {
    harness.resolveHost = () => Promise.resolve(null);
    for (let index = 0; index < 12; index += 1) {
      registry.open("window-1", {
        ...OPEN_REQUEST,
        identityKey: `identity-${index}`,
      });
    }
    await settle();
    expect(harness.clients).toHaveLength(0);

    // A stream that will never reach a socket holds no place under the cap.
    harness.resolveHost = () => Promise.resolve(LOCAL_HOST_ENTRY);
    registry.open("window-1", { ...OPEN_REQUEST, identityKey: "identity-12" });
    await settle();

    expect(harness.clients).toHaveLength(1);
  });

  it("opens ONE transport when a bearer rotation lands inside the directory read", async () => {
    const pending: Array<(entry: HostDirectoryEntry | null) => void> = [];
    harness.resolveHost = () =>
      new Promise<HostDirectoryEntry | null>((resolve) => {
        pending.push(resolve);
      });

    registry.open("window-1", OPEN_REQUEST);
    await Promise.resolve();
    expect(pending).toHaveLength(1);

    // The rotation tears this incarnation down and starts a second one while
    // the first directory read is still in flight.
    harness.rotateBearer();
    await Promise.resolve();
    expect(pending).toHaveLength(2);

    for (const resolve of pending) resolve(LOCAL_HOST_ENTRY);
    await settle();

    // The read that belongs to the torn-down incarnation must drop rather than
    // attach: two attaches would orphan a live client and leave two
    // subscribers on one epic.
    expect(harness.clients).toHaveLength(1);
    expect(harness.closedTransports).toEqual([]);
    const session = harness.clients[0]?.sessions[0];
    if (session === undefined) throw new Error("no stream was subscribed");
    session.emitStatus("open");
    session.emit(snapshotFrame(), null);
    expect(session.framesOfKind("electronTabLifecycleReady")).toHaveLength(1);
  });

  it("restarts the stream for a switched-to account and prices its store-key wrap against it", async () => {
    const first = await openLiveStream(harness, registry, "window-1");

    harness.userId = "user-2";
    harness.rotateBearer();
    await settle();

    // The wrap, the relay grant and the forget ledger are all priced against
    // the account the stream was OPENED for, so a switch cannot be pushed down
    // the open socket: it is torn down and re-opened for the new account.
    expect(first.closed).toBe(true);
    expect(harness.closedTransports).toEqual([0]);
    expect(harness.clients).toHaveLength(2);

    const second = harness.clients[1]?.sessions[0];
    if (second === undefined) throw new Error("the stream was not restarted");
    second.emitStatus("open");
    second.emit(
      {
        kind: "storeKeyWrapRequest",
        hasBinaryPayload: false,
        requestId: "wrap-1",
        rawKey: "cmF3S2V5",
      },
      null,
    );

    expect(harness.jar.wrapped).toEqual(["user-2:host-1:cmF3S2V5"]);
  });

  it("refuses a preview of a native guest that is off screen, and sends it once it is on screen", async () => {
    const session = await openLiveStream(harness, registry, "window-1");
    session.emit(createTabFrame(), null);
    await Promise.resolve();
    await Promise.resolve();
    await Promise.resolve();
    session.emit(
      {
        kind: "electronTabAccepted",
        hasBinaryPayload: false,
        requestId: "create-1",
        sessionId: "session-1",
        tabId: "tab-1",
        registrationId: "registration-1",
      },
      null,
    );
    await Promise.resolve();

    harness.tabs.emitStatus(tabStatus(false));
    registry.send("window-1", OPEN_REQUEST, {
      kind: "captureTabPreview",
      hasBinaryPayload: false,
      requestId: "preview-1",
      tabId: "tab-1",
    });

    // A preview is a screenshot of a signed-in page and `openTab` is one IPC
    // away, so a guest THIS desktop owns is photographed only while it is on
    // screen - otherwise a renderer could open the user's mail and read it
    // back with nothing appearing on the display.
    expect(session.framesOfKind("captureTabPreview")).toHaveLength(0);
    expect(vi.mocked(log.warn).mock.calls).toHaveLength(1);

    harness.tabs.emitStatus(tabStatus(true));
    registry.send("window-1", OPEN_REQUEST, {
      kind: "captureTabPreview",
      hasBinaryPayload: false,
      requestId: "preview-2",
      tabId: "tab-1",
    });

    expect(session.framesOfKind("captureTabPreview")).toHaveLength(1);
  });

  it("passes through a preview of a tab it owns no native guest for", async () => {
    const session = await openLiveStream(harness, registry, "window-1");

    registry.send("window-1", OPEN_REQUEST, {
      kind: "captureTabPreview",
      hasBinaryPayload: false,
      requestId: "preview-1",
      tabId: "tab-on-the-host",
    });

    // The picker's ordinary cross-host case: the host answers for its own
    // tabs, and nothing in this process can see them.
    expect(session.framesOfKind("captureTabPreview")).toHaveLength(1);
    expect(vi.mocked(log.warn).mock.calls).toHaveLength(0);
  });

  it("projects the UX frames a renderer renders from", async () => {
    const session = await openLiveStream(harness, registry, "window-1");

    session.emit(
      {
        kind: "caption",
        hasBinaryPayload: false,
        sessionId: "session-1",
        tabId: "tab-1",
        burstId: "burst-1",
        cellTitle: "Signed in",
      },
      null,
    );

    expect(renderedFrameKinds(harness.emitted)).toEqual([
      "snapshot",
      "caption",
    ]);
  });
});

describe("owner-level primary-profile delta carrier election", () => {
  let harness: RegistryHarness;
  let registry: BrowserSessionsRegistry;

  beforeEach(() => {
    vi.mocked(log.warn).mockClear();
    harness = createRegistryHarness();
    registry = new BrowserSessionsRegistry(harness.deps);
  });

  function ack(session: FakeStreamSession): void {
    session.emit(
      {
        kind: "primaryProfileForgetLedgerAck",
        hasBinaryPayload: false,
        revision: 0,
      },
      null,
    );
  }

  function delta(): BrowserPrimaryProfileDelta {
    return {
      domain: "example.com",
      cookies: SEED.cookies,
      removedKeys: [],
      issuedAt: 1,
    };
  }

  it("delivers once, on the most recently acked stream, when three ready streams exist for one host", async () => {
    const a = await openLiveStream(harness, registry, "window-a");
    const b = await openLiveStream(harness, registry, "window-b");
    const c = await openLiveStream(harness, registry, "window-c");

    ack(b);

    harness.jar.emitDelta(delta());

    expect(a.framesOfKind("primaryProfileDelta")).toHaveLength(0);
    expect(b.framesOfKind("primaryProfileDelta")).toHaveLength(1);
    expect(c.framesOfKind("primaryProfileDelta")).toHaveLength(0);
  });

  it("delivers to every open, lifecycle-ready stream for a host when none has acked", async () => {
    const a = await openLiveStream(harness, registry, "window-a");
    const b = await openLiveStream(harness, registry, "window-b");
    const c = await openLiveStream(harness, registry, "window-c");

    harness.jar.emitDelta(delta());

    expect(a.framesOfKind("primaryProfileDelta")).toHaveLength(1);
    expect(b.framesOfKind("primaryProfileDelta")).toHaveLength(1);
    expect(c.framesOfKind("primaryProfileDelta")).toHaveLength(1);
  });

  it("delivers on whichever ready stream acked MOST RECENTLY, not merely on any acked stream", async () => {
    const a = await openLiveStream(harness, registry, "window-a");
    const b = await openLiveStream(harness, registry, "window-b");

    ack(a);
    ack(b);

    harness.jar.emitDelta(delta());

    expect(a.framesOfKind("primaryProfileDelta")).toHaveLength(0);
    expect(b.framesOfKind("primaryProfileDelta")).toHaveLength(1);
  });

  it("an old incarnation's ack does not qualify a reconnected stream", async () => {
    const a = await openLiveStream(harness, registry, "window-a");
    const b = await openLiveStream(harness, registry, "window-b");

    ack(a);

    // `a` reconnects: a fresh incarnation that has been told nothing yet, so
    // it can ack nothing yet either - the retirement must reset its flag.
    a.emitStatus("reconnecting");
    a.emitStatus("open");
    a.emit(snapshotFrame(), null);

    harness.jar.emitDelta(delta());

    // Neither stream is acked now, so both are candidates - if the retired
    // incarnation's ack had survived the reconnect, `b` would be starved here.
    expect(a.framesOfKind("primaryProfileDelta")).toHaveLength(1);
    expect(b.framesOfKind("primaryProfileDelta")).toHaveLength(1);
  });

  it("delivers to each host once when one desktop holds a live stream to two hosts", async () => {
    const hostA = await openLiveStreamForHost(
      harness,
      registry,
      "window-1",
      "host-1",
    );
    const hostASibling = await openLiveStreamForHost(
      harness,
      registry,
      "window-2",
      "host-1",
    );
    const hostB = await openLiveStreamForHost(
      harness,
      registry,
      "window-1",
      "host-2",
    );
    const hostBSibling = await openLiveStreamForHost(
      harness,
      registry,
      "window-2",
      "host-2",
    );
    ack(hostA);
    ack(hostB);

    harness.jar.emitDelta(delta());

    expect(hostA.framesOfKind("primaryProfileDelta")).toHaveLength(1);
    expect(hostB.framesOfKind("primaryProfileDelta")).toHaveLength(1);
    expect(hostASibling.framesOfKind("primaryProfileDelta")).toHaveLength(0);
    expect(hostBSibling.framesOfKind("primaryProfileDelta")).toHaveLength(0);
  });

  it("a stream that closes stops being a candidate on the next delta", async () => {
    const a = await openLiveStream(harness, registry, "window-a");
    const b = await openLiveStream(harness, registry, "window-b");

    ack(a);
    a.emitStatus("closed");

    harness.jar.emitDelta(delta());

    expect(a.framesOfKind("primaryProfileDelta")).toHaveLength(0);
    expect(b.framesOfKind("primaryProfileDelta")).toHaveLength(1);
  });

  // Across an account change the previous account's streams can still be
  // live while the next account's open: each speaks for its own account.
  it("carries a delta of one account's jar, and its Remove all, to that account's homes alone", async () => {
    harness.userId = "user-2";
    const other = await openLiveStream(harness, registry, "window-other");
    harness.userId = "user-1";
    const own = await openLiveStream(harness, registry, "window-own");

    harness.jar.emitDelta(delta());
    const hosts = registry.prepareForgetLogins("user-1")();

    expect(own.framesOfKind("primaryProfileDelta")).toHaveLength(1);
    expect(other.framesOfKind("primaryProfileDelta")).toHaveLength(0);
    expect(hosts).toEqual(new Map([[OPEN_REQUEST.hostId, true]]));
    expect(own.framesOfKind("forgetLogins")).toHaveLength(1);
    expect(other.framesOfKind("forgetLogins")).toHaveLength(0);
  });

  it("tells a home its digest only once the jar is its account's, and then as its attach digest", async () => {
    harness.jar.jarAccount = "user-0";
    harness.jar.legacyForgets = {
      forgetAllAt: null,
      domains: [{ domain: "legacy.test", forgottenAt: 1 }],
      revision: 0,
    };
    const stream = await openLiveStream(harness, registry, "window-a");
    expect(stream.framesOfKind("primaryProfileForgetLedger")).toEqual([]);

    harness.jar.jarAccount = "user-1";
    harness.jar.emitLedgerChange();

    expect(stream.framesOfKind("primaryProfileForgetLedger")).toEqual([
      {
        kind: "primaryProfileForgetLedger",
        hasBinaryPayload: false,
        forgetAllAt: null,
        domains: [{ domain: "legacy.test", forgottenAt: 1 }],
        revision: 0,
      },
    ]);
  });
});

describe("desktop DevTools port reports", () => {
  it("reports a local port only after identity attestation", async () => {
    const harness = createRegistryHarness();
    let reads = 0;
    harness.deps = {
      ...harness.deps,
      readDevToolsPort: async () => {
        reads += 1;
        return 9333;
      },
    };
    const registry = new BrowserSessionsRegistry(harness.deps);
    const session = await openLiveStream(harness, registry, "window-devtools");
    await settle();

    expect(reads).toBe(0);
    expect(session.framesOfKind("desktopDevToolsPort")).toEqual([]);
    emitLegacyIdentityChallenge(session, "challenge-1");
    await vi.waitFor(() =>
      expect(session.framesOfKind("desktopDevToolsPort")).toHaveLength(1),
    );

    expect(session.framesOfKind("desktopDevToolsPort")).toEqual([
      { kind: "desktopDevToolsPort", hasBinaryPayload: false, port: 9333 },
    ]);
    const firstAttest = session.sentFrames.findIndex(
      (frame) => frame.kind === "desktopIdentityAttest",
    );
    const firstPort = session.sentFrames.findIndex(
      (frame) => frame.kind === "desktopDevToolsPort",
    );
    expect(firstAttest).toBeGreaterThanOrEqual(0);
    expect(firstAttest).toBeLessThan(firstPort);
    registry.dispose();
  });

  it("reports a local port again after a fresh connection is attested", async () => {
    const harness = createRegistryHarness();
    let reads = 0;
    harness.deps = {
      ...harness.deps,
      readDevToolsPort: async () => {
        reads += 1;
        return 9333;
      },
    };
    const registry = new BrowserSessionsRegistry(harness.deps);
    const session = await openLiveStream(harness, registry, "window-reconnect");
    emitLegacyIdentityChallenge(session, "challenge-initial");
    await vi.waitFor(() =>
      expect(session.framesOfKind("desktopDevToolsPort")).toHaveLength(1),
    );

    session.emitStatus("reconnecting");
    session.emitStatus("open");
    session.emit(snapshotFrame(), null);
    await settle();
    expect(session.framesOfKind("desktopDevToolsPort")).toHaveLength(1);
    emitLegacyIdentityChallenge(session, "challenge-2");
    await vi.waitFor(() =>
      expect(session.framesOfKind("desktopDevToolsPort")).toHaveLength(2),
    );
    expect(reads).toBe(2);
    expect(session.framesOfKind("desktopDevToolsPort")).toHaveLength(2);
    const sentKinds = session.sentFrames.map((frame) => frame.kind);
    const secondAttest = sentKinds.lastIndexOf("desktopIdentityAttest");
    const secondPort = sentKinds.lastIndexOf("desktopDevToolsPort");
    expect(secondAttest).toBeGreaterThanOrEqual(0);
    expect(secondAttest).toBeLessThan(secondPort);
    registry.dispose();
  });

  it("sends no report when a local connection has no port", async () => {
    const harness = createRegistryHarness();
    harness.deps = { ...harness.deps, readDevToolsPort: async () => null };
    const registry = new BrowserSessionsRegistry(harness.deps);
    const local = await openLiveStream(harness, registry, "window-null-port");
    emitLegacyIdentityChallenge(local, "challenge-null");
    await settle();
    expect(local.framesOfKind("desktopDevToolsPort")).toEqual([]);
    expect(local.framesOfKind("desktopIdentityAttest")).toHaveLength(1);
    registry.dispose();
  });

  it("does not read or report the port when local identity attestation is unavailable", async () => {
    const harness = createRegistryHarness();
    let reads = 0;
    harness.deps = {
      ...harness.deps,
      readDevToolsPort: async () => {
        reads += 1;
        return 9333;
      },
    };
    harness.jar.port.attestDesktopIdentity = async () => null;
    const registry = new BrowserSessionsRegistry(harness.deps);
    const session = await openLiveStream(harness, registry, "window-no-attest");
    emitLegacyIdentityChallenge(session, "challenge-no-attest");
    await settle();

    expect(reads).toBe(0);
    expect(session.framesOfKind("desktopIdentityAttest")).toEqual([]);
    expect(session.framesOfKind("desktopDevToolsPort")).toEqual([]);
    registry.dispose();
  });

  it("drops a successful attestation that resolves for a replaced connection", async () => {
    const harness = createRegistryHarness();
    const pending = deferred<typeof DESKTOP_IDENTITY_FIXTURE | null>();
    let portReads = 0;
    harness.deps = {
      ...harness.deps,
      readDevToolsPort: async () => {
        portReads += 1;
        return 9333;
      },
    };
    harness.jar.port.attestDesktopIdentity = () => pending.promise;
    const registry = new BrowserSessionsRegistry(harness.deps);
    const session = await openLiveStream(
      harness,
      registry,
      "window-attest-old",
    );
    emitLegacyIdentityChallenge(session, "challenge-A");

    session.emitStatus("reconnecting");
    session.emitStatus("open");
    session.emit(snapshotFrame(), null);
    await vi.waitFor(() =>
      expect(session.framesOfKind("electronTabLifecycleReady")).toHaveLength(2),
    );

    pending.resolve(DESKTOP_IDENTITY_FIXTURE);
    await pending.promise;
    expect(session.framesOfKind("desktopIdentityAttest")).toEqual([]);
    expect(session.framesOfKind("desktopDevToolsPort")).toEqual([]);
    expect(portReads).toBe(0);
    registry.dispose();
  });

  it("does not mark the new connection unavailable when an old attestation rejects", async () => {
    const harness = createRegistryHarness();
    const pending = deferred<typeof DESKTOP_IDENTITY_FIXTURE | null>();
    let attestCalls = 0;
    harness.jar.port.attestDesktopIdentity = () => {
      attestCalls += 1;
      return attestCalls === 1
        ? pending.promise
        : Promise.resolve(DESKTOP_IDENTITY_FIXTURE);
    };
    const registry = new BrowserSessionsRegistry(harness.deps);
    const session = await openLiveStream(
      harness,
      registry,
      "window-attest-error",
    );
    const releaseOld = registry.acquirePreparation(
      "window-attest-error",
      OPEN_REQUEST,
      () => undefined,
    );
    if (releaseOld === null)
      throw new Error("expected the first preparation to be held");
    emitLegacyIdentityChallenge(session, "challenge-A");

    session.emitStatus("reconnecting");
    session.emitStatus("open");
    session.emit(snapshotFrame(), null);
    await vi.waitFor(() =>
      expect(session.framesOfKind("electronTabLifecycleReady")).toHaveLength(2),
    );
    releaseOld();

    let newPreparationUnavailable = 0;
    const releaseNew = registry.acquirePreparation(
      "window-attest-error",
      OPEN_REQUEST,
      () => {
        newPreparationUnavailable += 1;
      },
    );
    if (releaseNew === null)
      throw new Error("expected the reconnected preparation to be held");

    pending.reject(new Error("fixture identity signing failure"));
    await pending.promise.catch(() => undefined);
    emitLegacyIdentityChallenge(session, "challenge-B");
    await vi.waitFor(() =>
      expect(session.framesOfKind("desktopIdentityAttest")).toHaveLength(1),
    );

    expect(session.framesOfKind("desktopIdentityAttest")[0]?.requestId).toBe(
      "challenge-B",
    );
    expect(newPreparationUnavailable).toBe(0);
    releaseNew();
    registry.dispose();
  });

  it.each(["returns null", "rejects"] as const)(
    "sends no hybrid attestation and marks held preparations unavailable when the hybrid signer %s",
    async (failure) => {
      const harness = createRegistryHarness();
      let portReads = 0;
      harness.deps = {
        ...harness.deps,
        readDevToolsPort: async () => {
          portReads += 1;
          return 9333;
        },
      };
      harness.jar.port.attestHybridDesktopIdentity = () =>
        failure === "returns null"
          ? Promise.resolve(null)
          : Promise.reject(new Error("fixture hybrid signing failure"));
      const registry = new BrowserSessionsRegistry(harness.deps);
      const session = await openLiveStream(harness, registry, "window-hybrid");
      let unavailable = 0;
      const release = registry.acquirePreparation(
        "window-hybrid",
        OPEN_REQUEST,
        () => {
          unavailable += 1;
        },
      );
      if (release === null) throw new Error("expected a held preparation");

      emitHybridIdentityChallenge(session, "hybrid-fail");
      await vi.waitFor(() => expect(unavailable).toBe(1));

      expect(session.framesOfKind("desktopIdentityHybridAttest")).toEqual([]);
      expect(session.framesOfKind("desktopIdentityAttest")).toEqual([]);
      expect(session.framesOfKind("desktopDevToolsPort")).toEqual([]);
      expect(portReads).toBe(0);
      release();
      registry.dispose();
    },
  );

  it("drops a hybrid attestation that resolves for a replaced connection", async () => {
    const harness = createRegistryHarness();
    const pending = deferred<typeof HYBRID_DESKTOP_IDENTITY_FIXTURE | null>();
    let portReads = 0;
    harness.deps = {
      ...harness.deps,
      readDevToolsPort: async () => {
        portReads += 1;
        return 9333;
      },
    };
    harness.jar.port.attestHybridDesktopIdentity = () => pending.promise;
    const registry = new BrowserSessionsRegistry(harness.deps);
    const session = await openLiveStream(
      harness,
      registry,
      "window-hybrid-old",
    );
    emitHybridIdentityChallenge(session, "hybrid-A");

    session.emitStatus("reconnecting");
    session.emitStatus("open");
    session.emit(snapshotFrame(), null);
    await vi.waitFor(() =>
      expect(session.framesOfKind("electronTabLifecycleReady")).toHaveLength(2),
    );

    pending.resolve(HYBRID_DESKTOP_IDENTITY_FIXTURE);
    await pending.promise;
    expect(session.framesOfKind("desktopIdentityHybridAttest")).toEqual([]);
    expect(session.framesOfKind("desktopDevToolsPort")).toEqual([]);
    expect(portReads).toBe(0);
    registry.dispose();
  });

  it("neither sends nor marks the new connection unavailable when an old hybrid signing rejects", async () => {
    const harness = createRegistryHarness();
    const pending = deferred<typeof HYBRID_DESKTOP_IDENTITY_FIXTURE | null>();
    let calls = 0;
    harness.jar.port.attestHybridDesktopIdentity = () => {
      calls += 1;
      return calls === 1
        ? pending.promise
        : Promise.resolve(HYBRID_DESKTOP_IDENTITY_FIXTURE);
    };
    const registry = new BrowserSessionsRegistry(harness.deps);
    const session = await openLiveStream(
      harness,
      registry,
      "window-hybrid-error",
    );
    const releaseOld = registry.acquirePreparation(
      "window-hybrid-error",
      OPEN_REQUEST,
      () => undefined,
    );
    if (releaseOld === null)
      throw new Error("expected the first preparation to be held");
    emitHybridIdentityChallenge(session, "hybrid-A");

    session.emitStatus("reconnecting");
    session.emitStatus("open");
    session.emit(snapshotFrame(), null);
    await vi.waitFor(() =>
      expect(session.framesOfKind("electronTabLifecycleReady")).toHaveLength(2),
    );
    releaseOld();
    let newUnavailable = 0;
    const releaseNew = registry.acquirePreparation(
      "window-hybrid-error",
      OPEN_REQUEST,
      () => {
        newUnavailable += 1;
      },
    );
    if (releaseNew === null)
      throw new Error("expected the reconnected preparation to be held");

    pending.reject(new Error("fixture hybrid signing failure"));
    await pending.promise.catch(() => undefined);
    emitHybridIdentityChallenge(session, "hybrid-B");
    await vi.waitFor(() =>
      expect(session.framesOfKind("desktopIdentityHybridAttest")).toHaveLength(
        1,
      ),
    );

    expect(
      session.framesOfKind("desktopIdentityHybridAttest")[0]?.requestId,
    ).toBe("hybrid-B");
    expect(newUnavailable).toBe(0);
    releaseNew();
    registry.dispose();
  });

  describe("identity signing and the preparation gate", () => {
    const PROTOCOLS = [
      {
        name: "hybrid",
        frame: "desktopIdentityHybridAttest",
        challenge: emitHybridIdentityChallenge,
      },
      {
        name: "classical",
        frame: "desktopIdentityAttest",
        challenge: emitLegacyIdentityChallenge,
      },
    ] as const;
    const CASES = PROTOCOLS.flatMap((protocol) =>
      (["returns null", "rejects"] as const).map(
        (failure) => [protocol, failure] as const,
      ),
    );
    const noop = (): void => undefined;

    it.each(CASES)(
      "re-enables new preparations when the same open %s stream attests after its signer %s",
      async (protocol, failure) => {
        const harness = createRegistryHarness();
        let calls = 0;
        const answer = <T>(fixture: T): Promise<T | null> => {
          calls += 1;
          if (calls > 1) return Promise.resolve(fixture);
          return failure === "returns null"
            ? Promise.resolve(null)
            : Promise.reject(new Error("fixture signing failure"));
        };
        if (protocol.name === "hybrid")
          harness.jar.port.attestHybridDesktopIdentity = () =>
            answer(HYBRID_DESKTOP_IDENTITY_FIXTURE);
        else
          harness.jar.port.attestDesktopIdentity = () =>
            answer(DESKTOP_IDENTITY_FIXTURE);
        const registry = new BrowserSessionsRegistry(harness.deps);
        const session = await openLiveStream(
          harness,
          registry,
          "window-recover",
        );
        let unavailable = 0;
        const held = registry.acquirePreparation(
          "window-recover",
          OPEN_REQUEST,
          () => {
            unavailable += 1;
          },
        );
        if (held === null) throw new Error("expected a held preparation");

        protocol.challenge(session, "fail");
        await vi.waitFor(() => expect(unavailable).toBe(1));
        expect(
          registry.acquirePreparation("window-recover", OPEN_REQUEST, noop),
        ).toBeNull();

        protocol.challenge(session, "retry");
        await vi.waitFor(() =>
          expect(session.framesOfKind(protocol.frame)).toHaveLength(1),
        );
        const recovered = registry.acquirePreparation(
          "window-recover",
          OPEN_REQUEST,
          noop,
        );
        expect(recovered).not.toBeNull();
        recovered?.();
        registry.dispose();
      },
    );

    it("recovers after a held reconnect that continues the same connection", async () => {
      const harness = createRegistryHarness();
      let calls = 0;
      harness.jar.port.attestHybridDesktopIdentity = () => {
        calls += 1;
        return Promise.resolve(
          calls === 1 ? null : HYBRID_DESKTOP_IDENTITY_FIXTURE,
        );
      };
      const registry = new BrowserSessionsRegistry(harness.deps);
      const session = await openLiveStream(
        harness,
        registry,
        "window-continue",
      );
      let unavailable = 0;
      const held = registry.acquirePreparation(
        "window-continue",
        OPEN_REQUEST,
        () => {
          unavailable += 1;
        },
      );
      if (held === null) throw new Error("expected a held preparation");
      emitHybridIdentityChallenge(session, "fail");
      await vi.waitFor(() => expect(unavailable).toBe(1));

      session.emitContinuityStatus("reconnecting", "held");
      session.emitContinuityStatus("open", "continued");
      expect(
        registry.acquirePreparation("window-continue", OPEN_REQUEST, noop),
      ).toBeNull();
      emitHybridIdentityChallenge(session, "retry");
      await vi.waitFor(() =>
        expect(
          session.framesOfKind("desktopIdentityHybridAttest"),
        ).toHaveLength(1),
      );
      const recovered = registry.acquirePreparation(
        "window-continue",
        OPEN_REQUEST,
        noop,
      );
      expect(recovered).not.toBeNull();
      recovered?.();
      registry.dispose();
    });

    it.each([
      ["closes", (session: FakeStreamSession) => session.emitStatus("closed")],
      [
        "is refused",
        (session: FakeStreamSession) => session.emitFatal("Unauthorized."),
      ],
      [
        "is incompatible",
        (session: FakeStreamSession) =>
          session.emitIncompatible("browser.sessions", "Unsupported"),
      ],
    ] as const)(
      "never lets an attestation revive a renderer-held stream that %s",
      async (_name, end) => {
        const harness = createRegistryHarness();
        const pending = deferred<
          typeof HYBRID_DESKTOP_IDENTITY_FIXTURE | null
        >();
        let calls = 0;
        harness.jar.port.attestHybridDesktopIdentity = () => {
          calls += 1;
          return calls === 1
            ? pending.promise
            : Promise.resolve(HYBRID_DESKTOP_IDENTITY_FIXTURE);
        };
        const registry = new BrowserSessionsRegistry(harness.deps);
        const session = await openLiveStream(harness, registry, "window-ended");
        emitHybridIdentityChallenge(session, "in-flight");
        end(session);
        // A refusal invalidates the host's directory row, and a later frame
        // would then evict this stream, so `acquirePreparation` would open a
        // new one. Republish the row so every check below reads the same stream.
        harness.publishDirectoryEntry(OPEN_REQUEST.hostId, LOCAL_HOST_ENTRY);
        const streamsOpened = harness.clients.length;

        pending.resolve(HYBRID_DESKTOP_IDENTITY_FIXTURE);
        await pending.promise;
        await settle();
        expect(session.framesOfKind("desktopIdentityHybridAttest")).toEqual([]);
        expect(
          registry.acquirePreparation("window-ended", OPEN_REQUEST, noop),
        ).toBeNull();

        emitHybridIdentityChallenge(session, "after-end");
        await settle();

        expect(session.framesOfKind("desktopIdentityHybridAttest")).toEqual([]);
        expect(
          registry.acquirePreparation("window-ended", OPEN_REQUEST, noop),
        ).toBeNull();
        expect(harness.clients).toHaveLength(streamsOpened);
        registry.dispose();
      },
    );

    it("keeps an adopted demand-only 2.1 stream unavailable after it attests", async () => {
      const harness = createRegistryHarness();
      harness.jar.port.attestDesktopIdentity = () =>
        Promise.resolve(DESKTOP_IDENTITY_FIXTURE);
      const registry = new BrowserSessionsRegistry(harness.deps);
      let unavailable = 0;
      const held = registry.acquirePreparation(
        "window-legacy-21",
        OPEN_REQUEST,
        () => {
          unavailable += 1;
        },
      );
      if (held === null) throw new Error("expected a held preparation");
      registry.open("window-legacy-21", OPEN_REQUEST);
      await Promise.resolve();
      await Promise.resolve();
      const session = harness.clients[harness.clients.length - 1]?.sessions[0];
      if (session === undefined) throw new Error("no stream was subscribed");
      session.negotiatedSchemaVersion = { major: 2, minor: 1 };
      session.emitStatus("open");
      session.emit(snapshotFrame(), null);
      await vi.waitFor(() => expect(unavailable).toBe(1));

      session.emit(
        {
          kind: "desktopIdentityChallenge",
          hasBinaryPayload: false,
          requestId: "chal-21",
          nonce: "bm9uY2U=",
        },
        null,
      );
      await vi.waitFor(() =>
        expect(session.framesOfKind("desktopIdentityAttest")).toHaveLength(1),
      );

      expect(
        registry.acquirePreparation("window-legacy-21", OPEN_REQUEST, noop),
      ).toBeNull();
      registry.dispose();
    });

    it("does not let a superseded connection's late attestation revive the new connection's refused preparations", async () => {
      const harness = createRegistryHarness();
      const stale = deferred<typeof HYBRID_DESKTOP_IDENTITY_FIXTURE | null>();
      let calls = 0;
      harness.jar.port.attestHybridDesktopIdentity = () => {
        calls += 1;
        return calls === 1 ? stale.promise : Promise.resolve(null);
      };
      const registry = new BrowserSessionsRegistry(harness.deps);
      const session = await openLiveStream(
        harness,
        registry,
        "window-superseded",
      );
      emitHybridIdentityChallenge(session, "old");
      session.emitStatus("reconnecting");
      session.emitStatus("open");
      session.emit(snapshotFrame(), null);
      let unavailable = 0;
      const held = registry.acquirePreparation(
        "window-superseded",
        OPEN_REQUEST,
        () => {
          unavailable += 1;
        },
      );
      if (held === null) throw new Error("expected a held preparation");
      emitHybridIdentityChallenge(session, "new");
      await vi.waitFor(() => expect(unavailable).toBe(1));

      stale.resolve(HYBRID_DESKTOP_IDENTITY_FIXTURE);
      await stale.promise;
      await settle();

      expect(session.framesOfKind("desktopIdentityHybridAttest")).toEqual([]);
      expect(
        registry.acquirePreparation("window-superseded", OPEN_REQUEST, noop),
      ).toBeNull();
      registry.dispose();
    });

    it("drops an attestation that settles after the registry is disposed", async () => {
      const harness = createRegistryHarness();
      const pending = deferred<typeof HYBRID_DESKTOP_IDENTITY_FIXTURE | null>();
      harness.jar.port.attestHybridDesktopIdentity = () => pending.promise;
      const registry = new BrowserSessionsRegistry(harness.deps);
      const session = await openLiveStream(
        harness,
        registry,
        "window-disposed",
      );
      emitHybridIdentityChallenge(session, "in-flight");

      registry.dispose();
      pending.resolve(HYBRID_DESKTOP_IDENTITY_FIXTURE);
      await pending.promise;
      await settle();

      expect(session.framesOfKind("desktopIdentityHybridAttest")).toEqual([]);
      expect(
        registry.acquirePreparation("window-disposed", OPEN_REQUEST, noop),
      ).toBeNull();
    });
  });

  it("does not report a local DevTools port on a remote connection", async () => {
    const harness = createRegistryHarness();
    let reads = 0;
    harness.deps = {
      ...harness.deps,
      readDevToolsPort: async () => {
        reads += 1;
        return 9333;
      },
    };
    const registry = new BrowserSessionsRegistry(harness.deps);
    const remoteHostId = "remote-host";
    const remoteEntry: HostDirectoryEntry = {
      hostId: remoteHostId,
      label: remoteHostId,
      kind: "remote",
      websocketUrl: "wss://example.test",
      version: "2.0.0",
      transportDialability: "dialable",
    };
    harness.publishDirectoryEntry(remoteHostId, remoteEntry);
    harness.resolveHost = async () => remoteEntry;
    const remote = await openLiveStreamForHost(
      harness,
      registry,
      "window-remote",
      remoteHostId,
    );
    emitLegacyIdentityChallenge(remote, "challenge-remote");
    await settle();
    expect(reads).toBe(0);
    expect(remote.framesOfKind("desktopDevToolsPort")).toEqual([]);
    registry.dispose();
  });

  it("drops a delayed port read when reconnect replaces its connection", async () => {
    const harness = createRegistryHarness();
    const oldRead: { resolve: ((port: number | null) => void) | null } = {
      resolve: null,
    };
    let reads = 0;
    harness.deps = {
      ...harness.deps,
      readDevToolsPort: () => {
        reads += 1;
        if (reads === 1) {
          return new Promise((resolve) => {
            oldRead.resolve = resolve;
          });
        }
        return Promise.resolve(null);
      },
    };
    const registry = new BrowserSessionsRegistry(harness.deps);
    const session = await openLiveStream(harness, registry, "window-replaced");
    expect(reads).toBe(0);
    emitLegacyIdentityChallenge(session, "challenge-old");
    await settle();
    expect(reads).toBe(1);

    session.emitStatus("reconnecting");
    session.emitStatus("open");
    session.emit(snapshotFrame(), null);
    await settle();
    emitLegacyIdentityChallenge(session, "challenge-new");
    await settle();
    expect(reads).toBe(2);
    if (oldRead.resolve === null)
      throw new Error("expected the old read to be pending");
    oldRead.resolve(9333);
    await settle();

    expect(session.framesOfKind("desktopDevToolsPort")).toEqual([]);
    registry.dispose();
  });

  it("drops a delayed port read when its connection closes", async () => {
    const harness = createRegistryHarness();
    const delayed: { resolve: ((port: number | null) => void) | null } = {
      resolve: null,
    };
    harness.deps = {
      ...harness.deps,
      readDevToolsPort: () =>
        new Promise((resolve) => {
          delayed.resolve = resolve;
        }),
    };
    const registry = new BrowserSessionsRegistry(harness.deps);
    const session = await openLiveStream(harness, registry, "window-closed");
    emitLegacyIdentityChallenge(session, "challenge-close");
    await settle();

    session.emitStatus("closed");
    if (delayed.resolve === null)
      throw new Error("expected the port read to be pending");
    delayed.resolve(9333);
    await settle();

    expect(session.framesOfKind("desktopDevToolsPort")).toEqual([]);
    registry.dispose();
  });
});

/** A remote host as production reads it: a host-list row, converted. */
function remoteEntryOwnedBy(
  hostId: string,
  owner: HostOwnerPrincipal,
): HostDirectoryEntry {
  const listed = hostListResultForOwner(hostId, owner);
  const item = listed.kind === "ok" ? listed.response.hosts[0] : undefined;
  if (item === undefined) throw new Error("expected a host-list row");
  return hostListItemToDirectoryEntry(item, `wss://relay.test/${hostId}`);
}

function personalRemoteEntry(hostId: string): HostDirectoryEntry {
  return remoteEntryOwnedBy(hostId, PERSONAL_OWNER);
}

/** A cloud sandbox owned by `owner`, and by its team when `owner` is one. */
function sandboxEntryOwnedBy(
  hostId: string,
  owner: HostOwnerPrincipal,
): RemoteHostDirectoryEntry {
  const entry = remoteEntryOwnedBy(hostId, owner);
  if (!isRemoteHostDirectoryEntry(entry))
    throw new Error("expected a remote row");
  return {
    ...entry,
    sandbox: {
      state: null,
      frozen: false,
      profile: null,
      ownerTeamName: owner.kind === "team" ? owner.name : null,
      ownerTeamId: owner.kind === "team" ? owner.id : null,
    },
  };
}

function acceptanceFrame(
  desktopWindowId: string,
  accepted: boolean,
): BrowserSessionsServerFrame {
  return {
    kind: "remoteDesktopLifecycleAcceptance",
    hasBinaryPayload: false,
    desktopWindowId,
    accepted,
    refusalReason: accepted ? null : "host_disallows_remote_runtime",
  };
}

function statusesForHost(harness: RegistryHarness, hostId: string) {
  return harness.emitted
    .filter((entry) => entry.envelope.key.hostId === hostId)
    .map((entry) => entry.envelope.event)
    .filter((event) => event.kind === "status")
    .map((event) => ({
      lifecycle: event.lifecycle,
      continuity: event.continuity,
      pending: event.remoteDesktopPlacementPending,
    }));
}

/** Opens a stream that negotiated `browser.sessions@2.<minor>`, open with its snapshot delivered. */
async function openStreamWithVersion(
  harness: RegistryHarness,
  registry: BrowserSessionsRegistry,
  windowId: string,
  hostId: string,
  minor: number,
): Promise<FakeStreamSession> {
  const nextClient = harness.nextClient();
  registry.open(windowId, { ...OPEN_REQUEST, hostId });
  const client = await nextClient;
  const session = client.sessions[0];
  if (session === undefined) throw new Error("expected session");
  session.negotiatedSchemaVersion = { major: 2, minor };
  session.emitStatus("open");
  session.emit(snapshotFrame(), null);
  return session;
}

describe("remote desktop lifecycle readiness, capability gating, and acceptance", () => {
  it("opens a personal remote stream and sends remoteDesktopLifecycleReady without a local host", async () => {
    const harness = createRegistryHarness();
    const remoteHostId = "remote-host-no-local";
    const remoteEntry = personalRemoteEntry(remoteHostId);
    harness.localHostId = null;
    harness.publishDirectoryEntry(remoteHostId, remoteEntry);
    harness.resolveHost = async () => remoteEntry;
    harness.deps = {
      ...harness.deps,
      readDeviceLabel: async () => "Hardik MacBook",
    };
    const registry = new BrowserSessionsRegistry(harness.deps);

    const remote = await openStreamWithVersion(
      harness,
      registry,
      "window-1",
      remoteHostId,
      4,
    );
    await vi.waitFor(() =>
      expect(remote.framesOfKind("remoteDesktopLifecycleReady")).toHaveLength(
        1,
      ),
    );
    expect(remote.framesOfKind("remoteDesktopLifecycleReady")[0]).toMatchObject(
      {
        desktopWindowId: "window-1",
        deviceLabel: "Hardik MacBook",
      },
    );
    expect(
      remote.framesOfKind("nativeGuestReleaseRouteCapability"),
    ).toHaveLength(1);
    expect(remote.framesOfKind("electronTabLifecycleReady")).toEqual([
      expect.objectContaining({ coLocatedHostId: null }),
    ]);
    expect(remote.framesOfKind("electronTabLifecycleReadyV2")).toHaveLength(0);
    registry.dispose();
  });

  it("tells a personal home a Remove all made while it was away when a hostless desktop reconnects, and tells a team host or a collaborator's host nothing", async () => {
    const harness = createRegistryHarness();
    const homeId = "remote-home";
    const teamId = "remote-team";
    const collaboratorId = "remote-collaborator";
    const homeEntry = personalRemoteEntry(homeId);
    const teamEntry = remoteEntryOwnedBy(teamId, TEAM_OWNER);
    // Personal, but another person's: it must not hear this user's sites.
    const collaboratorEntry = remoteEntryOwnedBy(collaboratorId, {
      kind: "user",
      id: "user-2",
    });
    harness.localHostId = null;
    harness.publishDirectoryEntry(homeId, homeEntry);
    harness.publishDirectoryEntry(teamId, teamEntry);
    harness.publishDirectoryEntry(collaboratorId, collaboratorEntry);
    const entries = new Map([
      [homeId, homeEntry],
      [teamId, teamEntry],
      [collaboratorId, collaboratorEntry],
    ]);
    harness.resolveHost = async (hostId) => entries.get(hostId) ?? null;
    const registry = new BrowserSessionsRegistry(harness.deps);
    const home = await openStreamWithVersion(
      harness,
      registry,
      "window-home",
      homeId,
      4,
    );
    const team = await openStreamWithVersion(
      harness,
      registry,
      "window-team",
      teamId,
      4,
    );
    const collaborator = await openStreamWithVersion(
      harness,
      registry,
      "window-collaborator",
      collaboratorId,
      4,
    );

    home.emitStatus("reconnecting");
    harness.jar.ledger = { forgetAllAt: 99, domains: [], revision: 3 };
    harness.jar.emitLedgerChange();
    home.emitStatus("open");
    home.emit(snapshotFrame(), null);

    expect(home.framesOfKind("primaryProfileForgetLedger").at(-1)).toEqual({
      kind: "primaryProfileForgetLedger",
      hasBinaryPayload: false,
      forgetAllAt: 99,
      domains: [],
      revision: 3,
    });
    home.emit(
      {
        kind: "primaryProfileForgetLedgerAck",
        hasBinaryPayload: false,
        revision: 3,
      },
      null,
    );
    expect(harness.jar.acks.at(-1)).toMatchObject({
      hostId: homeId,
      revision: 3,
      sentRevision: 3,
    });
    expect(team.framesOfKind("primaryProfileForgetLedger")).toEqual([]);
    expect(collaborator.framesOfKind("primaryProfileForgetLedger")).toEqual([]);
    registry.dispose();
  });

  it("tells a personal sandbox no team owns a Remove all made while it was away when a hostless desktop reconnects, and hears its ack, and a team's sandbox nothing", async () => {
    const harness = createRegistryHarness();
    const sandboxId = "remote-sandbox";
    const teamSandboxId = "remote-team-sandbox";
    const entries = new Map([
      [sandboxId, sandboxEntryOwnedBy(sandboxId, PERSONAL_OWNER)],
      [teamSandboxId, sandboxEntryOwnedBy(teamSandboxId, TEAM_OWNER)],
    ]);
    harness.localHostId = null;
    for (const [hostId, entry] of entries) {
      harness.publishDirectoryEntry(hostId, entry);
    }
    harness.resolveHost = async (hostId) => entries.get(hostId) ?? null;
    const registry = new BrowserSessionsRegistry(harness.deps);
    const sandbox = await openStreamWithVersion(
      harness,
      registry,
      "window-sandbox",
      sandboxId,
      4,
    );
    const teamSandbox = await openStreamWithVersion(
      harness,
      registry,
      "window-team-sandbox",
      teamSandboxId,
      4,
    );

    sandbox.emitStatus("reconnecting");
    harness.jar.ledger = { forgetAllAt: 99, domains: [], revision: 3 };
    harness.jar.emitLedgerChange();
    sandbox.emitStatus("open");
    sandbox.emit(snapshotFrame(), null);
    sandbox.emit(acceptanceFrame("window-sandbox", true), null);

    expect(sandbox.framesOfKind("primaryProfileForgetLedger").at(-1)).toEqual({
      kind: "primaryProfileForgetLedger",
      hasBinaryPayload: false,
      forgetAllAt: 99,
      domains: [],
      revision: 3,
    });
    // Its ack is heard too, so its next digest carries only what follows.
    sandbox.emit(
      {
        kind: "primaryProfileForgetLedgerAck",
        hasBinaryPayload: false,
        revision: 3,
      },
      null,
    );
    expect(harness.jar.acks.at(-1)).toMatchObject({
      hostId: sandboxId,
      revision: 3,
      sentRevision: 3,
    });
    expect(teamSandbox.framesOfKind("primaryProfileForgetLedger")).toEqual([]);
    registry.dispose();
  });

  it("holds the offline ledger for an unknown remote until its own store-key request", async () => {
    const harness = createRegistryHarness();
    const homeId = "remote-unowned-row";
    // An authn that ignores `include=owner` lists the person's homes so.
    const homeEntry = { ...personalRemoteEntry(homeId), owner: null };
    harness.localHostId = null;
    harness.publishDirectoryEntry(homeId, homeEntry);
    harness.resolveHost = async () => homeEntry;
    const registry = new BrowserSessionsRegistry(harness.deps);
    const home = await openStreamWithVersion(
      harness,
      registry,
      "window-home",
      homeId,
      4,
    );

    home.emitStatus("reconnecting");
    harness.jar.ledger = { forgetAllAt: 99, domains: [], revision: 3 };
    harness.jar.emitLedgerChange();
    home.emitStatus("open");
    home.emit(snapshotFrame(), null);

    expect(home.framesOfKind("primaryProfileForgetLedger")).toEqual([]);
    home.emit(
      {
        kind: "storeKeyWrapRequest",
        hasBinaryPayload: false,
        requestId: "wrap",
        rawKey: "cmF3S2V5",
      },
      null,
    );
    expect(home.sentFrames.slice(-2).map((frame) => frame.kind)).toEqual([
      "primaryProfileForgetLedger",
      "storeKeyWrapped",
    ]);
    expect(home.framesOfKind("primaryProfileForgetLedger").at(-1)).toEqual({
      kind: "primaryProfileForgetLedger",
      hasBinaryPayload: false,
      forgetAllAt: 99,
      domains: [],
      revision: 3,
    });
    registry.dispose();
  });

  it("gives a collaborator's home whose jar plane is ready the digest and the jar, as before", async () => {
    const harness = createRegistryHarness();
    const collaboratorId = "remote-collaborator-ready";
    const collaboratorEntry = remoteEntryOwnedBy(collaboratorId, {
      kind: "user",
      id: "user-2",
    });
    harness.localHostId = "host-1";
    harness.publishDirectoryEntry(collaboratorId, collaboratorEntry);
    harness.resolveHost = async (hostId) =>
      hostId === collaboratorId ? collaboratorEntry : LOCAL_HOST_ENTRY;
    const registry = new BrowserSessionsRegistry(harness.deps);
    const collaborator = await openStreamWithVersion(
      harness,
      registry,
      "window-collaborator",
      collaboratorId,
      4,
    );
    await vi.waitFor(() => {
      expect(
        collaborator.framesOfKind("electronTabLifecycleReady"),
      ).toHaveLength(1);
    });

    expect(
      collaborator.framesOfKind("primaryProfileForgetLedger"),
    ).toHaveLength(1);
    harness.jar.emitDelta({
      domain: "example.com",
      cookies: SEED.cookies,
      removedKeys: [],
      issuedAt: 1,
    });
    expect(collaborator.framesOfKind("primaryProfileDelta")).toHaveLength(1);
    registry.dispose();
  });

  it("keeps co-located readiness on localHostId and omits nativeCapture on a remote 2.4 stream", async () => {
    const harness = createRegistryHarness();
    const remoteHostId = "remote-host-cap";
    const remoteEntry = personalRemoteEntry(remoteHostId);
    harness.localHostId = "host-1";
    harness.publishDirectoryEntry(remoteHostId, remoteEntry);
    harness.resolveHost = async (hostId) =>
      hostId === remoteHostId ? remoteEntry : LOCAL_HOST_ENTRY;
    const nativeCapture: BrowserSessionsNativeCapturePort = {
      createNativeCaptureSource: () => null,
      onNativeTabDialog: () => () => undefined,
      onNativeTabTakeover: () => () => undefined,
      setNativeTabDialogOwner: () => undefined,
      answerNativeTabDialog: () => false,
      resetNativeTabInput: () => undefined,
    };
    const registry = new BrowserSessionsRegistry({
      ...harness.deps,
      nativeCapture,
    });

    const local = await openStreamWithVersion(
      harness,
      registry,
      "window-local",
      "host-1",
      4,
    );
    expect(local.framesOfKind("electronTabLifecycleReady")).toEqual([
      {
        kind: "electronTabLifecycleReady",
        hasBinaryPayload: false,
        coLocatedHostId: "host-1",
        desktopWindowId: "window-local",
      },
    ]);
    expect(local.framesOfKind("nativeCaptureRouteCapability")).toHaveLength(1);
    expect(local.framesOfKind("remoteDesktopLifecycleReady")).toHaveLength(0);

    const remote = await openStreamWithVersion(
      harness,
      registry,
      "window-remote",
      remoteHostId,
      4,
    );
    await vi.waitFor(() => {
      expect(remote.framesOfKind("remoteDesktopLifecycleReady")).toHaveLength(
        1,
      );
      expect(remote.framesOfKind("electronTabLifecycleReady")).toHaveLength(1);
    });
    // A personal home is on this machine's jar plane: it gets the same attach
    // burst, naming this machine's own host, but no native capture.
    expect(remote.framesOfKind("electronTabLifecycleReady")).toEqual([
      {
        kind: "electronTabLifecycleReady",
        hasBinaryPayload: false,
        coLocatedHostId: "host-1",
        desktopWindowId: "window-remote",
      },
    ]);
    expect(remote.framesOfKind("primaryProfileForgetLedger")).toHaveLength(1);
    expect(remote.framesOfKind("nativeCaptureRouteCapability")).toHaveLength(0);
    expect(local.framesOfKind("primaryProfileForgetLedger")).toHaveLength(1);
    registry.dispose();
  });

  it("never sends remoteDesktopLifecycleReady on a local stream or on a remote <2.4 stream", async () => {
    const harness = createRegistryHarness();
    const oldRemoteHostId = "remote-host-23";
    const oldEntry = personalRemoteEntry(oldRemoteHostId);
    harness.localHostId = "host-1";
    harness.publishDirectoryEntry(oldRemoteHostId, oldEntry);
    harness.resolveHost = async (hostId) =>
      hostId === oldRemoteHostId ? oldEntry : LOCAL_HOST_ENTRY;
    const registry = new BrowserSessionsRegistry(harness.deps);

    const local = await openStreamWithVersion(
      harness,
      registry,
      "window-1",
      "host-1",
      4,
    );
    const oldRemote = await openStreamWithVersion(
      harness,
      registry,
      "window-2",
      oldRemoteHostId,
      3,
    );
    await settle();
    expect(local.framesOfKind("remoteDesktopLifecycleReady")).toHaveLength(0);
    expect(oldRemote.framesOfKind("remoteDesktopLifecycleReady")).toHaveLength(
      0,
    );
    registry.dispose();
  });

  it("ignores acceptance for another window or on a local stream and rejects unaccepted remote creates", async () => {
    const harness = createRegistryHarness();
    const remoteHostId = "remote-host-accept";
    const remoteEntry = personalRemoteEntry(remoteHostId);
    harness.localHostId = "host-1";
    harness.publishDirectoryEntry(remoteHostId, remoteEntry);
    harness.resolveHost = async (hostId) =>
      hostId === remoteHostId ? remoteEntry : LOCAL_HOST_ENTRY;
    const registry = new BrowserSessionsRegistry(harness.deps);

    const local = await openStreamWithVersion(
      harness,
      registry,
      "window-1",
      "host-1",
      4,
    );
    local.emit(acceptanceFrame("window-1", true), null);
    expect(
      harness.emitted.some(
        (entry) =>
          entry.envelope.event.kind === "frame" &&
          entry.envelope.event.frame.kind ===
            "remoteDesktopLifecycleAcceptance",
      ),
    ).toBe(false);

    const remote = await openStreamWithVersion(
      harness,
      registry,
      "window-1",
      remoteHostId,
      4,
    );
    await vi.waitFor(() =>
      expect(remote.framesOfKind("remoteDesktopLifecycleReady")).toHaveLength(
        1,
      ),
    );

    remote.emit(acceptanceFrame("other-window", true), null);
    remote.emit({ ...createTabFrame(), requestId: "create-mismatch" }, null);
    await vi.waitFor(() =>
      expect(remote.framesOfKind("electronTabCreateFailed")).toHaveLength(1),
    );
    expect(remote.framesOfKind("electronTabCreateFailed")[0]).toMatchObject({
      requestId: "create-mismatch",
      code: "native_unavailable",
    });
    expect(harness.tabs.ensured).toHaveLength(0);

    remote.emit(acceptanceFrame("window-1", true), null);
    remote.emit({ ...createTabFrame(), requestId: "create-accepted" }, null);
    await vi.waitFor(() => expect(harness.tabs.ensured).toHaveLength(1));
    expect(harness.tabs.ensured[0]?.input.remoteRoute).toBe(true);
    registry.dispose();
  });

  it("clears acceptance on non-held disconnect and preserves it across held reconnects", async () => {
    const harness = createRegistryHarness();
    const remoteHostId = "remote-host-reconnect";
    const remoteEntry = personalRemoteEntry(remoteHostId);
    harness.localHostId = null;
    harness.publishDirectoryEntry(remoteHostId, remoteEntry);
    harness.resolveHost = async () => remoteEntry;
    const registry = new BrowserSessionsRegistry(harness.deps);

    const remote = await openStreamWithVersion(
      harness,
      registry,
      "window-1",
      remoteHostId,
      4,
    );
    await vi.waitFor(() =>
      expect(remote.framesOfKind("remoteDesktopLifecycleReady")).toHaveLength(
        1,
      ),
    );
    remote.emit(acceptanceFrame("window-1", true), null);

    remote.emitContinuityStatus("reconnecting", "held");
    remote.emitContinuityStatus("open", "continued");
    remote.emit({ ...createTabFrame(), requestId: "create-held" }, null);
    await vi.waitFor(() => expect(harness.tabs.ensured).toHaveLength(1));

    remote.emitStatus("reconnecting");
    remote.emitStatus("open");
    remote.emit(snapshotFrame(), null);
    await vi.waitFor(() =>
      expect(remote.framesOfKind("remoteDesktopLifecycleReady")).toHaveLength(
        2,
      ),
    );

    remote.emit({ ...createTabFrame(), requestId: "create-after-drop" }, null);
    await vi.waitFor(() =>
      expect(remote.framesOfKind("electronTabCreateFailed")).toHaveLength(1),
    );
    expect(remote.framesOfKind("electronTabCreateFailed")[0]).toMatchObject({
      requestId: "create-after-drop",
      code: "native_unavailable",
    });
    registry.dispose();
  });
});

describe("eager remoteDesktopLifecycleReady pre-warm and remoteDesktopPlacementPending transitions", () => {
  it("pre-warms readDeviceLabel on registry construction and sends remoteDesktopLifecycleReady + nativeGuestReleaseRouteCapability eagerly on open before snapshot", async () => {
    const harness = createRegistryHarness();
    const readDeviceLabel = vi.fn(async () => "Studio Mac");
    const remoteHostId = "remote-prewarm";
    const remoteEntry = personalRemoteEntry(remoteHostId);
    harness.localHostId = null;
    harness.publishDirectoryEntry(remoteHostId, remoteEntry);
    harness.resolveHost = async () => remoteEntry;
    harness.deps = {
      ...harness.deps,
      readDeviceLabel,
    };

    const registry = new BrowserSessionsRegistry(harness.deps);
    await Promise.resolve();
    expect(readDeviceLabel).toHaveBeenCalledTimes(1);

    const nextClient = harness.nextClient();
    registry.open("window-1", { ...OPEN_REQUEST, hostId: remoteHostId });
    const client = await nextClient;
    const session = client.sessions[0];
    if (session === undefined) throw new Error("expected session");
    session.negotiatedSchemaVersion = { major: 2, minor: 4 };
    session.emitStatus("open");

    await vi.waitFor(() =>
      expect(session.framesOfKind("remoteDesktopLifecycleReady")).toHaveLength(
        1,
      ),
    );
    expect(
      session.framesOfKind("remoteDesktopLifecycleReady")[0],
    ).toMatchObject({
      desktopWindowId: "window-1",
      deviceLabel: "Studio Mac",
    });
    expect(
      session.framesOfKind("nativeGuestReleaseRouteCapability"),
    ).toHaveLength(1);
    expect(readDeviceLabel).toHaveBeenCalledTimes(1);
    registry.dispose();
  });

  it("tracks remoteDesktopPlacementPending across connecting, @2.4 open, acceptance, <2.4, local host, and disconnect/failure", async () => {
    const harness = createRegistryHarness();
    const remoteHostId = "remote-pending-24";
    const remoteEntry = personalRemoteEntry(remoteHostId);
    const oldRemoteHostId = "remote-pending-23";
    const oldRemoteEntry = personalRemoteEntry(oldRemoteHostId);
    harness.localHostId = null;
    harness.publishDirectoryEntry(remoteHostId, remoteEntry);
    harness.publishDirectoryEntry(oldRemoteHostId, oldRemoteEntry);
    harness.resolveHost = async (hostId) => {
      if (hostId === remoteHostId) return remoteEntry;
      if (hostId === oldRemoteHostId) return oldRemoteEntry;
      return LOCAL_HOST_ENTRY;
    };
    const registry = new BrowserSessionsRegistry(harness.deps);

    const nextRemote = harness.nextClient();
    registry.open("window-1", { ...OPEN_REQUEST, hostId: remoteHostId });
    expect(statusesForHost(harness, remoteHostId).at(-1)).toEqual({
      lifecycle: "connecting",
      continuity: null,
      pending: true,
    });

    const clientRemote = await nextRemote;
    const sessionRemote = clientRemote.sessions[0];
    if (sessionRemote === undefined) throw new Error("expected remote session");
    sessionRemote.negotiatedSchemaVersion = { major: 2, minor: 4 };
    sessionRemote.emitStatus("open");
    expect(statusesForHost(harness, remoteHostId).at(-1)).toEqual({
      lifecycle: "live",
      continuity: null,
      pending: true,
    });

    sessionRemote.emit(acceptanceFrame("window-1", true), null);
    expect(statusesForHost(harness, remoteHostId).at(-1)).toEqual({
      lifecycle: "live",
      continuity: "continued",
      pending: false,
    });

    sessionRemote.emitStatus("reconnecting");
    expect(statusesForHost(harness, remoteHostId).at(-1)).toEqual({
      lifecycle: "reconnecting",
      continuity: null,
      pending: false,
    });

    sessionRemote.emitStatus("closed");
    expect(statusesForHost(harness, remoteHostId).at(-1)).toEqual({
      lifecycle: "closed",
      continuity: null,
      pending: false,
    });

    const nextOld = harness.nextClient();
    registry.open("window-2", { ...OPEN_REQUEST, hostId: oldRemoteHostId });
    const clientOld = await nextOld;
    const sessionOld = clientOld.sessions[0];
    if (sessionOld === undefined) throw new Error("expected old session");
    sessionOld.negotiatedSchemaVersion = { major: 2, minor: 3 };
    sessionOld.emitStatus("open");
    expect(statusesForHost(harness, oldRemoteHostId).at(-1)).toEqual({
      lifecycle: "live",
      continuity: null,
      pending: false,
    });

    harness.localHostId = "host-1";
    const nextLocal = harness.nextClient();
    registry.open("window-local", { ...OPEN_REQUEST, hostId: "host-1" });
    expect(statusesForHost(harness, "host-1").at(-1)).toEqual({
      lifecycle: "connecting",
      continuity: null,
      pending: false,
    });
    const clientLocal = await nextLocal;
    const sessionLocal = clientLocal.sessions[0];
    if (sessionLocal === undefined) throw new Error("expected local session");
    sessionLocal.negotiatedSchemaVersion = { major: 2, minor: 4 };
    sessionLocal.emitStatus("open");
    expect(statusesForHost(harness, "host-1").at(-1)).toEqual({
      lifecycle: "live",
      continuity: null,
      pending: false,
    });
    registry.dispose();
  });

  it("clears remoteDesktopAcceptance and restores remoteDesktopPlacementPending when reconnecting (held) opens directly with fresh continuity", async () => {
    const harness = createRegistryHarness();
    const remoteHostId = "remote-host-fresh";
    const remoteEntry = personalRemoteEntry(remoteHostId);
    harness.localHostId = null;
    harness.publishDirectoryEntry(remoteHostId, remoteEntry);
    harness.resolveHost = async () => remoteEntry;
    const registry = new BrowserSessionsRegistry(harness.deps);

    const nextRemote = harness.nextClient();
    registry.open("window-1", { ...OPEN_REQUEST, hostId: remoteHostId });
    const clientRemote = await nextRemote;
    const remote = clientRemote.sessions[0];
    if (remote === undefined) throw new Error("expected remote session");
    remote.negotiatedSchemaVersion = { major: 2, minor: 4 };
    remote.emitStatus("open");
    await vi.waitFor(() =>
      expect(remote.framesOfKind("remoteDesktopLifecycleReady")).toHaveLength(
        1,
      ),
    );
    remote.emit(acceptanceFrame("window-1", true), null);
    expect(statusesForHost(harness, remoteHostId).at(-1)).toEqual({
      lifecycle: "live",
      continuity: "continued",
      pending: false,
    });

    remote.emitContinuityStatus("reconnecting", "held");
    remote.emitContinuityStatus("open", null);

    expect(statusesForHost(harness, remoteHostId).at(-1)).toEqual({
      lifecycle: "live",
      continuity: null,
      pending: true,
    });

    remote.emit(
      { ...createTabFrame(), requestId: "create-fresh-unaccepted" },
      null,
    );
    await vi.waitFor(() =>
      expect(remote.framesOfKind("electronTabCreateFailed")).toHaveLength(1),
    );
    expect(remote.framesOfKind("electronTabCreateFailed")[0]).toMatchObject({
      requestId: "create-fresh-unaccepted",
      code: "native_unavailable",
    });

    remote.emit(acceptanceFrame("window-1", true), null);
    expect(statusesForHost(harness, remoteHostId).at(-1)).toEqual({
      lifecycle: "live",
      continuity: "continued",
      pending: false,
    });

    remote.emit(
      { ...createTabFrame(), requestId: "create-after-fresh-accept" },
      null,
    );
    await vi.waitFor(() => expect(harness.tabs.ensured).toHaveLength(1));
    registry.dispose();
  });
});

describe("status events carry the negotiated reopenTabHere and shared-agent-input capabilities", () => {
  async function liveStatusAt(minor: number) {
    const harness = createRegistryHarness();
    const hostId = `remote-reopen-${minor}`;
    const entry = personalRemoteEntry(hostId);
    harness.localHostId = null;
    harness.publishDirectoryEntry(hostId, entry);
    harness.resolveHost = async () => entry;
    const registry = new BrowserSessionsRegistry(harness.deps);
    const nextClient = harness.nextClient();
    registry.open("window-1", { ...OPEN_REQUEST, hostId });
    const session = (await nextClient).sessions[0];
    if (session === undefined) throw new Error("expected session");
    session.negotiatedSchemaVersion = { major: 2, minor };
    session.emitStatus("open");
    const status = harness.emitted
      .filter((entry) => entry.envelope.key.hostId === hostId)
      .map((entry) => entry.envelope.event)
      .filter((event) => event.kind === "status" && event.lifecycle === "live")
      .at(-1);
    registry.dispose();
    if (status?.kind !== "status") throw new Error("expected a live status");
    return status;
  }

  it("is true once the stream negotiated browser.sessions@2.5", async () => {
    expect((await liveStatusAt(5)).supportsReopenTabHere).toBe(true);
  });

  it("is false on a stream that negotiated browser.sessions@2.4", async () => {
    expect((await liveStatusAt(4)).supportsReopenTabHere).toBe(false);
  });

  it.each([
    { minor: 9, shared: false },
    { minor: 10, shared: true },
  ])(
    "reports shared agent input only once browser.sessions@2.10 is negotiated (2.$minor)",
    async ({ minor, shared }) => {
      expect((await liveStatusAt(minor)).supportsSharedAgentInput).toBe(shared);
    },
  );
});

/**
 * The host's rule for digests that reach it before it grants the jar: it
 * parks one per connection, each replacing the last, and prunes and acks the
 * parked one at the grant. Answers what it pruned.
 */
function grantJar(session: FakeStreamSession): BrowserForgetLedger {
  const parked = session.framesOfKind("primaryProfileForgetLedger").at(-1);
  if (parked === undefined) throw new Error("no digest parked");
  const pruned = browserForgetLedgerSchema.parse({
    forgetAllAt: parked.forgetAllAt,
    domains: parked.domains,
    revision: parked.revision,
  });
  session.emit(
    {
      kind: "primaryProfileForgetLedgerAck",
      hasBinaryPayload: false,
      revision: pruned.revision,
    },
    null,
  );
  return pruned;
}

describe("what the ledger every account shared still owes each home", () => {
  let harness: RegistryHarness;
  let registry: BrowserSessionsRegistry;
  let directory = "";
  let legacyForgetsPath = "";
  const legacyForgetSaves: Promise<void>[] = [];

  beforeEach(async () => {
    directory = await mkdtemp(join(tmpdir(), "legacy-forgets-"));
    legacyForgetsPath = join(directory, "browser-legacy-forgets.json");
    const paths = {
      markerPath: join(directory, "browser-legacy-jar-retired"),
      legacyLedgerPath: join(directory, "browser-forget-ledger.json"),
      legacyForgetsPath,
      credentialsPath: join(directory, "credentials.json"),
      accountCacheIdentityDirectory: join(directory, "identity"),
    };
    // The shared ledger as the last build left it: a forget-all at revision
    // 1, then example.com at 2. host-1 acked through 1, so it never
    // confirmed example.com; host-2 confirmed both; host-3 was never named.
    await writeFile(
      paths.legacyLedgerPath,
      JSON.stringify({
        revision: 2,
        clearedThrough: 2,
        forgetAll: { at: 5, revision: 1 },
        domains: [{ domain: "example.com", forgottenAt: 10, revision: 2 }],
        ackedByHost: [
          { hostId: "host-1", revision: 1 },
          { hostId: "host-2", revision: 2 },
        ],
        headlessOriginKeys: [],
      }),
    );
    // user-a browsed on that jar: its account-cache identity is saved.
    await mkdir(paths.accountCacheIdentityDirectory);
    await writeFile(
      join(
        paths.accountCacheIdentityDirectory,
        `${credentialAccountHash("user-a")}.json`,
      ),
      "{}",
    );
    // The update's first start.
    await keepLegacyBrowserForgetsIn(paths);
    await retireLegacyBrowserJarOnce({
      ...paths,
      clearLegacyJar: () => Promise.resolve(),
    });
    selectLegacyForgetsAccount("user-a");
    harness = createRegistryHarness();
    registry = new BrowserSessionsRegistry({
      ...harness.deps,
      jar: {
        ...harness.jar.port,
        readLegacyForgets: (_userId, hostId) => legacyForgetsForHost(hostId),
        recordLegacyForgetAck: (_userId, hostId) => {
          const saving = recordLegacyForgetAck(hostId);
          legacyForgetSaves.push(saving);
          return saving;
        },
      },
    });
  });

  afterEach(async () => {
    registry.dispose();
    selectLegacyForgetsAccount(null);
    // The owner saves an acked home without waiting for the write; the folder
    // is removed only once every save a case started has finished.
    await Promise.allSettled(legacyForgetSaves.splice(0));
    await rm(directory, { recursive: true, force: true });
  });

  it.each([
    {
      why: "what the home never acked",
      home: "host-1",
      owed: {
        forgetAllAt: null,
        domains: [{ domain: "example.com", forgottenAt: 10 }],
      },
    },
    {
      why: "all of it, for a home it never named",
      home: "host-3",
      owed: {
        forgetAllAt: 5,
        domains: [{ domain: "example.com", forgottenAt: 10 }],
      },
    },
  ])(
    "has a pre-update account's home prune $why at the grant, though a later forget parked over the first digest, then never again",
    async ({ home, owed }) => {
      const session = await openLiveStreamForHost(
        harness,
        registry,
        "window-1",
        home,
      );
      // A forget lands before the host grants the jar: a second digest.
      harness.jar.ledger = {
        forgetAllAt: null,
        domains: [{ domain: "new.test", forgottenAt: 20 }],
        revision: 1,
      };
      harness.jar.emitLedgerChange();

      expect(grantJar(session)).toEqual({
        forgetAllAt: owed.forgetAllAt,
        domains: [{ domain: "new.test", forgottenAt: 20 }, ...owed.domains],
        revision: 1,
      });
      // One ack, and it is the account's too.
      expect(harness.jar.acks).toEqual([
        expect.objectContaining({ revision: 1, sentRevision: 1 }),
      ]);
      await vi.waitFor(async () => {
        const kept: unknown = JSON.parse(
          await readFile(legacyForgetsPath, "utf8"),
        );
        expect(kept).toMatchObject({
          homes: expect.arrayContaining([{ hostId: home, digest: null }]),
        });
      });

      session.emitStatus("reconnecting");
      session.emitStatus("open");
      session.emit(snapshotFrame(), null);

      expect(grantJar(session)).toEqual(harness.jar.ledger);
    },
  );

  it("counts no ack for a home that became owed after it attached, and carries them at its next attach", async () => {
    // Verification is still pending when the stream attaches.
    selectLegacyForgetsAccount(null);
    const session = await openLiveStreamForHost(
      harness,
      registry,
      "window-1",
      "host-1",
    );
    // It completes on the same connection, and a forget lands.
    selectLegacyForgetsAccount("user-a");
    harness.jar.ledger = {
      forgetAllAt: null,
      domains: [{ domain: "new.test", forgottenAt: 20 }],
      revision: 1,
    };
    harness.jar.emitLedgerChange();
    // The host acks the attach digest, which carried none of them.
    session.emit(
      {
        kind: "primaryProfileForgetLedgerAck",
        hasBinaryPayload: false,
        revision: 0,
      },
      null,
    );

    expect(legacyForgetsForHost("host-1")).not.toBeNull();

    session.emitStatus("reconnecting");
    session.emitStatus("open");
    session.emit(snapshotFrame(), null);
    expect(grantJar(session).domains).toContainEqual({
      domain: "example.com",
      forgottenAt: 10,
    });
  });

  it.each([
    {
      why: "it would go over the frame's bound",
      forget: () => {
        harness.jar.ledger = {
          forgetAllAt: null,
          domains: Array.from(
            { length: BROWSER_FORGET_LEDGER_MAX_DOMAINS },
            (_, index) => ({ domain: `site-${index}.test`, forgottenAt: 20 }),
          ),
          revision: 1,
        };
      },
    },
    {
      why: "nothing is owed while it is built",
      forget: () => {
        selectLegacyForgetsAccount("user-c");
        harness.jar.ledger = {
          forgetAllAt: null,
          domains: [{ domain: "new.test", forgottenAt: 20 }],
          revision: 1,
        };
      },
    },
  ])(
    "counts no ack for a later digest that carried none of them because $why",
    async ({ forget }) => {
      const session = await openLiveStreamForHost(
        harness,
        registry,
        "window-1",
        "host-1",
      );
      forget();
      harness.jar.emitLedgerChange();
      selectLegacyForgetsAccount("user-a");

      grantJar(session);

      expect(legacyForgetsForHost("host-1")).not.toBeNull();
    },
  );

  it("rides the digest a desktop with no host of its own pushes its own home on connect, and reaches no other person's home", async () => {
    const homeEntry = personalRemoteEntry("host-3");
    const collaboratorEntry = remoteEntryOwnedBy("host-4", {
      kind: "user",
      id: "user-2",
    });
    const entries = new Map([
      ["host-3", homeEntry],
      ["host-4", collaboratorEntry],
    ]);
    harness.localHostId = null;
    for (const [hostId, entry] of entries) {
      harness.publishDirectoryEntry(hostId, entry);
    }
    harness.resolveHost = async (hostId) => entries.get(hostId) ?? null;

    const home = await openStreamWithVersion(
      harness,
      registry,
      "window-home",
      "host-3",
      4,
    );
    const collaborator = await openStreamWithVersion(
      harness,
      registry,
      "window-collaborator",
      "host-4",
      4,
    );

    // Neither home was ever named by the shared ledger, so it owes both all
    // of it; only the person's own may hear it.
    expect(grantJar(home)).toEqual({
      forgetAllAt: 5,
      domains: [{ domain: "example.com", forgottenAt: 10 }],
      revision: 0,
    });
    expect(collaborator.framesOfKind("primaryProfileForgetLedger")).toEqual([]);
  });

  it.each([
    {
      why: "a home that had acked all of it",
      account: "user-a",
      home: "host-2",
    },
    {
      why: "the home of an account first seen after the update, not even its forget-all",
      account: "user-c",
      home: "host-3",
    },
  ])("never reaches $why", async ({ account, home }) => {
    selectLegacyForgetsAccount(account);
    const session = await openLiveStreamForHost(
      harness,
      registry,
      "window-1",
      home,
    );

    expect(grantJar(session)).toEqual(harness.jar.ledger);
  });
});

describe("a removal from this desktop's own jar", () => {
  const signOut: BrowserPrimaryProfileDelta = {
    domain: "example.com",
    cookies: [],
    removedKeys: [
      {
        domain: "example.com",
        name: "sid",
        path: "/",
        valueDigest: null,
        withinRemovalGrace: false,
      },
    ],
    issuedAt: 1,
  };

  function removalAnswer(removalId: string): BrowserSessionsServerFrame {
    return {
      kind: "primaryProfileRemovalApplied",
      hasBinaryPayload: false,
      removalId,
    };
  }

  function removalIdsSent(
    session: FakeStreamSession,
  ): readonly (string | null)[] {
    return session
      .framesOfKind("primaryProfileDelta")
      .map(
        (frame) =>
          z.object({ removalId: z.string().nullable() }).parse(frame).removalId,
      );
  }

  /** Signs `userId` in, and answers the 2.7 stream restarted for it. */
  async function signInAs(
    harness: RegistryHarness,
    userId: string,
  ): Promise<FakeStreamSession> {
    const restarted = harness.nextClient();
    harness.userId = userId;
    harness.rotateBearer();
    const session = (await restarted).sessions[0];
    if (session === undefined) throw new Error("the stream was not restarted");
    session.negotiatedSchemaVersion = { major: 2, minor: 7 };
    return session;
  }

  /** What an observed sign-in arriving on `session` now is held to. */
  function heldOnArrival(
    harness: RegistryHarness,
    session: FakeStreamSession,
  ): unknown {
    session.emit(observedProfileFrame(), null);
    return harness.jar.observed.at(-1)?.primaryJar;
  }

  const signIn = { ...signOut, cookies: SEED.cookies, removedKeys: [] };
  const ask = {
    kind: "capturePrimaryProfile",
    hasBinaryPayload: false,
    requestId: "one",
    standing: false,
  } as const;
  const unknown = { ...LOCAL_HOST_ENTRY, owner: null };

  it("holds local values while the owner is unknown, but sends the ledger and removals, then releases values once on personal discovery", async () => {
    const harness = createRegistryHarness();
    harness.resolveHost = async () => unknown;
    const registry = new BrowserSessionsRegistry(harness.deps);
    const session = await openStreamWithVersion(
      harness,
      registry,
      "a",
      unknown.hostId,
      7,
    );
    grantJar(session);
    harness.jar.emitDelta({ ...signOut, cookies: SEED.cookies });
    const [id] = removalIdsSent(session);
    if (!id) throw new Error("expected a named removal");
    expect(session.framesOfKind("primaryProfileDelta")).toMatchObject([
      { cookies: [], removedKeys: signOut.removedKeys, removalsOnly: true },
    ]);
    session.emit(removalAnswer(id), null);
    harness.publishDirectoryEntry(unknown.hostId, LOCAL_HOST_ENTRY);
    session.emit({ ...ask, standing: true }, null);
    expect(session.framesOfKind("primaryProfileDelta")).toMatchObject([
      { removalId: id, removalsOnly: true },
      { ...signOut, cookies: SEED.cookies, removalId: id, removalsOnly: false },
    ]);
    expect(harness.jar.primaryRemovals).toEqual([]);
    registry.dispose();
  });

  // host-v1.5.4 team-host/host-principal.ts:29–39 admits team sandboxes.
  // Its pinned protocol (browser/contracts.ts:1425–1431) speaks 2.2. Before
  // 2.7 an empty picture for a mixed change would remove unrelated cookies.
  it("holds an unknown local 2.6 mixed change intact but sends a real empty picture", async () => {
    const harness = createRegistryHarness();
    harness.resolveHost = async () => unknown;
    const registry = new BrowserSessionsRegistry(harness.deps);
    const session = await openStreamWithVersion(
      harness,
      registry,
      "a",
      unknown.hostId,
      6,
    );
    harness.jar.emitDelta(signOut);
    harness.jar.emitDelta({ ...signOut, issuedAt: 2, cookies: SEED.cookies });
    const legacy = {
      ...signOut,
      removedKeys: [{ domain: "example.com", name: "sid", path: "/" }],
    };
    expect(session.framesOfKind("primaryProfileDelta")).toMatchObject([legacy]);
    session.emit(ask, null);
    expect(session.framesOfKind("primaryProfileDelta")).toMatchObject([
      legacy,
      { ...legacy, issuedAt: 2, cookies: SEED.cookies },
    ]);
    registry.dispose();
  });

  it("never lends another window a grant, and releases only changes still waiting on its own one-off request", async () => {
    const harness = createRegistryHarness();
    harness.resolveHost = async () => unknown;
    const registry = new BrowserSessionsRegistry(harness.deps);
    const a = await openLiveStream(harness, registry, "a");
    const b = await openLiveStream(harness, registry, "b");
    harness.jar.emitDelta(signIn);
    a.emit({ ...ask, standing: true }, null);
    grantJar(b);
    harness.jar.emitDelta({ ...signIn, issuedAt: 2 });
    expect(a.framesOfKind("primaryProfileDelta")).toMatchObject([
      { issuedAt: 1 },
      { issuedAt: 2 },
    ]);
    a.emitStatus("closed");
    harness.jar.emitDelta({ ...signIn, issuedAt: 3 });
    expect(b.framesOfKind("primaryProfileDelta")).toEqual([]);
    b.emit(ask, null);
    await vi.waitFor(() =>
      expect(b.framesOfKind("primaryProfileCaptured")).toMatchObject([
        { requestId: "one" },
      ]),
    );
    expect(b.framesOfKind("primaryProfileDelta")).toMatchObject([
      { issuedAt: 3 },
    ]);
    registry.dispose();
  });

  it.each(["site", "all"])(
    "drops held values after forgetting %s",
    async (kind) => {
      const harness = createRegistryHarness();
      harness.resolveHost = async () => unknown;
      const registry = new BrowserSessionsRegistry(harness.deps);
      const session = await openLiveStream(harness, registry, "a");
      harness.jar.emitDelta(signIn);
      harness.jar.ledger = {
        revision: 1,
        forgetAllAt: kind === "all" ? 2 : null,
        domains:
          kind === "site" ? [{ domain: signIn.domain, forgottenAt: 2 }] : [],
      };
      harness.jar.emitLedgerChange();
      session.emit({ ...ask, standing: true }, null);
      expect(session.framesOfKind("primaryProfileDelta")).toEqual([]);
      expect(
        session.framesOfKind("primaryProfileForgetLedger").at(-1),
      ).toMatchObject(harness.jar.ledger);
      registry.dispose();
    },
  );

  it("holds an unknown remote's ledger, changes and removals despite placement, leaving its own partition separate", async () => {
    const harness = createRegistryHarness();
    const home = { ...personalRemoteEntry("remote"), owner: null };
    harness.resolveHost = async () => home;
    harness.deps = {
      ...harness.deps,
      remotePartitions: {
        ...harness.deps.remotePartitions,
        captureCookies: async () => [],
      },
    };
    const registry = new BrowserSessionsRegistry(harness.deps);
    const session = await openStreamWithVersion(
      harness,
      registry,
      "a",
      home.hostId,
      14,
    );
    session.emit(acceptanceFrame("a", true), null);
    await vi.waitFor(() =>
      expect(
        session.framesOfKind("remotePartitionCookiesSnapshot"),
      ).toHaveLength(1),
    );
    harness.jar.emitDelta({ ...signOut, cookies: SEED.cookies });
    expect(session.framesOfKind("primaryProfileForgetLedger")).toEqual([]);
    expect(session.framesOfKind("primaryProfileDelta")).toEqual([]);
    expect(harness.jar.primaryRemovals).toHaveLength(1);
    session.emit(ask, null);
    expect(session.framesOfKind("primaryProfileForgetLedger")).toMatchObject([
      { revision: 0 },
    ]);
    expect(session.framesOfKind("primaryProfileDelta")).toMatchObject([
      {
        ...signOut,
        cookies: SEED.cookies,
        removalsOnly: false,
        removalId: harness.jar.primaryRemovals[0]?.removal.removalId,
      },
    ]);
    expect(heldOnArrival(harness, session)).toMatchObject({
      unansweredRemovalSites: ["example.com"],
    });
    registry.dispose();
  });

  it("reopens an unknown remote for the confirmed personal owner and drains once after its attach ledger", async () => {
    const harness = createRegistryHarness();
    const personal = personalRemoteEntry("remote");
    harness.resolveHost = async () => ({ ...personal, owner: null });
    const registry = new BrowserSessionsRegistry(harness.deps);
    const previous = await openStreamWithVersion(
      harness,
      registry,
      "a",
      personal.hostId,
      7,
    );
    harness.jar.emitDelta(signOut);
    harness.jar.emitDelta({ ...signIn, issuedAt: 2 });
    harness.resolveHost = async () => personal;
    harness.publishDirectoryEntry(personal.hostId, personal);
    expect(previous.closed).toBe(true);
    expect(previous.framesOfKind("primaryProfileDelta")).toEqual([]);
    await settle();
    const session = harness.clients[1]?.sessions[0];
    if (!session) throw new Error("expected a new personal route");
    session.negotiatedSchemaVersion = { major: 2, minor: 7 };
    session.emitStatus("open");
    session.emit(snapshotFrame(), null);
    expect(
      session.sentFrames.filter(
        ({ kind }) =>
          kind === "primaryProfileForgetLedger" ||
          kind === "primaryProfileDelta",
      ),
    ).toMatchObject([
      { kind: "primaryProfileForgetLedger" },
      {
        ...signOut,
        removalId: harness.jar.primaryRemovals[0]?.removal.removalId,
      },
      { ...signIn, issuedAt: 2 },
    ]);
    registry.dispose();
  });

  it("drops waiting values on account departure even when the same person signs back in", async () => {
    const harness = createRegistryHarness();
    harness.resolveHost = async () => unknown;
    const registry = new BrowserSessionsRegistry(harness.deps);
    await openStreamWithVersion(harness, registry, "a", unknown.hostId, 7);
    harness.jar.emitDelta(signIn);
    harness.jar.jarAccount = "user-2";
    const next = await signInAs(harness, "user-2");
    next.emitStatus("open");
    next.emit(snapshotFrame(), null);
    next.emit({ ...ask, standing: true }, null);
    expect(next.framesOfKind("primaryProfileDelta")).toEqual([]);
    harness.jar.jarAccount = "user-1";
    const back = await signInAs(harness, "user-1");
    back.emitStatus("open");
    back.emit(snapshotFrame(), null);
    back.emit({ ...ask, standing: true }, null);
    expect(back.framesOfKind("primaryProfileDelta")).toEqual([]);
    registry.dispose();
  });

  it("drops held values on team discovery and never hands them to a later personal connection", async () => {
    const harness = createRegistryHarness();
    harness.resolveHost = async () => unknown;
    const registry = new BrowserSessionsRegistry(harness.deps);
    const first = await openLiveStream(harness, registry, "a");
    harness.jar.emitDelta(signIn);
    harness.publishDirectoryEntry(unknown.hostId, {
      ...unknown,
      owner: TEAM_OWNER,
    });
    expect(first.closed).toBe(true);
    expect(first.framesOfKind("primaryProfileDelta")).toEqual([]);
    harness.resolveHost = async () => LOCAL_HOST_ENTRY;
    const personal = await openLiveStream(harness, registry, "b");
    expect(personal.framesOfKind("primaryProfileDelta")).toEqual([]);
    registry.dispose();
  });

  it("bounds a silent remote's waiting values without discarding its oldest pending removal", async () => {
    const harness = createRegistryHarness();
    const home = { ...personalRemoteEntry("remote"), owner: null };
    harness.resolveHost = async () => home;
    const registry = new BrowserSessionsRegistry(harness.deps);
    const session = await openStreamWithVersion(
      harness,
      registry,
      "a",
      home.hostId,
      7,
    );
    const sibling = await openStreamWithVersion(
      harness,
      registry,
      "b",
      home.hostId,
      7,
    );
    harness.jar.emitDelta({ ...signOut, cookies: SEED.cookies });
    for (let issuedAt = 2; issuedAt <= 301; issuedAt++) {
      harness.jar.emitDelta({ ...signIn, issuedAt });
    }
    expect(session.framesOfKind("primaryProfileDelta")).toEqual([]);
    expect(sibling.framesOfKind("primaryProfileDelta")).toEqual([]);
    expect(heldOnArrival(harness, sibling)).toMatchObject({
      unansweredRemovalSites: ["example.com"],
    });
    session.emit({ ...ask, standing: true }, null);
    const sent = session.framesOfKind("primaryProfileDelta");
    expect(sent[0]).toMatchObject({ ...signOut, removalsOnly: true });
    expect(sent.slice(1).map((frame) => frame.issuedAt)).toEqual(
      Array.from({ length: 256 }, (_, index) => index + 46),
    );
    registry.dispose();
  });

  it("does not replay a held sign-in that ended while its connection was down", async () => {
    const harness = createRegistryHarness();
    harness.resolveHost = async () => unknown;
    const registry = new BrowserSessionsRegistry(harness.deps);
    const session = await openStreamWithVersion(
      harness,
      registry,
      "a",
      unknown.hostId,
      7,
    );
    harness.jar.emitDelta(signIn);
    session.emitStatus("reconnecting");
    harness.jar.emitDelta({ ...signOut, issuedAt: 2 });
    session.emitStatus("open");
    session.emit(snapshotFrame(), null);
    session.emit({ ...ask, standing: true }, null);
    expect(
      session
        .framesOfKind("primaryProfileDelta")
        .flatMap((frame) => frame.cookies),
    ).toEqual([]);
    registry.dispose();
  });

  it("sends the latest ledger again before releasing a remote's held changes after a refusal", async () => {
    const harness = createRegistryHarness();
    const home = { ...personalRemoteEntry("remote"), owner: null };
    harness.resolveHost = async () => home;
    const registry = new BrowserSessionsRegistry(harness.deps);
    const session = await openStreamWithVersion(
      harness,
      registry,
      "a",
      home.hostId,
      14,
    );
    session.emit({ ...ask, standing: true }, null);
    session.emit(acceptanceFrame("a", false), null);
    harness.jar.ledger = { forgetAllAt: 2, domains: [], revision: 1 };
    harness.jar.emitLedgerChange();
    harness.jar.emitDelta({ ...signIn, issuedAt: 3 });
    expect(session.framesOfKind("primaryProfileDelta")).toEqual([]);
    expect(session.framesOfKind("primaryProfileForgetLedger")).toMatchObject([
      { revision: 0 },
    ]);
    session.emit({ ...ask, standing: true, requestId: "again" }, null);
    expect(session.sentFrames.slice(-2)).toMatchObject([
      { kind: "primaryProfileForgetLedger", revision: 1 },
      { kind: "primaryProfileDelta", issuedAt: 3 },
    ]);
    registry.dispose();
  });

  it("starts a fresh unknown connection without its predecessor's grant after a held drop", async () => {
    const harness = createRegistryHarness();
    harness.resolveHost = async () => unknown;
    const registry = new BrowserSessionsRegistry(harness.deps);
    const session = await openStreamWithVersion(
      harness,
      registry,
      "a",
      unknown.hostId,
      7,
    );
    session.emit({ ...ask, standing: true }, null);
    session.emitContinuityStatus("reconnecting", "held");
    session.emitContinuityStatus("open", null);
    grantJar(session);
    harness.jar.emitDelta(signIn);
    expect(session.framesOfKind("primaryProfileDelta")).toEqual([]);
    session.emit({ ...ask, standing: true, requestId: "fresh" }, null);
    expect(session.framesOfKind("primaryProfileDelta")).toMatchObject([signIn]);
    registry.dispose();
  });

  it("keeps an unknown remote's first ledger ahead of its key answer while the account's jar is switching", async () => {
    const harness = createRegistryHarness();
    harness.jar.jarAccount = "previous";
    const home = { ...personalRemoteEntry("remote"), owner: null };
    harness.resolveHost = async () => home;
    const registry = new BrowserSessionsRegistry(harness.deps);
    const session = await openStreamWithVersion(
      harness,
      registry,
      "a",
      home.hostId,
      7,
    );
    session.emit(
      {
        kind: "storeKeyUnwrapRequest",
        hasBinaryPayload: false,
        requestId: "unwrap",
        wrappedKey: "d3JhcHBlZEtleQ==",
      },
      null,
    );
    expect(session.framesOfKind("storeKeyUnwrapped")).toEqual([]);
    harness.jar.jarAccount = "user-1";
    harness.jar.legacyForgets = {
      forgetAllAt: null,
      domains: [{ domain: "example.com", forgottenAt: 5 }],
      revision: 0,
    };
    harness.jar.emitLedgerChange();
    expect(session.sentFrames.slice(-2)).toMatchObject([
      {
        kind: "primaryProfileForgetLedger",
        revision: 0,
        domains: harness.jar.legacyForgets.domains,
      },
      { kind: "storeKeyUnwrapped" },
    ]);
    registry.dispose();
  });

  it("does not answer a one-off on a fresh socket even after another grant during the old read", async () => {
    const harness = createRegistryHarness();
    harness.resolveHost = async () => unknown;
    const registry = new BrowserSessionsRegistry(harness.deps);
    const session = await openLiveStream(harness, registry, "a");
    harness.jar.deferCaptures = true;
    session.emit(ask, null);
    harness.publishDirectoryEntry(unknown.hostId, LOCAL_HOST_ENTRY);
    session.emitStatus("reconnecting");
    session.emitStatus("open");
    session.emit(snapshotFrame(), null);
    session.emit({ ...ask, requestId: "next", standing: true }, null);
    harness.jar.resolvePendingCapture();
    await settle();
    expect(session.framesOfKind("primaryProfileCaptured")).toEqual([]);
    registry.dispose();
  });

  it("names it to a 2.7 home, and holds its site on every connection to that home until each hears the answer", async () => {
    const harness = createRegistryHarness();
    harness.jar.ledger = { forgetAllAt: null, domains: [], revision: 4 };
    const registry = new BrowserSessionsRegistry(harness.deps);
    const carrier = await openStreamWithVersion(
      harness,
      registry,
      "window-a",
      OPEN_REQUEST.hostId,
      7,
    );
    const other = await openStreamWithVersion(
      harness,
      registry,
      "window-b",
      OPEN_REQUEST.hostId,
      7,
    );
    carrier.emit(
      {
        kind: "primaryProfileForgetLedgerAck",
        hasBinaryPayload: false,
        revision: 4,
      },
      null,
    );
    harness.jar.removalGeneration = 3;

    harness.jar.emitDelta(signOut);
    const [removalId] = removalIdsSent(carrier);
    if (removalId === undefined || removalId === null) {
      throw new Error("expected a named removal");
    }
    // Only the carrier sends it, but the home may build the other window's
    // sign-ins before it applies it too.
    expect(removalIdsSent(other)).toEqual([]);
    expect(heldOnArrival(harness, other)).toEqual({
      userId: "user-1",
      unansweredRemovalSites: ["example.com"],
      unsentRemovalSites: [],
      removalGeneration: 3,
    });

    carrier.emit(removalAnswer(removalId), null);
    expect(heldOnArrival(harness, carrier)).toMatchObject({
      unansweredRemovalSites: [],
    });
    expect(heldOnArrival(harness, other)).toMatchObject({
      unansweredRemovalSites: ["example.com"],
    });
    other.emit(removalAnswer(removalId), null);
    expect(heldOnArrival(harness, other)).toMatchObject({
      unansweredRemovalSites: [],
    });

    // A delta that removes nothing names nothing, and holds nothing.
    harness.jar.emitDelta({
      ...signOut,
      removedKeys: [],
      cookies: SEED.cookies,
    });
    expect(removalIdsSent(carrier).at(-1)).toBeNull();
    expect(heldOnArrival(harness, other)).toMatchObject({
      unansweredRemovalSites: [],
    });
    registry.dispose();
  });

  it("holds an unanswered removal on each new connection to its home, sends it there again first as removals only, and lets the home's seeds in once answered", async () => {
    const harness = createRegistryHarness();
    const registry = new BrowserSessionsRegistry(harness.deps);
    const session = await openStreamWithVersion(
      harness,
      registry,
      "window-a",
      OPEN_REQUEST.hostId,
      7,
    );
    /** What a create's seed arriving on the session now is held to. */
    const seedHeldOnCreate = async (): Promise<unknown> => {
      const created = harness.tabs.ensured.length + 1;
      session.emit(
        {
          ...createTabFrame(),
          requestId: `create-${created}`,
          tabId: `tab-${created}`,
        },
        null,
      );
      await vi.waitFor(() => {
        expect(harness.tabs.ensured).toHaveLength(created);
      });
      return harness.tabs.ensured.at(-1)?.input.seedStorageState?.primaryJar;
    };
    // A sign-out that leaves another of the site's cookies in the jar.
    harness.jar.emitDelta({ ...signOut, cookies: SEED.cookies });
    const [removalId] = removalIdsSent(session);
    if (removalId === undefined || removalId === null) {
      throw new Error("expected a named removal");
    }
    expect(session.framesOfKind("primaryProfileDelta")).toMatchObject([
      { cookies: SEED.cookies, removalsOnly: false },
    ]);
    const resent = {
      kind: "primaryProfileDelta",
      hasBinaryPayload: false,
      ...signOut,
      removalId,
      removalsOnly: true,
    };

    // A connection that drops, and one held through a drop that comes back
    // as a new connection, both before the home answers.
    session.emitStatus("reconnecting");
    session.emitStatus("open");
    session.emit(snapshotFrame(), null);
    expect(session.framesOfKind("primaryProfileDelta").at(-1)).toEqual(resent);
    expect(await seedHeldOnCreate()).toMatchObject({
      unansweredRemovalSites: ["example.com"],
    });
    session.emitContinuityStatus("reconnecting", "held");
    session.emitContinuityStatus("open", null);
    expect(session.framesOfKind("primaryProfileDelta")).toHaveLength(3);
    expect(session.framesOfKind("primaryProfileDelta").at(-1)).toEqual(resent);
    expect(await seedHeldOnCreate()).toMatchObject({
      unansweredRemovalSites: ["example.com"],
    });

    session.emit(removalAnswer(removalId), null);
    expect(await seedHeldOnCreate()).toMatchObject({
      unansweredRemovalSites: [],
    });
    // Answered once, it is neither held nor sent on the next connection.
    session.emitStatus("reconnecting");
    session.emitStatus("open");
    session.emit(snapshotFrame(), null);
    expect(session.framesOfKind("primaryProfileDelta")).toHaveLength(3);
    expect(await seedHeldOnCreate()).toMatchObject({
      unansweredRemovalSites: [],
    });
    registry.dispose();
  });

  it("holds a site whose removal the jar made and has not yet sent against a write arriving now, from a 2.7 home and a 2.6 one", async () => {
    const harness = createRegistryHarness();
    const registry = new BrowserSessionsRegistry(harness.deps);
    const current = await openStreamWithVersion(
      harness,
      registry,
      "window-a",
      OPEN_REQUEST.hostId,
      7,
    );
    const older = await openStreamWithVersion(
      harness,
      registry,
      "window-b",
      OPEN_REQUEST.hostId,
      6,
    );
    harness.jar.unsentRemovalSites = ["example.com"];

    expect(heldOnArrival(harness, current)).toMatchObject({
      unansweredRemovalSites: [],
      unsentRemovalSites: ["example.com"],
    });
    expect(heldOnArrival(harness, older)).toMatchObject({
      unansweredRemovalSites: null,
      unsentRemovalSites: ["example.com"],
    });
    registry.dispose();
  });

  it.each([
    { home: "this machine's home", hostId: OPEN_REQUEST.hostId, remote: false },
    { home: "a personal remote home", hostId: "host-3", remote: true },
  ])(
    "keeps a removal an account that has left reports for $home, sends it nowhere, and sends it there first once the account is back",
    async ({ hostId, remote }) => {
      const harness = createRegistryHarness();
      if (remote) {
        const entry = personalRemoteEntry(hostId);
        harness.publishDirectoryEntry(hostId, entry);
        harness.resolveHost = async () => entry;
      }
      const registry = new BrowserSessionsRegistry(harness.deps);
      const left = await openStreamWithVersion(
        harness,
        registry,
        "window-a",
        hostId,
        7,
      );
      const next = await signInAs(harness, "user-2");
      next.emitStatus("open");
      next.emit(snapshotFrame(), null);

      harness.jar.emitDelta(signOut);

      expect(left.framesOfKind("primaryProfileDelta")).toEqual([]);
      expect(next.framesOfKind("primaryProfileDelta")).toEqual([]);
      const [kept] = harness.jar.primaryRemovals;
      expect(harness.jar.primaryRemovals).toEqual([
        {
          userId: "user-1",
          hostId,
          removal: { removalId: kept?.removal.removalId, delta: signOut },
        },
      ]);

      const back = await signInAs(harness, "user-1");
      back.emitStatus("open");
      back.emit(snapshotFrame(), null);

      expect(back.framesOfKind("primaryProfileDelta")).toEqual([
        {
          kind: "primaryProfileDelta",
          hasBinaryPayload: false,
          ...signOut,
          removalId: kept?.removal.removalId,
          removalsOnly: true,
        },
      ]);
      expect(heldOnArrival(harness, back)).toMatchObject({
        unansweredRemovalSites: ["example.com"],
      });
      // Back, its jar's deltas go out again.
      harness.jar.emitDelta(signOut);
      expect(back.framesOfKind("primaryProfileDelta").at(-1)).toMatchObject({
        removalsOnly: false,
      });
      registry.dispose();
    },
  );

  it("keeps nothing for a 2.6 home of an account that has left, which answers no removal", async () => {
    const harness = createRegistryHarness();
    const registry = new BrowserSessionsRegistry(harness.deps);
    await openStreamWithVersion(
      harness,
      registry,
      "window-a",
      OPEN_REQUEST.hostId,
      6,
    );
    await signInAs(harness, "user-2");

    harness.jar.emitDelta(signOut);

    expect(harness.jar.primaryRemovals).toEqual([]);
    registry.dispose();
  });

  it.each([
    { when: "before its connection opens", openFirst: false },
    {
      when: "on its open connection, before that carries the jar",
      openFirst: true,
    },
  ])(
    "keeps a removal its jar reports once the account is back, $when, and sends it there first",
    async ({ openFirst }) => {
      const harness = createRegistryHarness();
      const registry = new BrowserSessionsRegistry(harness.deps);
      await openStreamWithVersion(
        harness,
        registry,
        "window-a",
        OPEN_REQUEST.hostId,
        7,
      );
      await signInAs(harness, "user-2");
      const back = await signInAs(harness, "user-1");

      // What the observer a switch retired still held lands only now.
      if (openFirst) back.emitStatus("open");
      harness.jar.emitDelta(signOut);
      if (!openFirst) back.emitStatus("open");
      back.emit(snapshotFrame(), null);

      const [kept] = harness.jar.primaryRemovals;
      expect(back.framesOfKind("primaryProfileDelta")).toEqual([
        {
          kind: "primaryProfileDelta",
          hasBinaryPayload: false,
          ...signOut,
          removalId: kept?.removal.removalId,
          removalsOnly: true,
        },
      ]);
      expect(heldOnArrival(harness, back)).toMatchObject({
        unansweredRemovalSites: ["example.com"],
      });
      registry.dispose();
    },
  );

  it("sends a 2.6 home its removals unnamed, and holds them to no answer", async () => {
    const harness = createRegistryHarness();
    const registry = new BrowserSessionsRegistry(harness.deps);
    const session = await openStreamWithVersion(
      harness,
      registry,
      "window-a",
      OPEN_REQUEST.hostId,
      6,
    );
    harness.jar.emitDelta(signOut);

    expect(
      session
        .framesOfKind("primaryProfileDelta")
        .map((frame) => "removalId" in frame),
    ).toEqual([false]);
    expect(heldOnArrival(harness, session)).toEqual({
      userId: "user-1",
      unansweredRemovalSites: null,
      unsentRemovalSites: [],
      removalGeneration: 0,
    });
    registry.dispose();
  });
  describe("a site's sign-out of a session a home seeded, from the jar's own observer", () => {
    /**
     * The home's seed of a persistent and a session cookie, then the site's
     * logout expiring both in one response, through a real observer
     * configured as the account jar's is and past its first minute.
     */
    async function signOutOfSeededSession(
      harness: RegistryHarness,
    ): Promise<void> {
      let graceClockMs = 0;
      const source = new FakeCookieChangeSource();
      const observer = new BrowserCookieChangeObserver({
        cookies: source,
        emit: harness.jar.emitObservedDelta,
        isJustUsed: () => false,
        now: () => 5,
        removalGraceClock: () => graceClockMs,
        coalesceWindowMs: BROWSER_COOKIE_DELTA_WINDOW_MS,
        singleHome: false,
        onLocalCookieWrite: () => undefined,
        onSiteRemoval: () => undefined,
      });
      observer.attach();
      graceClockMs += BROWSER_COOKIE_REMOVAL_GRACE_MS;
      const signIn = [
        {
          ...makeCookie({ name: "local_persist", domain: "example.com" }),
          value: "owner",
        },
        {
          ...makeSessionCookie({
            name: "local_session",
            domain: "example.com",
          }),
          value: "sess-5005",
        },
      ];
      observer.noteAppliedKeys(
        signIn.map(({ name }) => ({ domain: "example.com", name, path: "/" })),
      );
      signIn.forEach((cookie) => {
        source.set(cookie);
      });
      await observer.flush();
      signIn.forEach((cookie) => {
        source.removeWithCause(cookie, "expired-overwrite");
      });
      await observer.flush();
      observer.dispose();
    }

    it("reaches a 2.6 home byte for byte as before 2.7: the session cookie's removal only by its absence", async () => {
      const harness = createRegistryHarness();
      const registry = new BrowserSessionsRegistry(harness.deps);
      const session = await openStreamWithVersion(
        harness,
        registry,
        "window-a",
        OPEN_REQUEST.hostId,
        6,
      );

      await signOutOfSeededSession(harness);

      expect(
        JSON.stringify(session.framesOfKind("primaryProfileDelta").at(-1)),
      ).toBe(
        '{"kind":"primaryProfileDelta","hasBinaryPayload":false,"domain":"example.com","cookies":[],"removedKeys":[{"domain":"example.com","name":"local_persist","path":"/"}],"issuedAt":5}',
      );
      registry.dispose();
    });

    it("names both removals to a 2.7 home, each with the value it ended", async () => {
      const harness = createRegistryHarness();
      const registry = new BrowserSessionsRegistry(harness.deps);
      const session = await openStreamWithVersion(
        harness,
        registry,
        "window-a",
        OPEN_REQUEST.hostId,
        7,
      );

      await signOutOfSeededSession(harness);

      expect(session.framesOfKind("primaryProfileDelta").at(-1)).toEqual({
        kind: "primaryProfileDelta",
        hasBinaryPayload: false,
        domain: "example.com",
        cookies: [],
        removedKeys: [
          {
            domain: "example.com",
            name: "local_persist",
            path: "/",
            valueDigest: browserCookieValueDigest("owner"),
            withinRemovalGrace: false,
          },
          {
            domain: "example.com",
            name: "local_session",
            path: "/",
            valueDigest: browserCookieValueDigest("sess-5005"),
            withinRemovalGrace: false,
          },
        ],
        issuedAt: 5,
        removalId: expect.any(String),
        removalsOnly: false,
      });
      registry.dispose();
    });
  });
});

describe("a personal sandbox and the saved logins", () => {
  const SANDBOX_ID = "login-sandbox";

  const SIGN_IN = {
    domain: "example.com",
    cookies: SEED.cookies,
    removedKeys: [],
    issuedAt: 1_000,
    removalId: null,
    removalsOnly: false,
  };

  function harnessWithHosts(
    entries: readonly RemoteHostDirectoryEntry[],
  ): RegistryHarness {
    const harness = createRegistryHarness();
    for (const entry of entries) {
      harness.publishDirectoryEntry(entry.hostId, entry);
    }
    harness.resolveHost = async (hostId) =>
      entries.find((entry) => entry.hostId === hostId) ?? null;
    return harness;
  }

  function sentJarKinds(session: FakeStreamSession): readonly string[] {
    return session.sentFrames
      .map((frame) => frame.kind)
      .filter(
        (kind) =>
          kind.startsWith("electronTabLifecycleReady") ||
          kind.startsWith("primaryProfile"),
      );
  }

  async function openSandbox(harness: RegistryHarness): Promise<{
    readonly registry: BrowserSessionsRegistry;
    readonly session: FakeStreamSession;
  }> {
    const registry = new BrowserSessionsRegistry(harness.deps);
    const session = await openStreamWithVersion(
      harness,
      registry,
      "window-1",
      SANDBOX_ID,
      14,
    );
    await vi.waitFor(() =>
      expect(session.framesOfKind("remoteDesktopLifecycleReady")).toHaveLength(
        1,
      ),
    );
    return { registry, session };
  }

  it("sends nothing of the jar before the sandbox accepts this desktop, and sends it afterwards", async () => {
    const harness = harnessWithHosts([
      sandboxEntryOwnedBy(SANDBOX_ID, PERSONAL_OWNER),
    ]);
    const { registry, session } = await openSandbox(harness);

    harness.jar.emitDelta(SIGN_IN);
    expect(sentJarKinds(session)).toEqual([]);

    session.emit(acceptanceFrame("window-1", true), null);
    await vi.waitFor(() => expect(sentJarKinds(session)).not.toEqual([]));
    harness.jar.emitObservedDelta(
      { ...SIGN_IN, domain: "after.example" },
      [],
      true,
    );
    await vi.waitFor(() =>
      expect(session.framesOfKind("primaryProfileDelta")).toContainEqual(
        expect.objectContaining({ domain: "after.example", justUsed: true }),
      ),
    );
    registry.dispose();
  });

  it("sends Remove all on the asking account's open stream even without a sandbox owner", async () => {
    const harness = harnessWithHosts([
      { ...sandboxEntryOwnedBy(SANDBOX_ID, TEAM_OWNER), owner: null },
    ]);
    const registry = new BrowserSessionsRegistry(harness.deps);
    harness.userId = "user-2";
    const other = await openStreamWithVersion(
      harness,
      registry,
      "other",
      SANDBOX_ID,
      14,
    );
    harness.userId = "user-1";
    const own = await openStreamWithVersion(
      harness,
      registry,
      "own",
      SANDBOX_ID,
      14,
    );
    const before = own.sentFrames.length;

    registry.prepareForgetLogins("user-1")();
    expect(own.sentFrames.slice(before)).toEqual([
      { kind: "forgetLogins", hasBinaryPayload: false },
    ]);
    expect(other.framesOfKind("forgetLogins")).toEqual([]);
    registry.dispose();
  });

  it("sends Remove all and the digest to a personal sandbox that refuses this desktop, without sharing the jar", async () => {
    const harness = harnessWithHosts([
      sandboxEntryOwnedBy(SANDBOX_ID, PERSONAL_OWNER),
    ]);
    harness.jar.ledger = { forgetAllAt: 99, domains: [], revision: 3 };
    const { registry, session } = await openSandbox(harness);

    session.emit(acceptanceFrame("window-1", false), null);
    await vi.waitFor(() =>
      expect(
        session.framesOfKind("primaryProfileForgetLedger").at(-1),
      ).toMatchObject({ forgetAllAt: 99, revision: 3 }),
    );
    expect(registry.prepareForgetLogins("user-1")()).toEqual(
      new Map([[SANDBOX_ID, true]]),
    );
    harness.jar.emitDelta(SIGN_IN);
    await registry.capturePrimaryProfileOnEveryHost([]);

    expect(
      sentJarKinds(session).filter(
        (kind) => kind !== "primaryProfileForgetLedger",
      ),
    ).toEqual([]);
    expect(session.framesOfKind("forgetLogins")).toHaveLength(1);
    registry.dispose();
  });

  it("sends a sandbox that refused this desktop the removals made afterwards on the same connection", async () => {
    const harness = harnessWithHosts([
      sandboxEntryOwnedBy(SANDBOX_ID, PERSONAL_OWNER),
    ]);
    const { registry, session } = await openSandbox(harness);
    session.emit(acceptanceFrame("window-1", false), null);
    const before = session.framesOfKind("primaryProfileForgetLedger").length;

    // Remove all, then one site signed in to again and removed by itself.
    harness.jar.ledger = {
      forgetAllAt: 99,
      domains: [{ domain: "later.example", forgottenAt: 120 }],
      revision: 3,
    };
    harness.jar.emitLedgerChange();

    expect(
      session.framesOfKind("primaryProfileForgetLedger").slice(before),
    ).toEqual([
      {
        kind: "primaryProfileForgetLedger",
        hasBinaryPayload: false,
        ...harness.jar.ledger,
      },
    ]);
    registry.dispose();
  });

  it("treats a sandbox's acceptance after its refusal on the same connection as a first acceptance", async () => {
    const harness = harnessWithHosts([
      sandboxEntryOwnedBy(SANDBOX_ID, PERSONAL_OWNER),
    ]);
    harness.jar.ledger = { forgetAllAt: 99, domains: [], revision: 3 };
    harness.deps = {
      ...harness.deps,
      remotePartitions: {
        ...harness.deps.remotePartitions,
        captureCookies: async () => [],
      },
    };
    const { registry, session } = await openSandbox(harness);

    session.emit(acceptanceFrame("window-1", false), null);
    harness.jar.emitDelta(SIGN_IN);
    expect(sentJarKinds(session)).toEqual(["primaryProfileForgetLedger"]);

    session.emit(acceptanceFrame("window-1", true), null);
    harness.jar.emitObservedDelta(
      { ...SIGN_IN, domain: "after.example" },
      [],
      true,
    );
    await vi.waitFor(() =>
      expect(sentJarKinds(session)).toEqual([
        "primaryProfileForgetLedger",
        "electronTabLifecycleReady",
        "primaryProfileForgetLedger",
        "primaryProfileDelta",
      ]),
    );
    expect(session.framesOfKind("primaryProfileDelta")).toMatchObject([
      { domain: "after.example" },
    ]);
    await vi.waitFor(() =>
      expect(
        session.framesOfKind("remotePartitionCookiesSnapshot"),
      ).toHaveLength(1),
    );
    expect(session.framesOfKind("remoteDesktopLifecycleReady")).toHaveLength(1);
    registry.dispose();
  });

  it("gives sandboxes twelve places of their own, so twelve of them push no computer out", async () => {
    const sandboxes = Array.from({ length: 13 }, (_, index) =>
      sandboxEntryOwnedBy(`sandbox-${index}`, PERSONAL_OWNER),
    );
    const computers = Array.from({ length: 13 }, (_, index) => {
      const entry = personalRemoteEntry(`computer-${index}`);
      if (!isRemoteHostDirectoryEntry(entry)) {
        throw new Error("expected a remote row");
      }
      return entry;
    });
    const harness = harnessWithHosts([...sandboxes, ...computers]);
    const registry = new BrowserSessionsRegistry(harness.deps);
    const open = async (hostId: string): Promise<void> => {
      registry.open("window-1", { ...OPEN_REQUEST, hostId });
      await settle();
    };

    for (const sandbox of sandboxes.slice(0, 12)) await open(sandbox.hostId);
    expect(harness.clients).toHaveLength(12);
    for (const computer of computers.slice(0, 12)) await open(computer.hostId);
    expect(harness.clients).toHaveLength(24);

    await open("sandbox-12");
    await open("computer-12");
    expect(harness.clients).toHaveLength(24);
    for (const hostId of ["sandbox-12", "computer-12"]) {
      expect(
        statusesForHost(harness, hostId).map((status) => status.lifecycle),
      ).toEqual(["failed"]);
    }
    registry.dispose();
  });

  it("carries no change of the jar to another person's computer from a desktop with no host", async () => {
    const own = personalRemoteEntry("own-computer");
    const collaborator = remoteEntryOwnedBy("their-computer", {
      kind: "user",
      id: "user-2",
    });
    if (
      !isRemoteHostDirectoryEntry(own) ||
      !isRemoteHostDirectoryEntry(collaborator)
    ) {
      throw new Error("expected remote rows");
    }
    const harness = harnessWithHosts([own, collaborator]);
    harness.localHostId = null;
    const registry = new BrowserSessionsRegistry(harness.deps);
    const ownSession = await openStreamWithVersion(
      harness,
      registry,
      "window-1",
      "own-computer",
      14,
    );
    const theirSession = await openStreamWithVersion(
      harness,
      registry,
      "window-1",
      "their-computer",
      14,
    );

    harness.jar.emitDelta(SIGN_IN);
    await vi.waitFor(() =>
      expect(ownSession.framesOfKind("primaryProfileDelta")).toHaveLength(1),
    );

    expect(sentJarKinds(theirSession)).toEqual([]);
    registry.dispose();
  });

  function digestRevisions(session: FakeStreamSession): readonly unknown[] {
    return session
      .framesOfKind("primaryProfileForgetLedger")
      .map((frame) => frame.revision);
  }

  it("tells a computer the newer digest when a connection held through the drop comes back as a new one", async () => {
    const own = personalRemoteEntry("own-computer");
    if (!isRemoteHostDirectoryEntry(own)) {
      throw new Error("expected a remote row");
    }
    const harness = harnessWithHosts([own]);
    harness.localHostId = null;
    harness.jar.ledger = { forgetAllAt: null, domains: [], revision: 4 };
    const registry = new BrowserSessionsRegistry(harness.deps);
    const session = await openStreamWithVersion(
      harness,
      registry,
      "window-1",
      "own-computer",
      14,
    );
    await vi.waitFor(() =>
      expect(session.framesOfKind("electronTabLifecycleReady")).toHaveLength(1),
    );

    session.emitContinuityStatus("reconnecting", "held");
    harness.jar.ledger = { forgetAllAt: 99, domains: [], revision: 9 };
    harness.jar.emitLedgerChange();
    const sentWhileHeld = digestRevisions(session).length;
    session.emitContinuityStatus("open", null);

    expect(digestRevisions(session)).toHaveLength(sentWhileHeld + 1);
    expect(digestRevisions(session).at(-1)).toBe(9);
    registry.dispose();
  });

  it("tells a sandbox the newer digest with its answer when a held connection comes back as a new one", async () => {
    const harness = harnessWithHosts([
      sandboxEntryOwnedBy(SANDBOX_ID, PERSONAL_OWNER),
    ]);
    harness.jar.ledger = { forgetAllAt: null, domains: [], revision: 4 };
    const { registry, session } = await openSandbox(harness);
    session.emit(acceptanceFrame("window-1", true), null);
    await vi.waitFor(() => expect(sentJarKinds(session)).not.toEqual([]));

    session.emitContinuityStatus("reconnecting", "held");
    harness.jar.ledger = { forgetAllAt: 99, domains: [], revision: 9 };
    harness.jar.emitLedgerChange();
    const sentWhileHeld = digestRevisions(session).length;
    session.emitContinuityStatus("open", null);
    // The new connection has not answered yet.
    expect(digestRevisions(session)).toHaveLength(sentWhileHeld);

    session.emit(acceptanceFrame("window-1", true), null);
    expect(digestRevisions(session)).toHaveLength(sentWhileHeld + 1);
    expect(digestRevisions(session).at(-1)).toBe(9);
    registry.dispose();
  });

  it("names the imported sites on the capture that follows one already running", async () => {
    const harness = createRegistryHarness();
    const registry = new BrowserSessionsRegistry(harness.deps);
    const session = await openStreamWithVersion(
      harness,
      registry,
      "window-1",
      OPEN_REQUEST.hostId,
      14,
    );
    session.emit(
      {
        kind: "capturePrimaryProfile",
        hasBinaryPayload: false,
        requestId: "standing-1",
        standing: true,
      },
      null,
    );
    const acknowledge = (): void => {
      session.emit(
        {
          kind: "primaryProfileCaptureAck",
          hasBinaryPayload: false,
          requestId: "standing-1",
        },
        null,
      );
    };

    harness.jar.deferCaptures = true;
    const running = registry.capturePrimaryProfileOnEveryHost(["first.test"]);
    const second = registry.capturePrimaryProfileOnEveryHost(["second.test"]);
    const third = registry.capturePrimaryProfileOnEveryHost(["third.test"]);
    await vi.waitFor(() => expect(harness.jar.captures).toBe(1));
    harness.jar.deferCaptures = false;
    harness.jar.resolvePendingCapture();
    await vi.waitFor(() =>
      expect(session.framesOfKind("primaryProfileCaptured")).toHaveLength(1),
    );
    acknowledge();
    await vi.waitFor(() =>
      expect(session.framesOfKind("primaryProfileCaptured")).toHaveLength(2),
    );
    acknowledge();
    await Promise.all([running, second, third]);

    expect(
      session
        .framesOfKind("primaryProfileCaptured")
        .map((frame) => frame.importedSites),
    ).toEqual([["first.test"], ["second.test", "third.test"]]);
    registry.dispose();
  });
});

describe("what the person had just used, across a sleep", () => {
  it("is forgotten when the computer wakes", () => {
    const registry = new BrowserSessionsRegistry(createRegistryHarness().deps);
    noteSiteUsed("persist:woken", "https://mail.used.test/inbox");
    expect(isSiteJustUsed("persist:woken", "used.test")).toBe(true);

    registry.notifySystemResumed();

    expect(isSiteJustUsed("persist:woken", "used.test")).toBe(false);
    registry.dispose();
  });
});
