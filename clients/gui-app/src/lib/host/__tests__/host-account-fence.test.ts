import "../../../../__tests__/test-browser-apis";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { HostRequestAbortedError } from "@traycer-clients/shared/host-transport/host-messenger";

import { dispatchHostMutation } from "@/hooks/host/use-host-query";
import { installFreshIndexedDb } from "@/lib/composer/__tests__/fake-idb";
import { startImageWrite } from "@/lib/composer/landing-image-store";
import {
  isDraftBlobConfirmed,
  putDraftBlobs,
  resetDraftBlobTransportForTests,
} from "@/lib/drafts/draft-blob-transport";
import type { HostRpcRegistry } from "@/lib/host";
import {
  ACCOUNT_A,
  ACCOUNT_B,
  createAccountHost,
  type AccountHost,
} from "@/lib/host/__tests__/account-host-fixtures";
import { startHostAccountFence } from "@/lib/host/host-account-fence";
import { useAuthStore } from "@/stores/auth/auth-store";

const encodeGate = vi.hoisted(() => ({
  hold: null as null | {
    readonly started: () => void;
    readonly release: Promise<void>;
  },
}));

// The upload's encode, held on demand: the last wait before its put.
vi.mock("@/lib/composer/image-base64", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@/lib/composer/image-base64")>();
  return {
    ...actual,
    bytesToBase64Async: async (bytes: Uint8Array<ArrayBuffer>) => {
      const encoded = await actual.bytesToBase64Async(bytes);
      const hold = encodeGate.hold;
      if (hold !== null) {
        hold.started();
        await hold.release;
      }
      return encoded;
    },
  };
});

const PUT_PARAMS = { sha256: "a".repeat(64), bytesBase64: "AAAA" };

function acceptingHost(): AccountHost {
  return createAccountHost({ "drafts.putBlob": () => ({ ok: true }) });
}

beforeEach(() => {
  installFreshIndexedDb();
});

afterEach(() => {
  encodeGate.hold = null;
  resetDraftBlobTransportForTests();
  useAuthStore.getState().setSignedOut();
});

describe("a host mutation's account fence", () => {
  it("an operation awaiting across a change from A to B sends nothing while B is signed in", async () => {
    const host = acceptingHost();
    const preparing = Promise.withResolvers<void>();
    const prepared = Promise.withResolvers<void>();
    const outcome = dispatchHostMutation<
      HostRpcRegistry,
      "drafts.putBlob",
      void
    >(
      {
        client: host.client,
        method: "drafts.putBlob",
        mapVariables: () => PUT_PARAMS,
        prepareRequest: async (request) => {
          preparing.resolve();
          await prepared.promise;
          return request;
        },
      },
      undefined,
      null,
    );
    await preparing.promise;

    host.signIn(ACCOUNT_B);
    prepared.resolve();

    await expect(outcome).rejects.toBeInstanceOf(HostRequestAbortedError);
    expect(host.sent()).toEqual([]);
  });

  it("an operation that tried to send while B was signed in sends nothing after A returns", async () => {
    const host = acceptingHost();
    const answered = Promise.withResolvers<void>();
    const switched = Promise.withResolvers<void>();
    const triedAsB = Promise.withResolvers<void>();
    const returned = Promise.withResolvers<void>();
    const outcome = dispatchHostMutation<
      HostRpcRegistry,
      "drafts.putBlob",
      void
    >(
      {
        client: host.client,
        method: "drafts.putBlob",
        mapVariables: () => PUT_PARAMS,
        resolveResponse: async (_response, _variables, redispatch) => {
          answered.resolve();
          await switched.promise;
          await redispatch();
          triedAsB.resolve();
          await returned.promise;
          return redispatch();
        },
      },
      undefined,
      null,
    );
    await answered.promise;

    host.signIn(ACCOUNT_B);
    switched.resolve();
    await triedAsB.promise;
    host.signIn(ACCOUNT_A);
    returned.resolve();

    await expect(outcome).resolves.toEqual({ ok: true });
    expect(host.sent()).toEqual([
      { method: "drafts.putBlob", account: ACCOUNT_A },
    ]);
  });

  it("an operation that made no attempt while B was signed in dispatches once, as A", async () => {
    const host = acceptingHost();
    const preparing = Promise.withResolvers<void>();
    const prepared = Promise.withResolvers<void>();
    const outcome = dispatchHostMutation<
      HostRpcRegistry,
      "drafts.putBlob",
      void
    >(
      {
        client: host.client,
        method: "drafts.putBlob",
        mapVariables: () => PUT_PARAMS,
        prepareRequest: async (request) => {
          preparing.resolve();
          await prepared.promise;
          return request;
        },
      },
      undefined,
      null,
    );
    await preparing.promise;

    host.signIn(ACCOUNT_B);
    host.signIn(ACCOUNT_A);
    prepared.resolve();

    await expect(outcome).resolves.toEqual({ ok: true });
    expect(host.sent()).toEqual([
      { method: "drafts.putBlob", account: ACCOUNT_A },
    ]);
  });
});

describe("an image upload in flight across an account change", () => {
  it("sends no put and records the digest as confirmed for neither account", async () => {
    const host = acceptingHost();
    const hash = await startImageWrite().put(
      new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]),
    );
    const started = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    encodeGate.hold = {
      started: started.resolve,
      release: release.promise,
    };
    const upload = putDraftBlobs(
      host.hostId,
      host.client,
      [hash],
      startHostAccountFence(host.client),
    );
    await started.promise;

    host.signIn(ACCOUNT_B);
    release.resolve();

    await expect(upload).resolves.toEqual([]);
    expect(host.sent()).toEqual([]);
    expect(isDraftBlobConfirmed(host.hostId, hash, ACCOUNT_A)).toBe(false);
    expect(isDraftBlobConfirmed(host.hostId, hash, ACCOUNT_B)).toBe(false);
  });
});
