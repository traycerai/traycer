import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ConnectorLink } from "@traycer-clients/shared/platform/connector-link";
import { MobileConnectorLinks } from "../src/connector-links";

const url = (service: string) =>
  `traycer-staging://settings/connectors/${service}`;
const link = (catalogueId: string): ConnectorLink => ({
  catalogueId,
  environmentId: null,
});

/** A running app that no link launched. */
function running(): MobileConnectorLinks {
  const links = new MobileConnectorLinks("traycer-staging");
  links.launch(null);
  return links;
}

beforeEach(() => {
  window.localStorage.clear();
});

describe("MobileConnectorLinks", () => {
  it("keeps the last link until the app can open Settings, then hands it over once", () => {
    const links = running();
    expect(links.offer(url("slack"))).toBe(true);
    expect(links.offer(url("gitlab"))).toBe(true);
    const first = vi.fn();
    const second = vi.fn();

    links.onConnectorLink(first).dispose();
    links.onConnectorLink(second);

    expect(first).toHaveBeenCalledExactlyOnceWith(link("gitlab"));
    expect(second).not.toHaveBeenCalled();
  });

  it("hands a link straight to whoever listens", () => {
    const links = running();
    const handler = vi.fn();
    links.onConnectorLink(handler);

    links.offer(url("gitlab"));
    links.offer(url("gitlab"));

    expect(handler.mock.calls).toEqual([[link("gitlab")], [link("gitlab")]]);
  });

  it("answers only its own build's scheme", () => {
    const links = running();
    const handler = vi.fn();
    links.onConnectorLink(handler);

    expect(links.offer("traycer://settings/connectors/gitlab")).toBe(false);
    expect(handler).not.toHaveBeenCalled();
  });

  it("keeps a link again once its listener is gone", () => {
    const links = running();
    const gone = vi.fn();
    links.onConnectorLink(gone).dispose();

    links.offer(url("gitlab"));
    const next = vi.fn();
    links.onConnectorLink(next);

    expect(gone).not.toHaveBeenCalled();
    expect(next).toHaveBeenCalledExactlyOnceWith(link("gitlab"));
  });

  it("keeps the newer listener when an older one is disposed late", () => {
    const links = running();
    const older = links.onConnectorLink(vi.fn());
    const newer = vi.fn();
    links.onConnectorLink(newer);

    older.dispose();
    links.offer(url("gitlab"));

    expect(newer).toHaveBeenCalledExactlyOnceWith(link("gitlab"));
  });
});
