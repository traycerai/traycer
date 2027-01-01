import {
  appendFile,
  mkdtemp,
  open,
  rename,
  rm,
  stat,
  writeFile,
  utimes,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  readHostPidMetadata: vi.fn(),
  pidPath: "",
  logPath: "",
}));

vi.mock("../pid-metadata", () => ({
  readHostPidMetadata: mocks.readHostPidMetadata,
}));

vi.mock("../../store/paths", () => ({
  bootstrapLogPath: () => mocks.logPath,
  hostPidMetadataPath: () => mocks.pidPath,
}));

const {
  captureLogFileBaseline,
  capturePidMetadataBaseline,
  resolvePostBaselineReadOffset,
  readPostBaselineLogText,
  readPostBaselineMarkers,
  hasPostBaselinePidMetadata,
  collectSpawnEvidence,
  parseBootstrapMarkersFromText,
  findPostBaselineStartingMarker,
  findPostBaselineTerminalMarker,
  createPostBaselineMarkerReader,
  setSpawnEvidenceFileDepsForTests,
} = await import("../spawn-evidence");

const { parseBootstrapLogLine } = await import("../bootstrap-log");

function pidMeta(pid: number) {
  return {
    pid,
    hostId: "host-test",
    version: "1.0.0",
    websocketUrl: "ws://127.0.0.1:7100/rpc",
    startedAt: "2026-01-01T00:00:00.000Z",
  };
}

