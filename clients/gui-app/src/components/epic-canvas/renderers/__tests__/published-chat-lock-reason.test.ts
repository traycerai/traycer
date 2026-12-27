import { describe, expect, it } from "vitest";

import {
  publishedChatLockReason,
  replicaChatLockReason,
} from "@/components/epic-canvas/renderers/published-chat-lock-reason";
import { formatAbsoluteDateTime } from "@/lib/relative-time";

/**
 * The locked composer's footer is the ONE sentence a reader of a read-only
 * copy gets, and it has to survive being read on the machine it is talking
 * about. `PublishedChatTile` reaches this surface for a foreign owner (the
 * sidebar's locked row, a cross-host chat) AND for this device's own
 * connected host (the host answered `CHAT_NOT_VISIBLE` about
 * itself, so the canvas substituted the published copy) - and the
 * foreign-owner sentence, read in that second case, tells the user their own
 * machine "lives on" somewhere else and is not available "from this device".
 * That copy is what sent two live debugging sessions after a healthy host on
 * 2026-08-11, so each state is pinned separately here.
 */
describe("publishedChatLockReason", () => {
  it("names the owning machine, and nothing about this device, when the owner is someone else", () => {
    const reason = publishedChatLockReason({
      ownerIsReachable: true,
      ownerRefusesStore: false,
      ownerIsThisHost: false,
      ownedByViewer: true,
      ownerName: null,
      environmentOwned: false,
      ownerLabel: "Ada's Mac",
      unlabelled: false,
      ownerReportsCurrent: false,
      unreadableCount: 0,
      fidelityNotice: null,
      publishedAt: null,
      refresh: { kind: "idle" },
      chatKind: "agent",
    });

    expect(reason).toContain("which lives on Ada's Mac");
    // A copy whose reachable owner holds the chat converts into the live
    // tile, so the footer no longer says the chat is unavailable live here.
    expect(reason).not.toContain("not available live from this device");
  });

  it("names neither a host nor a second device when the owner IS this host", () => {
    const reason = publishedChatLockReason({
      ownerIsReachable: true,
      ownerRefusesStore: false,
      ownerIsThisHost: true,
      ownerConfirmedAbsent: true,
      ownedByViewer: true,
      ownerName: null,
      environmentOwned: false,
      ownerLabel: "Ada's Mac",
      unlabelled: false,
      ownerReportsCurrent: false,
      unreadableCount: 0,
      fidelityNotice: null,
      publishedAt: null,
      refresh: { kind: "idle" },
      chatKind: "agent",
    });

    expect(reason).toContain("last published copy");
    expect(reason).toContain("no longer on this host");
    // The three phrases that turn into lies once the owner is the reader's
    // own connected host.
    expect(reason).not.toContain("lives on");
    expect(reason).not.toContain("Ada's Mac");
    expect(reason).not.toContain("from this device");
  });

  it("keeps the offline sentence for an unreachable owner regardless of whose host it is", () => {
    // Nothing answered, so there is no "the host said it is not here" to
    // report - only a host to wait for. The same-host reword is a
    // REACHABLE-owner distinction and must not leak into this arm.
    for (const ownerIsThisHost of [false, true]) {
      const reason = publishedChatLockReason({
        ownerIsReachable: false,
        ownerRefusesStore: false,
        ownerIsThisHost,
        ownedByViewer: true,
        ownerName: null,
        environmentOwned: false,
        ownerLabel: "Ada's Mac",
        unlabelled: false,
        ownerReportsCurrent: false,
        unreadableCount: 0,
        fidelityNotice: null,
        publishedAt: null,
        refresh: { kind: "idle" },
        chatKind: "agent",
      });
      expect(reason).toContain("which is offline");
      expect(reason).toContain("Sending resumes when that host is back.");
    }
  });

  it("says whose worker it is - and claims no liveness - for a collaborator's chat", () => {
    // A collaborator's machine can never appear in this account's host
    // directory, so it reads "unreachable" unconditionally - "which is
    // offline" would assert liveness this device cannot observe, the label
    // has fallen back to a raw host id, and "sending resumes" promises a
    // composer this viewer does not get. The ownership arm outranks BOTH
    // reachability arms for exactly that reason.
    for (const ownerIsReachable of [false, true]) {
      const reason = publishedChatLockReason({
        ownerIsReachable,
        ownerRefusesStore: false,
        ownerIsThisHost: false,
        ownedByViewer: false,
        ownerName: null,
        environmentOwned: false,
        ownerLabel: "085b919a-f0a6-42e5-b05e-241738d3dd6a",
        unlabelled: false,
        ownerReportsCurrent: false,
        unreadableCount: 0,
        fidelityNotice: null,
        publishedAt: null,
        refresh: { kind: "idle" },
        chatKind: "agent",
      });
      expect(reason).toContain("belongs to another collaborator");
      expect(reason).toContain("last published copy");
      expect(reason).not.toContain("which is offline");
      expect(reason).not.toContain("085b919a-f0a6-42e5-b05e-241738d3dd6a");
      expect(reason).not.toContain("Sending resumes");
    }
  });

  it.each([
    [
      "Ada Lovelace",
      "This worker belongs to Ada Lovelace — showing the last published copy.",
    ],
    [
      null,
      "This worker belongs to another collaborator — showing the last published copy.",
    ],
  ])("names the collaborator %s in the published footer", (ownerName, line) => {
    for (const ownerIsReachable of [false, true]) {
      expect(
        publishedChatLockReason({
          ownerIsReachable,
          ownerRefusesStore: false,
          ownerIsThisHost: false,
          ownedByViewer: false,
          ownerName,
          environmentOwned: false,
          ownerLabel: "085b919a-f0a6-42e5-b05e-241738d3dd6a",
          unlabelled: false,
          ownerReportsCurrent: false,
          unreadableCount: 0,
          fidelityNotice: null,
          publishedAt: null,
          refresh: { kind: "idle" },
          chatKind: "agent",
        }),
      ).toBe(line);
    }
  });

  it("keeps the own-chat sentence for the viewer's chat, whatever name is known", () => {
    expect(
      publishedChatLockReason({
        ownerIsReachable: false,
        ownerRefusesStore: false,
        ownerIsThisHost: false,
        ownedByViewer: true,
        ownerName: "Ada Lovelace",
        environmentOwned: false,
        ownerLabel: "Ada's Mac",
        unlabelled: false,
        ownerReportsCurrent: false,
        unreadableCount: 0,
        fidelityNotice: null,
        publishedAt: null,
        refresh: { kind: "idle" },
        chatKind: "agent",
      }),
    ).toBe(
      "This worker lives on Ada's Mac, which is offline — showing the last published copy. Sending resumes when that host is back.",
    );
  });

  it("uses kind-neutral host copy for an environment-owned chat", () => {
    // A team host's chat is owned by the environment, so the viewer's
    // user id never matches it and `ownedByViewer` reads false. The
    // team ownership outranks the foreign arm, without erasing what the host
    // answered or whether it is reachable.
    for (const ownerIsReachable of [false, true]) {
      const reason = publishedChatLockReason({
        ownerIsReachable,
        ownerRefusesStore: ownerIsReachable,
        ownerIsThisHost: false,
        ownedByViewer: false,
        ownerName: null,
        environmentOwned: true,
        ownerLabel: "Team computer",
        unlabelled: false,
        ownerReportsCurrent: false,
        unreadableCount: 0,
        fidelityNotice: null,
        publishedAt: null,
        refresh: { kind: "idle" },
        chatKind: "agent",
      });
      expect(reason).toBe(
        ownerIsReachable
          ? "Showing the last published copy of this worker, which lives on Team computer. That host needs an update to read its live history."
          : "This worker's host isn't available — showing the last published copy.",
      );
    }
  });

  it.each([
    {
      ownerIsThisHost: true,
      ownerRefusesStore: true,
      expected:
        "Showing the last published copy of this worker. This host needs an update to read its live history.",
    },
    {
      ownerIsThisHost: true,
      ownerRefusesStore: false,
      expected:
        "Showing the last published copy of this worker. Its live history is no longer on this host.",
    },
    {
      ownerIsThisHost: false,
      ownerRefusesStore: false,
      expected:
        "Showing the last published copy of this worker, which lives on Team computer.",
    },
  ])(
    "keeps the reachable team host fact: $expected",
    ({ ownerIsThisHost, ownerRefusesStore, expected }) => {
      expect(
        publishedChatLockReason({
          ownerIsReachable: true,
          ownerRefusesStore,
          ownerIsThisHost,
          ownerConfirmedAbsent: true,
          ownedByViewer: false,
          ownerName: null,
          environmentOwned: true,
          ownerLabel: "Team computer",
          unlabelled: false,
          ownerReportsCurrent: false,
          unreadableCount: 0,
          fidelityNotice: null,
          publishedAt: null,
          refresh: { kind: "idle" },
          chatKind: "agent",
        }),
      ).toBe(expected);
    },
  );

  it("keeps the published-at and unreadable tails on the collaborator sentence", () => {
    const publishedAt = Date.parse("2026-08-14T12:00:00Z");
    const reason = publishedChatLockReason({
      ownerIsReachable: false,
      ownerRefusesStore: false,
      ownerIsThisHost: false,
      ownedByViewer: false,
      ownerName: null,
      environmentOwned: false,
      ownerLabel: "some-host-id",
      unlabelled: false,
      ownerReportsCurrent: false,
      unreadableCount: 2,
      fidelityNotice: null,
      publishedAt,
      refresh: { kind: "idle" },
      chatKind: "agent",
    });
    expect(reason).toContain("belongs to another collaborator");
    expect(reason).toContain(
      `Published ${formatAbsoluteDateTime(publishedAt)}.`,
    );
    expect(reason).toContain(
      "2 items need a newer version of Traycer to render.",
    );
  });

  it("still appends the unreadable-item and fidelity tails to the same-host sentence", () => {
    // The tails are appended to whichever base was chosen - the split must
    // not drop them for the new arm.
    expect(
      publishedChatLockReason({
        ownerIsReachable: true,
        ownerRefusesStore: false,
        ownerIsThisHost: true,
        ownedByViewer: true,
        ownerName: null,
        environmentOwned: false,
        ownerLabel: "Ada's Mac",
        unlabelled: false,
        ownerReportsCurrent: false,
        unreadableCount: 2,
        fidelityNotice: null,
        publishedAt: null,
        refresh: { kind: "idle" },
        chatKind: "agent",
      }),
    ).toContain("2 items need a newer version of Traycer to render.");
    expect(
      publishedChatLockReason({
        ownerIsReachable: true,
        ownerRefusesStore: false,
        ownerIsThisHost: true,
        ownedByViewer: true,
        ownerName: null,
        environmentOwned: false,
        ownerLabel: "Ada's Mac",
        unlabelled: false,
        ownerReportsCurrent: false,
        unreadableCount: 0,
        fidelityNotice: "1 attachment is unavailable.",
        publishedAt: null,
        refresh: { kind: "idle" },
        chatKind: "agent",
      }),
    ).toContain("1 attachment is unavailable.");
  });

  describe("published-at clause", () => {
    it("says nothing about age when the row carries no publish time", () => {
      // A row published by a build that predates the stamp, or a read that
      // has not settled. Silence, not an invented date and not a "behind"
      // guess - the clause states a fact or stays out of the sentence.
      const reason = publishedChatLockReason({
        ownerIsReachable: true,
        ownerRefusesStore: false,
        ownerIsThisHost: true,
        ownedByViewer: true,
        ownerName: null,
        environmentOwned: false,
        ownerLabel: "Ada's Mac",
        unlabelled: false,
        ownerReportsCurrent: false,
        unreadableCount: 0,
        fidelityNotice: null,
        publishedAt: null,
        refresh: { kind: "idle" },
        chatKind: "agent",
      });

      expect(reason).not.toContain("Published");
    });

    it("states when the copy was published, and claims nothing further", () => {
      // The date is the whole of what this tile can honestly say about
      // freshness: it holds no record head to compare against. Pinned so a
      // future "behind"/"current" verdict has to earn its evidence first.
      const publishedAt = Date.parse("2026-08-14T12:00:00Z");
      const reason = publishedChatLockReason({
        ownerIsReachable: true,
        ownerRefusesStore: false,
        ownerIsThisHost: true,
        ownedByViewer: true,
        ownerName: null,
        environmentOwned: false,
        ownerLabel: "Ada's Mac",
        unlabelled: false,
        ownerReportsCurrent: false,
        unreadableCount: 0,
        fidelityNotice: null,
        publishedAt,
        refresh: { kind: "idle" },
        chatKind: "agent",
      });

      expect(reason).toContain(
        `Published ${formatAbsoluteDateTime(publishedAt)}.`,
      );
      expect(reason).not.toContain("continued");
      expect(reason).not.toContain("behind");
    });

    it("sits before the unreadable-items tail", () => {
      const publishedAt = Date.parse("2026-08-14T12:00:00Z");
      const reason = publishedChatLockReason({
        ownerIsReachable: true,
        ownerRefusesStore: false,
        ownerIsThisHost: true,
        ownedByViewer: true,
        ownerName: null,
        environmentOwned: false,
        ownerLabel: "Ada's Mac",
        unlabelled: false,
        ownerReportsCurrent: false,
        unreadableCount: 2,
        fidelityNotice: null,
        publishedAt,
        refresh: { kind: "idle" },
        chatKind: "agent",
      });

      const freshnessIndex = reason.indexOf(
        `Published ${formatAbsoluteDateTime(publishedAt)}.`,
      );
      const unreadableIndex = reason.indexOf(
        "2 items need a newer version of Traycer to render.",
      );
      expect(freshnessIndex).toBeGreaterThanOrEqual(0);
      expect(unreadableIndex).toBeGreaterThan(freshnessIndex);
    });

    it("sits before the fidelity notice tail", () => {
      const publishedAt = Date.parse("2026-08-14T12:00:00Z");
      const reason = publishedChatLockReason({
        ownerIsReachable: true,
        ownerRefusesStore: false,
        ownerIsThisHost: true,
        ownedByViewer: true,
        ownerName: null,
        environmentOwned: false,
        ownerLabel: "Ada's Mac",
        unlabelled: false,
        ownerReportsCurrent: false,
        unreadableCount: 0,
        fidelityNotice: "1 attachment is unavailable.",
        publishedAt,
        refresh: { kind: "idle" },
        chatKind: "agent",
      });

      const freshnessIndex = reason.indexOf(
        `Published ${formatAbsoluteDateTime(publishedAt)}.`,
      );
      const fidelityIndex = reason.indexOf("1 attachment is unavailable.");
      expect(freshnessIndex).toBeGreaterThanOrEqual(0);
      expect(fidelityIndex).toBeGreaterThan(freshnessIndex);
    });
  });

  describe("refresh clause", () => {
    it("says nothing extra when refresh is idle", () => {
      const reason = publishedChatLockReason({
        ownerIsReachable: true,
        ownerRefusesStore: false,
        ownerIsThisHost: true,
        ownedByViewer: true,
        ownerName: null,
        environmentOwned: false,
        ownerLabel: "Ada's Mac",
        unlabelled: false,
        ownerReportsCurrent: false,
        unreadableCount: 0,
        fidelityNotice: null,
        publishedAt: null,
        refresh: { kind: "idle" },
        chatKind: "agent",
      });
      expect(reason).not.toContain("newer copy");
    });

    it("states a newer copy is being fetched while loading", () => {
      const reason = publishedChatLockReason({
        ownerIsReachable: true,
        ownerRefusesStore: false,
        ownerIsThisHost: true,
        ownedByViewer: true,
        ownerName: null,
        environmentOwned: false,
        ownerLabel: "Ada's Mac",
        unlabelled: false,
        ownerReportsCurrent: false,
        unreadableCount: 0,
        fidelityNotice: null,
        publishedAt: null,
        refresh: { kind: "loading" },
        chatKind: "agent",
      });
      expect(reason).toContain("A newer copy is being fetched.");
    });

    it("states the retry story when the re-read failed", () => {
      const reason = publishedChatLockReason({
        ownerIsReachable: true,
        ownerRefusesStore: false,
        ownerIsThisHost: true,
        ownedByViewer: true,
        ownerName: null,
        environmentOwned: false,
        ownerLabel: "Ada's Mac",
        unlabelled: false,
        ownerReportsCurrent: false,
        unreadableCount: 0,
        fidelityNotice: null,
        publishedAt: null,
        refresh: { kind: "failed" },
        chatKind: "agent",
      });
      expect(reason).toContain(
        "A newer copy could not be fetched; it will be retried on the next publication or when this worker is reopened.",
      );
    });

    it("states a refused re-read using the refusal's own title, lower-cased and re-punctuated", () => {
      const reason = publishedChatLockReason({
        ownerIsReachable: true,
        ownerRefusesStore: false,
        ownerIsThisHost: true,
        ownedByViewer: true,
        ownerName: null,
        environmentOwned: false,
        ownerLabel: "Ada's Mac",
        unlabelled: false,
        ownerReportsCurrent: false,
        unreadableCount: 0,
        fidelityNotice: null,
        publishedAt: null,
        refresh: { kind: "refused", title: "Needs a newer app!" },
        chatKind: "agent",
      });
      expect(reason).toContain(
        "A newer copy could not be read: needs a newer app.",
      );
    });

    it("sits after the published-at clause and before the unreadable-items tail", () => {
      const publishedAt = Date.parse("2026-08-14T12:00:00Z");
      const reason = publishedChatLockReason({
        ownerIsReachable: true,
        ownerRefusesStore: false,
        ownerIsThisHost: true,
        ownedByViewer: true,
        ownerName: null,
        environmentOwned: false,
        ownerLabel: "Ada's Mac",
        unlabelled: false,
        ownerReportsCurrent: false,
        unreadableCount: 2,
        fidelityNotice: null,
        publishedAt,
        refresh: { kind: "loading" },
        chatKind: "agent",
      });
      const publishedIndex = reason.indexOf(
        `Published ${formatAbsoluteDateTime(publishedAt)}.`,
      );
      const refreshIndex = reason.indexOf("A newer copy is being fetched.");
      const unreadableIndex = reason.indexOf(
        "2 items need a newer version of Traycer to render.",
      );
      expect(publishedIndex).toBeGreaterThanOrEqual(0);
      expect(refreshIndex).toBeGreaterThan(publishedIndex);
      expect(unreadableIndex).toBeGreaterThan(refreshIndex);
    });

    it("sits before the fidelity notice tail", () => {
      const publishedAt = Date.parse("2026-08-14T12:00:00Z");
      const reason = publishedChatLockReason({
        ownerIsReachable: true,
        ownerRefusesStore: false,
        ownerIsThisHost: true,
        ownedByViewer: true,
        ownerName: null,
        environmentOwned: false,
        ownerLabel: "Ada's Mac",
        unlabelled: false,
        ownerReportsCurrent: false,
        unreadableCount: 0,
        fidelityNotice: "1 attachment is unavailable.",
        publishedAt,
        refresh: { kind: "failed" },
        chatKind: "agent",
      });
      const refreshIndex = reason.indexOf(
        "A newer copy could not be fetched; it will be retried on the next publication or when this worker is reopened.",
      );
      const fidelityIndex = reason.indexOf("1 attachment is unavailable.");
      expect(refreshIndex).toBeGreaterThanOrEqual(0);
      expect(fidelityIndex).toBeGreaterThan(refreshIndex);
    });
  });

  describe("owner-refuses-store arm", () => {
    it("names this host's own update need when the refusing owner IS this host", () => {
      const reason = publishedChatLockReason({
        ownerIsReachable: true,
        ownerRefusesStore: true,
        ownerIsThisHost: true,
        ownedByViewer: true,
        ownerName: null,
        environmentOwned: false,
        ownerLabel: "Ada's Mac",
        unlabelled: false,
        ownerReportsCurrent: false,
        unreadableCount: 0,
        fidelityNotice: null,
        publishedAt: null,
        refresh: { kind: "idle" },
        chatKind: "agent",
      });

      expect(reason).toContain(
        "This host needs an update to read its live history.",
      );
      expect(reason).not.toContain("lives on");
      expect(reason).not.toContain("Ada's Mac");
    });

    it("names the owning host's label when the refusing owner is someone else's machine", () => {
      const reason = publishedChatLockReason({
        ownerIsReachable: true,
        ownerRefusesStore: true,
        ownerIsThisHost: false,
        ownedByViewer: true,
        ownerName: null,
        environmentOwned: false,
        ownerLabel: "Ada's Mac",
        unlabelled: false,
        ownerReportsCurrent: false,
        unreadableCount: 0,
        fidelityNotice: null,
        publishedAt: null,
        refresh: { kind: "idle" },
        chatKind: "agent",
      });

      expect(reason).toContain("which lives on Ada's Mac");
      expect(reason).toContain(
        "That host needs an update to read its live history.",
      );
    });

    it("lets the offline sentence outrank a refusal, for either whose host it is", () => {
      // A host that is offline has nothing to refuse - "offline" is the more
      // actionable sentence while it lasts, and is checked first.
      for (const ownerIsThisHost of [false, true]) {
        const reason = publishedChatLockReason({
          ownerIsReachable: false,
          ownerRefusesStore: true,
          ownerIsThisHost,
          ownedByViewer: true,
          ownerName: null,
          environmentOwned: false,
          ownerLabel: "Ada's Mac",
          unlabelled: false,
          ownerReportsCurrent: false,
          unreadableCount: 0,
          fidelityNotice: null,
          publishedAt: null,
          refresh: { kind: "idle" },
          chatKind: "agent",
        });
        expect(reason).toContain("which is offline");
        expect(reason).not.toContain("needs an update");
      }
    });

    it("lets the foreign-owner sentence outrank both reachability and refusal", () => {
      for (const ownerIsReachable of [false, true]) {
        const reason = publishedChatLockReason({
          ownerIsReachable,
          ownerRefusesStore: true,
          ownerIsThisHost: false,
          ownedByViewer: false,
          ownerName: null,
          environmentOwned: false,
          ownerLabel: "085b919a-f0a6-42e5-b05e-241738d3dd6a",
          unlabelled: false,
          ownerReportsCurrent: false,
          unreadableCount: 0,
          fidelityNotice: null,
          publishedAt: null,
          refresh: { kind: "idle" },
          chatKind: "agent",
        });
        expect(reason).toContain("belongs to another collaborator");
        expect(reason).not.toContain("needs an update");
        expect(reason).not.toContain("which is offline");
      }
    });
  });
});

