import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  createOutput,
  type Output,
  type ProgressEvent,
  type ProgressInfo,
  type RunnerEvent,
} from "../output";
import type { RuntimeContext } from "../runtime";
import { noopLogger } from "../../logger";

// Each registry attempt emits a heartbeat before its resume offset. Keep the
// same TTY bar across these ticks or each retry freezes another bar on screen.

/**
 * Keep an independent width so renderer changes cannot silently update
 * the expected geometry.
 */
const PROGRESS_BAR_WIDTH = 24;

function makeRuntime(): RuntimeContext {
  return {
    json: false,
    quiet: false,
    noProgress: false,
    noBootstrap: false,
    nonInteractive: false,
    environment: "production",
    logger: noopLogger,
  };
}

function downloadTick(
  message: string,
  percent: number,
  bytes: number,
  totalBytes: number,
): ProgressInfo {
  return {
    stage: "download",
    message,
    percent,
    bytes,
    totalBytes,
    workUnits: null,
  };
}

// Mirror emitRegistryHeartbeat in registry/client.ts. No transfer is measured.
function archiveHeartbeatTick(
  phase: "attempt" | "watchdog" | "backoff",
  message: string,
): ProgressInfo {
  return {
    stage: `registry-archive-${phase}`,
    message,
    percent: null,
    bytes: null,
    totalBytes: null,
    workUnits: null,
  };
}

interface StderrCapture {
  readonly writes: () => string[];
  readonly restore: () => void;
}

function captureStderr(isTty: boolean): StderrCapture {
  const originalIsTty = Object.getOwnPropertyDescriptor(
    process.stderr,
    "isTTY",
  );
  Object.defineProperty(process.stderr, "isTTY", {
    value: isTty,
    configurable: true,
  });
  const spy = vi.spyOn(process.stderr, "write").mockImplementation(() => true);
  return {
    writes: () =>
      spy.mock.calls.map((call) => {
        const chunk = call[0];
        return typeof chunk === "string"
          ? chunk
          : Buffer.from(chunk).toString("utf8");
      }),
    restore: () => {
      spy.mockRestore();
      Object.defineProperty(
        process.stderr,
        "isTTY",
        originalIsTty ?? { value: undefined, configurable: true },
      );
    },
  };
}

interface StdoutCapture {
  readonly lines: () => string[];
  readonly restore: () => void;
}

function captureJsonStdout(): StdoutCapture {
  const spy = vi.spyOn(process.stdout, "write").mockImplementation(() => true);
  return {
    lines: () =>
      spy.mock.calls
        .map((call) => {
          const chunk = call[0];
          return typeof chunk === "string"
            ? chunk
            : Buffer.from(chunk).toString("utf8");
        })
        .join("")
        .split("\n")
        .filter((line) => line.length > 0),
    restore: () => {
      spy.mockRestore();
    },
  };
}

let capture: StderrCapture | null = null;

// Pin colour because dimming the empty rail adds escapes that affect string
// positions. Use the plain rail for geometry unless testing colour.
const originalNoColor = process.env.NO_COLOR;

beforeEach(() => {
  process.env.NO_COLOR = "1";
});

afterEach(() => {
  capture?.restore();
  capture = null;
  if (originalNoColor === undefined) {
    delete process.env.NO_COLOR;
  } else {
    process.env.NO_COLOR = originalNoColor;
  }
});

