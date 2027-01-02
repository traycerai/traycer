import { describe, expect, it, vi } from "vitest";
import {
  createHostTokenSource,
  createMemoryHostTokenPersistence,
  type PublicationGuardedWrite,
} from "../host-token-source";
import type { HostToken } from "../host-token-store";

/**
 * A registering caller can lose its authority while its write is in flight.
 * The file keeps what was written, but this source must not publish it, and
 * losing that authority must not hide what the write learned about the
 * stored login.
 */

const USER_ID = "user-a";
const HOST_ID = "computer-replaced";
const NEIGHBOUR_ID = "computer-neighbour";
const SIGN_IN = `synthetic.${Buffer.from(
  JSON.stringify({ familyId: "family-a" }),
).toString("base64url")}.synthetic`;

function hostToken(token: string): HostToken {
  return { token, expiresAtMs: Date.now() + 3_600_000 };
}

/** A caller that stays wanted until `withdraw`. */
function caller(): {
  readonly guard: PublicationGuardedWrite;
  readonly withdraw: () => void;
} {
  let wanted = true;
  const stillWanted = (): boolean => wanted;
  return {
    guard: Object.assign(stillWanted, { mayPublish: stillWanted }),
    withdraw: () => {
      wanted = false;
    },
  };
}

describe("host-token publication after its caller lost authority", () => {
  it("keeps a rejected token private when a later save reads the whole file", async () => {
    const memory = createMemoryHostTokenPersistence();
    const written = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    let writes = 0;
    const tokens = createHostTokenSource({
      persistence: {
        load: memory.load,
        update: async (change) => {
          const next = await memory.update(change);
          writes += 1;
          if (writes === 1) {
            written.resolve();
            await release.promise;
          }
          return next;
        },
      },
      mint: () => Promise.resolve({ kind: "no-sign-in" }),
      signIn: null,
      now: () => Date.now(),
    });
    const retired = caller();
    const rejected = tokens.adopt(
      USER_ID,
      HOST_ID,
      hostToken("rejected"),
      tokens.era(USER_ID),
      retired.guard,
    );
    await written.promise;
    retired.withdraw();
    release.resolve();
    expect(await rejected).toBe(false);
    expect(tokens.current(USER_ID, HOST_ID)).toBeNull();

    const announced: string[] = [];
    const stop = tokens.subscribe(({ hostId }) => announced.push(hostId));
    const kept = await tokens.adopt(
      USER_ID,
      NEIGHBOUR_ID,
      hostToken("neighbour"),
      tokens.era(USER_ID),
      () => true,
    );
    stop();

    expect(kept).toBe(true);
    expect(tokens.current(USER_ID, HOST_ID)).toBeNull();
    expect(announced).toEqual([NEIGHBOUR_ID]);
  });

  it.each([
    { current: false, retirements: 1 },
    { current: null, retirements: 0 },
  ])(
    "retires the sign-in only for a checked mismatch (stored login current: $current)",
    async ({ current, retirements }) => {
      const memory = createMemoryHostTokenPersistence();
      const saving = Promise.withResolvers<void>();
      const release = Promise.withResolvers<void>();
      const retireSignIn = vi.fn();
      const tokens = createHostTokenSource({
        persistence: {
          ...memory,
          writeSession: async () => {
            saving.resolve();
            await release.promise;
            return { table: new Map(), current };
          },
        },
        mint: () => Promise.resolve({ kind: "no-sign-in" }),
        signIn: () => SIGN_IN,
        now: () => Date.now(),
        retireSignIn,
      });
      const retired = caller();
      const adopting = tokens.adopt(
        USER_ID,
        HOST_ID,
        hostToken("in-flight"),
        tokens.era(USER_ID),
        retired.guard,
      );
      await saving.promise;
      retired.withdraw();
      release.resolve();

      expect(await adopting).toBe(false);
      expect(tokens.current(USER_ID, HOST_ID)).toBeNull();
      expect(retireSignIn).toHaveBeenCalledTimes(retirements);
    },
  );
});
