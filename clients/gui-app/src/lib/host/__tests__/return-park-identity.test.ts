import { afterEach, describe, expect, it } from "vitest";
import {
  acceptHostPqKeyForDial,
  clearHostKeyPinStore,
} from "@traycer-clients/shared/host-client/host-key-pin";
import { mockRemoteHostEntry } from "@traycer-clients/shared/host-client/mock/mock-host-directory";
import type { RemoteHostDirectoryEntry } from "@traycer-clients/shared/host-client/remote-fetcher";
import type { RemoteSessionIdentity } from "@traycer-clients/shared/host-transport/remote/active-remote-sessions";
import {
  pqKeyWire,
  staticKeyHex,
} from "@traycer-clients/shared/test-fixtures/pq-public-keys";
import { matchesReturnParkIdentity } from "@/lib/host/return-park-identity";

const identity: RemoteSessionIdentity = {
  hostId: mockRemoteHostEntry.hostId,
  userId: "return-park-user",
  hostPublicKey: staticKeyHex("return-park"),
  hostPqPublicKey: pqKeyWire("return-park"),
  relayAttachUrl: "wss://relay.test/attach",
  authRecovery: "revalidate",
  authEpoch: "return-park-epoch",
  openAuth: "session-grant-or-sign-in",
};

const row: RemoteHostDirectoryEntry = {
  ...mockRemoteHostEntry,
  publicKey: identity.hostPublicKey,
  pqPublicKey: identity.hostPqPublicKey,
  websocketUrl: identity.relayAttachUrl,
  owner: null,
  relayFuseGrace: false,
  sandbox: null,
  remoteStatus: {
    connectivity: "connectable",
    viewerReachability: "ok",
    clientCloud: "ok",
    updateState: "current",
    appVersion: null,
    lastSeenAt: null,
  },
};

const respelledStaticKey = Buffer.from(identity.hostPublicKey, "hex").toString(
  "base64",
);

afterEach(clearHostKeyPinStore);

describe("return-park identity", () => {
  it("matches the same hybrid host through an equivalent static-key spelling", () => {
    expect(
      matchesReturnParkIdentity(identity, {
        ...row,
        publicKey: respelledStaticKey,
      }),
    ).toBe(true);
  });

  it("rejects a different valid PQ key for the same static key and relay", () => {
    expect(
      acceptHostPqKeyForDial(
        identity.hostId,
        identity.hostPublicKey,
        identity.hostPqPublicKey,
      ),
    ).toBe(true);
    expect(
      matchesReturnParkIdentity(identity, {
        ...row,
        pqPublicKey: pqKeyWire("another-return-park"),
      }),
    ).toBe(false);
  });

  it("rejects a different relay for the same admitted host", () => {
    expect(
      matchesReturnParkIdentity(identity, {
        ...row,
        websocketUrl: "wss://another-relay.test/attach",
      }),
    ).toBe(false);
  });

  it("rejects an unusable suite even when the offered and cached keys agree", () => {
    const invalidKey = "invalid";
    expect(
      matchesReturnParkIdentity(
        { ...identity, hostPqPublicKey: invalidKey },
        { ...row, pqPublicKey: invalidKey },
      ),
    ).toBe(false);
  });

  it("resolves an omitted key on the row without upgrading a cached keyless identity", () => {
    expect(
      acceptHostPqKeyForDial(
        identity.hostId,
        identity.hostPublicKey,
        identity.hostPqPublicKey,
      ),
    ).toBe(true);
    const rowWithoutKey = {
      ...row,
      publicKey: respelledStaticKey,
      pqPublicKey: null,
    };

    expect(matchesReturnParkIdentity(identity, rowWithoutKey)).toBe(true);
    expect(
      matchesReturnParkIdentity(
        { ...identity, hostPqPublicKey: null },
        rowWithoutKey,
      ),
    ).toBe(false);
  });
});
