/**
 * Alerts across tabs: two real `WebNotifications`, each a tab, over one
 * storage, one channel and one fake `navigator.locks`, as one address shares.
 */
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  onTestFinished,
  vi,
} from "vitest";
import type { NotificationFeedOccurrence } from "@traycer-clients/shared/notifications/feed-delivery";
import type { Disposable } from "@traycer-clients/shared/platform/uri-callback";
import type { NotificationForegroundAppLocal } from "@traycer-clients/shared/platform/runner-host";
import type { WebNotifications } from "../src/web-notifications";
import type { WebRunnerHost } from "../src/web-runner-host";
import { WEB_RUNNER_HOST_OPTIONS } from "./web-runner-host-options";

const IN_FRONT_LOCK = "traycer-in-front";

/** Exclusive requests queue by name; shared ones are only listed as held. */
function installWebLocks(): { readonly hold: (name: string) => void } {
  const tails = new Map<string, Promise<unknown>>();
  const pending = new Set<{ name: string }>();
  const held: { name: string }[] = [];
  Object.defineProperty(navigator, "locks", {
    configurable: true,
    value: {
      request(
        name: string,
        first: { mode: string } | (() => Promise<unknown>),
        second: (() => Promise<unknown>) | undefined,
      ) {
        if (typeof first !== "function") {
          held.push({ name });
          return second?.();
        }
        const request = { name };
        pending.add(request);
        const next = (tails.get(name) ?? Promise.resolve()).then(() => {
          pending.delete(request);
          return first();
        });
        tails.set(
          name,
          next.catch(() => undefined),
        );
        return next;
      },
      query: async () => ({ held, pending: [...pending] }),
    },
  });
  return { hold: (name) => void held.push({ name }) };
}

class FakeNotification {
  static permission: NotificationPermission = "granted";
  static readonly shown: FakeNotification[] = [];
  onclick: (() => void) | null = null;
  onclose: (() => void) | null = null;
  readonly close = vi.fn();

  constructor(readonly title: string) {
    FakeNotification.shown.push(this);
  }
}

let locks: { readonly hold: (name: string) => void };
let Notifications: typeof WebNotifications;
let Runner: typeof WebRunnerHost;
let focused = false;
const listening: Disposable[] = [];

function openTab() {
  const tab = new Notifications();
  const displayed = vi.fn();
  const clicked = vi.fn();
  listening.push(tab.onForegroundDisplay(displayed), tab.onClick(clicked));
  return { tab, displayed, clicked };
}

function show(tab: WebNotifications, key: string) {
  return tab.show(
    "Done",
    "The turn finished.",
    { chat: key },
    null,
    key,
    null,
    null,
    null,
    null,
  );
}

function occurrence(userId: string): NotificationFeedOccurrence {
  return {
    key: "o1",
    userId,
    chimeEventType: "done",
    title: "Done",
    body: "The turn finished.",
    payload: null,
    replaceKey: "chat-1",
    feedSource: "host",
    originHostId: null,
    epicId: null,
    chatId: null,
    senderMark: null,
  };
}

function runner(): WebRunnerHost {
  return new Runner(WEB_RUNNER_HOST_OPTIONS);
}

async function signIn(): Promise<void> {
  await runner().tokenStore.signIn(
    { token: "access-token", refreshToken: "refresh-token" },
    { id: "user-1", email: "user-1@example.com", name: "User 1" },
  );
}

function signOut(): void {
  localStorage.clear();
  window.dispatchEvent(new StorageEvent("storage", { key: null }));
}

beforeEach(async () => {
  vi.resetModules();
  const windowListeners = vi.spyOn(window, "addEventListener");
  const documentListeners = vi.spyOn(document, "addEventListener");
  onTestFinished(() => {
    for (const [type, listener, options] of windowListeners.mock.calls) {
      window.removeEventListener(type, listener, options);
    }
    for (const [type, listener, options] of documentListeners.mock.calls) {
      document.removeEventListener(type, listener, options);
    }
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });
  vi.stubGlobal(
    "BroadcastChannel",
    class extends BroadcastChannel {
      constructor(name: string) {
        super(name);
        onTestFinished(() => this.close());
      }
    },
  );
  Notifications = (await import("../src/web-notifications")).WebNotifications;
  Runner = (await import("../src/web-runner-host")).WebRunnerHost;
  locks = installWebLocks();
  localStorage.clear();
  focused = false;
  vi.spyOn(document, "hasFocus").mockImplementation(() => focused);
  FakeNotification.permission = "granted";
  FakeNotification.shown.length = 0;
  vi.stubGlobal("Notification", FakeNotification);
  await signIn();
});

