// The host's `setup-not-finished` refusal: a sandbox whose setup has not
// finished answers `host.update.install` (and a `host.update.continue` that
// needs a download) with `cli-failed {reason: "setup-not-finished"}`. The page
// says so in one sentence, keeps retry open, and drops the sentence once the
// host starts an update of its own. Driven through the real panel, with the
// same boundaries as the bound-dispatch suites.
import {
  attempt,
  bindingWith,
  cleanupBoundDispatchFixture,
  hostBindingMock,
  installRecord,
  METHODS_WITH_BOUND,
  record,
  renderPanel,
  scopeFrom,
  scopeOverrides,
  stagedRecord,
  managedInstallation,
} from "@/components/settings/panels/__tests__/host-overview-bound-dispatch-fixture";
import {
  act,
  fireEvent,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { toast } from "sonner";
import { afterEach, describe, expect, it } from "vitest";
import {
  recordNegotiatedHostManifest,
  recordNegotiatedHostMethods,
} from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import type { ResponseOfMethod } from "@traycer-clients/shared/host-transport/host-messenger";
import type { HostRpcRegistry } from "@/lib/host";
import type { HostUpdateCliFailedReason } from "@traycer/protocol/config/host-update-bound-dispatch-reasons";
import type { ManifestMethodEntry } from "@traycer/protocol/framework/index";
import {
  buildOverviewHostFixture,
  parkedHostStatus,
  selectHostOverviewTab,
  updateCheckManifest,
  type OverviewHostFixture,
} from "@/components/settings/panels/__tests__/host-overview-test-support";

afterEach(cleanupBoundDispatchFixture);

const SETUP_SENTENCE =
  "host-a is still being set up, so the update can't start yet. Try again when it's ready.";
const CLI_TOO_OLD_RESUME =
  "This computer's Traycer CLI is too old to resume the update. Update the CLI, then try again.";
const CLI_TOO_OLD_START =
  "This device's Traycer CLI is too old to start the update. Update the CLI, then try again.";
const GENERIC = "host-a's Traycer CLI couldn't complete the request.";

/** `record`, with `host.update.install` at @1.3 so `reason` and `storeFloor` decode. */
function recordWithInstallRefusalFields(hostId: string): void {
  recordNegotiatedHostMethods(hostId, METHODS_WITH_BOUND);
  const manifest: Record<string, ManifestMethodEntry> = {};
  for (const method of METHODS_WITH_BOUND) {
    manifest[method] = { major: 1, minor: 0 };
  }
  manifest["host.update.install"] = { major: 1, minor: 3 };
  recordNegotiatedHostManifest(hostId, manifest);
}

function setupRefusal(): {
  readonly outcome: "cli-failed";
  readonly reason: "setup-not-finished";
  readonly storeFloor: null;
} {
  return {
    outcome: "cli-failed" as const,
    reason: "setup-not-finished" as const,
    storeFloor: null,
  };
}

const okCheck = () => ({
  outcome: "ok" as const,
  effectiveIncludePreReleases: false,
  includePreReleasesSource: "stable-default" as const,
  manifest: updateCheckManifest("1.6.0"),
});

describe("setup-not-finished on host.update.install", () => {
  it("shows the sentence in the answer footer and under the version list, and leaves retry open", async () => {
    let installs = 0;
    const fixture = buildOverviewHostFixture({
      hostId: "host-a",
      isLocalMachine: true,
      overrideHandlers: {
        "host.update.check": okCheck,
        "host.update.install": () => {
          installs += 1;
          return installs === 1
            ? setupRefusal()
            : { outcome: "accepted" as const, attemptId: null };
        },
      },
    });
    recordWithInstallRefusalFields("host-a");
    hostBindingMock.current = bindingWith(fixture.client);
    scopeOverrides.current = scopeFrom("host-a", fixture);
    renderPanel();
    await selectHostOverviewTab("updates");

    fireEvent.click(await screen.findByTestId("host-overview-update-now"));

    expect(
      (await screen.findByTestId("host-overview-update-attempt-failed"))
        .textContent,
    ).toBe(SETUP_SENTENCE);
    const underList = await screen.findByTestId(
      "host-overview-version-install-refused",
    );
    expect(underList.textContent).toBe(SETUP_SENTENCE);
    expect(underList.getAttribute("role")).toBe("alert");

    // Retry stays open: the refusal carries no store-floor evidence.
    const updateNow = await screen.findByTestId("host-overview-update-now");
    expect(updateNow.hasAttribute("disabled")).toBe(false);
    const rowInstall = await screen.findByRole("button", {
      name: "Install 1.6.0",
    });
    expect(rowInstall.hasAttribute("disabled")).toBe(false);

    fireEvent.click(updateNow);
    await waitFor(() => {
      expect(toast.success).toHaveBeenCalledWith("Updating host-a to v1.6.0");
    });
    expect(installs).toBe(2);
    expect(
      screen.queryByTestId("host-overview-update-attempt-failed"),
    ).toBeNull();
    expect(
      screen.queryByTestId("host-overview-version-install-refused"),
    ).toBeNull();
  });

  it("Check now clears the sentence", async () => {
    const fixture = buildOverviewHostFixture({
      hostId: "host-a",
      isLocalMachine: true,
      overrideHandlers: {
        "host.update.check": okCheck,
        "host.update.install": setupRefusal,
      },
    });
    recordWithInstallRefusalFields("host-a");
    hostBindingMock.current = bindingWith(fixture.client);
    scopeOverrides.current = scopeFrom("host-a", fixture);
    renderPanel();
    await selectHostOverviewTab("updates");

    fireEvent.click(await screen.findByTestId("host-overview-update-now"));
    expect(
      (await screen.findByTestId("host-overview-update-attempt-failed"))
        .textContent,
    ).toBe(SETUP_SENTENCE);

    fireEvent.click(
      within(screen.getByTestId("host-overview-version-picker")).getByTestId(
        "host-overview-update-check",
      ),
    );
    await waitFor(() => {
      expect(
        screen.queryByTestId("host-overview-update-attempt-failed"),
      ).toBeNull();
    });
  });

  it("is the failed-attempt card's title when Force update… over a staged wait is refused, and survives a further in-flight status frame", async () => {
    const fixture = buildOverviewHostFixture({
      hostId: "host-a",
      isLocalMachine: true,
      busy: true,
      busySessionCount: 1,
      hostVersion: "1.5.0",
      installation: managedInstallation(
        installRecord("1.5.0"),
        stagedRecord("1.6.0"),
      ),
      overrideHandlers: {
        "host.update.check": okCheck,
        "host.update.install": setupRefusal,
      },
    });
    recordWithInstallRefusalFields("host-a");
    hostBindingMock.current = bindingWith(fixture.client);
    scopeOverrides.current = scopeFrom("host-a", fixture);
    const { queryClient } = renderPanel();
    await selectHostOverviewTab("updates");

    fireEvent.click(
      await screen.findByTestId("host-overview-operation-force-update"),
    );
    await screen.findByTestId("host-busy-force-defer-dialog");
    fireEvent.click(screen.getByTestId("host-busy-force"));

    const card = await screen.findByTestId("host-overview-answer-card");
    expect(card.getAttribute("data-answer")).toBe("failed-attempt");
    expect(
      within(card).getByTestId("host-overview-update-attempt-failed")
        .textContent,
    ).toBe(SETUP_SENTENCE);

    // The refusal was answered while the update was already in flight, so no
    // rising edge refutes it: a further in-flight frame keeps it.
    const framesBefore = fixture.hostStatusCalls();
    await act(async () => {
      await queryClient.invalidateQueries();
    });
    expect(fixture.hostStatusCalls()).toBeGreaterThan(framesBefore);
    expect(
      within(screen.getByTestId("host-overview-answer-card")).getByTestId(
        "host-overview-update-attempt-failed",
      ).textContent,
    ).toBe(SETUP_SENTENCE);
  });

  it("clears when the host starts an update this page did not dispatch", async () => {
    let hostUpdating = false;
    const fixture = buildOverviewHostFixture({
      hostId: "host-a",
      isLocalMachine: true,
      overrideHandlers: {
        "host.status": () => ({
          ...parkedHostStatus(
            hostUpdating ? attempt({}) : { kind: "none" },
            false,
            0,
          ),
          updateProgress: hostUpdating
            ? { state: "updating" as const, error: null }
            : null,
        }),
        "host.update.check": okCheck,
        "host.update.install": setupRefusal,
      },
    });
    recordWithInstallRefusalFields("host-a");
    hostBindingMock.current = bindingWith(fixture.client);
    scopeOverrides.current = scopeFrom("host-a", fixture);
    const { queryClient } = renderPanel();
    await selectHostOverviewTab("updates");

    fireEvent.click(await screen.findByTestId("host-overview-update-now"));
    expect(
      (await screen.findByTestId("host-overview-update-attempt-failed"))
        .textContent,
    ).toBe(SETUP_SENTENCE);

    hostUpdating = true;
    await act(async () => {
      await queryClient.invalidateQueries();
    });

    await screen.findByTestId("host-overview-operation-phase");
    expect(
      screen.queryByTestId("host-overview-update-attempt-failed"),
    ).toBeNull();
    expect(screen.queryByTestId("host-overview-answer-card")).toBeNull();
  });
});

function parkedContinueFixture(
  answer: () => ResponseOfMethod<HostRpcRegistry, "host.update.continue">,
): OverviewHostFixture {
  return buildOverviewHostFixture({
    hostId: "host-a",
    isLocalMachine: true,
    installation: { status: "unmanaged" as const },
    overrideHandlers: {
      "host.status": () =>
        parkedHostStatus(
          attempt({
            phase: "waiting-for-work",
            execution: "parked",
            targetVersion: "1.6.0",
            busySessionCount: 2,
          }),
          true,
          2,
        ),
      "host.update.check": okCheck,
      "host.update.continue": answer,
    },
  });
}

async function forceContinue(fixture: OverviewHostFixture): Promise<void> {
  record("host-a", METHODS_WITH_BOUND);
  hostBindingMock.current = bindingWith(fixture.client);
  scopeOverrides.current = scopeFrom("host-a", fixture);
  renderPanel();
  fireEvent.click(
    await screen.findByTestId("host-overview-operation-force-update"),
  );
  await screen.findByTestId("host-busy-force-defer-dialog");
  fireEvent.click(screen.getByTestId("host-busy-force"));
}

describe("cli-failed reasons on host.update.continue", () => {
  it("toasts the setup sentence for setup-not-finished", async () => {
    await forceContinue(
      parkedContinueFixture(() => ({
        outcome: "cli-failed" as const,
        reason: "setup-not-finished" as const,
      })),
    );
    await waitFor(() => {
      expect(toast.error).toHaveBeenCalledWith(SETUP_SENTENCE);
    });
  });

  it.each<[HostUpdateCliFailedReason, string]>([
    ["cli-too-old", CLI_TOO_OLD_RESUME],
    ["spawn-failed", `${GENERIC} (spawn-failed)`],
  ])("guard: %s keeps its own copy", async (reason, expected) => {
    await forceContinue(
      parkedContinueFixture(() => ({ outcome: "cli-failed" as const, reason })),
    );
    await waitFor(() => {
      expect(toast.error).toHaveBeenCalledWith(expected);
    });
  });
});

describe("guard: the other host.update.install refusal reasons keep their copy", () => {
  it.each([
    ["cli-too-old", CLI_TOO_OLD_START],
    ["a-newer-host-reason", `${GENERIC} (a-newer-host-reason)`],
  ])("%s", async (reason, expected) => {
    const fixture = buildOverviewHostFixture({
      hostId: "host-a",
      isLocalMachine: true,
      overrideHandlers: {
        "host.update.check": okCheck,
        "host.update.install": () => ({
          outcome: "cli-failed" as const,
          reason,
          storeFloor: null,
        }),
      },
    });
    recordWithInstallRefusalFields("host-a");
    hostBindingMock.current = bindingWith(fixture.client);
    scopeOverrides.current = scopeFrom("host-a", fixture);
    renderPanel();
    await selectHostOverviewTab("updates");

    fireEvent.click(await screen.findByTestId("host-overview-update-now"));
    expect(
      (await screen.findByTestId("host-overview-update-attempt-failed"))
        .textContent,
    ).toBe(expected);
  });
});
