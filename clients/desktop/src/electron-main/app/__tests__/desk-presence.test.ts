import { describe, expect, it, vi } from "vitest";
import type {
  DeskPresenceReport,
  DeskPresenceReportResult,
  DeskPresenceSeverity,
} from "@traycer-clients/shared/host-client/desk-presence";
import { DeskPresenceReporter } from "../desk-presence";

const START = 1_800_000_000_000;
const FIRST = { userId: "user-a", token: "token-a" };
const SECOND = { userId: "user-b", token: "token-b" };
const SEVERITIES: readonly DeskPresenceSeverity[] = ["needs_action", "failure"];

function desk() {
  const system = { now: START, idleSeconds: 1, locked: false };
  const send = vi.fn<
    (
      token: string,
      report: DeskPresenceReport,
    ) => Promise<DeskPresenceReportResult>
  >(async () => "ok");
  const reporter = new DeskPresenceReporter({
    now: () => system.now,
    readSystemIdleTime: () => system.idleSeconds,
    readSystemLocked: () => system.locked,
    send,
  });
  reporter.setHasLiveWindow(true);

  /** Sends a test answers itself, which `settle` must not wait for. */
  const held = new Set<Promise<DeskPresenceReportResult>>();

  /**
   * Waits for the transport to answer every other send. The reporter attached
   * to each answer first, so it has handled them all when this resolves.
   */
  async function settle(): Promise<void> {
    await Promise.all(
      send.mock.results
        .map((result) => result.value)
        .filter((answer) => !held.has(answer)),
    );
  }

  function holdNextSend() {
    const answer = Promise.withResolvers<DeskPresenceReportResult>();
    held.add(answer.promise);
    send.mockImplementationOnce(() => answer.promise);
    return answer;
  }

  async function signIn(): Promise<void> {
    reporter.setAlertSeverities(SEVERITIES);
    reporter.setAccount(FIRST);
    await settle();
    reporter.tick();
    await settle();
  }

  async function tickAfter(ms: number): Promise<void> {
    system.now += ms;
    reporter.tick();
    await settle();
  }

  async function lock(locked: boolean): Promise<void> {
    system.locked = locked;
    reporter.setLocked(locked);
    await settle();
  }

  /** What was sent since the last call, oldest first. */
  function take() {
    const calls = send.mock.calls.map(([token, report]) => ({ token, report }));
    send.mockClear();
    return calls;
  }

  function takeStates(): string[] {
    return take().map(({ report }) => report.state);
  }

  return {
    system,
    send,
    reporter,
    settle,
    holdNextSend,
    signIn,
    tickAfter,
    lock,
    take,
    takeStates,
  };
}

function idleMsOf(report: DeskPresenceReport): number | undefined {
  return "idleMs" in report ? report.idleMs : undefined;
}

