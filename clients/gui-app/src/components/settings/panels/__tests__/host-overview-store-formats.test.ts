import { describe, expect, it } from "vitest";
import type { HostUpdateStoreFloorRefusal } from "@traycer/protocol/host/maintenance/index";
import {
  describeHostStoreFloorRpcRefusal,
  describeHostTaskStoreFloorRefusal,
  hostStoreFormatRestriction,
  hostStoreFormatRestrictionFromRpc,
  hostTaskStoreFloorFacts,
  hostVersionRowRestriction,
  type HostStoreFormatOffer,
} from "../host-overview-store-formats";

const RUNNING_VERSION = "1.3.0-rc.4";

function offer(overrides: Partial<HostStoreFormatOffer>): HostStoreFormatOffer {
  return {
    version: "1.2.0",
    publishedFormats: { chatDb: 8 },
    runningVersion: RUNNING_VERSION,
    installSupportsStoreFloor: true,
    storeFormats: {
      chatDb: {
        current: 9,
        onDiskMax: 9,
        epicCount: 1,
        survey: "complete",
      },
    },
    install: null,
    ...overrides,
  };
}

describe("hostStoreFormatRestriction over a local-file install (the CLI's local-archive identity)", () => {
  // A desktop provisions from its bundled archive: the record is
  // `local-file` under the CLI's own version, so the CLI withholds the
  // installed version from applicability and EVERY move evaluates - an
  // upgrade included. It clears from formats when the installed side can be
  // placed (the sidecar beside the executable, or the table on the recorded
  // version) and walks the survey when it cannot. Each row here is a case
  // the registry-side estimate used to call unrestricted.
  const UPGRADE = "1.4.0";
  const pendingSurvey = {
    chatDb: { current: 9, onDiskMax: null, epicCount: 0, survey: "pending" },
  } as const;

  it("clears an upgrade from the sidecar's declaration alone, without waiting on the survey", () => {
    expect(
      hostStoreFormatRestriction(
        offer({
          version: UPGRADE,
          publishedFormats: { chatDb: 9 },
          storeFormats: pendingSurvey,
          install: {
            source: "local-file",
            version: "1.3.0.1757000000000.abc1234",
            declaredFormats: { chatDb: 9 },
          },
        }),
      ),
    ).toBeNull();
  });

  it("places an undeclared install by the fixed table when its recorded version is on it", () => {
    expect(
      hostStoreFormatRestriction(
        offer({
          version: UPGRADE,
          publishedFormats: { chatDb: 9 },
          storeFormats: pendingSurvey,
          install: {
            source: "local-file",
            version: "1.3.0-rc.4",
            declaredFormats: null,
          },
        }),
      ),
    ).toBeNull();
  });

  describe("an install the CLI cannot place - undeclared, recorded under a stamp the release ladder has no line for - walks the survey, upgrade or not", () => {
    const unplaceable = {
      source: "local-file",
      version: "1.3.0.1757000000000.abc1234",
      declaredFormats: null,
    } as const;

    it("holds the upgrade on a pending survey instead of clearing it on this build's own stamp", () => {
      // `current` is 9 and the target reads 9, which the registry-side
      // estimate cleared. The CLI never sees `current`; it sees an installed
      // side nobody can place, and walks.
      expect(
        hostStoreFormatRestriction(
          offer({
            version: UPGRADE,
            publishedFormats: { chatDb: 9 },
            storeFormats: pendingSurvey,
            install: unplaceable,
          }),
        ),
      ).toMatchObject({ kind: "pending", confirmation: null });
    });

    it("clears the upgrade on a completed empty survey", () => {
      expect(
        hostStoreFormatRestriction(
          offer({
            version: UPGRADE,
            publishedFormats: { chatDb: 9 },
            storeFormats: {
              chatDb: {
                current: 9,
                onDiskMax: null,
                epicCount: 0,
                survey: "complete",
              },
            },
            install: unplaceable,
          }),
        ),
      ).toBeNull();
    });

    it("clears the upgrade when every surveyed store is within the target's format", () => {
      expect(
        hostStoreFormatRestriction(
          offer({
            version: UPGRADE,
            publishedFormats: { chatDb: 9 },
            install: unplaceable,
          }),
        ),
      ).toBeNull();
    });

    it("offers Install anyway on a failed survey - the refusal the CLI would otherwise send", () => {
      const restriction = hostStoreFormatRestriction(
        offer({
          version: UPGRADE,
          publishedFormats: { chatDb: 9 },
          storeFormats: {
            chatDb: {
              current: 9,
              onDiskMax: null,
              epicCount: 2,
              survey: "failed",
            },
          },
          install: unplaceable,
        }),
      );
      expect(restriction?.kind).toBe("failed");
      expect(restriction?.confirmation).toContain(`v${UPGRADE}`);
    });

    it("blocks the upgrade when a store is stamped above what the target reads", () => {
      expect(
        hostStoreFormatRestriction(
          offer({
            version: UPGRADE,
            publishedFormats: { chatDb: 9 },
            storeFormats: {
              chatDb: {
                current: 9,
                onDiskMax: 10,
                epicCount: 1,
                survey: "complete",
              },
            },
            install: unplaceable,
          }),
        ),
      ).toMatchObject({ kind: "blocked" });
    });

    it("refuses an upgrade whose own format is unknown, since nothing can clear it", () => {
      expect(
        hostStoreFormatRestriction(
          offer({
            version: UPGRADE,
            publishedFormats: null,
            install: unplaceable,
          }),
        ),
      ).toMatchObject({ kind: "unknown" });
    });
  });

  it("does NOT withhold an upgrade over a local-file install from a store-floor-incapable method - provenance widens what is evaluated, never what is withheld", () => {
    // The withholding sentence is about being unable to DOWNGRADE, so it is
    // gated on the version relation even though the floor now evaluates this
    // row. Reachable only transiently (a host reporting `install` speaks
    // @1.5, hence install @1.3), and there it would otherwise disable every
    // row on a desktop under downgrade-only copy.
    expect(
      hostStoreFormatRestriction(
        offer({
          version: UPGRADE,
          publishedFormats: { chatDb: 9 },
          installSupportsStoreFloor: false,
          install: {
            source: "local-file",
            version: "1.3.0-rc.4",
            declaredFormats: { chatDb: 9 },
          },
        }),
      ),
    ).toBeNull();
  });

  it("still withholds a DOWNGRADE over a local-file install from a store-floor-incapable method", () => {
    expect(
      hostStoreFormatRestriction(
        offer({
          version: "1.2.0",
          installSupportsStoreFloor: false,
          install: {
            source: "local-file",
            version: "1.3.0-rc.4",
            declaredFormats: { chatDb: 9 },
          },
        }),
      ),
    ).toMatchObject({ kind: "floor-unsupported", confirmation: null });
  });

  it("leaves a local-file install alone when the peer reported no store formats at all", () => {
    // The early return still comes first: nothing reported means the host's
    // own pre-dispatch survey is the only authority, whatever the provenance.
    expect(
      hostStoreFormatRestriction(
        offer({
          version: UPGRADE,
          storeFormats: null,
          install: {
            source: "local-file",
            version: "1.3.0.1757000000000.abc1234",
            declaredFormats: null,
          },
        }),
      ),
    ).toBeNull();
  });

  it("compares against the RECORD's version, not the running process's, so a row between them is still evaluated under activation debt", () => {
    // 1.4.0 is installed over a running 1.2.0 - the bytes are ahead of the
    // host still serving. A 1.3.0 row is an upgrade from the PROCESS and a
    // downgrade from the RECORD, and the CLI lands over the record: it
    // surveys, and a failed survey there is an indeterminate refusal. Judging
    // this from `runningVersion` called the row unrestricted and left the
    // refusal to arrive from the host.
    expect(
      hostStoreFormatRestriction(
        offer({
          version: "1.3.0",
          publishedFormats: { chatDb: 9 },
          runningVersion: "1.2.0",
          storeFormats: {
            chatDb: {
              current: 8,
              onDiskMax: null,
              epicCount: 2,
              survey: "failed",
            },
          },
          install: {
            source: "registry",
            version: "1.4.0",
            declaredFormats: null,
          },
        }),
      ),
    ).toMatchObject({ kind: "failed" });
  });

  it("judges the installed side from the RECORD, not this build's stamp, under activation debt", () => {
    // The install is ahead of the running process: the record says rc.4
    // (format 9) while the running build still stamps 8. The CLI compares
    // against the record, so a target reading 8 does NOT clear here either -
    // clearing on `current` would be the permissive disagreement this field
    // exists to end.
    expect(
      hostStoreFormatRestriction(
        offer({
          version: "1.2.0",
          publishedFormats: { chatDb: 8 },
          storeFormats: {
            chatDb: {
              current: 8,
              onDiskMax: 9,
              epicCount: 1,
              survey: "complete",
            },
          },
          install: {
            source: "registry",
            version: "1.3.0-rc.4",
            declaredFormats: { chatDb: 9 },
          },
        }),
      ),
    ).toMatchObject({ kind: "blocked" });
  });

  it("leaves a move the floor does not evaluate unrestricted, even with NEWER stores on disk", () => {
    // The CLI exits on `target-not-older` before it reads anything, so it
    // never sees the disk for this move. The GUI used to fall through to the
    // survey branches anyway and demand loss consent for an upgrade that
    // loses nothing - a live source build can still be serving after older
    // bytes were installed, which is exactly how `onDiskMax` outruns both
    // versions.
    expect(
      hostStoreFormatRestriction(
        offer({
          version: "1.3.0-rc.4",
          publishedFormats: { chatDb: 9 },
          runningVersion: "1.3.0-rc.1",
          storeFormats: {
            chatDb: {
              current: 9,
              onDiskMax: 10,
              epicCount: 1,
              survey: "complete",
            },
          },
          install: {
            source: "registry",
            version: "1.3.0-rc.1",
            declaredFormats: { chatDb: 9 },
          },
        }),
      ),
    ).toBeNull();
  });

  it("judges a registry install exactly as before: an upgrade is not evaluated at all", () => {
    expect(
      hostStoreFormatRestriction(
        offer({
          version: UPGRADE,
          publishedFormats: null,
          storeFormats: pendingSurvey,
          install: {
            source: "registry",
            version: RUNNING_VERSION,
            declaredFormats: { chatDb: 9 },
          },
        }),
      ),
    ).toBeNull();
  });

  it("judges a same-format downgrade over a local-file install from the installed side's placement, not this build's stamp", () => {
    // Recorded rc.4 (table: 9), declaring nothing; the target 1.3.0-rc.1
    // reads 9 too, so the move clears before any survey - the same rc→rc
    // rollback the registry-side rule clears, reached through the CLI's
    // operands.
    expect(
      hostStoreFormatRestriction(
        offer({
          version: "1.3.0-rc.1",
          publishedFormats: null,
          storeFormats: pendingSurvey,
          install: {
            source: "local-file",
            version: "1.3.0-rc.4",
            declaredFormats: null,
          },
        }),
      ),
    ).toBeNull();
  });
});

