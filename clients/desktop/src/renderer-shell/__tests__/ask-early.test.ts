import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  ALICE,
  aliceDraft,
  BOB,
  electronOf,
  leaveAliceSignedIn,
  movedTab,
  moveTabInto,
  removeSavedFiles,
  savedTab,
  settled,
  signOutElsewhere,
  startMain,
  tokenOf,
  world,
  type Main,
} from "./early-start.fixture";
import { RunnerHostInvoke } from "../../ipc-contracts/ipc-channels";
import { buildStoredCredentials } from "../../electron-main/ipc/__tests__/fake-auth-token-store";
import type { DesktopPreloadBridge } from "../desktop-runner-host";

let main: Main;

/** Runs `windowId`'s page as far as its open preferences. */
async function startPage(windowId: string) {
  const page = main.openWindow(windowId);
  vi.resetModules();
  vi.doMock("electron", () => electronOf(page));
  await import("../../electron-preload/preload-bridge");
  const bridge = page.exposed;
  if (bridge === null) throw new Error("the preload gave the page nothing");
  const { askEarly } = await import("../ask-early");
  const { installedAccountPreferences, openDesktopPreferences } =
    await import("@traycer-clients/gui-app/preferences");
  const { boundAccountPreferences } =
    await import("@/lib/persist/preference-storage");
  const { served, holdAccount } = askEarly(bridge);
  await openDesktopPreferences(bridge.desktopState);
  return {
    page,
    bridge,
    served,
    holdAccount,
    settingsOf: installedAccountPreferences,
    accountOf: boundAccountPreferences,
  };
}

/** What the app asks at its start, in its order. */
async function appQuestions(host: DesktopPreloadBridge) {
  return {
    signInStorageLow: await host.tokenStore.getSignInStorageLow(),
    credentials: await host.tokenStore.get(),
    session: await host.windows.authSession.get(),
    localHostId: await host.getLastKnownLocalHostId(),
    hostRemoved: await host.hostManagement.getRemovalState(),
    capabilities: await host.windows.perWindowState.capabilities(),
    tabs: await host.windows.perWindowState.get(),
  };
}

const SIGN_IN_QUESTIONS: readonly string[] = [
  RunnerHostInvoke.authTokenStoreGetSignInStorageLow,
  RunnerHostInvoke.authTokenStoreGet,
  RunnerHostInvoke.authSessionGet,
];

beforeEach(async () => {
  await leaveAliceSignedIn();
  main = await startMain();
});

afterEach(async () => {
  vi.useRealTimers();
  for (const page of world.pages) await settled(page);
  await main.quit();
  await removeSavedFiles();
});