describe("createOutput human-mode TTY progress bar", () => {
  it("redraws one bar in place when an archive heartbeat arrives between two download ticks", () => {
    capture = captureStderr(true);
    const output = createOutput(makeRuntime());
    output.progress(downloadTick("downloading host 1.5.0", 0, 0, 1000));
    output.progress(
      archiveHeartbeatTick("attempt", "fetching host archive (attempt 1)"),
    );
    output.progress(downloadTick("downloading host 1.5.0", 61, 610, 1000));

    const writes = capture.writes();
    expect(writes.filter((w) => w.includes("\n"))).toEqual([]);
    expect(writes.every((w) => w.startsWith("\r\x1b[2K"))).toBe(true);
    expect(writes[1]).toContain("fetching host archive (attempt 1)");
    expect(writes[1]).toContain("0%");
    // Check the rail because the clear escape itself contains a bracket.
    expect(writes[1]).toContain("─".repeat(PROGRESS_BAR_WIDTH));
    expect(writes[2]).toContain("downloading host 1.5.0");
    expect(writes[2]).toContain("61%");
  });

  it("keeps redrawing the same live bar across watchdog/backoff/attempt retries instead of stacking frozen bars", () => {
    capture = captureStderr(true);
    const output = createOutput(makeRuntime());
    output.progress(downloadTick("downloading host 1.5.0", 0, 0, 1000));
    output.progress(downloadTick("downloading host 1.5.0", 61, 610, 1000));
    output.progress(
      archiveHeartbeatTick(
        "watchdog",
        "fetching host archive stalled; retrying",
      ),
    );
    output.progress(
      archiveHeartbeatTick("backoff", "retrying host archive shortly"),
    );
    output.progress(
      archiveHeartbeatTick("attempt", "fetching host archive (attempt 2)"),
    );
    output.progress(downloadTick("downloading host 1.5.0", 61, 610, 1000));
    output.progress(downloadTick("downloading host 1.5.0", 70, 700, 1000));

    const writes = capture.writes();
    expect(writes.filter((w) => w.includes("\n"))).toEqual([]);
    expect(writes.every((w) => w.startsWith("\r\x1b[2K"))).toBe(true);
    // Heartbeat frames hold the bar at its last real percent - a retry
    // must not rewind the rendered number.
    expect(writes[2]).toContain("fetching host archive stalled; retrying");
    expect(writes[2]).toContain("61%");
    expect(writes[4]).toContain("fetching host archive (attempt 2)");
    expect(writes[4]).toContain("61%");
    expect(writes[6]).toContain("70%");
  });

  it("still finalizes the bar with a newline when a percent-less stage transition follows the download", () => {
    capture = captureStderr(true);
    const output = createOutput(makeRuntime());
    output.progress(downloadTick("downloading host 1.5.0", 100, 1000, 1000));
    output.progress({
      stage: "extract",
      message: "extracting host 1.5.0",
      percent: null,
      bytes: null,
      totalBytes: null,
      workUnits: null,
    });

    const writes = capture.writes();
    expect(writes[1]).toBe("\n");
    expect(writes[2]).toBe("extracting host 1.5.0\n");
  });

  it("prints an archive heartbeat as a discrete line when no bar is on screen yet", () => {
    capture = captureStderr(true);
    const output = createOutput(makeRuntime());
    // download-stage.ts announces the download with a percent-less line;
    // attempt 1's heartbeat fires before any byte progress exists.
    output.progress({
      stage: "download",
      message: "downloading host 1.5.0",
      percent: null,
      bytes: null,
      totalBytes: null,
      workUnits: null,
    });
    output.progress(
      archiveHeartbeatTick("attempt", "fetching host archive (attempt 1)"),
    );

    const writes = capture.writes();
    expect(writes).toEqual([
      "downloading host 1.5.0\n",
      "fetching host archive (attempt 1)\n",
    ]);
  });
});

