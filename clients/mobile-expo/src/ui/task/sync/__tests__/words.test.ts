import type { RefusedChange } from "@traycer/protocol/host/epic/refused-changes";
import { describe, expect, it } from "vitest";
import { asksToLook, syncWords, type SyncSignals } from "../words";

// Expected words are those of the desktop's `epic-connection-pill.tsx`, but
// where Lab says changes cannot be saved in place of staying in the window.
const CALM: SyncSignals = {
  state: "synced",
  downTooLong: false,
  refusedChanges: [],
  outboundBlocked: false,
  artifacts: { kind: "calm" },
  durability: null,
  backup: null,
  updatesDelayed: false,
  presence: null,
  presenceMayLead: true,
};

const say = (signals: Partial<SyncSignals>) =>
  syncWords({ ...CALM, ...signals });

const REFUSED: RefusedChange = { id: "1", name: "Plan", commentText: null };
const REFUSED_SENTENCE =
  "Your change to “Plan” was refused and has not been saved.";
const BLOCKED_SENTENCE = "Some changes were refused and could not be saved.";
const DELAYED_SENTENCE = "Live updates delayed — checking periodically.";

const retrying: SyncSignals["artifacts"] = {
  kind: "retrying",
  title: "1 new artifact waiting",
  sentence: "Artifacts waiting.",
  description: "Waiting.",
};
const stopped: SyncSignals["artifacts"] = { ...retrying, kind: "stopped" };

describe("syncWords", () => {
  it.each<[SyncSignals["state"], string, string]>([
    ["synced", "steady", "All changes synced"],
    ["syncing", "activity", "Saving changes"],
    ["hostPending", "activity", "Saving changes"],
    ["reloading", "activity", "Loading the task again"],
    ["storedLocally", "steady", "Saved. Not synced yet."],
    ["connected", "activity", "Connected"],
  ])("says %s quietly", (state, severity, text) => {
    expect(say({ state })).toEqual({
      severity,
      text,
      details: [],
      announcement: null,
    });
  });

  it.each<[SyncSignals["state"], string, string, string]>([
    [
      "offlineWithHostPending",
      "warning",
      "Offline — changes pending",
      "Offline. Pending changes are still being processed on the host serving this task; keep that host running.",
    ],
    [
      "offlineChangesSavedLocally",
      "warning",
      "Offline — changes saved",
      "Offline. Your changes are saved and sync when the connection is back.",
    ],
    [
      "offline",
      "danger",
      "Offline",
      "Disconnected. Changes can’t be saved until it reconnects.",
    ],
  ])("announces %s", (state, severity, text, sentence) => {
    expect(say({ state })).toEqual({
      severity,
      text,
      details: [sentence],
      announcement: sentence,
    });
  });

  it("marks new edits that are not backed up as a danger, and announces it", () => {
    const words = say({ state: "unprotected" });
    expect(words).toMatchObject({
      severity: "danger",
      text: "Offline — new edits not backed up",
    });
    expect(words.announcement).not.toBeNull();
  });

  it.each<[SyncSignals["state"], string]>([
    ["connecting", "Connecting"],
    ["reconnecting", "Reconnecting"],
  ])("announces %s only once it has lasted", (state, word) => {
    expect(say({ state })).toEqual({
      severity: "warning",
      text: `${word}…`,
      details: [`${word} to server`],
      announcement: null,
    });
    const still = `Still ${word.toLowerCase()}. This keeps retrying on its own. Changes can’t be saved until then.`;
    expect(say({ state, downTooLong: true })).toEqual({
      severity: "warning",
      text: `Still ${word.toLowerCase()}…`,
      details: [still],
      announcement: still,
    });
  });

  it("leads with a refused change over a warning, and keeps the rest", () => {
    expect(say({ state: "reconnecting", refusedChanges: [REFUSED] })).toEqual({
      severity: "danger",
      text: "Change not saved",
      details: [REFUSED_SENTENCE, "Reconnecting to server"],
      announcement: `${REFUSED_SENTENCE} Reconnecting to server`,
    });
  });

  it("gives a tie to the connection, then to the refused change", () => {
    expect(say({ state: "offline", refusedChanges: [REFUSED] }).text).toBe(
      "Offline",
    );
    expect(say({ refusedChanges: [REFUSED], outboundBlocked: true })).toEqual(
      expect.objectContaining({
        text: "Change not saved",
        details: [REFUSED_SENTENCE, BLOCKED_SENTENCE],
      }),
    );
  });

  it("ranks artifacts, durability, backup, delayed updates and presence in that order", () => {
    const words = say({
      artifacts: stopped,
      durability: { severity: "warning", sentence: "Sync paused" },
      backup: { severity: "warning", sentence: "Agent backup behind" },
      updatesDelayed: true,
      presence: "stream-down",
    });
    expect(words.text).toBe("Artifacts waiting.");
    expect(words.details).toEqual([
      "Sync paused",
      "Agent backup behind",
      DELAYED_SENTENCE,
      "Live agent activity is unavailable. Agent status may be stale or unknown until it reconnects.",
    ]);
  });

  it("says what artifacts wait for in place of the plain saving line", () => {
    expect(say({ state: "syncing", artifacts: retrying })).toEqual({
      severity: "activity",
      text: "Artifacts waiting.",
      details: [],
      announcement: null,
    });
    // A labelled connection line is not the plain one.
    expect(say({ state: "connected", artifacts: retrying }).text).toBe(
      "Connected",
    );
    expect(
      say({
        state: "syncing",
        backup: { severity: "activity", sentence: "Backing up agents" },
      }).text,
    ).toBe("Saving changes");
  });

  it("keeps a calm durability line in the details, and no other calm one", () => {
    expect(
      say({
        state: "connected",
        artifacts: retrying,
        durability: { severity: "steady", sentence: "Saved copy" },
      }),
    ).toMatchObject({ text: "Connected", details: ["Saved copy"] });
  });

  it("leads with stale agent status only where presence may lead", () => {
    expect(say({ presence: "stream-down" }).text).toBe(
      "Agent status may be stale",
    );
    expect(say({ presence: "cloud-down" }).text).toBe(
      "Remote agent status unavailable",
    );
    const held = say({ presence: "stream-down", presenceMayLead: false });
    expect(held).toMatchObject({
      severity: "steady",
      text: "All changes synced",
      announcement: null,
    });
    expect(held.details).toHaveLength(1);
  });

  it("announces another source's warning, not its activity", () => {
    expect(say({ updatesDelayed: true }).announcement).toBe(DELAYED_SENTENCE);
    expect(
      say({ backup: { severity: "activity", sentence: "Backing up agents" } })
        .announcement,
    ).toBeNull();
  });
});

describe("asksToLook", () => {
  it("is true from a warning up", () => {
    expect(
      (["steady", "activity", "warning", "danger"] as const).map(asksToLook),
    ).toEqual([false, false, true, true]);
  });
});