describe("spawn-evidence substrate", () => {
  let root = "";

  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), "spawn-evidence-"));
    mocks.logPath = join(root, "host.log");
    mocks.pidPath = join(root, "pid.json");
    mocks.readHostPidMetadata.mockReset();
    mocks.readHostPidMetadata.mockResolvedValue(null);
    setSpawnEvidenceFileDepsForTests(null);
  });

  afterEach(async () => {
    setSpawnEvidenceFileDepsForTests(null);
    await rm(root, { recursive: true, force: true });
  });

  describe("file-identity-aware log baseline (rotation interleaving)", () => {
    it("detects starting at offset 0 of a rotated/fresh file as post-baseline", async () => {
      const stale =
        "[2026-01-01T00:00:00.000Z] phase=starting shell=/bin/sh\n" +
        "x".repeat(200);
      await writeFile(mocks.logPath, stale, "utf8");
      const baseline = await captureLogFileBaseline(mocks.logPath);
      expect(baseline.exists).toBe(true);
      expect(baseline.size).toBeGreaterThan(100);

      // Simulate rotation by rewriting a shorter log.
      const fresh =
        "[2026-01-01T00:01:00.000Z] phase=starting shell=/bin/sh attempt=a1 supervisorPid=99\n";
      await writeFile(mocks.logPath, fresh, "utf8");

      const offset = await resolvePostBaselineReadOffset(baseline);
      expect(offset).toBe(0);

      const text = await readPostBaselineLogText(baseline);
      expect(text).toContain("phase=starting");
      const markers = await readPostBaselineMarkers(baseline);
      expect(findPostBaselineStartingMarker(markers)?.phase).toBe("starting");
    });

    it("reads only the post-baseline slice when the same file grows in place", async () => {
      const prefix =
        "[2026-01-01T00:00:00.000Z] phase=starting shell=/old\n" +
        "[2026-01-01T00:00:01.000Z] phase=exited code=0\n";
      await writeFile(mocks.logPath, prefix, "utf8");
      const baseline = await captureLogFileBaseline(mocks.logPath);

      const suffix =
        "[2026-01-01T00:01:00.000Z] phase=starting shell=/new attempt=a2 supervisorPid=42\n";
      await writeFile(mocks.logPath, prefix + suffix, "utf8");

      const offset = await resolvePostBaselineReadOffset(baseline);
      expect(offset).toBe(baseline.size);

      const text = await readPostBaselineLogText(baseline);
      expect(text).toBe(suffix);

      const markers = await readPostBaselineMarkers(baseline);
      expect(markers).toHaveLength(1);
      expect(markers[0]?.phase).toBe("starting");
      expect(markers[0]?.fields.attempt).toBe("a2");
    });

    it("reads a newly created log from zero when baseline file was missing", async () => {
      const baseline = await captureLogFileBaseline(mocks.logPath);
      expect(baseline.exists).toBe(false);

      await writeFile(
        mocks.logPath,
        "[2026-01-01T00:00:00.000Z] phase=starting shell=/bin/sh\n",
        "utf8",
      );
      expect(await resolvePostBaselineReadOffset(baseline)).toBe(0);
      const markers = await readPostBaselineMarkers(baseline);
      expect(findPostBaselineStartingMarker(markers)).not.toBeNull();
    });

    it("revalidates opened-file identity when rotation happens after path stat but before open", async () => {
      const stale = "x".repeat(512);
      await writeFile(mocks.logPath, stale, "utf8");
      const baseline = await captureLogFileBaseline(mocks.logPath);
      const rotatedPath = join(root, "host.log.1");
      const fresh =
        "[2026-01-01T00:01:00.000Z] phase=starting attempt=new supervisorPid=44\n";

      setSpawnEvidenceFileDepsForTests({
        openRead: async (path) => {
          await rename(path, rotatedPath);
          await writeFile(path, fresh, "utf8");
          return open(path, "r");
        },
      });

      // The old inode was larger. A path-stat offset reused after rotation
      // would skip this marker; fstat on the opened replacement resets to 0.
      expect(await readPostBaselineLogText(baseline)).toBe(fresh);
    });

    it("resets its incremental cursor when the same inode shrinks", async () => {
      const prefix = "x".repeat(100);
      await writeFile(mocks.logPath, prefix, "utf8");
      const baseline = await captureLogFileBaseline(mocks.logPath);
      const reader = createPostBaselineMarkerReader(baseline);
      const first =
        "[2026-01-01T00:01:00.000Z] phase=starting attempt=a supervisorPid=1\n";
      await writeFile(
        mocks.logPath,
        `${prefix}${first}${"y".repeat(300)}`,
        "utf8",
      );
      expect((await reader.read())[0]?.fields.attempt).toBe("a");

      // Rewriting the file in place preserves its inode but leaves its new
      // marker below the previous cursor. Resuming at the old baseline (or
      // cursor) would skip the start of this replacement content.
      const second =
        "[2026-01-01T00:02:00.000Z] phase=failed-to-spawn attempt=b supervisorPid=2\n";
      await writeFile(mocks.logPath, `${second}${"z".repeat(120)}`, "utf8");

      const markers = await reader.read();
      expect(markers).toHaveLength(1);
      expect(markers[0]?.phase).toBe("failed-to-spawn");
      expect(markers[0]?.fields.attempt).toBe("b");
    });
  });

  describe("pid metadata baseline (stale presence is not evidence)", () => {
    it("rejects pre-baseline pid.json presence alone", async () => {
      await writeFile(mocks.pidPath, JSON.stringify(pidMeta(401)), "utf8");
      mocks.readHostPidMetadata.mockResolvedValue(pidMeta(401));
      const baseline = await capturePidMetadataBaseline(
        mocks.pidPath,
        "production",
      );
      expect(baseline.exists).toBe(true);
      expect(baseline.pid).toBe(401);

      const result = await hasPostBaselinePidMetadata(baseline, "production");
      expect(result.evidence).toBe(false);
    });

    it("accepts mtime advance + pid change as evidence", async () => {
      await writeFile(mocks.pidPath, JSON.stringify(pidMeta(401)), "utf8");
      mocks.readHostPidMetadata.mockResolvedValue(pidMeta(401));
      const baseline = await capturePidMetadataBaseline(
        mocks.pidPath,
        "production",
      );

      // Ensure mtime advances past baseline (some FS have 1s resolution).
      const later = new Date(Date.now() + 2_000);
      await writeFile(mocks.pidPath, JSON.stringify(pidMeta(902)), "utf8");
      await utimes(mocks.pidPath, later, later);
      mocks.readHostPidMetadata.mockResolvedValue(pidMeta(902));

      const result = await hasPostBaselinePidMetadata(baseline, "production");
      expect(result.evidence).toBe(true);
      expect(result.metadata?.pid).toBe(902);

      const info = await stat(mocks.pidPath);
      expect(info.mtimeMs).toBeGreaterThan(baseline.mtimeMs ?? 0);
    });

    it("accepts any well-formed pid.json when baseline was missing", async () => {
      const baseline = await capturePidMetadataBaseline(
        mocks.pidPath,
        "production",
      );
      expect(baseline.exists).toBe(false);

      await writeFile(mocks.pidPath, JSON.stringify(pidMeta(555)), "utf8");
      mocks.readHostPidMetadata.mockResolvedValue(pidMeta(555));

      const result = await hasPostBaselinePidMetadata(baseline, "production");
      expect(result.evidence).toBe(true);
    });

    it("does not count mtime advance alone when pid is unchanged", async () => {
      await writeFile(mocks.pidPath, JSON.stringify(pidMeta(401)), "utf8");
      mocks.readHostPidMetadata.mockResolvedValue(pidMeta(401));
      const baseline = await capturePidMetadataBaseline(
        mocks.pidPath,
        "production",
      );

      const later = new Date(Date.now() + 2_000);
      await writeFile(
        mocks.pidPath,
        JSON.stringify({ ...pidMeta(401), version: "1.0.1" }),
        "utf8",
      );
      await utimes(mocks.pidPath, later, later);
      mocks.readHostPidMetadata.mockResolvedValue({
        ...pidMeta(401),
        version: "1.0.1",
      });

      const result = await hasPostBaselinePidMetadata(baseline, "production");
      expect(result.evidence).toBe(false);
    });

    it("requires mtime advance when the baseline file exists but its pid was unreadable", async () => {
      await writeFile(mocks.pidPath, "not-json", "utf8");
      const baseline = await capturePidMetadataBaseline(
        mocks.pidPath,
        "production",
      );
      expect(baseline.exists).toBe(true);
      expect(baseline.pid).toBeNull();

      // A valid pid appearing without an mtime change is still not a spawn.
      mocks.readHostPidMetadata.mockResolvedValue(pidMeta(777));
      const unchanged = await hasPostBaselinePidMetadata(
        baseline,
        "production",
      );
      expect(unchanged.evidence).toBe(false);

      const later = new Date(Date.now() + 2_000);
      await writeFile(mocks.pidPath, JSON.stringify(pidMeta(777)), "utf8");
      await utimes(mocks.pidPath, later, later);
      const advanced = await hasPostBaselinePidMetadata(baseline, "production");
      expect(advanced.evidence).toBe(true);
    });
  });

  describe("marker format additivity", () => {
    it("parseBootstrapLogLine keeps known fields when attempt + supervisorPid are present", () => {
      const line =
        '[2026-01-01T00:00:00.000Z] phase=starting shell=/bin/zsh args=["-lc","host"] bundle=/opt/host code=0 attempt=attempt-uuid supervisorPid=12345';
      const parsed = parseBootstrapLogLine(line);
      expect(parsed?.phase).toBe("starting");
      expect(parsed?.fields.shell).toBe("/bin/zsh");
      expect(parsed?.fields.bundle).toBe("/opt/host");
      expect(parsed?.fields.code).toBe("0");
      expect(parsed?.fields.attempt).toBe("attempt-uuid");
      expect(parsed?.fields.supervisorPid).toBe("12345");
    });

    it("old-style readers that only project known keys still work on new markers", () => {
      const line =
        "[2026-01-01T00:00:00.000Z] phase=crashed error=boom attempt=a1 supervisorPid=9";
      const parsed = parseBootstrapLogLine(line);
      expect(parsed).not.toBeNull();

      // Simulate a pre-Finding-F consumer that only knows phase + error.
      const legacyView = {
        phase: parsed!.phase,
        error: parsed!.fields.error,
      };
      expect(legacyView).toEqual({ phase: "crashed", error: "boom" });
    });

    it("tolerates crash-diagnostic fields while still extracting known keys", () => {
      // Status, spawn checks and the GUI rely on phase and code remaining
      // readable when diagnostic fields are added.
      const line =
        '[2026-01-01T00:00:00.000Z] phase=crashed code=3221226505 exitMeaning="0xC0000409 STATUS_STACK_BUFFER_OVERRUN" report=report.2026.json stderrTail="FATAL ERROR:\\nheap OOM" attempt=a1 supervisorPid=9';
      const parsed = parseBootstrapLogLine(line);
      expect(parsed?.phase).toBe("crashed");
      expect(parsed?.fields.code).toBe("3221226505");
      expect(parsed?.fields.exitMeaning).toContain("0xC0000409");
      expect(parsed?.fields.report).toBe("report.2026.json");
      expect(parsed?.fields.stderrTail).toBe("FATAL ERROR:\\nheap OOM");

      // host-status formatPhaseDetail projection (code/signal/error only).
      const hostStatusView = {
        phase: parsed!.phase,
        code: parsed!.fields.code,
        signal: parsed!.fields.signal,
        error: parsed!.fields.error,
      };
      expect(hostStatusView).toEqual({
        phase: "crashed",
        code: "3221226505",
        signal: undefined,
        error: undefined,
      });

      // bootstrap-attempt-summary-style projection (phase + code for describeOutcome).
      const attemptSummaryView = {
        phase: parsed!.phase,
        code: parsed!.fields.code ?? "?",
      };
      expect(attemptSummaryView).toEqual({
        phase: "crashed",
        code: "3221226505",
      });

      // spawn-evidence terminal reason still names the phase.
      expect(parsed!.phase).toBe("crashed");
    });

    it("parseBootstrapMarkersFromText and find helpers pick starting / terminal", () => {
      const text = [
        "[2026-01-01T00:00:00.000Z] phase=starting attempt=a supervisorPid=1",
        "[2026-01-01T00:00:01.000Z] phase=failed-to-spawn error=ENOENT attempt=a supervisorPid=1",
        "raw non-marker line",
        "",
      ].join("\n");
      const markers = parseBootstrapMarkersFromText(text);
      expect(markers).toHaveLength(2);
      expect(findPostBaselineStartingMarker(markers)?.phase).toBe("starting");
      expect(findPostBaselineTerminalMarker(markers)?.phase).toBe(
        "failed-to-spawn",
      );
    });
  });

  // Literal `writer=supervisor` throughout rather than the exported
  // constant: these fixtures stand in for bytes already on disk, and a test
  // written against the constant would follow a rename that silently broke
  // every log written before it.
  describe("writer identity across incremental reads", () => {
    it("rejects a marker-shaped burst without losing the stamped marker", async () => {
      const baseline = await captureLogFileBaseline(mocks.logPath);
      const reader = createPostBaselineMarkerReader(baseline);

      await appendFile(
        mocks.logPath,
        "[2026-01-01T00:00:00.000Z] phase=crashed code=134 writer=supervisor\n",
      );
      expect(await reader.read()).toHaveLength(1);

      // Filter untrusted output before the cap so a burst cannot evict
      // the real marker.
      const burst = Array.from(
        { length: 70 },
        (_unused, i) =>
          `[2026-01-01T00:01:${String(i % 60).padStart(2, "0")}.000Z] phase=starting`,
      ).join("\n");
      await appendFile(mocks.logPath, `${burst}\n`);

      const markers = await reader.read();
      expect(markers).toHaveLength(1);
      expect(markers[0]?.phase).toBe("crashed");
    });

    it("reads the era from the whole file, not just the post-baseline slice", async () => {
      // The verified marker sits BEFORE the baseline - a service-managed
      // start writes no CLI marker for this attempt. Deciding the era from
      // the slice alone would call this log legacy and promote the host's
      // stderr line to `starting-marker` evidence.
      await writeFile(
        mocks.logPath,
        "[2026-01-01T00:00:00.000Z] phase=exited code=0 writer=supervisor\n",
        "utf8",
      );
      const baseline = await captureLogFileBaseline(mocks.logPath);
      await appendFile(
        mocks.logPath,
        "[2026-01-01T00:00:05.000Z] phase=starting\n",
      );

      expect(await readPostBaselineMarkers(baseline)).toHaveLength(0);
      const evidence = await collectSpawnEvidence(
        {
          log: baseline,
          pidMetadata: await capturePidMetadataBaseline(
            mocks.pidPath,
            "production",
          ),
        },
        "production",
      );
      expect(evidence?.kind).not.toBe("starting-marker");
    });

    it("seeds the incremental reader's era from the pre-baseline region", async () => {
      await writeFile(
        mocks.logPath,
        "[2026-01-01T00:00:00.000Z] phase=exited code=0 writer=supervisor\n",
        "utf8",
      );
      const baseline = await captureLogFileBaseline(mocks.logPath);
      const reader = createPostBaselineMarkerReader(baseline);
      await appendFile(
        mocks.logPath,
        "[2026-01-01T00:00:05.000Z] phase=starting\n",
      );

      // Reading only forward would never see the verified marker.
      expect(await reader.read()).toHaveLength(0);
    });

    it("does not let raw output evict an authentic marker from the window", async () => {
      // Evicting the only evidence can make runTaskAndVerifyStart time out
      // despite a spawn.
      await writeFile(
        mocks.logPath,
        "[2026-01-01T00:00:00.000Z] phase=exited code=0 writer=supervisor\n",
        "utf8",
      );
      const baseline = await captureLogFileBaseline(mocks.logPath);
      const reader = createPostBaselineMarkerReader(baseline);

      await appendFile(
        mocks.logPath,
        "[2026-01-01T00:01:00.000Z] phase=crashed code=134 writer=supervisor\n",
      );
      expect(await reader.read()).toHaveLength(1);

      const burst = Array.from(
        { length: 200 },
        (_unused, i) =>
          `[2026-01-01T00:02:${String(i % 60).padStart(2, "0")}.000Z] phase=starting`,
      ).join("\n");
      await appendFile(mocks.logPath, `${burst}\n`);

      const markers = await reader.read();
      expect(markers).toHaveLength(1);
      expect(markers[0]?.phase).toBe("crashed");
      expect(findPostBaselineTerminalMarker(markers)?.phase).toBe("crashed");
    });

    it("remembers a stamped marker seen in the stream across a rotation", async () => {
      // Remember stamps seen after the baseline. A rotated file can start
      // with host output and have no stamped prefix to seed trust from.
      const baseline = await captureLogFileBaseline(mocks.logPath);
      const reader = createPostBaselineMarkerReader(baseline);

      await appendFile(
        mocks.logPath,
        "[2026-01-01T00:00:00.000Z] phase=starting writer=supervisor\n",
      );
      expect(await reader.read()).toHaveLength(1);

      await rm(mocks.logPath, { force: true });
      await writeFile(
        mocks.logPath,
        "[2026-01-01T00:05:00.000Z] phase=starting\n",
        "utf8",
      );

      expect(await reader.read()).toHaveLength(0);
    });

    it("scans a pre-baseline region larger than one chunk without buffering it whole", async () => {
      // The prefix is streamed in 64KiB chunks, so a stamped marker beyond
      // the first chunk must still be found - and a marker split across a
      // chunk boundary must not be missed.
      const filler = `${"x".repeat(120)}\n`.repeat(2000); // ~240KB, > 3 chunks
      await writeFile(
        mocks.logPath,
        `${filler}[2026-01-01T00:00:00.000Z] phase=exited code=0 writer=supervisor\n${filler}`,
        "utf8",
      );
      const baseline = await captureLogFileBaseline(mocks.logPath);
      await appendFile(
        mocks.logPath,
        "[2026-01-01T00:00:05.000Z] phase=starting\n",
      );

      expect(await readPostBaselineMarkers(baseline)).toHaveLength(0);
    });

    it("keeps pre-boundary lines but rejects what follows the first stamped marker", async () => {
      const baseline = await captureLogFileBaseline(mocks.logPath);
      const reader = createPostBaselineMarkerReader(baseline);

      await appendFile(
        mocks.logPath,
        "[2026-01-01T00:00:00.000Z] phase=starting\n",
      );
      // Nothing has stamped yet, so this may be the previous CLI's marker.
      expect(await reader.read()).toHaveLength(1);

      await appendFile(
        mocks.logPath,
        "[2026-01-01T00:00:01.000Z] phase=crashed code=9 writer=supervisor\n" +
          "[2026-01-01T00:00:02.000Z] phase=starting\n",
      );

      // The first line can belong to an older writer before stamping began.
      const markers = await reader.read();
      expect(markers.map((m) => m.phase)).toEqual(["starting", "crashed"]);
      expect(markers[0]?.writer).toBe("unverified");
      expect(markers[1]?.writer).toBe("supervisor");
    });

    it("keeps the pre-boundary line on later polls of the same file", async () => {
      // Keep the boundary at its original position. Recomputing it on the
      // next poll could discard evidence from the previous CLI.
      const baseline = await captureLogFileBaseline(mocks.logPath);
      const reader = createPostBaselineMarkerReader(baseline);

      await appendFile(
        mocks.logPath,
        "[2026-01-01T00:00:00.000Z] phase=crashed code=9\n" +
          "[2026-01-01T00:00:01.000Z] phase=starting writer=supervisor\n",
      );
      expect((await reader.read()).map((m) => m.phase)).toEqual([
        "crashed",
        "starting",
      ]);

      expect((await reader.read()).map((m) => m.phase)).toEqual([
        "crashed",
        "starting",
      ]);
      await appendFile(mocks.logPath, "some raw host output\n");
      expect((await reader.read()).map((m) => m.phase)).toEqual([
        "crashed",
        "starting",
      ]);
    });
  });

  describe("collectSpawnEvidence preference order", () => {
    it("prefers terminal marker over starting and pid metadata", async () => {
      const logBaseline = await captureLogFileBaseline(mocks.logPath);
      const pidBaseline = await capturePidMetadataBaseline(
        mocks.pidPath,
        "production",
      );
      await writeFile(
        mocks.logPath,
        [
          "[2026-01-01T00:00:00.000Z] phase=starting attempt=a supervisorPid=1",
          "[2026-01-01T00:00:01.000Z] phase=crashed error=boom attempt=a supervisorPid=1",
          "",
        ].join("\n"),
        "utf8",
      );
      mocks.readHostPidMetadata.mockResolvedValue(pidMeta(1));

      const evidence = await collectSpawnEvidence(
        { log: logBaseline, pidMetadata: pidBaseline },
        "production",
      );
      expect(evidence?.kind).toBe("terminal-marker");
      expect(evidence?.reason).toContain("crashed");
    });

    it("still collects terminal evidence when the crashed marker carries diagnostic fields", async () => {
      const logBaseline = await captureLogFileBaseline(mocks.logPath);
      const pidBaseline = await capturePidMetadataBaseline(
        mocks.pidPath,
        "production",
      );
      await writeFile(
        mocks.logPath,
        [
          "[2026-01-01T00:00:00.000Z] phase=starting attempt=a supervisorPid=1",
          '[2026-01-01T00:00:01.000Z] phase=crashed code=3221226505 exitMeaning="0xC0000409 STATUS_STACK_BUFFER_OVERRUN" report=r.json stderrTail="FATAL\\nOOM" attempt=a supervisorPid=1',
          "",
        ].join("\n"),
        "utf8",
      );
      mocks.readHostPidMetadata.mockResolvedValue(pidMeta(1));

      const evidence = await collectSpawnEvidence(
        { log: logBaseline, pidMetadata: pidBaseline },
        "production",
      );
      expect(evidence?.kind).toBe("terminal-marker");
      expect(evidence?.reason).toContain("crashed");
    });
  });
});