describe("createOutput progress bar rendering", () => {
  /** The rail's cells, with the frame's clear/label/percent stripped off. */
  function railOf(frame: string): string {
    const match = /([━╸─]+)/.exec(frame);
    return match === null ? "" : match[1];
  }

  it("never prints a byte count, however many bytes the tick carries", () => {
    // Startup byte counts can suggest the command triggered an unexpected
    // download. Omit them from the bar while preserving them for Desktop.
    capture = captureStderr(true);
    const output = createOutput(makeRuntime());
    const tick = downloadTick(
      "downloading host 1.5.0",
      52,
      5_452_595,
      10_485_760,
    );
    expect(tick.bytes).toBe(5_452_595);
    expect(tick.totalBytes).toBe(10_485_760);
    output.progress(tick);

    const frame = capture.writes()[0] ?? "";
    expect(frame).toContain("52%");
    expect(frame).not.toContain("MB");
    expect(frame).not.toContain("KB");
    expect(frame).not.toContain("GB");
    expect(frame).not.toMatch(/\d+(\.\d+)?\s*[KMGT]?B/);
    // And the bytes are still on the wire for Desktop, which reads the JSON
    // stream rather than this rail.
    const jsonCapture = captureJsonStdout();
    try {
      createOutput({ ...makeRuntime(), json: true }).progress(tick);
      const event = JSON.parse(jsonCapture.lines()[0] ?? "{}") as ProgressEvent;
      expect(event.bytes).toBe(5_452_595);
      expect(event.totalBytes).toBe(10_485_760);
    } finally {
      jsonCapture.restore();
    }
  });

  it("holds the rail at a fixed cell count so the percentage column never moves", () => {
    capture = captureStderr(true);
    const output = createOutput(makeRuntime());
    // Producers may send fractions. Keep the percentage column fixed even then.
    for (const percent of [0, 1, 2, 2.5, 17, 42, 61, 99.6, 100]) {
      output.progress(
        downloadTick("downloading host 1.5.0", percent, percent, 100),
      );
    }

    const rails = capture.writes().map(railOf);
    expect(rails).toHaveLength(9);
    for (const rail of rails) {
      expect([...rail]).toHaveLength(PROGRESS_BAR_WIDTH);
    }
    const columns = new Set(capture.writes().map((w) => w.indexOf("%")));
    expect(columns.size).toBe(1);
    // Floored, not rounded: 99.6 reads as 99 beside a rail that is
    // deliberately not full, rather than as a 100% that disagrees with it.
    expect(capture.writes()[3]).toContain("  2%");
    expect(capture.writes()[7]).toContain(" 99%");
    expect(capture.writes()[7]).not.toContain("100%");
    expect(rails[7]).not.toBe("━".repeat(PROGRESS_BAR_WIDTH));
  });

  it("floors the percentage on the non-TTY line too, where there is no rail to hold a column", () => {
    // Avoid long fractional percentages in CI logs.
    capture = captureStderr(false);
    const output = createOutput(makeRuntime());
    output.progress(downloadTick("downloading host 1.5.0", 52.34, 52, 100));

    expect(capture.writes()).toEqual(["downloading host 1.5.0 52%\n"]);
  });

  it("fills by FLOOR with a half-cell leading edge, so it neither overstates a start nor completes early", () => {
    // Whole-cell rounding fills the bar at about 98%. A half-cell edge
    // preserves progress without showing completion early.
    capture = captureStderr(true);
    const output = createOutput(makeRuntime());
    for (const percent of [0, 2, 3, 61, 99, 100]) {
      output.progress(
        downloadTick("downloading host 1.5.0", percent, percent, 100),
      );
    }
    const rails = capture.writes().map(railOf);

    // The first half cell starts at 100 / 48 percent, between 2% and 3%.
    expect(rails[0]).toBe("─".repeat(PROGRESS_BAR_WIDTH));
    expect(rails[1]).toBe("─".repeat(PROGRESS_BAR_WIDTH));
    expect(rails[2]).toBe(`╸${"─".repeat(PROGRESS_BAR_WIDTH - 1)}`);
    expect(rails[3]).toBe(`${"━".repeat(14)}╸${"─".repeat(9)}`);
    expect(rails[4]).toBe(`${"━".repeat(23)}╸`);
    expect(rails[5]).toBe("━".repeat(PROGRESS_BAR_WIDTH));
  });

  it("dims the unfilled rail on a colour-capable TTY and prints it bare under NO_COLOR", () => {
    // The two halves differ by line WEIGHT first, so the bar still reads
    // without colour - which is the whole point of dimming only the empty
    // run. A completed rail closes no sequence it never opened.
    delete process.env.NO_COLOR;
    capture = captureStderr(true);
    const coloured = createOutput(makeRuntime());
    coloured.progress(downloadTick("downloading host 1.5.0", 52, 52, 100));
    coloured.progress(downloadTick("downloading host 1.5.0", 100, 100, 100));
    const colouredWrites = capture.writes();
    expect(colouredWrites[0]).toContain(`\x1b[2m${"─".repeat(12)}\x1b[0m`);
    expect(colouredWrites[1]).not.toContain("\x1b[2m");
    capture.restore();

    process.env.NO_COLOR = "1";
    capture = captureStderr(true);
    const plain = createOutput(makeRuntime());
    plain.progress(downloadTick("downloading host 1.5.0", 52, 52, 100));
    const plainFrame = capture.writes()[0] ?? "";
    expect(plainFrame).not.toContain("\x1b[2m");
    expect(plainFrame).toContain(`${"━".repeat(12)}${"─".repeat(12)}`);
  });
});