describe("replicaChatLockReason", () => {
  it("names the owning machine when the owner is someone else", () => {
    const reason = replicaChatLockReason({
      ownerIsReachable: true,
      ownerRefusesStore: false,
      ownerIsThisHost: false,
      ownedByViewer: true,
      ownerName: null,
      environmentOwned: false,
      ownerLabel: "Ada's Mac",
      unlabelled: false,
      ownerReportsCurrent: false,
      unreadableCount: 0,
      chatKind: "agent",
    });

    expect(reason).toContain("which lives on Ada's Mac");
    // A copy whose reachable owner holds the chat converts into the live
    // tile, so the footer no longer says the chat is unavailable live here.
    expect(reason).not.toContain("not available live from this device");
  });

  it("drops the other-machine phrasing when the owner IS this host", () => {
    const reason = replicaChatLockReason({
      ownerIsReachable: true,
      ownerRefusesStore: false,
      ownerIsThisHost: true,
      ownerConfirmedAbsent: true,
      ownedByViewer: true,
      ownerName: null,
      environmentOwned: false,
      ownerLabel: "Ada's Mac",
      unlabelled: false,
      ownerReportsCurrent: false,
      unreadableCount: 0,
      chatKind: "agent",
    });

    expect(reason).toContain("synced copy of this worker");
    expect(reason).toContain("no longer on this host");
    expect(reason).not.toContain("lives on");
    expect(reason).not.toContain("Ada's Mac");
    expect(reason).not.toContain("from this device");
  });

  it.each([
    [
      "Ada Lovelace",
      "This worker belongs to Ada Lovelace — showing this device's synced copy.",
    ],
    [
      null,
      "This worker belongs to another collaborator — showing this device's synced copy.",
    ],
  ])("names the collaborator %s in the replica footer", (ownerName, line) => {
    for (const ownerIsReachable of [false, true]) {
      expect(
        replicaChatLockReason({
          ownerIsReachable,
          ownerRefusesStore: false,
          ownerIsThisHost: false,
          ownedByViewer: false,
          ownerName,
          environmentOwned: false,
          ownerLabel: "085b919a-f0a6-42e5-b05e-241738d3dd6a",
          unlabelled: false,
          ownerReportsCurrent: false,
          unreadableCount: 0,
          chatKind: "agent",
        }),
      ).toBe(line);
    }
  });

  it("says whose worker it is for a collaborator's chat, same precedence as the published arm", () => {
    for (const ownerIsReachable of [false, true]) {
      const reason = replicaChatLockReason({
        ownerIsReachable,
        ownerRefusesStore: false,
        ownerIsThisHost: false,
        ownedByViewer: false,
        ownerName: null,
        environmentOwned: false,
        ownerLabel: "085b919a-f0a6-42e5-b05e-241738d3dd6a",
        unlabelled: false,
        ownerReportsCurrent: false,
        unreadableCount: 0,
        chatKind: "agent",
      });
      expect(reason).toContain("belongs to another collaborator");
      expect(reason).toContain("synced copy");
      expect(reason).not.toContain("which is offline");
      expect(reason).not.toContain("085b919a-f0a6-42e5-b05e-241738d3dd6a");
    }
  });

  it("uses kind-neutral host copy for an environment-owned chat, ahead of the collaborator arm", () => {
    for (const ownerIsReachable of [false, true]) {
      const reason = replicaChatLockReason({
        ownerIsReachable,
        ownerRefusesStore: false,
        ownerIsThisHost: false,
        ownedByViewer: false,
        ownerName: null,
        environmentOwned: true,
        ownerLabel: "Team computer",
        unlabelled: false,
        ownerReportsCurrent: false,
        unreadableCount: 0,
        chatKind: "agent",
      });
      expect(reason).toBe(
        ownerIsReachable
          ? "Showing this device's synced copy of this worker, which lives on Team computer."
          : "This worker's host isn't available — showing this device's synced copy.",
      );
    }
  });

  it.each([
    {
      ownerIsThisHost: true,
      ownerRefusesStore: true,
      expected:
        "Showing this device's synced copy of this worker. This host needs an update to read its live history.",
    },
    {
      ownerIsThisHost: false,
      ownerRefusesStore: true,
      expected:
        "Showing this device's synced copy of this worker, which lives on Team computer. That host needs an update to read its live history.",
    },
    {
      ownerIsThisHost: true,
      ownerRefusesStore: false,
      expected:
        "Showing this device's synced copy of this worker. Its live history is no longer on this host.",
    },
  ])(
    "keeps the reachable team host fact: $expected",
    ({ ownerIsThisHost, ownerRefusesStore, expected }) => {
      expect(
        replicaChatLockReason({
          ownerIsReachable: true,
          ownerRefusesStore,
          ownerIsThisHost,
          ownerConfirmedAbsent: true,
          ownedByViewer: false,
          ownerName: null,
          environmentOwned: true,
          ownerLabel: "Team computer",
          unlabelled: false,
          ownerReportsCurrent: false,
          unreadableCount: 0,
          chatKind: "agent",
        }),
      ).toBe(expected);
    },
  );

  describe("owner-refuses-store arm", () => {
    it("names this host's own update need when the refusing owner IS this host", () => {
      const reason = replicaChatLockReason({
        ownerIsReachable: true,
        ownerRefusesStore: true,
        ownerIsThisHost: true,
        ownedByViewer: true,
        ownerName: null,
        environmentOwned: false,
        ownerLabel: "Ada's Mac",
        unlabelled: false,
        ownerReportsCurrent: false,
        unreadableCount: 0,
        chatKind: "agent",
      });

      expect(reason).toContain(
        "This host needs an update to read its live history.",
      );
      expect(reason).not.toContain("lives on");
      expect(reason).not.toContain("Ada's Mac");
    });

    it("names the owning host's label when the refusing owner is someone else's machine", () => {
      const reason = replicaChatLockReason({
        ownerIsReachable: true,
        ownerRefusesStore: true,
        ownerIsThisHost: false,
        ownedByViewer: true,
        ownerName: null,
        environmentOwned: false,
        ownerLabel: "Ada's Mac",
        unlabelled: false,
        ownerReportsCurrent: false,
        unreadableCount: 0,
        chatKind: "agent",
      });

      expect(reason).toContain("which lives on Ada's Mac");
      expect(reason).toContain(
        "That host needs an update to read its live history.",
      );
    });

    it("lets the offline sentence outrank a refusal, for either whose host it is", () => {
      for (const ownerIsThisHost of [false, true]) {
        const reason = replicaChatLockReason({
          ownerIsReachable: false,
          ownerRefusesStore: true,
          ownerIsThisHost,
          ownedByViewer: true,
          ownerName: null,
          environmentOwned: false,
          ownerLabel: "Ada's Mac",
          unlabelled: false,
          ownerReportsCurrent: false,
          unreadableCount: 0,
          chatKind: "agent",
        });
        expect(reason).toContain("which is offline");
        expect(reason).not.toContain("needs an update");
      }
    });

    it("lets the foreign-owner sentence outrank both reachability and refusal", () => {
      for (const ownerIsReachable of [false, true]) {
        const reason = replicaChatLockReason({
          ownerIsReachable,
          ownerRefusesStore: true,
          ownerIsThisHost: false,
          ownedByViewer: false,
          ownerName: null,
          environmentOwned: false,
          ownerLabel: "085b919a-f0a6-42e5-b05e-241738d3dd6a",
          unlabelled: false,
          ownerReportsCurrent: false,
          unreadableCount: 0,
          chatKind: "agent",
        });
        expect(reason).toContain("belongs to another collaborator");
        expect(reason).not.toContain("needs an update");
        expect(reason).not.toContain("which is offline");
      }
    });
  });
});

