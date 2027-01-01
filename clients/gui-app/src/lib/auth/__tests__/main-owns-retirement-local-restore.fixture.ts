import { expect, vi } from "vitest";
import type {
  DesktopLocalAuthSessionExpected,
  DesktopLocalAuthSessionRestoreResult,
} from "@/lib/windows/types";
import { DesktopAuthSession } from "../../../../../desktop/src/electron-main/auth/desktop-auth-session";
import { registerLocalAuthSessionRestore } from "../../../../../desktop/src/electron-main/ipc/local-auth-session";
import { RunnerHostInvoke } from "../../../../../desktop/src/ipc-contracts/ipc-channels";
import { DesktopStateTestMain } from "@/lib/persist/__tests__/desktop-state-test-bridge";
import * as shared from "./main-owns-retirement.fixture";

/** Two windows signed in on A, which main holds verified. */
export async function verifiedOnA(): Promise<shared.Pair> {
  const pair = await shared.bootPair(
    "account-a-token",
    shared.ACCOUNT_A,
    shared.PROFILE_A,
    { realWatcher: true },
  );
  await shared.waitInflight(pair.bus);
  const a = shared.signedInSnapshot("account-a-token", shared.PROFILE_A);
  expect(pair.session.setVerified(a, pair.session.beginCredentialSet(a))).toBe(
    true,
  );
  expect(pair.session.get().verified).toBe(true);
  return pair;
}

/** Main's local-restore handler, as a window's `restoreLocal` reaches it. */
export function mainLocalRestore(
  pair: Pick<shared.Pair, "session" | "file">,
): (
  expected: DesktopLocalAuthSessionExpected,
) => Promise<DesktopLocalAuthSessionRestoreResult> {
  const handlers = new Map<
    string,
    (event: unknown, ...args: unknown[]) => unknown
  >();
  registerLocalAuthSessionRestore({
    authSession: pair.session,
    authTokenStore: pair.file.store,
    disposeFns: [],
    handleInvoke: (channel, handler) => {
      handlers.set(channel, handler);
    },
  });
  return async (expected) => {
    const handler = handlers.get(RunnerHostInvoke.authSessionRestoreLocal);
    if (handler === undefined) throw new Error("no local restore handler");
    const result = await handler({}, expected);
    if (
      result !== "restored" &&
      result !== "superseded" &&
      result !== "unavailable"
    )
      throw new Error("invalid local restore result");
    return result;
  };
}

/** Each session main commits, as `status:account`. */
export function mainPublications(pair: shared.Pair): string[] {
  const published: string[] = [];
  pair.session.on("change", (snapshot) => {
    published.push(`${snapshot.status}:${snapshot.profile?.userId ?? "-"}`);
  });
  return published;
}

interface BlockedAuthn {
  readonly firstRefusal: Promise<void>;
  /** Validations answered network-error so far. */
  refused(): number;
  lift(): void;
}

/** Authn cannot be reached for `token`, or for every token when `null`. */
export function blockValidationOf(
  pair: Pick<shared.Pair, "host">,
  token: string | null,
): BlockedAuthn {
  const validate = pair.host.validateAuthTokenIdentity.bind(pair.host);
  let blocked = true;
  let refused = 0;
  const firstRefusal = Promise.withResolvers<void>();
  pair.host.validateAuthTokenIdentity = (candidate, signal) => {
    if (!blocked || (token !== null && candidate !== token))
      return validate(candidate, signal);
    refused += 1;
    firstRefusal.resolve();
    return Promise.resolve({ kind: "network-error" });
  };
  return {
    firstRefusal: firstRefusal.promise,
    refused: () => refused,
    lift: () => {
      blocked = false;
    },
  };
}

/** Both windows and main on unverified A: authn was down at launch. */
export async function offlineLaunchOnA(): Promise<
  shared.Pair & { readonly authn: BlockedAuthn }
> {
  const host = shared.makeHost();
  const authn = blockValidationOf({ host }, null);
  const file = await shared.bindFile(host, true);
  await host.tokenStore.signIn(
    { token: "account-a-token", refreshToken: "account-a-refresh" },
    shared.ACCOUNT_A,
  );
  const session = new DesktopAuthSession();
  const generation = session.beginSet();
  session.setLocal(
    {
      status: "unverified",
      token: "account-a-token",
      profile: shared.PROFILE_A,
      credentialVersion: 0,
    },
    generation,
  );
  const main = await DesktopStateTestMain.createWithSession(session);
  await shared.seedDistinct(main, "user-1", "saved-a");
  await shared.seedDistinct(main, "user-2", "saved-b");
  const bus = shared.createBus(session);
  const restoreLocal = mainLocalRestore({ session, file });
  const windowSession = { ...bus.api(), restoreLocal };
  const secondBridge = main.openWindow("window-2");
  const first = await shared.openWindow(host, main.bridge, windowSession);
  const second = await shared.openWindow(host, secondBridge, windowSession);
  const pair: shared.Pair = { host, main, session, bus, first, second, file };
  shared.pairs.push(pair);
  await vi.waitFor(() => {
    for (const window of [first, second]) {
      expect(shared.windowFace(window)).toEqual({
        status: "unverified",
        userId: "user-1",
      });
    }
  });
  return { ...pair, authn };
}
