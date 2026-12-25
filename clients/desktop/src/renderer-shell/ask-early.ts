import {
  bindAccountPreferences,
  installedAccountPreferences,
  readProvisionalSessionSnapshot,
  subscribeAccountPreferences,
} from "@traycer-clients/gui-app/preferences";
import { readAccessTokenExpiryMs } from "@traycer-clients/shared/auth/jwt-exp";
import type { PerWindowSnapshot } from "../ipc-contracts/window-types";
import type { DesktopPreloadBridge } from "./desktop-runner-host";
import { readEncryptedItem } from "./secure-local-storage";

/** The slot of a sign-in an old build kept here; the app moves it first. */
const LEGACY_TOKEN_KEY = "traycer.token";

/**
 * One question to main, asked before the app's code has loaded. The first
 * caller takes the answer, here or still on its way. It asks main itself when
 * there is none, or when it is no longer what main holds.
 */
class EarlyAnswer<T> {
  private answer: Promise<T> | null = null;
  private here: { readonly value: T } | null = null;
  private stillTrue: (value: T) => boolean = () => true;

  constructor(private readonly ask: () => Promise<T>) {}

  request(): Promise<T> {
    const answer = this.ask();
    this.answer = answer;
    this.here = null;
    this.stillTrue = () => true;
    answer.then(
      (value) => {
        if (this.answer !== answer) return;
        if (this.stillTrue(value)) this.here = { value };
        else this.drop();
      },
      () => {
        if (this.answer === answer) this.drop();
      },
    );
    return answer;
  }

  /**
   * Main has sent a notice. It travels apart from the answers, so one sent
   * before the answer can come after it: the answer goes only if the notice
   * tells something else.
   */
  heard(stillTrue: (value: T) => boolean): void {
    this.stillTrue = stillTrue;
    if (this.here !== null && !stillTrue(this.here.value)) this.drop();
  }

  drop(): void {
    this.answer = null;
    this.here = null;
  }

  stands(): boolean {
    return this.answer !== null;
  }

  /** The answer, for a look that leaves it to its caller. */
  peek(): T | null {
    return this.here === null ? null : this.here.value;
  }

  take(): Promise<T> {
    const { answer, stillTrue } = this;
    this.drop();
    if (answer === null) return this.ask();
    return answer.then(
      (value) => (stillTrue(value) ? value : this.ask()),
      () => this.ask(),
    );
  }
}

/** Whether `answer` holds everything `notice` tells. */
function tellsAlready(answer: object, notice: object): boolean {
  return JSON.stringify({ ...answer, ...notice }) === JSON.stringify(answer);
}

/**
 * Whether `notice` finds the window as `answer` does. What it says has just
 * changed is for a window that already shows its tabs.
 */
function sameTabs(
  answer: PerWindowSnapshot,
  notice: PerWindowSnapshot,
): boolean {
  const {
    landingAccountChanged: _account,
    landingDraftOwnershipChange: _owner,
    landingDraftLineageOnly: _lineage,
    landingDraftsRestored: _restored,
    landingDraftsRestoredIfMissing: _restoredIfMissing,
    landingDraftsRemoved: _removed,
    ...held
  } = notice;
  return tellsAlready(answer, held) && tellsAlready(held, answer);
}

function accountInstalled(accountId: string): Promise<void> {
  return new Promise((resolve) => {
    const stop = subscribeAccountPreferences(() => {
      if (installedAccountPreferences() !== accountId) return;
      stop();
      resolve();
    });
  });
}

/**
 * Asks main, before the app's code has loaded, what the app asks at its
 * start. Who is signed in goes out at once. `holdAccount`, for when this
 * window's preferences are open, goes on to that account's settings and this
 * window's tabs. `served` is the bridge the app uses: it hands out each early
 * answer once.
 */