describe("hostStoreFormatRestriction", () => {
  it("never restricts the running version's own row - a catalog row is judged by its version, not by its published formats", () => {
    // The applicability call passes `null` as the declaration on purpose: a
    // catalog row is a signed registry artifact whose version is its
    // identity. Passing the published formats instead would make the running
    // version's own row read as a downgrade - withheld on a pre-floor peer,
    // "Checking chat stores…" while the survey is pending. Both twins here.
    expect(
      hostStoreFormatRestriction(
        offer({
          version: RUNNING_VERSION,
          publishedFormats: { chatDb: 9 },
          installSupportsStoreFloor: false,
        }),
      ),
    ).toBeNull();
    expect(
      hostStoreFormatRestriction(
        offer({
          version: RUNNING_VERSION,
          publishedFormats: { chatDb: 9 },
          storeFormats: {
            chatDb: {
              current: 9,
              onDiskMax: null,
              epicCount: 0,
              survey: "pending",
            },
          },
        }),
      ),
    ).toBeNull();
  });

  it("leaves pre-1.4 peers unrestricted because null means no report", () => {
    expect(
      hostStoreFormatRestriction(offer({ storeFormats: null })),
    ).toBeNull();
  });

  it("keeps an older row disabled while the first survey is pending", () => {
    expect(
      hostStoreFormatRestriction(
        offer({
          storeFormats: {
            chatDb: {
              current: 9,
              onDiskMax: null,
              epicCount: 0,
              survey: "pending",
            },
          },
        }),
      ),
    ).toEqual({
      kind: "pending",
      reason: "Checking agent data stores…",
      detail: null,
      confirmation: null,
    });
  });

  it("clears a same-format rollback while the first survey is still pending - formats settle it before any survey state (Codex)", () => {
    expect(
      hostStoreFormatRestriction(
        offer({
          version: "1.3.0-rc.1",
          publishedFormats: { chatDb: 9 },
          storeFormats: {
            chatDb: {
              current: 9,
              onDiskMax: null,
              epicCount: 0,
              survey: "pending",
            },
          },
        }),
      ),
    ).toBeNull();
  });

  it("keeps an older-format target pending while the first survey is pending - formats cannot excuse it", () => {
    expect(
      hostStoreFormatRestriction(
        offer({
          version: "1.2.0",
          publishedFormats: { chatDb: 8 },
          storeFormats: {
            chatDb: {
              current: 9,
              onDiskMax: null,
              epicCount: 0,
              survey: "pending",
            },
          },
        }),
      ),
    ).toEqual({
      kind: "pending",
      reason: "Checking agent data stores…",
      detail: null,
      confirmation: null,
    });
  });

  it("unlocks an older row after a completed empty survey", () => {
    expect(
      hostStoreFormatRestriction(
        offer({
          storeFormats: {
            chatDb: {
              current: 9,
              onDiskMax: null,
              epicCount: 0,
              survey: "complete",
            },
          },
        }),
      ),
    ).toBeNull();
  });

  it("allows a same-format RC downgrade after a completed survey", () => {
    expect(
      hostStoreFormatRestriction(
        offer({ version: "1.3.0-rc.1", publishedFormats: { chatDb: 9 } }),
      ),
    ).toBeNull();
  });

  it("marks newer on-disk data as blocked and exposes confirmation copy", () => {
    const restriction = hostStoreFormatRestriction(offer({}));
    expect(restriction).toEqual({
      kind: "blocked",
      reason: "Reads agent data store format 8; this device has 9",
      detail:
        "Can't open agent data stores written by a newer host; installing anyway loses access to those agents until a host that reads format 9 is installed.",
      confirmation:
        "This device has agent data stores written in format 9. v1.2.0 reads format 8, so it can't open those agents, and it may fail to start until a host that reads format 9 is installed. Nothing is deleted; a host that reads format 9 opens them again.",
    });
  });

  it("marks an incomplete failed survey as disabled with inspection guidance", () => {
    expect(
      hostStoreFormatRestriction(
        offer({
          storeFormats: {
            chatDb: {
              current: 9,
              onDiskMax: null,
              epicCount: 1,
              survey: "failed",
            },
          },
        }),
      ),
    ).toEqual({
      kind: "failed",
      reason: "Agent data stores couldn't be read",
      detail:
        "This device's agent data stores couldn't be read, so installing this version may lose access to those agents.",
      confirmation:
        "This device's agent data stores couldn't be read, so Traycer can't verify v1.2.0 can open them.",
    });
  });

  it("refuses an older target whose format is unknown", () => {
    expect(
      hostStoreFormatRestriction(
        offer({
          version: "1.3.0",
          runningVersion: "1.3.1",
          publishedFormats: null,
        }),
      ),
    ).toEqual({
      kind: "unknown",
      reason: "Agent data store format not published",
      detail:
        "v1.3.0 doesn't publish which agent data store format it reads, so this device's data can't be verified against it.",
      confirmation:
        "v1.3.0 doesn't publish which agent data store format it reads, so Traycer can't verify it can open this device's agents.",
    });
  });

  it("keeps an unknown target pending until the host's first survey completes", () => {
    expect(
      hostStoreFormatRestriction(
        offer({
          version: "1.3.0",
          runningVersion: "1.3.1",
          publishedFormats: null,
          storeFormats: {
            chatDb: {
              current: 9,
              onDiskMax: null,
              epicCount: 0,
              survey: "pending",
            },
          },
        }),
      ),
    ).toEqual({
      kind: "pending",
      reason: "Checking agent data stores…",
      detail: null,
      confirmation: null,
    });
  });

  it("allows an unknown target after a completed empty survey", () => {
    expect(
      hostStoreFormatRestriction(
        offer({
          version: "1.3.0",
          runningVersion: "1.3.1",
          publishedFormats: null,
          storeFormats: {
            chatDb: {
              current: 9,
              onDiskMax: null,
              epicCount: 0,
              survey: "complete",
            },
          },
        }),
      ),
    ).toBeNull();
  });

  it("uses a published format for a release outside the fixed table", () => {
    expect(
      hostStoreFormatRestriction(
        offer({ version: "1.2.0", publishedFormats: { chatDb: 9 } }),
      ),
    ).toBeNull();
  });

  it("clears a failed survey when the target's own format equals this build's", () => {
    // The rc.4 -> rc.1 case: both stamp chatDb 9, so a walk that failed could
    // not have found anything that changes the answer.
    expect(
      hostStoreFormatRestriction(
        offer({
          version: "1.3.0-rc.1",
          publishedFormats: { chatDb: 9 },
          storeFormats: {
            chatDb: {
              current: 9,
              onDiskMax: null,
              epicCount: 1,
              survey: "failed",
            },
          },
        }),
      ),
    ).toBeNull();
  });

  it("clears a failed survey from the released table too, without a published format", () => {
    // Same as above, but the target's format is resolved from
    // `storeFormatsFromReleasedTable` rather than the catalog's own metadata -
    // the fix must not depend on the registry row carrying `storeFormats`.
    expect(
      hostStoreFormatRestriction(
        offer({
          version: "1.3.0-rc.1",
          publishedFormats: null,
          storeFormats: {
            chatDb: {
              current: 9,
              onDiskMax: null,
              epicCount: 1,
              survey: "failed",
            },
          },
        }),
      ),
    ).toBeNull();
  });

  it("still restricts a failed survey when the unknown target's format cannot clear it", () => {
    // Same shape as "refuses an older target whose format is unknown" above,
    // but with a failed rather than complete survey - the unknown-target
    // branch returns before the failed-survey check runs either way, so the
    // restriction is unchanged by the survey outcome.
    expect(
      hostStoreFormatRestriction(
        offer({
          version: "1.3.0",
          runningVersion: "1.3.1",
          publishedFormats: null,
          storeFormats: {
            chatDb: {
              current: 9,
              onDiskMax: null,
              epicCount: 1,
              survey: "failed",
            },
          },
        }),
      ),
    ).toEqual({
      kind: "unknown",
      reason: "Agent data store format not published",
      detail:
        "v1.3.0 doesn't publish which agent data store format it reads, so this device's data can't be verified against it.",
      confirmation:
        "v1.3.0 doesn't publish which agent data store format it reads, so Traycer can't verify it can open this device's agents.",
    });
  });

  it("clears a failed survey when the target's format is strictly newer than this build's", () => {
    // Pins `>=` rather than `==`: a target that stamps NEWER than the running
    // build can read this build's own chats even less ambiguously than an
    // equal target can.
    expect(
      hostStoreFormatRestriction(
        offer({
          version: "1.3.0-rc.1",
          publishedFormats: { chatDb: 9 },
          storeFormats: {
            chatDb: {
              current: 8,
              onDiskMax: null,
              epicCount: 1,
              survey: "failed",
            },
          },
        }),
      ),
    ).toBeNull();
  });

  it("withholds a downgrade from an install method that predates the store floor", () => {
    expect(
      hostStoreFormatRestriction(offer({ installSupportsStoreFloor: false })),
    ).toEqual({
      kind: "floor-unsupported",
      reason: "Update this host before installing an older version",
      detail:
        "This host is too old to check whether v1.2.0 can open this device's agents, so it can't be downgraded from here. Update the host first; older versions become available once it can check.",
      confirmation: null,
    });
  });

  it("withholds a downgrade from a store-floor-incapable install method even when storeFormats is null", () => {
    // The exact reported case: a status from before @1.4 supplies `null`,
    // which the old code treated as unrestricted.
    const restriction = hostStoreFormatRestriction(
      offer({ installSupportsStoreFloor: false, storeFormats: null }),
    );
    expect(restriction).toEqual({
      kind: "floor-unsupported",
      reason: "Update this host before installing an older version",
      detail:
        "This host is too old to check whether v1.2.0 can open this device's agents, so it can't be downgraded from here. Update the host first; older versions become available once it can check.",
      confirmation: null,
    });
  });

  it("withholds a downgrade from a store-floor-incapable install method even when storeFormats would otherwise clear it", () => {
    // The gate is the peer's capability, not the evidence: this storeFormats
    // shape alone would return null (see "allows an unknown target after a
    // completed empty survey" above).
    const restriction = hostStoreFormatRestriction(
      offer({
        installSupportsStoreFloor: false,
        version: "1.3.0",
        runningVersion: "1.3.1",
        publishedFormats: null,
        storeFormats: {
          chatDb: {
            current: 9,
            onDiskMax: null,
            epicCount: 0,
            survey: "complete",
          },
        },
      }),
    );
    expect(restriction).toEqual({
      kind: "floor-unsupported",
      reason: "Update this host before installing an older version",
      detail:
        "This host is too old to check whether v1.3.0 can open this device's agents, so it can't be downgraded from here. Update the host first; older versions become available once it can check.",
      confirmation: null,
    });
  });

  it("does not withhold an upgrade from a store-floor-incapable install method", () => {
    // Guard against over-blocking: the gate is downgrade-specific, so a
    // target NEWER than runningVersion is untouched.
    expect(
      hostStoreFormatRestriction(
        offer({
          installSupportsStoreFloor: false,
          version: "1.4.0",
          publishedFormats: { chatDb: 9 },
        }),
      ),
    ).toBeNull();
  });
});

