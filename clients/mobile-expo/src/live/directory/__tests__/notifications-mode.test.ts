import { useCloudNotificationsStore } from "@/stores/notifications/cloud-notifications-store";
import { useHostNotificationsStore } from "@/stores/notifications/host-notifications-store";
import { recordNegotiatedHostManifest } from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import type { SchemaVersion } from "@traycer/protocol/framework/index";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ComputerClient } from "../../../client";
import { PARTITIONED, cloudPeer, negotiatedMode } from "../notifications/mode";
import { fakeComputer } from "./support";

// The stores read `localStorage` as they load.
await vi.hoisted(() => import("./support"));
vi.mock("react-native", async () => (await import("./support")).reactNative);

const HOST_FEED = "host.notifications.feed.subscribe";
const CLOUD_FEED = "host.notifications.cloudFeed.subscribe";

beforeEach(() => {
  useCloudNotificationsStore.setState(
    useCloudNotificationsStore.getInitialState(),
    true,
  );
  useHostNotificationsStore.setState(
    useHostNotificationsStore.getInitialState(),
    true,
  );
});

interface Versions {
  readonly host: number | null;
  readonly cloud: number | null;
}

/** A computer that serves the feeds at these minors, or has not said. */
function computer({ host, cloud }: Versions) {
  const made = fakeComputer();
  recordNegotiatedHostManifest(made.hostId, PARTITIONED);
  const of = (minor: number | null): SchemaVersion | null =>
    minor === null ? null : { major: 1, minor };
  vi.spyOn(made.streamClient, "getMethodSchemaVersion").mockImplementation(
    (method?: string) =>
      method === HOST_FEED
        ? of(host)
        : method === CLOUD_FEED
          ? of(cloud)
          : null,
  );
  return made;
}

describe("negotiatedMode", () => {
  it.each([
    ["both serve the account's feed", { host: 2, cloud: 2 }, false, "cloud"],
    ["the account's feed is too old", { host: 2, cloud: 1 }, false, "local"],
    ["the computer's feed is too old", { host: 1, cloud: 2 }, false, "local"],
    ["neither has said", { host: null, cloud: null }, false, null],
    ["the account's feed has not said", { host: 2, cloud: null }, false, null],
    [
      "only a saved copy answers for it",
      { host: 2, cloud: null },
      true,
      "cloud",
    ],
    [
      "a saved copy says nothing of the computer",
      { host: null, cloud: 2 },
      true,
      null,
    ],
    [
      "a saved copy cannot overrule an old feed",
      { host: 2, cloud: 1 },
      true,
      "local",
    ],
  ])("answers when %s", (_name, versions, saved, mode) => {
    const { remote } = computer(versions);
    expect(negotiatedMode(remote, remote, saved)).toBe(mode);
  });

  it("is local for a computer that predates the partitioned methods", () => {
    const { remote, hostId } = computer({ host: 2, cloud: 2 });
    recordNegotiatedHostManifest(hostId, {
      ...PARTITIONED,
      "host.notifications.list": { major: 2, minor: 0 },
    });
    expect(negotiatedMode(remote, remote, false)).toBe("local");
  });

  it("is local once a feed was refused on this connection", () => {
    const { remote, streamClient } = computer({ host: 2, cloud: null });
    useCloudNotificationsStore.setState({
      refusedFeedClientId: streamClient.instanceId,
    });
    expect(negotiatedMode(remote, remote, true)).toBe("local");
  });

  it("is local for a feed the computer does not have", () => {
    const { remote, streamClient } = computer({ host: null, cloud: 2 });
    streamClient.methodSupport = "unsupported";
    expect(negotiatedMode(remote, remote, true)).toBe("local");
  });
});

describe("cloudPeer", () => {
  it("is Traycer cloud when the computer cannot serve the feed", () => {
    const pool = fakeComputer().remote;
    const cases = [
      { versions: { host: 2, cloud: 2 }, served: "computer" },
      { versions: { host: 2, cloud: null }, served: "computer" },
      { versions: { host: 2, cloud: 1 }, served: "pool" },
    ];
    for (const { versions, served } of cases) {
      const made = computer(versions);
      const client: ComputerClient = { ...made.computer, pool: () => pool };
      expect(cloudPeer(client, made.remote)).toBe(
        served === "pool" ? pool : made.remote,
      );
    }
  });
});
