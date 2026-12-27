import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ConnectorLink } from "../../ipc-contracts/auth-types";
import {
  RunnerHostEvent,
  RunnerHostSync,
} from "../../ipc-contracts/ipc-channels";

type IpcListener = (event: unknown, payload: unknown) => void;

const fake = vi.hoisted(() => ({
  listeners: new Map<string, Set<IpcListener>>(),
  takes: [] as unknown[],
}));

vi.mock("electron", () => ({
  ipcRenderer: {
    on(channel: string, listener: IpcListener): void {
      let listeners = fake.listeners.get(channel);
      if (listeners === undefined) {
        listeners = new Set();
        fake.listeners.set(channel, listeners);
      }
      listeners.add(listener);
    },
    removeListener(channel: string, listener: IpcListener): void {
      fake.listeners.get(channel)?.delete(listener);
    },
    sendSync(channel: string): unknown {
      return channel === RunnerHostSync.takeConnectorLink
        ? (fake.takes.shift() ?? null)
        : null;
    },
  },
}));

import { buildConnectorLinkBridge } from "../connector-link-bridge";

const GITLAB: ConnectorLink = { catalogueId: "gitlab", environmentId: "env-a" };
const SLACK: ConnectorLink = { catalogueId: "slack", environmentId: null };

function wake(): void {
  for (const listener of fake.listeners.get(
    RunnerHostEvent.connectorLinkAvailable,
  ) ?? []) {
    listener({}, undefined);
  }
}

function subscribeToLinks() {
  const observed: ConnectorLink[] = [];
  const subscription = buildConnectorLinkBridge().onConnectorLink((link) =>
    observed.push(link),
  );
  return { observed, subscription };
}

describe("buildConnectorLinkBridge", () => {
  beforeEach(() => {
    fake.listeners.clear();
    fake.takes.length = 0;
  });

  it("takes the link that waited for this window as it subscribes", () => {
    fake.takes.push(GITLAB);

    expect(subscribeToLinks().observed).toEqual([GITLAB]);
  });

  it("takes each link it is woken for", () => {
    const { observed } = subscribeToLinks();

    fake.takes.push(SLACK);
    wake();
    fake.takes.push(GITLAB);
    wake();

    expect(observed).toStrictEqual([SLACK, GITLAB]);
  });

  it.each([
    { title: "nothing", answer: null },
    { title: "no service", answer: { environmentId: null } },
    { title: "no environment field", answer: { catalogueId: "gitlab" } },
    {
      title: "an environment of another type",
      answer: { catalogueId: "gitlab", environmentId: 4 },
    },
  ])("passes on no link for an answer of $title", ({ answer }) => {
    const { observed } = subscribeToLinks();

    fake.takes.push(answer);
    wake();

    expect(observed).toEqual([]);
  });

  it("leaves the next link waiting once disposed", () => {
    const { observed, subscription } = subscribeToLinks();
    subscription.dispose();

    fake.takes.push(GITLAB);
    wake();

    expect(observed).toEqual([]);
    expect(fake.takes).toEqual([GITLAB]);
  });
});
