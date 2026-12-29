import { describe, expect, it } from "vitest";
import { unsignedJwt } from "../../test-fixtures/unsigned-jwt";
import type { ISecureStorage } from "../../platform/runner-host";
import {
  createHostTokenSource,
  type HostTokenMint,
} from "../host-token-source";
import { createSecureStorageHostTokenPersistence } from "../host-token-secure-storage";

const USER_ID = "7f64a0a8-a13a-4a21-84cf-65ee45bd3180";
const HOST_A = "ea51b3c1-1f4e-4f83-a36c-f6e2b402e7f1";
const HOST_B = "6ae05b7f-38a4-4a27-9ee1-0f3ec8b2a823";
const STORAGE_KEY = "traycer.host-tokens";

function memorySecureStorage(): ISecureStorage {
  const values = new Map<string, string>();
  return {
    get: (key) => Promise.resolve(values.get(key) ?? null),
    set: (key, value) => {
      values.set(key, value);
      return Promise.resolve();
    },
    delete: (key) => {
      values.delete(key);
      return Promise.resolve();
    },
  };
}

describe("secure storage host tokens", () => {
  it("keeps held hosts when another host token is saved and after reload", async () => {
    const storage = memorySecureStorage();
    const signIn = unsignedJwt({ familyId: "mobile-family-8df1" });
    function open(mint: HostTokenMint) {
      const source = createHostTokenSource({
        persistence: createSecureStorageHostTokenPersistence(
          storage,
          STORAGE_KEY,
          (run) =>
            run({
              token: signIn,
              refreshToken: "refresh",
              savedAt: new Date(0).toISOString(),
              user: { id: USER_ID, name: "A", email: "a@example.test" },
            }),
        ),
        mint,
        signIn: null,
        now: () => 1_900_000_000_000,
      });
      source.bindSignIn((user) => (user === USER_ID ? signIn : null));
      return source;
    }

    const grant = (hostId: string) => ({
      token: `host-token:${hostId}`,
      expiresAtMs: 2_000_000_000_000,
    });
    const source = open((hostId) =>
      Promise.resolve({ kind: "ok", token: grant(hostId) }),
    );
    for (const host of [HOST_A, HOST_B]) {
      await expect(
        source.obtain(USER_ID, host, true, { signal: null, owner: null }),
      ).resolves.toEqual({ kind: "ok", token: grant(host) });
    }

    const reloaded = open(() => Promise.resolve({ kind: "no-sign-in" }));
    await reloaded.whenLoaded();
    const expected = new Map([
      [HOST_A, grant(HOST_A)],
      [HOST_B, grant(HOST_B)],
    ]);
    expect({
      afterSecondSave: source.heldFor(USER_ID),
      afterRestart: reloaded.heldFor(USER_ID),
    }).toEqual({ afterSecondSave: expected, afterRestart: expected });
  });
});
