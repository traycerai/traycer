import { beforeEach, expect, it, onTestFinished } from "vitest";
import { remoteEntry } from "@traycer-clients/shared/host-client/__tests__/routing-entry-fixtures";
import {
  installHostConnectionRegistrySource,
  resetHostConnectionRegistryForTest,
} from "@traycer-clients/shared/host-client/host-connection-registry";
import { readLastComputer } from "@traycer-clients/shared/host-client/last-computer";
import { rememberLastComputer } from "@/lib/host/remember-last-computer";
import { stoppedSandboxEntry } from "@/lib/host/test-support/listed-computer-entries";
import { mountTestSelectionAuthority } from "@/lib/host/test-support/selection-authority-fixture";
import { useAuthStore } from "@/stores/auth/auth-store";

const mac = remoteEntry("my-mac", null);
const sandbox = stoppedSandboxEntry(remoteEntry("my-sandbox", null));

/** The website's app, and then this computer serving it. */
function serveFrom(hostId: string) {
  onTestFinished(rememberLastComputer());
  return mountTestSelectionAuthority({
    hosts: [{ hostId, kind: "remote", teamOwned: false, route: "relay" }],
    pool: "disabled",
  }).connectComputer(hostId).servingPeer;
}

beforeEach(() => {
  localStorage.clear();
  useAuthStore.setState({
    contextMetadata: { userId: "me", username: "me" },
  });
  installHostConnectionRegistrySource({
    directory: {
      findById: (hostId) =>
        [mac, sandbox].find((entry) => entry.hostId === hostId) ?? null,
      onDirectoryChanged: () => ({ dispose: () => undefined }),
    },
    leases: null,
  });
  onTestFinished(resetHostConnectionRegistryForTest);
});

it("keeps the computer that serves the website, for the person signed in", () => {
  expect(serveFrom("my-mac")).toEqual({
    kind: "computer",
    hostId: "my-mac",
  });
  expect(readLastComputer("me")).toBe("my-mac");
  expect(readLastComputer("someone-else")).toBeNull();
});

it("keeps no sandbox, which dialing would wake", () => {
  expect(serveFrom("my-sandbox")).toEqual({
    kind: "computer",
    hostId: "my-sandbox",
  });
  expect(readLastComputer("me")).toBeNull();
});
