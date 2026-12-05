import { NOISE_SUITE_V1 } from "@traycer/protocol/crypto/noise";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  HOST_HAS_PQ_KEY_FATAL_CODE,
  hostPqKeyDigest,
} from "@traycer/protocol/host-transport/remote/noise-channel";
import { pqKeyWire } from "@traycer-clients/shared/test-fixtures/pq-public-keys";
import {
  acceptHostPqKeyForDial,
  clearHostKeyPinStore,
} from "../../../host-client/host-key-pin";
import { retireAllRemoteSessions } from "../active-remote-sessions";
import {
  dialerFor,
  hex,
  stubGrants,
  stubGrantsHoldingFirst,
  WAIT,
  wireBytes,
} from "./floor-dial-fixture";
import { FakeRelayHost } from "./fake-relay-host";

// The floor is a build constant that is true on this branch; these cases run the
// shared factory and the real channel as a build with the floor off would.
vi.mock(
  "@traycer/protocol/host/minimum-host-version",
  async (importOriginal) => {
    const actual =
      await importOriginal<
        typeof import("@traycer/protocol/host/minimum-host-version")
      >();
    return { ...actual, APP_BUILD_PQ_FLOOR: false };
  },
);

describe("with APP_BUILD_PQ_FLOOR false", () => {
  afterEach(() => {
    retireAllRemoteSessions();
    clearHostKeyPinStore();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("a computer with no key is dialled with the old handshake: a 48-byte first message", async () => {
    stubGrants();
    const relay = new FakeRelayHost();
    const built = dialerFor(relay, "host-floor-off-keyless").build(null);
    if (built === null)
      throw new Error("expected a keyless host to be dialable");

    built.session.start();
    await vi.waitFor(() => {
      expect(built.session.isReady()).toBe(true);
    }, WAIT);

    expect(relay.firstMessageLengths).toEqual([48]);
    expect(built.session.noiseSuite()).toBe(NOISE_SUITE_V1);
    built.session.close();
  });

  it("one that answers 80 bytes is held and refused: no OPEN, one digest report before the failure, no second v1 dial, a null K stays undialable, a different K is refused and the matching K is dialled with v2", async () => {
    stubGrants();
    const relay = new FakeRelayHost();
    const hostId = "host-floor-off-digest";
    const heldKey = relay.hostPqPublicKeyWire;
    const digest = await hostPqKeyDigest(wireBytes(heldKey));
    relay.v1ReplyPayload = digest;
    const dialer = dialerFor(relay, hostId);
    const built = dialer.build(null);
    if (built === null) throw new Error("expected the first dial to be built");

    built.session.start();
    await vi.waitFor(() => {
      expect(built.session.terminalFatal()?.code).toBe(
        HOST_HAS_PQ_KEY_FATAL_CODE,
      );
    }, WAIT);

    expect(dialer.digests.map(hex)).toEqual([hex(digest)]);
    expect(relay.firstMessageLengths).toEqual([48]);
    expect(relay.openIdentities).toEqual([]);

    // Held: no further old-handshake dial, and another K does not hash to it.
    expect(dialer.build(null)).toBeNull();
    expect(dialer.build(pqKeyWire("not-the-hosts-key"))).toBeNull();
    expect(relay.firstMessageLengths).toEqual([48]);

    const matching = dialer.build(heldKey);
    if (matching === null)
      throw new Error("expected the matching K to be dialable");
    matching.session.start();
    await vi.waitFor(() => {
      expect(relay.firstMessageLengths).toEqual([48, 2384]);
    }, WAIT);

    matching.session.close();
    built.session.close();
  });

  it("a parallel keyless session whose grant is pending when the 80-byte digest is learned never writes a 48-byte message afterwards", async () => {
    const grants = stubGrantsHoldingFirst();
    const relay = new FakeRelayHost();
    const hostId = "host-floor-off-pending-sibling";
    relay.v1ReplyPayload = await hostPqKeyDigest(
      wireBytes(relay.hostPqPublicKeyWire),
    );
    const dialer = dialerFor(relay, hostId);
    const sibling = dialer.buildSibling(null);
    const reporter = dialer.build(null);
    if (sibling === null || reporter === null) {
      throw new Error("expected both keyless sessions to be built");
    }

    sibling.session.start();
    reporter.session.start();
    await vi.waitFor(() => {
      expect(reporter.session.terminalFatal()?.code).toBe(
        HOST_HAS_PQ_KEY_FATAL_CODE,
      );
    }, WAIT);
    expect(relay.firstMessageLengths).toEqual([48]);

    grants.release();
    await vi.waitFor(() => {
      expect(
        sibling.session.isClosed() || sibling.session.terminalFatal() !== null,
      ).toBe(true);
    }, WAIT);

    expect(relay.firstMessageLengths).toEqual([48]);
    expect(relay.openIdentities).toEqual([]);

    sibling.session.close();
    reporter.session.close();
  });

  it("learning K for a ready keyless session closes the real session, and a request made on it afterwards is rejected", async () => {
    stubGrants();
    const relay = new FakeRelayHost();
    const hostId = "host-floor-off-ready-retired";
    const built = dialerFor(relay, hostId).build(null);
    if (built === null)
      throw new Error("expected a keyless host to be dialable");
    built.session.start();
    await vi.waitFor(() => {
      expect(built.session.isReady()).toBe(true);
    }, WAIT);

    expect(
      acceptHostPqKeyForDial(
        hostId,
        hex(relay.hostStaticPublicKey),
        relay.hostPqPublicKeyWire,
      ),
    ).toBe(true);

    expect(built.session.isClosed()).toBe(true);
    await expect(
      built.session.sendUnary(
        "host.ping" as never,
        {} as never,
        null,
        null,
        null,
        undefined,
        false,
        null as never,
      ),
    ).rejects.toThrow();

    built.session.close();
  });
});