describe("a window of an account it has seen before", () => {
  it.each([
    { order: "before", first: true },
    { order: "after", first: false },
  ])(
    "has every answer when the app asks, with main's notices $order its answers",
    async ({ first }) => {
      world.noticesFirst = first;
      const { page, bridge, served, holdAccount, settingsOf } =
        await startPage("window-a");
      holdAccount();
      await settled(page);
      const askedEarly = page.asked.length;

      const early = await appQuestions(served);
      const written = await served.windows.perWindowState.update({});

      expect(page.asked.slice(askedEarly)).toEqual([]);
      expect(settingsOf()).toBe(ALICE);
      expect(early.session).toMatchObject({
        status: "unverified",
        profile: { userId: ALICE },
      });
      expect(early.localHostId).toBeNull();
      expect(early.tabs).toMatchObject({
        epicTabs: [savedTab],
        landingDrafts: [aliceDraft],
      });
      expect(early).toEqual(await appQuestions(bridge));
      expect(written?.revision).toBeGreaterThanOrEqual(
        early.tabs.revision ?? 0,
      );
    },
  );

  it("takes an answer that is still on its way, and asks no second time", async () => {
    const pair = world.credentials();
    let endRead = (): void => undefined;
    const read = new Promise<void>((resolve) => {
      endRead = resolve;
    });
    world.credentials = () => read.then(() => pair);
    const { page, served } = await startPage("window-a");
    const early = appQuestions(served);
    endRead();

    expect((await early).credentials).toEqual(pair);
    expect(
      page.asked.filter((question) => SIGN_IN_QUESTIONS.includes(question)),
    ).toHaveLength(SIGN_IN_QUESTIONS.length);
  });

  it("gives each answer once, and asks main the second time", async () => {
    const { page, bridge, served, holdAccount } = await startPage("window-a");
    holdAccount();
    await settled(page);
    const before = page.asked.length;
    await appQuestions(served);
    const first = page.asked.slice(before);
    await appQuestions(served);
    const second = page.asked.slice(before);
    await appQuestions(bridge);

    expect(first).toEqual([]);
    expect(second).toEqual(page.asked.slice(before + second.length));
  });

  it("hears whether its tabs can be saved before main's next batch of saves is due", async () => {
    const { page, bridge, holdAccount } = await startPage("window-a");
    holdAccount();
    await settled(page);
    vi.useFakeTimers({ toFake: ["setTimeout"] });

    const answer = await bridge.windows.perWindowState.update({});

    expect(answer?.capabilities).toEqual(main.windows.capabilities());
  });

  it.each([
    { first: "the page's first script", write: "update" as const },
    { first: "the app", write: "update" as const },
    { first: "the page's first script", write: "project" as const },
    { first: "the app", write: "project" as const },
  ])(
    "reads its own $write back, which main does not announce to it, when $first asked for the tabs first",
    async ({ first, write }) => {
      const { page, bridge, served, holdAccount } = await startPage("window-a");
      if (first === "the app") await appQuestions(served);
      holdAccount();
      await settled(page);
      if (first !== "the app") await appQuestions(served);
      const { landingAdmissionId } = await bridge.windows.perWindowState.get();
      const { perWindowState } = served.windows;
      const written = await perWindowState[write]({
        ...(landingAdmissionId === undefined ? {} : { landingAdmissionId }),
        epicTabs: [savedTab, movedTab],
      });

      expect((await perWindowState.get()).epicTabs).toEqual([
        savedTab,
        movedTab,
      ]);
      expect((await perWindowState.update({}))?.revision).toBe(
        written?.revision,
      );
    },
  );

  it("asks for its tabs again once it has cleared them", async () => {
    const { page, served, holdAccount } = await startPage("window-a");
    holdAccount();
    await settled(page);
    const askedEarly = page.asked.length;
    await served.windows.perWindowState.clear();
    await served.windows.perWindowState.get();

    expect(page.asked.slice(askedEarly)).toEqual([
      RunnerHostInvoke.perWindowStateClear,
      RunnerHostInvoke.perWindowStateGet,
    ]);
  });

  it("has every answer in both of two windows that hand the account over at once, though main takes it from one", async () => {
    const one = await startPage("window-a");
    const other = await startPage("window-b");
    const pair = world.credentials();
    let reads = 0;
    let endFirstRead = (): void => undefined;
    const firstRead = new Promise<void>((resolve) => {
      endFirstRead = resolve;
    });
    world.credentials = () => {
      reads += 1;
      return reads === 1 ? firstRead.then(() => pair) : pair;
    };
    const handedOver = vi.spyOn(main.authSession, "setLocal");
    one.holdAccount();
    other.holdAccount();
    await settled(other.page);
    endFirstRead();
    await settled(one.page);

    expect(handedOver.mock.results.map(({ value }) => value)).toEqual([
      true,
      false,
    ]);
    for (const { page, bridge, served, settingsOf } of [one, other]) {
      const askedEarly = page.asked.length;
      const early = await appQuestions(served);
      expect(page.asked.slice(askedEarly)).toEqual([]);
      expect(settingsOf()).toBe(ALICE);
      expect(early).toEqual(await appQuestions(bridge));
    }
  });
});