function blockedRefusal(
  overrides: Partial<HostUpdateStoreFloorRefusal>,
): HostUpdateStoreFloorRefusal {
  return {
    kind: "blocked",
    reason: "newer-chat-stores",
    targetVersion: "1.2.0",
    targetChatDb: 8,
    onDiskMax: 9,
    epicCount: 2,
    epicIds: ["epic-a", "epic-b"],
    unreadableEpicCount: 0,
    unreadableEpicIds: [],
    ...overrides,
  };
}

describe("describeHostStoreFloorRpcRefusal", () => {
  it("says nothing about unreadable stores when none were unreadable", () => {
    const description = describeHostStoreFloorRpcRefusal(
      blockedRefusal({ unreadableEpicCount: 0, unreadableEpicIds: [] }),
    );
    expect(description).not.toContain("could not be read");
    expect(description).toBe(
      "Can't install 1.2.0: 2 tasks (epic-a, epic-b) use a newer agent data store (format 9; 1.2.0 reads 8). Install a version that can open them instead, or choose Install anyway for v1.2.0 to proceed and lose access to affected agents until one is installed.",
    );
  });

  it("names the proven-newer epics and the unreadable epics separately, with the override guidance last", () => {
    const description = describeHostStoreFloorRpcRefusal(
      blockedRefusal({
        epicCount: 2,
        epicIds: ["epic-a", "epic-b"],
        unreadableEpicCount: 2,
        unreadableEpicIds: ["epic-c", "epic-d"],
      }),
    );
    expect(description).toContain(
      "2 tasks (epic-a, epic-b) use a newer agent data store",
    );
    expect(description).toContain(
      "2 tasks (epic-c, epic-d) could not be read.",
    );
    expect(
      description.indexOf("Install a version that can open them instead"),
    ).toBeGreaterThan(description.indexOf("could not be read."));
  });

  it("truncates the unreadable group with an ellipsis when the count exceeds the id list", () => {
    const unreadableEpicIds = Array.from(
      { length: 10 },
      (_, index) => `epic-${index}`,
    );
    const description = describeHostStoreFloorRpcRefusal(
      blockedRefusal({
        unreadableEpicCount: 14,
        unreadableEpicIds,
      }),
    );
    expect(description).toContain(
      `14 tasks (${unreadableEpicIds.join(", ")}, …) could not be read.`,
    );
  });

  it("uses the singular for exactly one unreadable epic", () => {
    const description = describeHostStoreFloorRpcRefusal(
      blockedRefusal({
        unreadableEpicCount: 1,
        unreadableEpicIds: ["epic-c"],
      }),
    );
    expect(description).toContain("1 task (epic-c) could not be read.");
    expect(description).not.toContain("1 epics");
  });

  it("does not add a second unreadable clause on the indeterminate arm, whose epicIds already ARE the unreadable set", () => {
    const description = describeHostStoreFloorRpcRefusal({
      kind: "indeterminate",
      reason: "unreadable-stores",
      targetVersion: "1.2.0",
      targetChatDb: null,
      onDiskMax: null,
      epicCount: 2,
      epicIds: ["epic-a", "epic-b"],
      unreadableEpicCount: 2,
      unreadableEpicIds: ["epic-a", "epic-b"],
    });
    const occurrences = description.split("could not be read").length - 1;
    expect(occurrences).toBe(1);
  });
});

