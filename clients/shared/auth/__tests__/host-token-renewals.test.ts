import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  createHostTokenSource,
  createMemoryHostTokenPersistence,
  type HostTokenMintOutcome,
  type HostTokenSource,
} from "../host-token-source";
import { startHostTokenRenewals } from "../host-token-renewals";
import {
  DEFAULT_REFRESH_LEAD_MS,
  DEFAULT_REFRESH_MIN_DELAY_MS,
} from "../token-refresh-scheduler";

const USER_ID = "user-renewal-test";
const LOCAL_HOST_ID = "local-host-renewal-test";
const OTHER_HOST_ID = "unopened-host-renewal-test";
const SIGN_IN = "sign-in-renewal-test";
const NOW = 1_900_000_000_000;

function makeTokens(
  mint: (hostId: string) => Promise<HostTokenMintOutcome>,
): HostTokenSource {
  return createHostTokenSource({
    persistence: createMemoryHostTokenPersistence(),
    mint: (hostId) => mint(hostId),
    signIn: (userId) => (userId === USER_ID ? SIGN_IN : null),
    now: () => Date.now(),
  });
}

function renewalDeps(
  tokens: HostTokenSource,
  localHostId: () => string | null,
): {
  readonly deps: Parameters<typeof startHostTokenRenewals>[0];
  readonly notifyLocalHostChanged: () => void;
  readonly notifyResumed: () => void;
} {
  const localHostListeners = new Set<() => void>();
  const resumedListeners = new Set<() => void>();
  return {
    deps: {
      tokens,
      userId: () => USER_ID,
      localHostId,
      onAuthChanged: () => () => undefined,
      onLocalHostChanged: (listener) => {
        localHostListeners.add(listener);
        return () => localHostListeners.delete(listener);
      },
      onSystemResumed: (listener) => {
        resumedListeners.add(listener);
        return () => resumedListeners.delete(listener);
      },
    },
    notifyLocalHostChanged: () => {
      for (const listener of localHostListeners) listener();
    },
    notifyResumed: () => {
      for (const listener of resumedListeners) listener();
    },
  };
}

async function holdToken(
  tokens: HostTokenSource,
  hostId: string,
  expiresAtMs: number,
  token: string | undefined,
): Promise<void> {
  await tokens.adopt(
    USER_ID,
    hostId,
    { token: token ?? `held-${hostId}`, expiresAtMs },
    tokens.era(USER_ID),
    () => true,
  );
}

describe("host token renewal timing", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(NOW);
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("keeps the held token's due time across unrelated token changes", async () => {
    const mints: string[] = [];
    const tokens = makeTokens((hostId) => {
      mints.push(hostId);
      return Promise.resolve({
        kind: "ok",
        token: {
          token: `renewed-${hostId}`,
          expiresAtMs: Date.now() + 3_600_000,
        },
      });
    });
    await holdToken(
      tokens,
      LOCAL_HOST_ID,
      NOW + DEFAULT_REFRESH_LEAD_MS + 120_000,
      undefined,
    );
    const runtime = renewalDeps(tokens, () => LOCAL_HOST_ID);
    const stop = startHostTokenRenewals(runtime.deps);

    try {
      await vi.advanceTimersByTimeAsync(90_000);
      await holdToken(tokens, OTHER_HOST_ID, NOW + 3_600_000, undefined);
      await vi.advanceTimersByTimeAsync(30_000);
      expect(mints).toEqual([LOCAL_HOST_ID]);

      for (let elapsed = 0; elapsed < 90_000; elapsed += 30_000) {
        await holdToken(
          tokens,
          OTHER_HOST_ID,
          Date.now() + 3_600_000 + elapsed,
          `other-${elapsed}`,
        );
        await vi.advanceTimersByTimeAsync(30_000);
      }
      expect(mints).toEqual([LOCAL_HOST_ID]);
    } finally {
      stop();
    }
  });

  it("tries a newly tracked host immediately when its token is already due", async () => {
    const mints: string[] = [];
    const tokens = makeTokens((hostId) => {
      mints.push(hostId);
      return Promise.resolve({
        kind: "ok",
        token: {
          token: `renewed-${hostId}`,
          expiresAtMs: Date.now() + 3_600_000,
        },
      });
    });
    let localHostId: string | null = null;
    const runtime = renewalDeps(tokens, () => localHostId);
    const stop = startHostTokenRenewals(runtime.deps);

    try {
      await holdToken(
        tokens,
        LOCAL_HOST_ID,
        NOW + DEFAULT_REFRESH_LEAD_MS - 30_000,
        undefined,
      );
      localHostId = LOCAL_HOST_ID;
      runtime.notifyLocalHostChanged();
      await vi.advanceTimersByTimeAsync(1);
      expect(mints).toEqual([LOCAL_HOST_ID]);
    } finally {
      stop();
    }
  });

  it("keeps cooldown on elapsed timer time when the wall clock moves backward", async () => {
    let attempts = 0;
    const tokens = makeTokens(() => {
      attempts += 1;
      return Promise.resolve({ kind: "unavailable", detail: "offline" });
    });
    let expiresAtMs = NOW + DEFAULT_REFRESH_LEAD_MS - 30_000;
    await tokens.adopt(
      USER_ID,
      LOCAL_HOST_ID,
      {
        token: "held-through-clock-correction",
        get expiresAtMs() {
          return expiresAtMs;
        },
      },
      tokens.era(USER_ID),
      () => true,
    );
    const runtime = renewalDeps(tokens, () => LOCAL_HOST_ID);
    const stop = startHostTokenRenewals(runtime.deps);

    try {
      await vi.advanceTimersByTimeAsync(1);
      expect(attempts).toBe(1);

      vi.setSystemTime(Date.now() - 3_600_000);
      expiresAtMs = Date.now() + DEFAULT_REFRESH_LEAD_MS - 30_000;
      runtime.notifyResumed();
      expect(attempts).toBe(1);
      await vi.advanceTimersByTimeAsync(0);
      expect(attempts).toBe(1);
      await vi.advanceTimersByTimeAsync(DEFAULT_REFRESH_MIN_DELAY_MS - 1);
      expect(attempts).toBe(1);
      await vi.advanceTimersByTimeAsync(1);
      expect(attempts).toBe(2);
    } finally {
      stop();
    }
  });
});
