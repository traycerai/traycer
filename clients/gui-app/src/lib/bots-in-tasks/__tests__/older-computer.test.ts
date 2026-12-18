import { afterEach, describe, expect, it } from "vitest";
import { hostRpcRegistry } from "@traycer/protocol/host/registry";
import { STATUS_ONLY_FLOOR_MANIFEST } from "@traycer/protocol/host/status-only-floor";
import {
  recordNegotiatedHostManifest,
  recordNegotiatedHostMethods,
  resetNegotiatedManifests,
} from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import {
  BASE_COMPUTER_METHODS,
  BRANCH_COMPUTER_METHODS,
} from "@/lib/bots-in-tasks/test-support/negotiated-methods";
import {
  hostRunsOlderTraycer,
  olderComputerNotice,
} from "@/lib/bots-in-tasks/older-computer";

const HOST = "host-other";

afterEach(resetNegotiatedManifests);

describe("hostRunsOlderTraycer", () => {
  it("knows nothing of a host it has not shaken hands with", () => {
    expect(hostRunsOlderTraycer(HOST)).toBe(false);
  });

  it("reads what a real base-line computer negotiates, which has no chat labels, as an older Traycer", () => {
    recordNegotiatedHostMethods(HOST, BASE_COMPUTER_METHODS);

    expect(hostRunsOlderTraycer(HOST)).toBe(true);
  });

  it("reads what a real computer of this branch negotiates as not older", () => {
    recordNegotiatedHostMethods(HOST, BRANCH_COMPUTER_METHODS);

    expect(hostRunsOlderTraycer(HOST)).toBe(false);
  });

  it.each([
    [12, true],
    [13, false],
  ])(
    "reads a computer whose epic.listChatRecords is at @1.%i as older: %s, because it states no transfer watermark",
    (minor, older) => {
      recordNegotiatedHostManifest(HOST, {
        "epic.listChatRecords": { major: 1, minor },
        "epic.retryChatMigration": { major: 1, minor: 0 },
      });

      expect(hostRunsOlderTraycer(HOST)).toBe(older);
    },
  );

  it("never finds a stream's name in what a real computer negotiates, so a stream can never be the marker", () => {
    for (const methods of [BASE_COMPUTER_METHODS, BRANCH_COMPUTER_METHODS]) {
      expect(methods).not.toContain("epic.status.subscribe");
    }
  });

  it("reads a host built from this tree as not older", () => {
    recordNegotiatedHostMethods(HOST, Object.keys(hostRpcRegistry));

    expect(hostRunsOlderTraycer(HOST)).toBe(false);
  });

  it("reads a status-only answer, from a host far newer than this app, as not older", () => {
    recordNegotiatedHostManifest(HOST, STATUS_ONLY_FLOOR_MANIFEST);

    expect(hostRunsOlderTraycer(HOST)).toBe(false);
  });
});

describe("olderComputerNotice", () => {
  it("names the computer, and says another computer when it has no name", () => {
    expect(olderComputerNotice("Studio Mac", "agent")).toBe(
      "This worker is on Studio Mac, which runs an older Traycer. Update Traycer there to use it from here.",
    );
    expect(olderComputerNotice(null, "agent")).toBe(
      "This worker is on another computer, which runs an older Traycer. Update Traycer there to use it from here.",
    );
  });

  it("names a bot and a thread by its kind, and an unsettled chat as an agent", () => {
    expect(olderComputerNotice("Studio Mac", "bot")).toBe(
      "This bot is on Studio Mac, which runs an older Traycer. Update Traycer there to use it from here.",
    );
    expect(olderComputerNotice(null, "thread")).toBe(
      "This thread is on another computer, which runs an older Traycer. Update Traycer there to use it from here.",
    );
    expect(olderComputerNotice("Studio Mac", "chat")).toBe(
      "This agent is on Studio Mac, which runs an older Traycer. Update Traycer there to use it from here.",
    );
  });
});
