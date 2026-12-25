import { afterEach, describe, expect, it } from "vitest";
import { DEFAULT_MAX_LIVE_EPICS } from "@/stores/replica-memory/budget-limits";
import {
  DESKTOP_RETENTION_PROFILE,
  MOBILE_RETENTION_PROFILE,
  getRetentionProfile,
  setRetentionProfile,
} from "@/stores/replica-memory/retention-profile";
import {
  MAX_RETAINED_TOP_LEVEL_SURFACES,
  retainedTopLevelSurfaceKeys,
} from "@/stores/tabs/top-level-surface-retention";
import { DEFAULT_MAX_WARM_CHAT_SESSIONS } from "@/stores/chats/session-registry";
import { MAX_LINGERING_PLAIN_TERMINALS } from "@/stores/terminals/terminal-session-registry";

// Every consumer of the active profile reads `getRetentionProfile()` lazily,
// so a test that switches it must restore the desktop profile afterward or
// leak the switch into an unrelated suite sharing this module's singleton.
afterEach(() => {
  setRetentionProfile(DESKTOP_RETENTION_PROFILE);
});

describe("RetentionProfile", () => {
  it("the desktop profile matches every plane's own exported constant", () => {
    // Each plane still names its own constant (`MAX_RETAINED_TOP_LEVEL_SURFACES`,
    // `DEFAULT_MAX_LIVE_EPICS`, `DEFAULT_MAX_WARM_CHAT_SESSIONS`,
    // `MAX_LINGERING_PLAIN_TERMINALS`) for its own suites and doc comments to
    // cite; those constants are now defined FROM the desktop profile, not the
    // other way around, so this pins that the binding still agrees.
    expect(DESKTOP_RETENTION_PROFILE.retainedTopLevelSurfaces).toBe(
      MAX_RETAINED_TOP_LEVEL_SURFACES,
    );
    expect(DESKTOP_RETENTION_PROFILE.maxLiveEpics).toBe(DEFAULT_MAX_LIVE_EPICS);
    expect(DESKTOP_RETENTION_PROFILE.maxWarmChatSessions).toBe(
      DEFAULT_MAX_WARM_CHAT_SESSIONS,
    );
    expect(DESKTOP_RETENTION_PROFILE.maxLingeringPlainTerminals).toBe(
      MAX_LINGERING_PLAIN_TERMINALS,
    );
  });

  it("the mobile profile is no larger than desktop, and smaller in what it can shed", () => {
    expect(MOBILE_RETENTION_PROFILE.maxLiveEpics).toBeLessThan(
      DESKTOP_RETENTION_PROFILE.maxLiveEpics,
    );
    expect(
      MOBILE_RETENTION_PROFILE.retainedTopLevelSurfaces,
    ).toBeLessThanOrEqual(DESKTOP_RETENTION_PROFILE.retainedTopLevelSurfaces);
    expect(MOBILE_RETENTION_PROFILE.maxDraftRetainedSurfaces).toBeLessThan(
      DESKTOP_RETENTION_PROFILE.maxDraftRetainedSurfaces,
    );
    expect(MOBILE_RETENTION_PROFILE.maxWarmChatSessions).toBeLessThan(
      DESKTOP_RETENTION_PROFILE.maxWarmChatSessions,
    );
    expect(MOBILE_RETENTION_PROFILE.maxLingeringPlainTerminals).toBeLessThan(
      DESKTOP_RETENTION_PROFILE.maxLingeringPlainTerminals,
    );
    expect(MOBILE_RETENTION_PROFILE.transcriptImageCacheBytes).toBeLessThan(
      DESKTOP_RETENTION_PROFILE.transcriptImageCacheBytes,
    );
    expect(MOBILE_RETENTION_PROFILE.maxDiffHighlightWorkers).toBeLessThan(
      DESKTOP_RETENTION_PROFILE.maxDiffHighlightWorkers,
    );
    expect(MOBILE_RETENTION_PROFILE.diffWorkerPoolIdleMs).toBeLessThan(
      DESKTOP_RETENTION_PROFILE.diffWorkerPoolIdleMs,
    );
  });

  it("gives the phone a single highlighter isolate and the shorter idle window", () => {
    // One, not "fewer": a phone-layout shell shows a single diff at a time, so
    // the parallelism extra isolates buy has nothing to spend itself on, and
    // each one costs an Oniguruma WASM engine plus every grammar it loads.
    expect(MOBILE_RETENTION_PROFILE.maxDiffHighlightWorkers).toBe(1);
    // Both shells give their isolates back once no diff has been on screen
    // for a while; desktop waits five minutes, because a rebuild costs a WASM
    // engine and a grammar re-resolve per isolate and a desktop renderer has
    // the headroom to wait out a user switching between diffs.
    expect(MOBILE_RETENTION_PROFILE.diffWorkerPoolIdleMs).toBe(45_000);
    expect(DESKTOP_RETENTION_PROFILE.diffWorkerPoolIdleMs).toBe(5 * 60_000);
  });

  it("keeps the live-epic cap above the retained-surface count on mobile too", () => {
    // The live-epic cap stays ABOVE the surface-retention window on purpose: a
    // surface past its retention window drops its DOM but its session stays
    // warm, so re-entering re-mounts against a live replica instead of a cold
    // open. Pinning this on mobile too, not just desktop, is the point - a
    // profile that inverted the two on the tightest budget would silently
    // defeat the ratio the doc comment on `RetentionProfile` describes.
    expect(MOBILE_RETENTION_PROFILE.maxLiveEpics).toBeGreaterThan(
      MOBILE_RETENTION_PROFILE.retainedTopLevelSurfaces,
    );
  });

  it("adds base window and draft allowance to maxLiveEpics on desktop so any draft in the last maxLiveEpics tabs keeps its screen", () => {
    expect(
      DESKTOP_RETENTION_PROFILE.retainedTopLevelSurfaces +
        DESKTOP_RETENTION_PROFILE.maxDraftRetainedSurfaces,
    ).toBe(DESKTOP_RETENTION_PROFILE.maxLiveEpics);

    const lastMaxLive = Array.from(
      { length: DESKTOP_RETENTION_PROFILE.maxLiveEpics },
      (_, index) => `tab-${String(index)}`,
    );
    const active = lastMaxLive.slice(-1);
    const recency = lastMaxLive.slice(0, -1).reverse();
    const oldestNonBase = lastMaxLive.slice(
      0,
      DESKTOP_RETENTION_PROFILE.maxLiveEpics -
        DESKTOP_RETENTION_PROFILE.retainedTopLevelSurfaces,
    );

    const retained = retainedTopLevelSurfaceKeys(lastMaxLive, active, recency, {
      draftKeys: oldestNonBase,
      mountedKeys: new Set(lastMaxLive),
    });

    expect(retained).toEqual(lastMaxLive);
  });

  it("owns the unknown-activity cap grace in each shell profile", () => {
    expect(DESKTOP_RETENTION_PROFILE.unknownActivityCapGraceMs).toBe(60_000);
    expect(MOBILE_RETENTION_PROFILE.unknownActivityCapGraceMs).toBeGreaterThan(
      0,
    );
  });

  it("getRetentionProfile reflects a profile switched at runtime", () => {
    expect(getRetentionProfile()).toBe(DESKTOP_RETENTION_PROFILE);

    setRetentionProfile(MOBILE_RETENTION_PROFILE);

    expect(getRetentionProfile()).toBe(MOBILE_RETENTION_PROFILE);
  });
});

describe("retainedTopLevelSurfaceKeys honours the active profile", () => {
  it("keeps a mounted draft tab past the cap on desktop and not on mobile", () => {
    const available = ["0", "1", "2"];
    const recency = ["2", "1", "0"];
    const retain = (): ReadonlyArray<string> =>
      retainedTopLevelSurfaceKeys(available, ["2"], recency, {
        draftKeys: ["0"],
        mountedKeys: new Set(available),
      });

    expect(retain()).toEqual(["0", "1", "2"]);

    setRetentionProfile(MOBILE_RETENTION_PROFILE);
    expect(retain()).toEqual(["1", "2"]);
  });
});