describe("hostStoreFormatRestrictionFromRpc", () => {
  it("includes the unreadable-stores sentence in the confirmation body when the refusal names unreadable epics", () => {
    const restriction = hostStoreFormatRestrictionFromRpc(
      blockedRefusal({
        unreadableEpicCount: 2,
        unreadableEpicIds: ["epic-c", "epic-d"],
      }),
    );
    expect(restriction.kind).toBe("blocked");
    expect(restriction.confirmation).toContain(
      "2 tasks (epic-c, epic-d) couldn't be read, so Traycer can't verify v1.2.0 can open them.",
    );
    expect(restriction.confirmation).toMatch(
      /Nothing is deleted; a host that reads format 9 opens them again\.$/,
    );
  });

  it("omits the unreadable-stores sentence when the refusal has no unreadable epics", () => {
    const restriction = hostStoreFormatRestrictionFromRpc(
      blockedRefusal({ unreadableEpicCount: 0, unreadableEpicIds: [] }),
    );
    expect(restriction.confirmation).not.toContain("couldn't be read");
    expect(restriction.confirmation).toBe(
      "This device has agent data stores written in format 9. v1.2.0 reads format 8, so it can't open those agents, and it may fail to start until a host that reads format 9 is installed. Nothing is deleted; a host that reads format 9 opens them again.",
    );
  });
});

