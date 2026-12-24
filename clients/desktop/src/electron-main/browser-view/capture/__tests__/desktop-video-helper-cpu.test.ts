import * as os from "node:os";
import { describe, expect, it } from "vitest";
import {
  createCpuShortageReader,
  type CpuTickSnapshot,
} from "../desktop-video-helper-host";

/**
 * The real reader over scripted ticks: each `tick` states the share of the
 * machine that was busy since the last one, out of 100 processor ticks.
 */
function scriptedReader() {
  let ticks: CpuTickSnapshot = { busy: 0, total: 0 };
  let appPercent = 0;
  let appReads = 0;
  const read = createCpuShortageReader(
    () => ticks,
    () => {
      appReads += 1;
      return appPercent;
    },
  );
  return {
    appReads: () => appReads,
    tick: (machinePercent: number, nextAppPercent: number): boolean => {
      ticks = {
        busy: ticks.busy + machinePercent,
        total: ticks.total + 100,
      };
      appPercent = nextAppPercent;
      return read();
    },
  };
}

/**
 * Electron's share of the whole machine for an app using `ofOneCore` percent
 * of one processor core.
 */
function appShare(ofOneCore: number): number {
  return ofOneCore / os.cpus().length;
}

describe("createCpuShortageReader", () => {
  it("reads the app's usage once at creation and on every tick, whatever the tick decides", () => {
    const reader = scriptedReader();
    expect(reader.appReads()).toBe(1);

    // Quiet machine, then an overloaded one: both decided without the app.
    reader.tick(30, 0);
    expect(reader.appReads()).toBe(2);
    reader.tick(90, 0);
    expect(reader.appReads()).toBe(3);
    reader.tick(70, 0);
    expect(reader.appReads()).toBe(4);
  });

  it.each([
    { machine: 85, app: 0, short: true },
    { machine: 59, app: 141, short: false },
    { machine: 60, app: 141, short: true },
    { machine: 60, app: 139, short: false },
    { machine: 84, app: 141, short: true },
    { machine: 84, app: 139, short: false },
  ])(
    "answers $short for a $machine% busy machine with the app at $app% of a core",
    ({ machine, app, short }) => {
      const reader = scriptedReader();

      expect(reader.tick(machine, appShare(app))).toBe(short);
    },
  );
});