describe("the lock reasons name the chat by its kind", () => {
  const BASE = {
    ownerIsReachable: true,
    ownerRefusesStore: false,
    ownerIsThisHost: true,
    ownerConfirmedAbsent: true,
    ownedByViewer: true,
    ownerName: null,
    environmentOwned: false,
    ownerLabel: "Ada's Mac",
    unlabelled: false,
    ownerReportsCurrent: false,
    unreadableCount: 0,
  } as const;
  const PUBLISHED = {
    ...BASE,
    fidelityNotice: null,
    publishedAt: null,
    refresh: { kind: "idle" },
  } as const;

  it.each(["bot", "thread"] as const)(
    "published: every sentence arm says 'this %s'",
    (kind) => {
      const lock = (
        overrides: Partial<Parameters<typeof publishedChatLockReason>[0]>,
      ): string =>
        publishedChatLockReason({ ...PUBLISHED, ...overrides, chatKind: kind });
      expect(lock({})).toContain(
        `Showing the last published copy of this ${kind}. Its live history is no longer on this host.`,
      );
      expect(lock({ ownerIsThisHost: false })).toContain(
        `Showing the last published copy of this ${kind}, which lives on Ada's Mac.`,
      );
      expect(lock({ ownerRefusesStore: true })).toContain(
        `Showing the last published copy of this ${kind}. This host needs an update`,
      );
      expect(lock({ ownerIsReachable: false })).toContain(
        `This ${kind} lives on Ada's Mac, which is offline`,
      );
      expect(
        lock({ ownedByViewer: false, ownerName: "Ada Lovelace" }),
      ).toContain(`This ${kind} belongs to Ada Lovelace`);
      expect(
        lock({ environmentOwned: true, ownerIsReachable: false }),
      ).toContain(`This ${kind}'s host isn't available`);
    },
  );

  it("published: the refresh tail names the kind when a newer copy could not be fetched", () => {
    expect(
      publishedChatLockReason({
        ...PUBLISHED,
        refresh: { kind: "failed" },
        chatKind: "bot",
      }),
    ).toContain("or when this bot is reopened.");
    expect(
      publishedChatLockReason({
        ...PUBLISHED,
        refresh: { kind: "failed" },
        chatKind: "chat",
      }),
    ).toContain("or when this agent is reopened.");
  });

  it.each(["bot", "thread"] as const)(
    "replica: every sentence arm says 'this %s'",
    (kind) => {
      const lock = (
        overrides: Partial<Parameters<typeof replicaChatLockReason>[0]>,
      ): string =>
        replicaChatLockReason({ ...BASE, ...overrides, chatKind: kind });
      expect(lock({})).toContain(
        `Showing this device's synced copy of this ${kind}. Its live history is no longer on this host.`,
      );
      expect(lock({ ownerIsThisHost: false })).toContain(
        `Showing this device's synced copy of this ${kind}, which lives on Ada's Mac.`,
      );
      expect(lock({ ownerRefusesStore: true })).toContain(
        `Showing this device's synced copy of this ${kind}. This host needs an update`,
      );
      expect(lock({ ownerIsReachable: false })).toContain(
        `This ${kind} lives on Ada's Mac, which is offline`,
      );
      expect(lock({ ownedByViewer: false })).toContain(
        `This ${kind} belongs to another collaborator`,
      );
      expect(
        lock({ environmentOwned: true, ownerIsReachable: false }),
      ).toContain(`This ${kind}'s host isn't available`);
    },
  );
});

