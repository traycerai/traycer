/**
 * The areas the iOS shell reports reach the store the Duo's buttons read: what
 * is covered at the start, and every change after it. The native plugin is
 * faked at the package boundary; the store is gui-app's own.
 */
import { afterEach, describe, expect, it } from "vitest";
import {
  readCoveredAreas,
  setCoveredAreas,
  subscribeToCoveredAreas,
  type CoveredArea,
} from "@traycer-clients/gui-app/src/lib/covered-areas";
import {
  startCoveredAreas,
  type CoveredAreasPluginSlice,
} from "../src/covered-areas";

const CLOCK: CoveredArea = { x: 525, y: 0, width: 144, height: 82 };
const WITH_MUSIC: CoveredArea = { x: 454, y: 0, width: 215, height: 82 };

function nextChange(): Promise<void> {
  return new Promise((resolve) => {
    const stop = subscribeToCoveredAreas(() => {
      stop();
      resolve();
    });
  });
}

afterEach(() => setCoveredAreas([]));

describe("startCoveredAreas", () => {
  it("publishes what is covered at the start and as it changes", async () => {
    const listeners: Parameters<CoveredAreasPluginSlice["addListener"]>[1][] =
      [];
    const first = nextChange();
    startCoveredAreas({
      get: () => Promise.resolve({ areas: [CLOCK] }),
      addListener: (_event, listener) => {
        listeners.push(listener);
        return Promise.resolve({ remove: () => Promise.resolve() });
      },
    });
    await first;
    expect(readCoveredAreas()).toEqual([CLOCK]);

    for (const report of listeners) report({ areas: [WITH_MUSIC] });
    expect(readCoveredAreas()).toEqual([WITH_MUSIC]);
  });
});