describe("what changes before the app asks", () => {
  it("is the whole sign-in asked again when the credentials file changes", async () => {
    const { page, bridge, served, holdAccount } = await startPage("window-a");
    holdAccount();
    await settled(page);
    const askedEarly = page.asked.length;
    const renewed = buildStoredCredentials(ALICE, tokenOf(ALICE, 7_200_000));
    world.credentials = () => renewed;
    main.authTokenStore.emit({ revision: 1, present: true, userId: ALICE });
    await settled(page);

    const early = await appQuestions(served);

    expect(page.asked.slice(askedEarly)).toEqual(SIGN_IN_QUESTIONS);
    expect(early.credentials).toEqual(renewed);
    expect(early).toEqual(await appQuestions(bridge));
  });

  it("is the whole sign-in asked again when another window confirms it", async () => {
    const { page, bridge, served, holdAccount } = await startPage("window-a");
    holdAccount();
    await settled(page);
    const askedEarly = page.asked.length;
    const { token, profile } = main.authSession.get();
    main.authSession.set({
      status: "signed-in",
      token,
      profile,
      credentialVersion: 0,
    });
    await settled(page);

    const early = await appQuestions(served);

    expect(page.asked.slice(askedEarly, askedEarly + 3)).toEqual(
      SIGN_IN_QUESTIONS,
    );
    expect(early.session.status).toBe("signed-in");
    expect(early).toEqual(await appQuestions(bridge));
  });

  it("is the tabs asked again when another window moves one here", async () => {
    const { page, bridge, served, holdAccount } = await startPage("window-a");
    holdAccount();
    await settled(page);
    const askedEarly = page.asked.length;
    await moveTabInto(main, "window-a");
    await settled(page);

    const early = await appQuestions(served);

    expect(page.asked.slice(askedEarly)).toEqual([
      RunnerHostInvoke.perWindowStateGet,
    ]);
    expect(early.tabs.epicTabs).toEqual([savedTab, movedTab]);
    expect(early).toEqual(await appQuestions(bridge));
  });

  it("is nothing of Alice's once main is signed out", async () => {
    const { page, bridge, served, holdAccount } = await startPage("window-a");
    holdAccount();
    await settled(page);
    expect(main.authSession.get().profile?.userId).toBe(ALICE);
    signOutElsewhere(main);
    await settled(page);

    const early = await appQuestions(served);

    expect(early.credentials).toBeNull();
    expect(early.session.profile).toBeNull();
    expect(early.tabs.landingDrafts).toEqual([]);
    expect(early).toEqual(await appQuestions(bridge));
  });
});

describe("an account the window does not take early", () => {
  it.each([
    {
      why: "nobody is signed in",
      prepare: () => {
        world.credentials = () => null;
      },
    },
    {
      why: "the sign-in has ended",
      prepare: () => {
        const ended = buildStoredCredentials(ALICE, tokenOf(ALICE, -1000));
        world.credentials = () => ended;
      },
    },
    {
      why: "the credentials file names someone it has not seen",
      prepare: () => {
        const bob = buildStoredCredentials(BOB, tokenOf(BOB, 3_600_000));
        world.credentials = () => bob;
      },
    },
    {
      why: "an old build's sign-in is still to be moved",
      prepare: () => {
        window.localStorage.setItem("traycer.token", "old");
      },
    },
    {
      why: "main holds someone else",
      prepare: () => {
        main.authSession.set({
          status: "signed-in",
          token: tokenOf(BOB, 3_600_000),
          profile: { userId: BOB, userName: "Bob", email: "bob@example.com" },
          credentialVersion: 0,
        });
      },
    },
  ])("leaves it to the app when $why", async ({ prepare }) => {
    prepare();
    const { page, bridge, served, holdAccount, accountOf } =
      await startPage("window-a");
    holdAccount();
    await settled(page);

    for (const question of [
      RunnerHostInvoke.authSessionRestoreLocal,
      RunnerHostInvoke.perWindowStateGet,
    ])
      expect(page.asked).not.toContain(question);
    expect(accountOf()).toBeNull();
    expect(await appQuestions(served)).toEqual(await appQuestions(bridge));
  });

  it("gives the app main's own refusal when the credentials file cannot be read", async () => {
    world.credentials = () => {
      throw new Error("the file is unreadable");
    };
    const { page, bridge, served, holdAccount, accountOf } =
      await startPage("window-a");
    holdAccount();
    await settled(page);

    const refusal: unknown = await bridge.tokenStore.get().catch((e) => e);
    await expect(served.tokenStore.get()).rejects.toEqual(refusal);
    expect(accountOf()).toBeNull();
  });
});
