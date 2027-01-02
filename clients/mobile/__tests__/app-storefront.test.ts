/**
 * The App Store country of the person's account. The native plugin and the
 * foreground edge are fakes.
 */
import { createElement, type ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { PluginListenerHandle } from "@capacitor/core";
import type { SystemResumeEvent } from "@traycer-clients/shared/platform/runner-host";
import type { Disposable } from "@traycer-clients/shared/platform/uri-callback";
import {
  MobileAppStorefront,
  type AppStorefrontForegroundSource,
  type AppStorefrontPluginSlice,
} from "../src/app-storefront";
import { createFakeRunnerHost } from "../../gui-app/__tests__/create-fake-runner-host";
import {
  act,
  cleanup,
  renderHook,
} from "@/components/task-bots/bot-channels/__tests__/telegram-test-mount";
import { useOpenBillingPage } from "@/hooks/buying/use-buying-offer";
import { setMobileApp, setMobileAppPlatform } from "@/lib/mobile-app";
import { RunnerHostContext } from "@/providers/runner-host-context";

const BILLING_URL = "https://example.test/billing";

const opened = vi.hoisted<string[]>(() => []);

vi.mock("@capacitor/core", () => ({
  registerPlugin: () => ({}),
}));

// The handoff to the phone's browser.
vi.mock("@/lib/links/open-link", () => ({
  useOpenLink: () => (url: string) => {
    opened.push(url);
    return Promise.resolve();
  },
}));

interface Answer {
  readonly country: string | null;
}

class PendingRead {
  readonly promise: Promise<Answer>;
  resolve!: (answer: Answer) => void;
  reject!: (error: Error) => void;

  constructor() {
    this.promise = new Promise<Answer>((resolve, reject) => {
      this.resolve = resolve;
      this.reject = reject;
    });
  }
}

/** Every `get` stays pending until the test settles it. */
class FakePlugin implements AppStorefrontPluginSlice {
  readonly reads: PendingRead[] = [];
  private listener: ((answer: Answer) => void) | null = null;

  constructor(private readonly listenerFails: boolean) {}

  get(): Promise<Answer> {
    const read = new PendingRead();
    this.reads.push(read);
    return read.promise;
  }

  addListener(
    _eventName: "change",
    listener: (answer: Answer) => void,
  ): Promise<PluginListenerHandle> {
    if (this.listenerFails) {
      return Promise.reject(new Error("no updates from this phone"));
    }
    this.listener = listener;
    return Promise.resolve({ remove: () => Promise.resolve() });
  }

  update(country: string | null): void {
    if (this.listener === null) throw new Error("nobody follows updates");
    this.listener({ country });
  }

  private readAt(index: number): PendingRead {
    const read = this.reads[index];
    if (read === undefined) throw new Error(`read ${index} has not started`);
    return read;
  }

  async answer(index: number, country: string | null): Promise<void> {
    const read = this.readAt(index);
    read.resolve({ country });
    await read.promise;
  }

  async fail(index: number): Promise<void> {
    const read = this.readAt(index);
    read.reject(new Error("StoreKit could not say"));
    await expect(read.promise).rejects.toThrow("StoreKit could not say");
  }
}

class ForegroundDouble implements AppStorefrontForegroundSource {
  private readonly handlers = new Set<(event: SystemResumeEvent) => void>();

  subscribe(handler: (event: SystemResumeEvent) => void): Disposable {
    this.handlers.add(handler);
    return { dispose: () => this.handlers.delete(handler) };
  }

  resume(): void {
    for (const handler of [...this.handlers]) {
      handler({ backgroundedForMs: 1, screenLocked: false });
    }
  }
}

function start(listenerFails: boolean) {
  const plugin = new FakePlugin(listenerFails);
  const foreground = new ForegroundDouble();
  const storefront = new MobileAppStorefront(plugin, foreground);
  const told: (string | null)[] = [];
  const following = storefront.subscribe(() => told.push(storefront.country()));
  return { plugin, foreground, storefront, told, following };
}

describe("MobileAppStorefront", () => {
  it("reads the country at the start", async () => {
    const { plugin, storefront, told } = start(false);
    expect(storefront.country()).toBeNull();

    await plugin.answer(0, "USA");

    expect(storefront.country()).toBe("USA");
    expect(told).toEqual(["USA"]);
  });

  it("forgets the country at the front until the new answer", async () => {
    const { plugin, foreground, storefront, told } = start(false);
    await plugin.answer(0, "USA");

    foreground.resume();
    expect(plugin.reads).toHaveLength(2);
    expect(storefront.country()).toBeNull();
    expect(told).toEqual(["USA", null]);
    await plugin.answer(1, "DEU");

    expect(storefront.country()).toBe("DEU");
    expect(told).toEqual(["USA", null, "DEU"]);
  });

  it("follows an update, and drops the read that started before it", async () => {
    const { plugin, storefront, told } = start(false);

    plugin.update("DEU");
    expect(storefront.country()).toBe("DEU");
    await plugin.answer(0, "USA");

    expect(storefront.country()).toBe("DEU");
    expect(told).toEqual(["DEU"]);
  });

  it("does not let a slow first read overwrite a later one", async () => {
    const { plugin, foreground, storefront } = start(false);

    foreground.resume();
    await plugin.answer(1, "DEU");
    await plugin.answer(0, "USA");

    expect(storefront.country()).toBe("DEU");
  });

  it("leaves the country unknown after a read that fails", async () => {
    const { plugin, storefront, told } = start(false);

    await plugin.fail(0);

    expect(storefront.country()).toBeNull();
    expect(told).toEqual([]);
  });

  it("stays unknown while a read is unanswered, whatever an earlier one says late", async () => {
    const { plugin, foreground, storefront, told } = start(false);

    foreground.resume();
    await plugin.answer(0, "USA");

    expect(storefront.country()).toBeNull();
    expect(told).toEqual([]);
  });

  it("tells nobody of an update to the same country, and says it again after a resume", async () => {
    const { plugin, foreground, told } = start(false);
    await plugin.answer(0, "USA");

    plugin.update("USA");
    expect(told).toEqual(["USA"]);
    foreground.resume();
    await plugin.answer(1, "USA");

    expect(told).toEqual(["USA", null, "USA"]);
  });

  it("stops telling a handler that was disposed", async () => {
    const { plugin, told, following } = start(false);
    await plugin.answer(0, "USA");

    following.dispose();
    plugin.update("DEU");

    expect(told).toEqual(["USA"]);
  });

  it("still reads when updates cannot be followed", async () => {
    const { plugin, foreground, storefront } = start(true);

    await plugin.answer(0, "USA");
    foreground.resume();
    await plugin.answer(1, "DEU");

    expect(storefront.country()).toBe("DEU");
  });
});

describe("a press on a billing button after the app returns to the front", () => {
  afterEach(() => {
    cleanup();
    setMobileApp(false);
    setMobileAppPlatform(null);
    opened.length = 0;
  });

  it("opens nothing until the new read answers", async () => {
    setMobileApp(true);
    setMobileAppPlatform("ios");
    const { plugin, foreground, storefront } = start(false);
    await plugin.answer(0, "USA");
    const runnerHost = createFakeRunnerHost({ appStorefront: storefront });
    const { result } = renderHook(() => useOpenBillingPage(), {
      wrapper: (props: { readonly children: ReactNode }) =>
        createElement(RunnerHostContext, { value: runnerHost }, props.children),
    });

    act(() => foreground.resume());
    result.current(BILLING_URL, null);
    expect(opened).toEqual([]);
    await act(() => plugin.answer(1, "USA"));
    result.current(BILLING_URL, null);

    expect(opened).toEqual([BILLING_URL]);
  });
});
