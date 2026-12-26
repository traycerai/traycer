import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ConnectorLink } from "@traycer-clients/shared/platform/connector-link";
import { MobileConnectorLinks } from "../src/connector-links";

const url = (service: string) =>
  `traycer-staging://settings/connectors/${service}`;
const link = (catalogueId: string): ConnectorLink => ({
  catalogueId,
  environmentId: null,
});

beforeEach(() => {
  window.localStorage.clear();
});

afterEach(() => {
  vi.useRealTimers();
});

describe("MobileConnectorLinks", () => {
  it("keeps the last link until the app can open Settings, then hands it over once", () => {
    const links = new MobileConnectorLinks("traycer-staging");
    expect(links.offer(url("slack"))).toBe(true);
    expect(links.offer(url("gitlab"))).toBe(true);
    const first = vi.fn();
    const second = vi.fn();

    links.onConnectorLink(first).dispose();
    links.onConnectorLink(second);

    expect(first).toHaveBeenCalledExactlyOnceWith(link("gitlab"));
    expect(second).not.toHaveBeenCalled();
  });

  it("hands a link straight to whoever listens, once for each press", () => {
    const links = new MobileConnectorLinks("traycer-staging");
    const handler = vi.fn();
    links.onConnectorLink(handler);

    links.offer(url("gitlab?press=a1"));
    links.offer(url("gitlab?press=b2"));
    links.offer(url("gitlab?press=b2"));

    expect(handler.mock.calls).toEqual([[link("gitlab")], [link("gitlab")]]);
  });

  it("opens nothing for a link handled more than a day ago, and opens a new press", () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const earlier = new MobileConnectorLinks("traycer-staging");
    earlier.onConnectorLink(vi.fn());
    earlier.offer(url("gitlab?press=a1"));
    vi.setSystemTime(Date.now() + 25 * 60 * 60 * 1000);
    const links = new MobileConnectorLinks("traycer-staging");
    const handler = vi.fn();
    links.onConnectorLink(handler);

    links.offer(url("gitlab?press=a1"));
    expect(handler).not.toHaveBeenCalled();
    links.offer(url("gitlab?press=b2"));

    expect(handler.mock.calls).toEqual([[link("gitlab")]]);
  });

  it("answers only its own build's scheme", () => {
    const links = new MobileConnectorLinks("traycer-staging");
    const handler = vi.fn();
    links.onConnectorLink(handler);

    expect(links.offer("traycer://settings/connectors/gitlab")).toBe(false);
    expect(handler).not.toHaveBeenCalled();
  });

  it("keeps a link again once its listener is gone", () => {
    const links = new MobileConnectorLinks("traycer-staging");
    const gone = vi.fn();
    links.onConnectorLink(gone).dispose();

    links.offer(url("gitlab"));
    const next = vi.fn();
    links.onConnectorLink(next);

    expect(gone).not.toHaveBeenCalled();
    expect(next).toHaveBeenCalledExactlyOnceWith(link("gitlab"));
  });

  it("keeps the newer listener when an older one is disposed late", () => {
    const links = new MobileConnectorLinks("traycer-staging");
    const older = links.onConnectorLink(vi.fn());
    const newer = vi.fn();
    links.onConnectorLink(newer);

    older.dispose();
    links.offer(url("gitlab"));

    expect(newer).toHaveBeenCalledExactlyOnceWith(link("gitlab"));
  });
});
