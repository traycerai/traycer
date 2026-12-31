import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MobileWebhookLinks } from "../src/webhook-links";

const ADDRESS = "traycer://settings/connectors/webhook";
const PRESSED = `${ADDRESS}?press=press-1&environment=env-1`;

describe("MobileWebhookLinks", () => {
  beforeEach(() => {
    window.localStorage.clear();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("gives an arrival that came before anyone listened to the first listener once", () => {
    const links = new MobileWebhookLinks("traycer");
    const first = vi.fn();
    const second = vi.fn();

    expect(links.offer(ADDRESS, "open")).toBe(true);
    links.onOpened(first).dispose();
    links.onOpened(second);

    expect(first).toHaveBeenCalledTimes(1);
    expect(second).not.toHaveBeenCalled();
  });

  it("tells a listener at once, and keeps an arrival after it left for the next", () => {
    const links = new MobileWebhookLinks("traycer");
    const first = vi.fn();
    const second = vi.fn();
    const subscription = links.onOpened(first);

    links.offer(ADDRESS, "open");
    expect(first).toHaveBeenCalledTimes(1);

    subscription.dispose();
    links.offer(ADDRESS, "open");
    links.onOpened(second);

    expect(first).toHaveBeenCalledTimes(1);
    expect(second).toHaveBeenCalledTimes(1);
  });

  it("hands over the environment the address names", () => {
    const links = new MobileWebhookLinks("traycer");
    const listener = vi.fn();
    links.onOpened(listener);

    links.offer(PRESSED, "open");

    expect(listener).toHaveBeenCalledExactlyOnceWith({
      environmentId: "env-1",
    });
  });

  it("opens nothing for the launch address a reloaded page reads again", () => {
    const before = vi.fn();
    const first = new MobileWebhookLinks("traycer");
    first.onOpened(before);
    first.offer(PRESSED, "launch");
    expect(before).toHaveBeenCalledTimes(1);

    const after = vi.fn();
    const reloaded = new MobileWebhookLinks("traycer");
    reloaded.onOpened(after);

    expect(reloaded.offer(PRESSED, "launch")).toBe(true);
    expect(after).not.toHaveBeenCalled();
  });

  it("opens once for one press handed over as the launch address and as an opening", () => {
    const links = new MobileWebhookLinks("traycer");
    const listener = vi.fn();
    links.onOpened(listener);

    links.offer(PRESSED, "launch");
    links.offer(PRESSED, "open");

    expect(listener).toHaveBeenCalledTimes(1);
  });

  it("opens an address without a press only when it arrives while the app runs", () => {
    const links = new MobileWebhookLinks("traycer");
    const listener = vi.fn();
    links.onOpened(listener);

    expect(links.offer(ADDRESS, "launch")).toBe(true);
    expect(listener).not.toHaveBeenCalled();

    links.offer(ADDRESS, "open");
    expect(listener).toHaveBeenCalledTimes(1);
  });

  it("still opens when the page's storage can't be used", () => {
    const refuse = () => {
      throw new Error("storage refused");
    };
    const read = vi
      .spyOn(Storage.prototype, "getItem")
      .mockImplementation(refuse);
    const write = vi
      .spyOn(Storage.prototype, "setItem")
      .mockImplementation(refuse);
    const links = new MobileWebhookLinks("traycer");
    const listener = vi.fn();
    links.onOpened(listener);

    links.offer(PRESSED, "open");
    links.offer(PRESSED, "open");

    expect(listener).toHaveBeenCalledTimes(1);
    expect(read).toHaveBeenCalled();
    expect(write).toHaveBeenCalled();
  });

  it("refuses another address", () => {
    const links = new MobileWebhookLinks("traycer");
    const listener = vi.fn();
    links.onOpened(listener);

    expect(
      links.offer("traycer-dev://settings/connectors/webhook", "open"),
    ).toBe(false);

    expect(listener).not.toHaveBeenCalled();
  });
});
