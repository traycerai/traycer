import { beforeEach, describe, expect, it, vi } from "vitest";
import { markSentryEnabled } from "../../app/crash-reporter-state";
import { HostFallbackReports } from "../host-fallback-reports";

const capture = vi.fn();

function sentFailures(): unknown[] {
  return capture.mock.calls
    .filter(([message]) => message === "Host fallback failed")
    .map(([, context]) => context.tags["host.fallback_failure"]);
}

describe("HostFallbackReports", () => {
  beforeEach(() => {
    capture.mockReset();
    markSentryEnabled(capture);
  });

  it("sends each different failure once until the host recovers", () => {
    const reports = new HostFallbackReports();
    reports.failed("enabled-without-job", "E_HOST_FALLBACK_DISABLED");
    reports.hostUnconfirmed("enabled-without-job");
    reports.failed("enabled-without-job", "E_HOST_FALLBACK_DISABLED");
    expect(sentFailures()).toEqual([
      "E_HOST_FALLBACK_DISABLED",
      "host-unconfirmed",
    ]);

    reports.recovered("enabled-without-job", "fallback-enabled-by-user");
    reports.failed("enabled-without-job", "E_HOST_FALLBACK_DISABLED");
    expect(sentFailures()).toEqual([
      "E_HOST_FALLBACK_DISABLED",
      "host-unconfirmed",
      "E_HOST_FALLBACK_DISABLED",
    ]);
  });

  it("leaves a failure open that is newer than the look at the host", () => {
    const reports = new HostFallbackReports();
    reports.failed("enabled-without-job", "E_HOST_FALLBACK_DISABLED");
    const observed = reports.openFailure();
    reports.failed("enabled-without-job", "E_HOST_FALLBACK_DISABLED");
    capture.mockClear();

    reports.hostReachable(observed);
    expect(capture).not.toHaveBeenCalled();
    reports.hostReachable(reports.openFailure());
    reports.hostReachable(reports.openFailure());
    expect(capture).toHaveBeenCalledTimes(1);
  });

  it("expects no recovery once the person removed the host", () => {
    const reports = new HostFallbackReports();
    reports.failed("not-found", null);
    reports.hostRemoved(reports.openFailure());
    capture.mockClear();

    reports.hostReachable(reports.openFailure());
    expect(capture).not.toHaveBeenCalled();
  });

  it("never sends free text in place of an error code", () => {
    const reports = new HostFallbackReports();
    reports.failed("not-found", "E_FAILED at /Users/someone/file");
    reports.failed("not-found", null);
    expect(sentFailures()).toEqual(["other", "none"]);
  });
});
