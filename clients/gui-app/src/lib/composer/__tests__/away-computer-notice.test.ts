import { describe, expect, it, vi } from "vitest";
import type { HostLeaseSnapshot } from "@traycer-clients/shared/host-selection/selection-authority-contract";
import type { RemoteHostDirectoryEntry } from "@traycer-clients/shared/host-client/remote-fetcher";
import { remoteEntry } from "@traycer-clients/shared/host-client/__tests__/routing-entry-fixtures";
import {
  hostLeaseFixture,
  hostScopeOptionFixture,
  teamComputerOptionFixture,
} from "@/components/settings/host-scope/host-scope-fixture";
import type { HostScopeOption } from "@/components/settings/host-scope/host-scope-model";
import {
  awayComputerNotice,
  noComputerAnswersNotice,
  type AwayComputerNoticeInput,
} from "@/lib/composer/away-computer-notice";

const BACK = " Traycer goes back to it when it returns.";

function listedEntry(
  name: string,
  connectivity: "connectable" | "offline" | "unknown",
  appVersion: string,
): RemoteHostDirectoryEntry {
  const base = remoteEntry(idOf(name), null);
  return {
    ...base,
    transportDialability:
      connectivity === "connectable" ? "dialable" : "not-dialable",
    remoteStatus: { ...base.remoteStatus, connectivity, appVersion },
  };
}

// A name equal to its host id reads as unnamed.
function idOf(name: string): string {
  return `id-${name}`;
}

function computer(
  name: string,
  entry: RemoteHostDirectoryEntry,
): HostScopeOption {
  return hostScopeOptionFixture({
    hostId: idOf(name),
    name,
    isLocalMachine: false,
    entry,
  });
}

const laptop = computer("Laptop", listedEntry("Laptop", "offline", "2.0.0"));
const desktop = computer("Desktop", listedEntry("Desktop", "offline", "2.0.0"));
const studio = computer("Studio", listedEntry("Studio", "offline", "2.0.0"));
const attic = computer("Attic", listedEntry("Attic", "offline", "2.0.0"));

function offline(name: string): HostLeaseSnapshot {
  return hostLeaseFixture(idOf(name), { reason: "offline" });
}

function connecting(name: string): HostLeaseSnapshot {
  return { hostId: idOf(name), status: "connecting", dead: null };
}

/** The website's start page with nothing picked and a complete own list. */
function input(
  hosts: readonly HostScopeOption[],
  leases: HostLeaseSnapshot[],
): AwayComputerNoticeInput {
  return {
    authority: {
      attached: true,
      fleetMembership: {
        accountId: "me",
        complete: true,
        hostIds: hosts.map((host) => host.hostId),
      },
      leases,
      noPeerPresentation: null,
      returnWatchHostIds: [],
    },
    accountId: "me",
    hosts,
    olderHostIds: new Set(),
    isPinned: false,
    pickedHostId: null,
    letGoOfPick: null,
    connectComputer: () => undefined,
  };
}

function watched(
  base: AwayComputerNoticeInput,
  returnWatchHostIds: readonly string[],
): AwayComputerNoticeInput {
  return { ...base, authority: { ...base.authority, returnWatchHostIds } };
}