afterEach(() => {
  for (const subscription of listening.splice(0)) subscription.dispose();
  Reflect.deleteProperty(navigator, "locks");
});

describe("WebNotifications", () => {
  it("shows one alert across hidden tabs even when storage reaches the waiting tab late", async () => {
    const [first, second] = [openTab(), openTab()];
    const write = localStorage.setItem.bind(localStorage);
    vi.spyOn(Storage.prototype, "setItem").mockImplementation((key, value) => {
      if (key.startsWith("traycer.web.shown-alerts.")) {
        setTimeout(() => write(key, value), 0);
      } else write(key, value);
    });

    await expect(
      Promise.all([show(first.tab, "k1"), show(second.tab, "k1")]),
    ).resolves.toEqual(["presented", "duplicate"]);

    expect(FakeNotification.shown).toHaveLength(1);
  });

  it("hands the notice to the tab in front, once, and shows no alert", async () => {
    const [behind, front] = [openTab(), openTab()];
    focused = true;
    window.dispatchEvent(new Event("focus"));
    focused = false;
    // The other tab is the one with focus when the offer reaches it.
    const post = BroadcastChannel.prototype.postMessage;
    vi.spyOn(BroadcastChannel.prototype, "postMessage").mockImplementation(
      function (this: BroadcastChannel, message: unknown) {
        focused = true;
        post.call(this, message);
      },
    );

    await expect(show(behind.tab, "k1")).resolves.toBe("presented");

    expect(front.displayed).toHaveBeenCalledTimes(1);
    expect(FakeNotification.shown).toHaveLength(0);
  });

  it("shows the alert when the tab that seemed to be in front does not answer", async () => {
    locks.hold(IN_FRONT_LOCK);
    const { tab } = openTab();

    await expect(show(tab, "k1")).resolves.toBe("presented");

    expect(FakeNotification.shown).toHaveLength(1);
  });

  it("shows one alert when the tab in front hears the offer too late", async () => {
    const [behind, front] = [openTab(), openTab()];
    focused = true;
    window.dispatchEvent(new Event("focus"));
    focused = false;
    // Created after the tabs' channels, so it hears the offer after them.
    const after = new BroadcastChannel("traycer-alerts");
    after.onmessage = () => {
      focused = false;
    };
    const post = BroadcastChannel.prototype.postMessage;
    vi.spyOn(BroadcastChannel.prototype, "postMessage").mockImplementation(
      function (this: BroadcastChannel, message: unknown) {
        focused = true;
        // Heard only after the sender has stopped waiting.
        const late = Date.now() + 60_000;
        vi.spyOn(Date, "now").mockReturnValue(late);
        post.call(this, message);
      },
    );

    await expect(show(behind.tab, "k1")).resolves.toBe("presented");

    expect(front.displayed).not.toHaveBeenCalled();
    expect(FakeNotification.shown).toHaveLength(1);
  });

  it("does not take a notice made for another person", async () => {
    focused = true;
    const { displayed } = openTab();
    const channel = new BroadcastChannel("traycer-alerts");
    const answered = new Promise<unknown>((resolve) => {
      channel.onmessage = (event) => resolve(event.data);
    });
    const offer = (id: string, userId: string): void =>
      channel.postMessage({
        kind: "offer",
        id,
        userId,
        display: { title: id, body: "" },
        until: Date.now() + 60_000,
      });

    offer("theirs", "user-2");
    offer("mine", "user-1");

    await expect(answered).resolves.toEqual({ kind: "took", id: "mine" });
    expect(displayed).toHaveBeenCalledTimes(1);
  });

  it.each<
    [
      string,
      NotificationForegroundAppLocal | null,
      NotificationFeedOccurrence[] | null,
    ]
  >([
    [
      "a notice made for another person",
      { userId: "user-2", entry: null, inboxOnly: false },
      null,
    ],
    ["a feed notice of another person", null, [occurrence("user-2")]],
    [
      "a notice that is for the inbox only",
      { userId: "user-1", entry: null, inboxOnly: true },
      null,
    ],
  ])("raises no alert for %s", async (_name, appLocal, occurrences) => {
    const { tab } = openTab();

    await tab.show(
      "Done",
      "The turn finished.",
      null,
      null,
      "k1",
      null,
      appLocal,
      occurrences,
      null,
    );

    expect(FakeNotification.shown).toHaveLength(0);
  });

  it("answers undeliverable to one tab without permission", async () => {
    FakeNotification.permission = "denied";
    const [first, second] = [openTab(), openTab()];

    await expect(show(first.tab, "k1")).resolves.toBe("undeliverable");
    await expect(show(second.tab, "k1")).resolves.toBe("duplicate");
  });

  it("answers undeliverable when the browser refuses the alert", async () => {
    vi.stubGlobal(
      "Notification",
      class {
        static readonly permission = "granted";
        constructor() {
          throw new TypeError("Illegal constructor");
        }
      },
    );

    await expect(show(openTab().tab, "k1")).resolves.toBe("undeliverable");
  });

  it.each(["locks", "storage"] as const)(
    "lets each tab decide for itself without %s",
    async (missing) => {
      if (missing === "locks") {
        Reflect.deleteProperty(navigator, "locks");
      }
      const [first, second] = [openTab(), openTab()];
      if (missing === "storage") {
        const read = localStorage.getItem.bind(localStorage);
        vi.spyOn(Storage.prototype, "getItem").mockImplementation((key) => {
          if (key.startsWith("traycer.web.shown-alerts.")) {
            throw new DOMException("blocked", "SecurityError");
          }
          return read.call(localStorage, key);
        });
      }

      await show(first.tab, "k1");
      await show(second.tab, "k1");

      expect(FakeNotification.shown).toHaveLength(missing === "locks" ? 1 : 2);
    },
  );

  it("focuses the page and hands on the payload on a click", async () => {
    const focus = vi.spyOn(window, "focus").mockImplementation(() => undefined);
    const { tab, clicked } = openTab();
    await show(tab, "k1");

    FakeNotification.shown[0].onclick?.();

    expect(focus).toHaveBeenCalled();
    expect(clicked).toHaveBeenCalledWith({ chat: "k1" });
    expect(FakeNotification.shown[0].close).toHaveBeenCalled();
  });

  it("only closes an alert clicked after sign-out", async () => {
    const { tab, clicked } = openTab();
    await show(tab, "k1");
    const [alert] = FakeNotification.shown;
    const click = alert.onclick;
    localStorage.clear();

    click?.();

    expect(alert.close).toHaveBeenCalled();
    expect(clicked).not.toHaveBeenCalled();
  });

  it("shows nothing when the person signs out while a notice is being decided", async () => {
    locks.hold(IN_FRONT_LOCK);
    const { tab } = openTab();
    const posted = Promise.withResolvers<void>();
    const post = BroadcastChannel.prototype.postMessage;
    vi.spyOn(BroadcastChannel.prototype, "postMessage").mockImplementation(
      function (this: BroadcastChannel, message: unknown) {
        post.call(this, message);
        posted.resolve();
      },
    );
    const answer = show(tab, "k1");
    await posted.promise;

    signOut();

    await expect(answer).resolves.toBe("duplicate");
    expect(FakeNotification.shown).toHaveLength(0);
  });

  it("draws a feed notice once in its own tab when that tab is in front", async () => {
    focused = true;
    const { tab, displayed } = openTab();

    await expect(
      tab.show(
        "",
        "",
        null,
        null,
        null,
        null,
        null,
        [occurrence("user-1")],
        null,
      ),
    ).resolves.toEqual({ kind: "feed", outcome: "presented", display: null });

    expect(displayed).toHaveBeenCalledTimes(1);
    expect(FakeNotification.shown).toHaveLength(0);
  });
});

describe("the number in the tab's title", () => {
  it("counts what waits, and goes back to the name", async () => {
    const host = runner();

    await host.appIconBadge.setCount(3);
    expect(document.title).toBe("(3) Traycer");
    await host.appIconBadge.setCount(0);
    expect(document.title).toBe("Traycer");
  });
});