describe("hostStoreFormatRestriction confirmation (cached host.status path)", () => {
  it("never names unreadable epics, because the cached status has no per-epic list at all", () => {
    const restriction = hostStoreFormatRestriction(offer({}));
    expect(restriction).not.toBeNull();
    // `hostStoreFormatRestriction` always passes `null` for the unreadable
    // group to `newerStoresRestriction` - the cached `host.status` path can
    // only say whether the survey failed, never which epics.
    expect(restriction?.confirmation).not.toContain("couldn't be read, so");
  });
});

describe("the task store half of a row's restriction", () => {
  const RC1 = "1.5.0-rc.1";

  /** A 1.5.0-era host whose chat stores a 1.4.2 target reads without loss. */
  function chatClearOffer(overrides: Partial<HostStoreFormatOffer>) {
    return offer({
      version: "1.4.2",
      publishedFormats: { chatDb: 20 },
      runningVersion: RC1,
      storeFormats: {
        chatDb: {
          current: 20,
          onDiskMax: 20,
          epicCount: 1,
          survey: "complete",
        },
      },
      ...overrides,
    });
  }

  /** The same host with a target that reads an older chat format: a chat restriction. */
  function chatBlockedOffer(overrides: Partial<HostStoreFormatOffer>) {
    return offer({
      version: "1.3.1",
      publishedFormats: { chatDb: 9 },
      runningVersion: RC1,
      storeFormats: {
        chatDb: {
          current: 20,
          onDiskMax: 20,
          epicCount: 1,
          survey: "complete",
        },
      },
      ...overrides,
    });
  }

  describe("hostTaskStoreFloorFacts", () => {
    it("names both formats for a row the running host's disk outruns", () => {
      expect(hostTaskStoreFloorFacts("1.4.2", RC1)).toEqual({
        targetReads: 2,
        onDisk: 4,
      });
    });

    it("is null for a row inside 1.5.0, an unknown host and a staging host", () => {
      expect(hostTaskStoreFloorFacts("1.5.0", RC1)).toBeNull();
      expect(hostTaskStoreFloorFacts("1.4.2", null)).toBeNull();
      expect(
        hostTaskStoreFloorFacts("1.4.2", "1.5.1-staging.3.gabcdef0"),
      ).toBeNull();
      expect(
        hostTaskStoreFloorFacts("1.4.2", "1.4.3-staging.92.g8b2f6ce"),
      ).toBeNull();
    });
  });

  describe("hostVersionRowRestriction", () => {
    it("restricts a 1.4.2 row on a 1.5.0-rc.1 host on its own when the chat stores clear", () => {
      const restriction = hostVersionRowRestriction({
        offer: chatClearOffer({}),
        chatRefusal: null,
        taskStoreRefused: false,
      });

      expect(restriction).toMatchObject({
        kind: "blocked",
        reason: "Reads task store format 2; this device has 4",
      });
      expect(restriction?.confirmation).toContain("local tasks");
      expect(restriction?.confirmation).toContain("Nothing is deleted");
    });

    it("keeps the chat restriction's reason and appends the task sentence to its confirmation", () => {
      const chatOnly = hostStoreFormatRestriction(chatBlockedOffer({}));
      expect(chatOnly?.kind).toBe("blocked");

      const restriction = hostVersionRowRestriction({
        offer: chatBlockedOffer({}),
        chatRefusal: null,
        taskStoreRefused: false,
      });

      expect(restriction?.reason).toBe(chatOnly?.reason);
      expect(restriction?.confirmation).toContain(
        chatOnly?.confirmation ?? "unreachable",
      );
      expect(restriction?.confirmation).toContain(
        "v1.3.1 also reads task store format 2 where this device has 4",
      );
    });

    it("returns pending and floor-unsupported chat restrictions untouched", () => {
      const pendingOffer = chatBlockedOffer({
        storeFormats: {
          chatDb: {
            current: 20,
            onDiskMax: null,
            epicCount: 0,
            survey: "pending",
          },
        },
      });
      const pending = hostStoreFormatRestriction(pendingOffer);
      expect(pending?.kind).toBe("pending");
      expect(
        hostVersionRowRestriction({
          offer: pendingOffer,
          chatRefusal: null,
          taskStoreRefused: false,
        }),
      ).toEqual(pending);

      const unsupportedOffer = chatBlockedOffer({
        installSupportsStoreFloor: false,
      });
      const unsupported = hostStoreFormatRestriction(unsupportedOffer);
      expect(unsupported?.kind).toBe("floor-unsupported");
      expect(
        hostVersionRowRestriction({
          offer: unsupportedOffer,
          chatRefusal: null,
          taskStoreRefused: false,
        }),
      ).toEqual(unsupported);
    });

    it("does not pre-label a row when the running version is unknown or a staging build", () => {
      for (const runningVersion of [null, "1.4.3-staging.92.g8b2f6ce"]) {
        expect(
          hostVersionRowRestriction({
            offer: chatClearOffer({ runningVersion }),
            chatRefusal: null,
            taskStoreRefused: false,
          }),
        ).toBeNull();
      }
    });

    it("restricts a staging host's row in the vaguer wording once the host refused it", () => {
      const restriction = hostVersionRowRestriction({
        offer: chatClearOffer({ runningVersion: "1.4.3-staging.92.g8b2f6ce" }),
        chatRefusal: null,
        taskStoreRefused: true,
      });

      expect(restriction).toMatchObject({
        kind: "blocked",
        reason: "Reads an older task store format than this device has",
      });
      expect(restriction?.confirmation).toContain(
        "task store is in a newer format than v1.4.2 reads",
      );
    });

    it("lets a retained typed chat refusal win and gain the task sentence", () => {
      const restriction = hostVersionRowRestriction({
        offer: chatClearOffer({ version: "1.3.1" }),
        chatRefusal: blockedRefusal({ targetVersion: "1.3.1" }),
        taskStoreRefused: false,
      });

      expect(restriction?.reason).toBe(
        hostStoreFormatRestrictionFromRpc(
          blockedRefusal({ targetVersion: "1.3.1" }),
        ).reason,
      );
      expect(restriction?.confirmation).toContain(
        "v1.3.1 also reads task store format 2 where this device has 4",
      );
    });

    it("leaves rows inside 1.5.0 unrestricted", () => {
      for (const version of ["1.5.0-rc.1", "1.5.0", "1.6.0"]) {
        expect(
          hostVersionRowRestriction({
            offer: chatClearOffer({ version }),
            chatRefusal: null,
            taskStoreRefused: false,
          }),
        ).toBeNull();
      }
    });
  });

  describe("describeHostTaskStoreFloorRefusal", () => {
    it("names both formats and the way through", () => {
      expect(describeHostTaskStoreFloorRefusal("1.4.2", RC1)).toBe(
        "Can't install 1.4.2: it reads task store format 2 and this device has 4, so local tasks won't open and new ones can't be created until a host that reads format 4 is installed again. Nothing is deleted. Install a version that can open it instead, or choose Install anyway for v1.4.2 to proceed.",
      );
    });

    it("falls back to the vague wording when a format cannot be named", () => {
      expect(
        describeHostTaskStoreFloorRefusal("1.4.2", "1.4.3-staging.92.g8b2f6ce"),
      ).toContain("it reads an older task store format than this device has");
    });
  });
});