describe("awayComputerNotice", () => {
  describe("a picked computer", () => {
    it("names it and lets go of the pick", () => {
      const letGoOfPick = vi.fn();
      const notice = awayComputerNotice({
        ...input([laptop], [offline("Laptop")]),
        isPinned: true,
        pickedHostId: idOf("Laptop"),
        letGoOfPick,
      });

      expect(notice).toMatchObject({
        kind: "mirror",
        message: "Laptop is offline.",
      });
      expect(notice?.action?.label).toBe("Use another computer");
      notice?.action?.onAction();
      expect(letGoOfPick).toHaveBeenCalledTimes(1);
    });

    it("has no button for a draft that names its computer", () => {
      const notice = awayComputerNotice({
        ...input([laptop], [offline("Laptop")]),
        isPinned: true,
        pickedHostId: idOf("Laptop"),
      });

      expect(notice?.message).toBe("Laptop is offline.");
      expect(notice?.action).toBeNull();
    });

    it("says nothing for a picked sandbox", () => {
      const sandbox = { ...laptop, kind: "sandbox" as const };

      expect(
        awayComputerNotice({
          ...input([sandbox], [offline("Laptop")]),
          isPinned: true,
          pickedHostId: idOf("Laptop"),
        }),
      ).toBeNull();
    });
  });

  describe("nothing picked", () => {
    it.each([
      [[laptop], "Laptop is offline."],
      [[laptop, desktop], "Laptop and Desktop are offline."],
      [[laptop, desktop, studio], "Laptop, Desktop, and Studio are offline."],
      [[laptop, desktop, studio, attic], "None of your computers is online."],
    ])("words the offline computers and offers a new one", (hosts, line) => {
      const connectComputer = vi.fn();
      const notice = awayComputerNotice({
        ...input(
          hosts,
          hosts.map((host) => offline(host.name)),
        ),
        connectComputer,
      });

      expect(notice?.message).toBe(line);
      expect(notice?.action?.label).toBe("Connect a computer");
      notice?.action?.onAction();
      expect(connectComputer).toHaveBeenCalledTimes(1);
    });

    it("says nothing with no computer of their own", () => {
      expect(awayComputerNotice(input([], []))).toBeNull();
    });

    it("never names a team's computer, ready or offline", () => {
      const team = teamComputerOptionFixture(idOf("Team box"), false);

      for (const lease of [
        hostLeaseFixture(idOf("Team box"), null),
        offline("Team box"),
      ]) {
        expect(
          awayComputerNotice(input([laptop, team], [offline("Laptop"), lease]))
            ?.message,
        ).toBe("Laptop is offline.");
      }
    });

    it("counts a computer off for so long that it is not dialed", () => {
      expect(
        awayComputerNotice(input([laptop], [connecting("Laptop")]))?.message,
      ).toBe("Laptop is offline.");
    });

    it("waits for a computer listed offline that is still being dialed", () => {
      const recent = computer("Laptop", {
        ...listedEntry("Laptop", "offline", "2.0.0"),
        relayFuseGrace: true,
      });

      expect(
        awayComputerNotice(input([recent], [connecting("Laptop")])),
      ).toBeNull();
    });
  });

  describe("the promise to go back", () => {
    it("is made only for a computer the app is waiting for", () => {
      const base = input([laptop], [offline("Laptop")]);

      expect(awayComputerNotice(watched(base, [idOf("Laptop")]))?.message).toBe(
        `Laptop is offline.${BACK}`,
      );
    });

    it("is made for several only when each is waited for", () => {
      const base = input(
        [laptop, desktop],
        [offline("Laptop"), offline("Desktop")],
      );

      expect(awayComputerNotice(watched(base, [idOf("Laptop")]))?.message).toBe(
        "Laptop and Desktop are offline.",
      );
      expect(
        awayComputerNotice(watched(base, [idOf("Laptop"), idOf("Desktop")]))
          ?.message,
      ).toBe(
        "Laptop and Desktop are offline. Traycer goes back to one when it returns.",
      );
    });
  });

  describe("says nothing", () => {
    const up = computer(
      "Laptop",
      listedEntry("Laptop", "connectable", "2.0.0"),
    );

    it.each<[string, AwayComputerNoticeInput]>([
      ["while a computer connects", input([up], [connecting("Laptop")])],
      [
        "while a computer connects and the cloud serves",
        input([up, desktop], [connecting("Laptop"), offline("Desktop")]),
      ],
      [
        "during an expected restart",
        input(
          [laptop],
          [
            {
              hostId: idOf("Laptop"),
              status: "restarting-expected",
              dead: null,
            },
          ],
        ),
      ],
      [
        "when another own computer is ready",
        input(
          [laptop, desktop],
          [offline("Laptop"), hostLeaseFixture(idOf("Desktop"), null)],
        ),
      ],
      [
        "when the list still shows the computer connected",
        input([up], [offline("Laptop")]),
      ],
      [
        "when the list could not read whether it is up",
        input(
          [computer("Laptop", listedEntry("Laptop", "unknown", "2.0.0"))],
          [offline("Laptop")],
        ),
      ],
      [
        "when the computer has no list entry",
        input([{ ...laptop, entry: null }], [offline("Laptop")]),
      ],
      [
        "when the list is not complete",
        {
          ...input([laptop], [offline("Laptop")]),
          authority: {
            ...input([laptop], [offline("Laptop")]).authority,
            fleetMembership: {
              accountId: "me",
              complete: false,
              hostIds: [idOf("Laptop")],
            },
          },
        },
      ],
      [
        "when the list is another account's",
        {
          ...input([laptop], [offline("Laptop")]),
          accountId: "someone-else",
        },
      ],
    ])("%s", (_name, state) => {
      expect(awayComputerNotice(state)).toBeNull();
    });
  });

  describe("when no computer answers", () => {
    const line = "Traycer can't connect right now. It tries again on its own.";

    function cloudSilent(
      base: AwayComputerNoticeInput,
    ): AwayComputerNoticeInput {
      return {
        ...base,
        authority: { ...base.authority, noPeerPresentation: "offline" },
      };
    }

    const team = teamComputerOptionFixture(idOf("Team box"), false);

    it("says nothing for a picked sandbox, which a Send wakes", () => {
      const sandbox = { ...laptop, kind: "sandbox" as const };

      for (const hosts of [[sandbox, desktop], [sandbox]]) {
        expect(
          noComputerAnswersNotice(
            cloudSilent({
              ...input(hosts, []),
              isPinned: true,
              pickedHostId: sandbox.hostId,
            }),
          ),
        ).toBeNull();
      }
    });

    it("says nothing when the picked team computer serves", () => {
      expect(
        noComputerAnswersNotice({
          ...input(
            [laptop, team],
            [offline("Laptop"), hostLeaseFixture(team.hostId, null)],
          ),
          isPinned: true,
          pickedHostId: team.hostId,
        }),
      ).toBeNull();
    });

    it("says Traycer cannot connect, and offers a computer, to a person with none", () => {
      const connectComputer = vi.fn();
      const notice = noComputerAnswersNotice(
        cloudSilent({ ...input([team], []), connectComputer }),
      );

      expect(notice?.message).toBe(line);
      expect(notice?.action?.label).toBe("Connect a computer");
      notice?.action?.onAction();
      expect(connectComputer).toHaveBeenCalledTimes(1);
    });

    it("waits for Traycer cloud to fail before it says so", () => {
      expect(noComputerAnswersNotice(input([team], []))).toBeNull();
    });
  });

  describe("an offline computer beside a dead one", () => {
    function besideDead(
      connectivity: "connectable" | "unknown",
      leases: HostLeaseSnapshot[],
    ): AwayComputerNoticeInput {
      const other = computer(
        "Desktop",
        listedEntry("Desktop", connectivity, "2.0.0"),
      );
      return input([laptop, other], [offline("Laptop"), ...leases]);
    }

    it.each(["connectable", "unknown"] as const)(
      "is named when the dead one is listed %s",
      (connectivity) => {
        expect(
          awayComputerNotice(besideDead(connectivity, [offline("Desktop")]))
            ?.message,
        ).toBe("Laptop is offline.");
      },
    );

    it.each<[string, HostLeaseSnapshot[]]>([
      ["still connects", [connecting("Desktop")]],
      ["has no lease yet", []],
    ])("waits while the other one %s", (_name, leases) => {
      expect(awayComputerNotice(besideDead("connectable", leases))).toBeNull();
    });
  });

  describe("a computer that needs an update", () => {
    const needsUpdate = "needs an update before you can use it here.";

    function seen(name: string, lastSeenAt: string | null): HostScopeOption {
      const base = listedEntry(name, "offline", "1.5.4");
      return computer(name, {
        ...base,
        remoteStatus: { ...base.remoteStatus, lastSeenAt },
      });
    }

    function older(
      base: AwayComputerNoticeInput,
      ...names: string[]
    ): AwayComputerNoticeInput {
      return { ...base, olderHostIds: new Set(names.map(idOf)) };
    }

    it("is named for the update, not waited for, while its lease still connects", () => {
      const state = older(
        input([seen("Laptop", null)], [connecting("Laptop")]),
        "Laptop",
      );

      expect(awayComputerNotice(state)).toEqual({
        kind: "mirror",
        message: `Laptop ${needsUpdate}`,
        updateHostId: idOf("Laptop"),
        action: null,
      });
    });

    it("gives way to another computer that is offline", () => {
      const state = older(
        input(
          [seen("Laptop", null), desktop],
          [connecting("Laptop"), offline("Desktop")],
        ),
        "Laptop",
      );

      expect(awayComputerNotice(state)?.message).toBe("Desktop is offline.");
    });

    it("is the one seen last, a missing time counting as oldest", () => {
      const state = older(
        input(
          [
            seen("Laptop", null),
            seen("Desktop", "2026-12-01T00:00:00.000Z"),
            seen("Studio", "2026-12-20T00:00:00.000Z"),
          ],
          [],
        ),
        "Laptop",
        "Desktop",
        "Studio",
      );

      expect(awayComputerNotice(state)?.updateHostId).toBe(idOf("Studio"));
    });

    it("is named when picked, even with another computer ready", () => {
      const state = older(
        input(
          [seen("Laptop", null), desktop],
          [hostLeaseFixture(idOf("Desktop"), null)],
        ),
        "Laptop",
      );

      expect(
        awayComputerNotice({
          ...state,
          isPinned: true,
          pickedHostId: idOf("Laptop"),
        })?.updateHostId,
      ).toBe(idOf("Laptop"));
      expect(awayComputerNotice(state)).toBeNull();
    });

    it("is never a team's computer", () => {
      const team = teamComputerOptionFixture(idOf("Team box"), false);
      const state = older(input([team], []), "Team box");

      expect(awayComputerNotice(state)).toBeNull();
      expect(
        awayComputerNotice({
          ...state,
          isPinned: true,
          pickedHostId: idOf("Team box"),
        }),
      ).toBeNull();
    });
  });
});
