import { createHash } from "node:crypto";
import { rmSync, writeFileSync } from "node:fs";
import { afterEach, describe, expect, it, vi } from "vitest";
import { readCredentialsFile } from "../credentials";
import { spentBaseMarkerPath } from "../credentials-mutation";
import {
  credentialsMutationFixture,
  CREDS,
  PRODUCTION_LOCK_WAIT_MS,
  refreshStub,
  rotateOk,
} from "./credentials-mutation-fixture";

const credentialRenameFault = vi.hoisted(() => ({ target: "", active: false }));

vi.mock("node:fs/promises", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:fs/promises")>();
  return {
    ...actual,
    rename: async (...args: Parameters<typeof actual.rename>) => {
      if (
        credentialRenameFault.active &&
        String(args[1]) === credentialRenameFault.target
      ) {
        throw Object.assign(new Error("synthetic credential commit failure"), {
          code: "EIO",
        });
      }
      return actual.rename(...args);
    },
  };
});

describe("committed login authority", () => {
  const fixture = credentialsMutationFixture();

  afterEach(() => {
    credentialRenameFault.target = "";
    credentialRenameFault.active = false;
  });

  function makeStore(refresh: Parameters<typeof fixture.makeStore>[0]) {
    return fixture.makeStore(refresh, PRODUCTION_LOCK_WAIT_MS, 60_000);
  }

  it("control: reads and rotates a committed pair for the expected account", async () => {
    const store = makeStore(refreshStub(rotateOk).fn);
    await fixture.seedSignedIn(store);
    expect(await store.readCommitted(null)).toEqual(CREDS);

    const rotated = await store.rotateCommitted({
      expectedUserId: CREDS.user.id,
      expectedToken: CREDS.token,
      signal: null,
    });
    expect(rotated).toMatchObject({
      token: "tok-0::r",
      refreshToken: "rt::tok-0",
      user: CREDS.user,
    });
    expect(await readCredentialsFile(fixture.credentialsPath)).toEqual(rotated);
    expect(
      await store.rotateCommitted({
        expectedUserId: "other-account",
        expectedToken: rotated?.token ?? "",
        signal: null,
      }),
    ).toBeNull();
  });

  it("control: adopts a sibling's committed rotation at the locked reread", async () => {
    const first = makeStore(refreshStub(rotateOk).fn);
    await fixture.seedSignedIn(first);
    const siblingPair = {
      ...CREDS,
      token: "sibling-token",
      refreshToken: "sibling-refresh",
    };
    const sibling = makeStore(refreshStub(rotateOk).fn);
    expect((await sibling.signIn(siblingPair, false, null)).outcome).toBe(
      "applied",
    );

    const adopted = await first.rotateCommitted({
      expectedUserId: CREDS.user.id,
      expectedToken: CREDS.token,
      signal: null,
    });
    expect(adopted).toEqual(siblingPair);
    expect(await readCredentialsFile(fixture.credentialsPath)).toEqual(
      siblingPair,
    );
  });

  it("control: refuses rotation for an unbound account change", async () => {
    const store = makeStore(refreshStub(rotateOk).fn);
    await fixture.seedSignedIn(store);
    expect(
      await store.rotateCommitted({
        expectedUserId: "different-account",
        expectedToken: CREDS.token,
        signal: null,
      }),
    ).toBeNull();
  });

  it("drops committed authority after a refresh refusal and after sign-out", async () => {
    const store = makeStore(
      refreshStub(() => ({
        kind: "rejected",
        rejection: { kind: "credential", revocation: "user-epoch" },
        needsReauth: true,
      })).fn,
    );
    await fixture.seedSignedIn(store);
    expect(
      await store.rotateCommitted({
        expectedUserId: CREDS.user.id,
        expectedToken: CREDS.token,
        signal: null,
      }),
    ).toBeNull();
    expect(await store.readCommitted(null)).toBeNull();

    expect(
      (
        await store.signIn(
          { ...CREDS, refreshToken: "new-refresh" },
          false,
          null,
        )
      ).outcome,
    ).toBe("applied");
    expect(await store.readCommitted(null)).not.toBeNull();
    expect((await store.signOut(null, undefined)).outcome).toBe("deleted");
    expect(await store.readCommitted(null)).toBeNull();
  });

  it.each(["live-sibling", "malformed"] as const)(
    "does not read committed authority through a %s spent marker",
    async (kind) => {
      const store = makeStore(refreshStub(rotateOk).fn);
      await fixture.seedSignedIn(store);
      const markerPath = spentBaseMarkerPath(fixture.credentialsPath);
      if (kind === "live-sibling") {
        writeFileSync(
          markerPath,
          JSON.stringify({
            spentTokenDigest: createHash("sha256")
              .update(CREDS.token)
              .digest("hex"),
            rotationCode: "R".repeat(43),
            at: new Date().toISOString(),
            ownerPid: 999_999_999,
            ownerFingerprint: "synthetic-owner",
          }),
          { mode: 0o600 },
        );
      } else {
        writeFileSync(markerPath, "{");
      }
      expect(await store.readCommitted(null)).toBeNull();
      rmSync(markerPath, { force: true });
      expect(await store.readCommitted(null)).toEqual(CREDS);
    },
  );

  it("does not expose a commit-failed in-memory pair as committed authority", async () => {
    const store = makeStore(refreshStub(rotateOk).fn);
    await fixture.seedSignedIn(store);
    credentialRenameFault.target = fixture.credentialsPath;
    credentialRenameFault.active = true;
    const result = await store.rotate({
      expectedUserId: CREDS.user.id,
      expectedToken: CREDS.token,
      refreshTokenOverride: null,
      signal: null,
    });
    expect(result.outcome).toBe("commit-failed");
    expect(result.credentials?.token).toBe("tok-0::r");
    expect(await store.read()).toMatchObject({ token: "tok-0::r" });
    expect(await store.readCommitted(null)).toBeNull();
    credentialRenameFault.active = false;
    const continued = await store.readCommitted(null);
    expect(continued?.token).toBe("tok-0::r");
    expect(await readCredentialsFile(fixture.credentialsPath)).toEqual(
      continued,
    );
  });

  it.each(["spent", "refused"])(
    "withholds committed authority for a truncated %s digest",
    async (kind) => {
      const refresh = refreshStub(rotateOk);
      const store = makeStore(refresh.fn);
      await fixture.seedSignedIn(store);
      const spent = kind === "spent";
      const digest = createHash("sha256")
        .update(spent ? CREDS.token : CREDS.refreshToken)
        .digest("hex")
        .slice(0, -1);
      const path = spent
        ? spentBaseMarkerPath(fixture.credentialsPath)
        : `${fixture.credentialsPath}.reauth.json`;
      const record = spent
        ? {
            spentTokenDigest: digest,
            at: new Date().toISOString(),
            ownerPid: process.pid,
          }
        : [{ digest, revocation: null }];
      writeFileSync(path, JSON.stringify(record), { mode: 0o600 });

      const args = {
        expectedUserId: CREDS.user.id,
        expectedToken: CREDS.token,
        signal: null,
      };
      const read = await store.readCommitted(null);
      const rotated = await store.rotateCommitted(args);
      expect({ read, rotated, calls: refresh.calls() }).toEqual({
        read: null,
        rotated: null,
        calls: 0,
      });

      expect(await store.read()).toEqual(CREDS);
      expect(
        (await store.rotate({ ...args, refreshTokenOverride: null })).outcome,
      ).toBe("applied");
    },
  );
});