export function askEarly(bridge: DesktopPreloadBridge): {
  readonly served: DesktopPreloadBridge;
  readonly holdAccount: () => void;
} {
  const { authSession, perWindowState } = bridge.windows;
  const { tokenStore } = bridge;
  const storageLow = new EarlyAnswer(() => tokenStore.getSignInStorageLow());
  const stored = new EarlyAnswer(() => tokenStore.get());
  const session = new EarlyAnswer(() => authSession.get());
  const localHostId = new EarlyAnswer(() => bridge.getLastKnownLocalHostId());
  const hostRemoved = new EarlyAnswer(() =>
    bridge.hostManagement.getRemovalState(),
  );
  const capabilities = new EarlyAnswer(() => perWindowState.capabilities());
  const tabs = new EarlyAnswer(() => perWindowState.get());
  const tabsWritable = new EarlyAnswer(() => perWindowState.update({}));

  // Heard from before the first question, so no change falls in between.
  tokenStore.subscribeSignInStorageLow(() => storageLow.drop());
  tokenStore.subscribe(() => stored.drop());
  authSession.onChange((now) => {
    session.heard((held) => tellsAlready(held, now));
  });
  perWindowState.onChange((now) => {
    tabs.heard(
      (held) =>
        sameTabs(held, now) ||
        ((held.revision ?? 0) > (now.revision ?? 0) &&
          held.landingAdmissionId === now.landingAdmissionId),
    );
    // The app refuses an acknowledgement older than the tabs it has seen.
    tabsWritable.heard(
      (written) =>
        written !== undefined && written.revision >= (now.revision ?? 0),
    );
  });

  const signIn = Promise.all([stored.request(), session.request()]);
  signIn.catch(() => undefined);
  for (const early of [storageLow, localHostId, hostRemoved, capabilities])
    void early.request();
  const holdAccount = async (): Promise<void> => {
    const [file, held] = await signIn;
    if (file === null || file.token.length === 0) return;
    const expiresAtMs = readAccessTokenExpiryMs(file.token);
    if (expiresAtMs !== null && expiresAtMs <= Date.now()) return;
    // The app moves an old sign-in first, and asks the cloud about an account
    // this window has not validated before.
    if (window.localStorage.getItem(LEGACY_TOKEN_KEY) !== null) return;
    const accountId = file.user.id;
    const validated = await readProvisionalSessionSnapshot(
      { get: (key) => Promise.resolve(readEncryptedItem(key)) },
      accountId,
    );
    if (validated === null) return;
    if (held.profile === null && held.status === "signed-out") {
      // Main reads the credentials file itself and takes only the same pair.
      // Of two windows handing over at once it refuses one, holding the
      // account all the same: what it holds decides, not its answer.
      await authSession.restoreLocal({
        userId: accountId,
        token: file.token,
      });
      await session.request();
    }
    if (session.peek()?.profile?.userId !== accountId) return;
    const installed = accountInstalled(accountId);
    bindAccountPreferences({ accountId, legacyEmail: file.user.email });
    await installed;
    performance.mark("startup:early-account");
    await Promise.all([tabs.request(), tabsWritable.request()]);
    performance.mark("startup:early-tabs");
  };

  // Who is signed in is one answer in three parts: all of them, or none.
  let judged = false;
  const judgeSignIn = (): void => {
    if (judged) return;
    judged = true;
    if (storageLow.stands() && stored.stands() && session.stands()) return;
    storageLow.drop();
    stored.drop();
    session.drop();
  };
  // Main does not announce a window's own write to it.
  const forgetTabs = (): void => {
    tabs.drop();
    tabsWritable.drop();
  };
  const served: DesktopPreloadBridge = {
    ...bridge,
    getLastKnownLocalHostId: () => localHostId.take(),
    hostManagement: {
      ...bridge.hostManagement,
      getRemovalState: () => hostRemoved.take(),
    },
    tokenStore: {
      ...tokenStore,
      getSignInStorageLow: () => {
        judgeSignIn();
        return storageLow.take();
      },
      get: () => {
        judgeSignIn();
        return stored.take();
      },
    },
    windows: {
      ...bridge.windows,
      authSession: {
        ...authSession,
        get: () => {
          judgeSignIn();
          return session.take();
        },
      },
      perWindowState: {
        ...perWindowState,
        capabilities: () => capabilities.take(),
        get: () => tabs.take(),
        update: (patch) => {
          if (Object.keys(patch).length === 0) return tabsWritable.take();
          forgetTabs();
          return perWindowState.update(patch);
        },
        project: (patch) => {
          forgetTabs();
          return perWindowState.project(patch);
        },
        clear: () => {
          forgetTabs();
          return perWindowState.clear();
        },
      },
    },
  };
  return {
    served,
    holdAccount: () => {
      void holdAccount().catch(() => undefined);
    },
  };
}
