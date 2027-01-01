/**
 * An "Open in Traycer" link through the phone's one launch read: the OS side is
 * a faked `@capacitor/app` slice, the far side the opener `main.tsx` passes.
 */
import { afterEach, describe, expect, it } from "vitest";
import type { WindowLink } from "@traycer-clients/shared/platform/app-link";
import type {
  ChatLink,
  TaskLink,
} from "@traycer-clients/shared/platform/chat-link";
import { MobileAppLinks } from "../src/app-links";
import { MobileConnectorLinks } from "../src/connector-links";
import {
  MobileLinkLoginDeepLinks,
  type AppPluginSlice,
} from "../src/link-login-deep-links";

const EPIC_ID = "550e8400-e29b-41d4-a716-446655440000";
const BOT_CHAT_ID = "6ba7b810-9dad-41d1-80b4-00c04fd430c8";
const CHAT_ID = "7c9e6679-7425-40de-944b-e07fc1f90ae7";
const URL = `traycer://open/${EPIC_ID}/${BOT_CHAT_ID}/${CHAT_ID}`;
const TASK_URL = `traycer://open/${EPIC_ID}`;
const TASK_LINK: TaskLink = { kind: "taskLink", epicId: EPIC_ID };
const OTHER_URL = `traycer://open/${EPIC_ID}/${BOT_CHAT_ID}/${BOT_CHAT_ID}`;
const LINK: ChatLink = {
  kind: "chatLink",
  epicId: EPIC_ID,
  botChatId: BOT_CHAT_ID,
  chatId: CHAT_ID,
};

/** One load of the page: fresh instances over the same session storage. */
async function loadPage(launchUrl: string | undefined) {
  const listeners: ((event: { readonly url: string }) => void)[] = [];
  const launchRead = Promise.resolve(
    launchUrl === undefined ? undefined : { url: launchUrl },
  );
  const plugin: AppPluginSlice = {
    getLaunchUrl: () => launchRead,
    addListener: (_eventName, listener) => {
      listeners.push(listener);
      return Promise.resolve({ remove: () => Promise.resolve() });
    },
  };
  const opened: WindowLink[] = [];
  const signInCodes: string[] = [];
  const deepLinks = new MobileLinkLoginDeepLinks(plugin);
  deepLinks.onLinkLoginCode((delivery) => signInCodes.push(delivery.code));
  deepLinks.start([
    new MobileAppLinks("traycer", (link) => opened.push(link)),
    new MobileConnectorLinks("traycer"),
  ]);
  await launchRead;
  return {
    opened,
    signInCodes,
    open: (url: string): void => {
      for (const listener of listeners) listener({ url });
    },
  };
}

afterEach(() => {
  window.sessionStorage.clear();
  window.localStorage.clear();
});

describe("MobileAppLinks, a place in the app", () => {
  it("opens the named task from a cold launch", async () => {
    const page = await loadPage(TASK_URL);

    expect(page.opened).toEqual([TASK_LINK]);
    expect(page.signInCodes).toEqual([]);
  });

  it("opens the named task from a fresh tap after warm restore", async () => {
    const page = await loadPage(TASK_URL);
    const restored = await loadPage(undefined);
    expect(restored.opened).toEqual([TASK_LINK]);
    restored.open(TASK_URL);

    expect(page.opened).toEqual([TASK_LINK]);
    expect(restored.opened).toEqual([TASK_LINK, TASK_LINK]);
  });

  it("opens the chat of the link that started the app", async () => {
    const page = await loadPage(URL);

    expect(page.opened).toEqual([LINK]);
    expect(page.signInCodes).toEqual([]);
  });

  it("opens the chat of a link that arrives while the app runs", async () => {
    const page = await loadPage(undefined);

    page.open(URL);

    expect(page.opened).toEqual([LINK]);
    expect(page.signInCodes).toEqual([]);
  });

  it("does not open a launch link again after the page reloads in the same run", async () => {
    await loadPage(URL);

    const reloaded = await loadPage(URL);

    expect(reloaded.opened).toEqual([]);
  });

  it("does not open the launch link again after a reload when another link followed it", async () => {
    const page = await loadPage(URL);
    page.open(OTHER_URL);

    const reloaded = await loadPage(URL);

    expect(page.opened).toEqual([LINK, { ...LINK, chatId: BOT_CHAT_ID }]);
    expect(reloaded.opened).toEqual([]);
  });

  it("opens the same link again when it is pressed again", async () => {
    const page = await loadPage(URL);

    page.open(URL);
    const reloaded = await loadPage(URL);
    reloaded.open(URL);

    expect(page.opened).toEqual([LINK, LINK]);
    expect(reloaded.opened).toEqual([LINK]);
  });

  it("opens the Connectors page a link names", async () => {
    const page = await loadPage(
      "traycer://connector/open?environment=env_01M58F897MYSJ077J7VCBWSRW2&service=sentry",
    );

    expect(page.opened).toEqual([
      {
        kind: "connectorLink",
        environmentId: "env_01M58F897MYSJ077J7VCBWSRW2",
        catalogueId: "sentry",
      },
    ]);
    expect(page.signInCodes).toEqual([]);
  });

  it("leaves a sign-in payload to the sign-in handler", async () => {
    const page = await loadPage("https://traycer.ai/link?code=ABCDE-FGHJK");

    expect(page.opened).toEqual([]);
    expect(page.signInCodes).toEqual(["ABCDEFGHJK"]);
  });
});
