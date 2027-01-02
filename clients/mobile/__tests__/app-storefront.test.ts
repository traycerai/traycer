/**
 * The App Store country of the person's account. The native plugin and the
 * foreground edge are fakes.
 */
import { describe, expect, it, vi } from "vitest";
import type { PluginListenerHandle } from "@capacitor/core";
import type { SystemResumeEvent } from "@traycer-clients/shared/platform/runner-host";
import type { Disposable } from "@traycer-clients/shared/platform/uri-callback";
import {
  MobileAppStorefront,
  type AppStorefrontForegroundSource,
  type AppStorefrontPluginSlice,
} from "../src/app-storefront";

vi.mock("@capacitor/core", () => ({
  registerPlugin: () => ({}),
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

  it("reads again at the front, keeping the old country until the answer", async () => {
    const { plugin, foreground, storefront, told } = start(false);
    await plugin.answer(0, "USA");

    foreground.resume();
    expect(plugin.reads).toHaveLength(2);
    expect(storefront.country()).toBe("USA");
    await plugin.answer(1, "DEU");

    expect(storefront.country()).toBe("DEU");
    expect(told).toEqual(["USA", "DEU"]);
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

  it.each([
    {
      answer: "a failed read",
      settle: (plugin: FakePlugin) => plugin.fail(1),
    },
    {
      answer: "no country",
      settle: (plugin: FakePlugin) => plugin.answer(1, null),
    },
  ])("no longer knows the country after $answer", async ({ settle }) => {
    const { plugin, foreground, storefront, told } = start(false);
    await plugin.answer(0, "USA");

    foreground.resume();
    await settle(plugin);

    expect(storefront.country()).toBeNull();
    expect(told).toEqual(["USA", null]);
  });

  it("tells nobody when the country is the same", async () => {
    const { plugin, foreground, told } = start(false);
    await plugin.answer(0, "USA");

    foreground.resume();
    await plugin.answer(1, "USA");
    plugin.update("USA");

    expect(told).toEqual(["USA"]);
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
