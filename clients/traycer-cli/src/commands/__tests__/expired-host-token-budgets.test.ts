import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NO_HOST_TOKEN_PROBE } from "@traycer/protocol/framework/door-reason";
import {
  FRESH_HOST_TOKEN,
  STORED_SIGN_IN,
  deferred,
  flush,
  openWorld,
  prepareHostFor,
  settle,
  whatThePersonRead,
  type HomeRef,
  type Member,
  type Outcome,
  type World,
} from "./expired-host-token-harness";
import { WORKTREE_DELETE_BATCH } from "./expired-host-token-members";

await vi.hoisted(async () => {
  vi.resetModules();
  const { usePrivateHome } =
    await import("@traycer-clients/shared/test-fixtures/private-home");
  usePrivateHome();
});

/**
 * The caller's own limit starts at the FIRST DIAL, after the mint: a mint that
 * is slow (the real one is bounded at 10 s) is outside `worktree delete`'s
 * 15 s.
 *
 * The real limit is shortened to 2 s so a real clock can run it: the constant
 * is replaced where the command imports it, and the mint is answered after 3 s
 * (the 10 s of the brief, at the same scale: longer than the limit).
 */
const LIMIT_MS = vi.hoisted(() => 2_000);
const home = vi.hoisted((): HomeRef => ({ path: null }));

vi.mock("node:os", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:os")>();
  return { ...actual, homedir: () => home.path ?? actual.homedir() }; // home-use homedir read fallback before the mock home is set
});
vi.mock("../../logger", async () =>
  (await import("./expired-host-token-seams")).loggerModule(),
);
vi.mock("../../internal/host-rpc", async (importOriginal) => ({
  ...(await import("./expired-host-token-seams")).hostRpcModule(
    await importOriginal<typeof import("../../internal/host-rpc")>(),
  ),
  FRAME_TIMEOUT_MS: LIMIT_MS,
}));
vi.mock("../../internal/sign-in-environments", async (importOriginal) =>
  (await import("./expired-host-token-seams")).signInEnvironmentsModule(
    await importOriginal<
      typeof import("../../internal/sign-in-environments")
    >(),
  ),
);
vi.mock(
  "@traycer-clients/shared/host-client/host-ownership",
  async (importOriginal) =>
    (await import("./expired-host-token-seams")).hostOwnershipModule(
      await importOriginal<
        typeof import("@traycer-clients/shared/host-client/host-ownership")
      >(),
    ),
);
vi.mock(
  "../../../../shared/host-transport/whatwg-stream-ws-factory",
  async () =>
    (await import("./expired-host-token-seams")).streamFactoryModule(),
);

const MINT_SLOW_MS = LIMIT_MS + 1_000;
/**
 * How late the first dial's refusal comes where the two limits must differ:
 * a limit counted again from the redial would end this much later, past the
 * upper bound.
 */
const REFUSAL_MS = 1_200;

let world: World;

beforeEach(async () => {
  world = await openWorld(home, null);
});

afterEach(async () => {
  await world.close();
});

function timed(member: Member): {
  readonly startedAt: number;
  readonly run: Promise<Outcome>;
  readonly elapsed: () => Promise<number>;
} {
  const startedAt = Date.now();
  const run = settle(member.start(world));
  return {
    startedAt,
    run,
    elapsed: async () => {
      await run;
      return Date.now() - startedAt;
    },
  };
}

/** What the command ends with when its limit passes before it was answered. */
function expectEndedAtItsLimit(outcome: Outcome): void {
  expect(outcome).toMatchObject({ kind: "failed" });
  expect(whatThePersonRead(world, outcome)).toContain(
    "worktree delete stream dropped before the host reported a result",
  );
  expect(whatThePersonRead(world, outcome)).not.toContain("traycer login");
}

const STREAM_READS: readonly Member[] = [WORKTREE_DELETE_BATCH];

describe.each(STREAM_READS)("$title: a black-holed mint", (member) => {
  it("is outside the limit: the limit starts at the first dial, and the command completes", async () => {
    prepareHostFor(member, world);
    world.mint.respondAfter(MINT_SLOW_MS, "unavailable");
    const run = timed(member);
    const outcome = await run.run;
    member.expectNormalResult(outcome);
    // The command ran longer than its limit end to end, and was not cut by it.
    expect(await run.elapsed()).toBeGreaterThanOrEqual(MINT_SLOW_MS - 100);
    expect(world.host.opens.slice(0, 3).map((open) => open.token)).toEqual([
      world.expiredHeld,
      NO_HOST_TOKEN_PROBE,
      STORED_SIGN_IN,
    ]);
  }, 20_000);
});

describe.each(STREAM_READS)(
  "$title: the dial after a refused held token",
  (member) => {
    it("ends at the original limit, not a fresh allowance", async () => {
      prepareHostFor(member, world);
      // The mint is unavailable at once, and the first dial's refusal comes
      // late. The redial's open is never answered: only the limit can end it.
      world.host.openAt.set(member.faultedOpen, {
        answer: "token-expired",
        after: flush(REFUSAL_MS),
      });
      world.host.openAt.set(member.faultedOpen + 1, {
        answer: "admit",
        after: deferred().promise,
      });
      world.mint.respond("unavailable");
      const run = timed(member);
      const outcome = await run.run;
      const elapsed = await run.elapsed();
      expectEndedAtItsLimit(outcome);
      // Ended near the limit counted from the first dial; a fresh allowance
      // for the second dial would end no sooner than the refusal's delay
      // past it.
      expect(elapsed).toBeGreaterThanOrEqual(LIMIT_MS - 150);
      expect(elapsed).toBeLessThan(LIMIT_MS + 900);
      expect(world.host.opens.length).toBeGreaterThan(member.faultedOpen + 1);
      await flush(50);
    }, 20_000);
  },
);