describe("the lock reasons for a chat its computer has not labelled yet", () => {
  const BASE = {
    ownerIsReachable: true,
    ownerRefusesStore: false,
    ownerIsThisHost: false,
    ownedByViewer: true,
    ownerName: null,
    environmentOwned: false,
    ownerLabel: "Ada's Mac",
    unreadableCount: 0,
    unlabelled: true,
    ownerReportsCurrent: true,
    chatKind: "bot",
  } as const;
  const PUBLISHED = {
    ...BASE,
    fidelityNotice: null,
    publishedAt: null,
    refresh: { kind: "idle" },
  } as const;
  const OFFLINE = {
    ownerIsReachable: false,
    ownerIsThisHost: false,
  } as const;
  const STEP = "Open this task there to update it.";

  const arms = [
    {
      name: "published",
      lock: (
        overrides: Partial<Parameters<typeof publishedChatLockReason>[0]>,
      ) => publishedChatLockReason({ ...PUBLISHED, ...overrides }),
    },
    {
      name: "replica",
      lock: (overrides: Partial<Parameters<typeof replicaChatLockReason>[0]>) =>
        replicaChatLockReason({ ...BASE, ...overrides }),
    },
  ] as const;

  describe.each(arms)("$name", ({ lock }) => {
    it("says exactly the teammate notice, by name, for a collaborator's chat", () => {
      expect(lock({ ownedByViewer: false, ownerName: "Ada Lovelace" })).toBe(
        "This chat is Ada Lovelace's and hasn't been updated to bots yet. Ask them to update Traycer on their computer and open this task there. Until then you can read it here.",
      );
    });

    it("says another collaborator's when the name is not known", () => {
      expect(lock({ ownedByViewer: false, ownerName: null })).toBe(
        "This chat is another collaborator's and hasn't been updated to bots yet. Ask them to update Traycer on their computer and open this task there. Until then you can read it here.",
      );
    });

    it("keeps the collaborator sentence for a labelled chat", () => {
      expect(
        lock({ ownedByViewer: false, ownerName: null, unlabelled: false }),
      ).toContain("belongs to another collaborator");
    });

    it("ends an offline own unlabelled chat on a current computer with the step", () => {
      expect(lock(OFFLINE).endsWith(` ${STEP}`)).toBe(true);
      expect(lock(OFFLINE)).toContain("which is offline");
    });

    it("adds no step when the computer is not known to be current", () => {
      expect(lock({ ...OFFLINE, ownerReportsCurrent: false })).not.toContain(
        STEP,
      );
    });

    it("adds no step for a labelled chat", () => {
      expect(lock({ ...OFFLINE, unlabelled: false })).not.toContain(STEP);
    });

    it("adds no step while the computer is reachable", () => {
      expect(lock({})).not.toContain(STEP);
      expect(lock({ ownerIsThisHost: true })).not.toContain(STEP);
    });
  });

  it("published: the date and refresh tails still follow the teammate notice", () => {
    const reason = publishedChatLockReason({
      ...PUBLISHED,
      ownedByViewer: false,
      ownerName: "Ada Lovelace",
      publishedAt: Date.UTC(2026, 0, 2, 12, 0),
      refresh: { kind: "loading" },
    });
    expect(
      reason.startsWith(
        "This chat is Ada Lovelace's and hasn't been updated to bots yet.",
      ),
    ).toBe(true);
    expect(reason).toContain(
      `Published ${formatAbsoluteDateTime(Date.UTC(2026, 0, 2, 12, 0))}.`,
    );
    expect(reason.endsWith("A newer copy is being fetched.")).toBe(true);
  });
});