describe("DeskPresenceReporter", () => {
  it("reports a signed-in person as here, with their idle time and severities", async () => {
    const d = desk();
    d.system.idleSeconds = 12;

    await d.signIn();

    const sent = d.take();
    expect(sent).toHaveLength(1);
    expect(sent[0]?.token).toBe(FIRST.token);
    expect(sent[0]?.report).toMatchObject({
      state: "here",
      idleMs: 12_000,
      alertSeverities: SEVERITIES,
    });
    expect(sent[0]?.report.sessionId).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i,
    );
  });

  it("reports nothing while nobody is signed in", async () => {
    const d = desk();
    d.reporter.setAlertSeverities(SEVERITIES);

    await d.tickAfter(0);
    await d.tickAfter(60_000);

    expect(d.send).not.toHaveBeenCalled();
  });

  it("keeps one session id and grows seq with every report", async () => {
    const d = desk();
    await d.signIn();
    await d.tickAfter(60_000);
    await d.lock(true);
    await d.lock(false);

    const reports = d.take().map(({ report }) => report);

    expect(reports).toHaveLength(4);
    expect(new Set(reports.map((report) => report.sessionId)).size).toBe(1);
    const seqs = reports.map((report) => report.seq);
    expect(seqs.every((seq) => Number.isInteger(seq))).toBe(true);
    expect(seqs.slice(1).every((seq, index) => seq > seqs[index])).toBe(true);
  });

  it("renews every 60 s, not on every tick", async () => {
    const d = desk();
    await d.signIn();
    d.take();

    await d.tickAfter(15_000);
    await d.tickAfter(15_000);
    await d.tickAfter(15_000);
    expect(d.send).not.toHaveBeenCalled();

    await d.tickAfter(15_000);
    expect(d.takeStates()).toEqual(["here"]);
  });

  it("goes away at five idle minutes, without an idle time, and comes back on input", async () => {
    const d = desk();
    await d.signIn();
    d.take();

    d.system.idleSeconds = 299;
    await d.tickAfter(60_000);
    expect(d.take().map(({ report }) => idleMsOf(report))).toEqual([299_000]);

    d.system.idleSeconds = 300;
    await d.tickAfter(15_000);
    const away = d.take();
    expect(away.map(({ report }) => report.state)).toEqual(["away"]);
    expect(away.map(({ report }) => idleMsOf(report))).toEqual([undefined]);

    d.system.idleSeconds = 2;
    await d.tickAfter(15_000);
    expect(d.takeStates()).toEqual(["here"]);
  });

  // 280 s idle leaves a 20 s lease; 240 s leaves exactly the 60 s renewal.
  it.each([280, 240])(
    "renews at the next poll when input arrives after %i s idle",
    async (idleSeconds) => {
      const d = desk();
      d.system.idleSeconds = idleSeconds;
      await d.signIn();
      d.take();

      d.system.idleSeconds = 5;
      await d.tickAfter(15_000);

      expect(d.take().map(({ report }) => idleMsOf(report))).toEqual([5_000]);
    },
  );

  it("renews a short lease as soon as a Traycer window hears input", async () => {
    const d = desk();
    d.system.idleSeconds = 295;
    await d.signIn();
    d.take();

    d.system.now += 2_000;
    d.system.idleSeconds = 0;
    d.reporter.noteInput();
    await d.settle();
    d.reporter.noteInput();
    await d.settle();

    expect(d.take().map(({ report }) => idleMsOf(report))).toEqual([0]);
  });

  it("does not take an idle clock stuck at 0 for input", async () => {
    const d = desk();
    d.system.idleSeconds = 0;

    await d.signIn();
    await d.tickAfter(60_000);

    expect(d.takeStates()).not.toContain("here");
  });

  it("counts only input in a Traycer window while the idle clock has only read 0", async () => {
    const d = desk();
    d.system.idleSeconds = 0;
    await d.signIn();
    d.take();

    d.reporter.noteInput();
    await d.settle();
    expect(d.takeStates()).toEqual(["here"]);

    await d.tickAfter(60_000);
    expect(d.take().map(({ report }) => idleMsOf(report))).toEqual([60_000]);

    await d.tickAfter(4 * 60_000);
    expect(d.takeStates()).toEqual(["away"]);
  });

  it("trusts a reading of 0 once the idle clock has been above 0", async () => {
    const d = desk();
    await d.signIn();
    d.take();

    d.system.idleSeconds = 0;
    await d.tickAfter(6 * 60_000);

    const sent = d.take();
    expect(sent.map(({ report }) => report.state)).toEqual(["here"]);
    expect(sent.map(({ report }) => idleMsOf(report))).toEqual([0]);
  });

  it("goes away at once on lock and back on unlock", async () => {
    const d = desk();
    await d.signIn();
    d.take();

    await d.lock(true);
    expect(d.takeStates()).toEqual(["away"]);

    await d.lock(false);
    expect(d.takeStates()).toEqual(["here"]);
  });

  it("stays away after waking while the screen is still locked", async () => {
    const d = desk();
    await d.signIn();
    d.take();

    d.reporter.setSuspended(true);
    await d.settle();
    expect(d.takeStates()).toEqual(["away"]);

    await d.lock(true);
    d.reporter.setSuspended(false);
    await d.settle();
    await d.tickAfter(60_000);
    expect(d.takeStates()).not.toContain("here");

    await d.lock(false);
    expect(d.takeStates()).toEqual(["here"]);
  });

  it("stays away after an unlock while still suspended", async () => {
    const d = desk();
    await d.signIn();
    await d.lock(true);
    d.reporter.setSuspended(true);
    await d.settle();
    d.take();

    await d.lock(false);
    await d.tickAfter(60_000);
    expect(d.takeStates()).not.toContain("here");

    d.reporter.setSuspended(false);
    await d.settle();
    expect(d.takeStates()).toEqual(["here"]);
  });

  it("goes away on quit and comes back if the quit is called off", async () => {
    const d = desk();
    await d.signIn();
    d.take();

    d.reporter.setQuitting(true);
    await d.settle();
    expect(d.takeStates()).toEqual(["away"]);

    await d.tickAfter(60_000);
    expect(d.takeStates()).not.toContain("here");

    d.reporter.setQuitting(false);
    await d.settle();
    expect(d.takeStates()).toEqual(["here"]);
  });

  it("reports changed severities at once, and not unchanged ones", async () => {
    const d = desk();
    await d.signIn();
    d.take();

    d.reporter.setAlertSeverities([...SEVERITIES]);
    await d.settle();
    expect(d.send).not.toHaveBeenCalled();

    d.reporter.setAlertSeverities(["needs_action"]);
    await d.settle();
    expect(d.take().map(({ report }) => report.alertSeverities)).toEqual([
      ["needs_action"],
    ]);
  });

  it("retries a failed report at the next tick, not in a loop", async () => {
    const d = desk();
    d.send.mockResolvedValueOnce("failed");

    d.reporter.setAlertSeverities(SEVERITIES);
    d.reporter.setAccount(FIRST);
    await d.settle();
    expect(d.takeStates()).toEqual(["here"]);

    await d.tickAfter(15_000);
    expect(d.takeStates()).toEqual(["here"]);

    await d.tickAfter(15_000);
    expect(d.send).not.toHaveBeenCalled();
  });

  it("retries a failed away report at the next tick", async () => {
    const d = desk();
    await d.signIn();
    d.take();
    d.send.mockResolvedValueOnce("failed");

    await d.lock(true);
    expect(d.takeStates()).toEqual(["away"]);

    await d.tickAfter(15_000);
    expect(d.takeStates()).toEqual(["away"]);
  });

  it("ends the lease with the signed-out person's bearer", async () => {
    const d = desk();
    await d.signIn();
    d.take();

    d.reporter.setAccount(null);
    await d.settle();
    await d.tickAfter(60_000);

    expect(d.take().map((c) => [c.token, c.report.state])).toEqual([
      [FIRST.token, "away"],
    ]);
  });

  it("on an account switch ends the old lease, then starts the new person's", async () => {
    const d = desk();
    await d.signIn();
    d.take();

    d.reporter.setAccount(SECOND);
    await d.settle();
    await d.tickAfter(0);

    expect(d.take().map((c) => [c.token, c.report.state])).toEqual([
      [FIRST.token, "away"],
      [SECOND.token, "here"],
    ]);
  });

  it("uses a refreshed bearer for the same person without going away", async () => {
    const d = desk();
    await d.signIn();
    d.take();

    d.reporter.setAccount({ userId: FIRST.userId, token: "token-a-refreshed" });
    await d.settle();
    await d.tickAfter(60_000);

    const sent = d.take();
    expect(sent.length).toBeGreaterThan(0);
    for (const call of sent) {
      expect(call.token).toBe("token-a-refreshed");
      expect(call.report.state).toBe("here");
    }
  });

  it("stops after a 404 until the next sign-in", async () => {
    const d = desk();
    d.send.mockResolvedValueOnce("unavailable");
    await d.signIn();
    expect(d.takeStates()).toEqual(["here"]);

    await d.tickAfter(60_000);
    await d.lock(true);
    await d.lock(false);
    d.reporter.setAlertSeverities(["done"]);
    await d.settle();
    expect(d.send).not.toHaveBeenCalled();

    d.reporter.setAccount(null);
    await d.settle();
    d.take();
    d.reporter.setAccount(FIRST);
    await d.settle();
    await d.tickAfter(0);
    expect(d.takeStates()).toEqual(["here"]);
  });

  it("retries a departed person's failed away once, and never renews it", async () => {
    const d = desk();
    await d.signIn();
    d.take();

    d.send.mockResolvedValueOnce("failed");
    d.reporter.setAccount(SECOND);
    await d.settle();
    expect(d.take().map((c) => [c.token, c.report.state])).toEqual([
      [FIRST.token, "away"],
      [SECOND.token, "here"],
    ]);

    d.send.mockResolvedValueOnce("failed");
    await d.tickAfter(15_000);
    expect(d.take().map((c) => [c.token, c.report.state])).toEqual([
      [FIRST.token, "away"],
    ]);

    await d.tickAfter(60_000);
    expect(d.take().map((c) => [c.token, c.report.state])).toEqual([
      [SECOND.token, "here"],
    ]);
  });

  it("ignores a late 404 that answers the previous person's report", async () => {
    const d = desk();
    const late = d.holdNextSend();
    await d.signIn();

    d.reporter.setAccount(SECOND);
    await d.settle();
    expect(d.take().map((c) => [c.token, c.report.state])).toEqual([
      [FIRST.token, "here"],
      [FIRST.token, "away"],
      [SECOND.token, "here"],
    ]);

    late.resolve("unavailable");
    await late.promise;
    await d.tickAfter(60_000);

    expect(d.take().map((c) => [c.token, c.report.state])).toEqual([
      [SECOND.token, "here"],
    ]);
  });
});