describe("createOutput human-mode non-TTY progress", () => {
  it("keeps line-based output with heartbeat lines between decile ticks on a non-TTY stream", () => {
    capture = captureStderr(false);
    const output = createOutput(makeRuntime());
    output.progress(downloadTick("downloading host 1.5.0", 0, 0, 1000));
    output.progress(
      archiveHeartbeatTick("attempt", "fetching host archive (attempt 1)"),
    );
    output.progress(downloadTick("downloading host 1.5.0", 61, 610, 1000));

    const writes = capture.writes();
    expect(writes).toEqual([
      "downloading host 1.5.0 0%\n",
      "fetching host archive (attempt 1)\n",
      "downloading host 1.5.0 61%\n",
    ]);
  });
});

// Desktop reads NDJSON. During extraction only the archive entry count in
// workUnits advances. Dropping it can make a healthy install look stalled
// and trigger a retry prompt.
describe("createOutput JSON-mode progress", () => {
  function jsonRuntime(): RuntimeContext {
    return { ...makeRuntime(), json: true };
  }

  function extractHeartbeat(workUnits: number | null): ProgressInfo {
    return {
      stage: "extract",
      message: "extracting host 1.5.0",
      percent: null,
      bytes: null,
      totalBytes: null,
      workUnits,
    };
  }

  function captureEvents(run: (output: Output) => void): ProgressEvent[] {
    const spy = vi
      .spyOn(process.stdout, "write")
      .mockImplementation(() => true);
    try {
      run(createOutput(jsonRuntime()));
      return spy.mock.calls.map(
        (call) => JSON.parse(String(call[0])) as ProgressEvent,
      );
    } finally {
      spy.mockRestore();
    }
  }

  it("carries the producer's rising work-unit count onto the wire", () => {
    const events = captureEvents((output) => {
      output.progress(extractHeartbeat(1));
      output.progress(extractHeartbeat(47));
    });

    expect(events.map((event) => event.workUnits)).toEqual([1, 47]);
    expect(events[0].stage).toEqual(events[1].stage);
    expect(events[0].percent).toEqual(events[1].percent);
    expect(events[0].bytes).toEqual(events[1].bytes);
  });

  it("still reports null for a stage with no discrete unit to count", () => {
    const events = captureEvents((output) => {
      output.progress(downloadTick("downloading host 1.5.0", 61, 610, 1000));
    });

    // Invented counts would signal progress on stages with no units.
    expect(events[0].workUnits).toBeNull();
  });
});

describe("createOutput error rendering", () => {
  const errorMessage =
    "host update: Traycer's data folder was moved to /old/data, so host 2.0.0 cannot be installed there; this Traycer needs host 3.0.0 or newer. Nothing was transferred.";
  const nextStep = "Run `traycer data migrate` before updating this host.";
  const details = { installedVersion: "1.0.0", targetVersion: "2.0.0" };

  it("prints the message and next-step text verbatim on a TTY without the code suffix", () => {
    capture = captureStderr(true);
    createOutput(makeRuntime()).emitError(
      "E_HOST_UPDATE_NOT_NEWER",
      `${errorMessage}\n${nextStep}`,
      details,
    );

    expect(capture.writes()).toEqual([`error: ${errorMessage}\n${nextStep}\n`]);
  });

  it("keeps the data-moved error line and code suffix on non-TTY stderr", () => {
    capture = captureStderr(false);
    createOutput(makeRuntime()).emitError(
      "E_HOST_UPDATE_NOT_NEWER",
      errorMessage,
      details,
    );

    expect(capture.writes()).toEqual([
      `error: ${errorMessage} [code=E_HOST_UPDATE_NOT_NEWER]\n`,
    ]);
  });

  it("keeps the structured JSON error code, message, and details", () => {
    const stdout = captureJsonStdout();
    try {
      createOutput({ ...makeRuntime(), json: true }).emitError(
        "E_HOST_UPDATE_NOT_NEWER",
        `${errorMessage}\n${nextStep}`,
        details,
      );

      const event = JSON.parse(stdout.lines()[0] ?? "{}") as RunnerEvent;
      const { timestamp, ...normalizedEvent } = event;
      expect(timestamp).toEqual(expect.any(String));
      expect(normalizedEvent).toEqual({
        type: "result",
        status: "error",
        error: {
          code: "E_HOST_UPDATE_NOT_NEWER",
          message: `${errorMessage}\n${nextStep}`,
          details,
        },
      });
    } finally {
      stdout.restore();
    }
  });
});
