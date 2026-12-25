const toastCall = vi.hoisted(() => vi.fn<(message: string) => void>());
vi.mock("sonner", () => ({ toast: toastCall }));

// First: its mocks must be registered before anything loads what they replace.
import {
  drawn,
  ENV,
  host,
  mountSecretsPage,
  openGate,
  removedKey,
  SECRET_1_ID,
  servingComputer,
  settled,
  type MountedPage,
} from "@/components/settings/secrets/__tests__/secrets-page-environment-test-support";
import { renderHook, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { mockRemoteHostEntry } from "@traycer-clients/shared/host-client/mock/mock-host-directory";
import {
  personalPoolSource,
  requireTeamHostBinding,
} from "@/components/settings/environment/__tests__/team-configuration-test-support";
import { otherComputerClient } from "@/hooks/environment/__tests__/other-computer";
import { useLiveSecretsQuery } from "@/hooks/environment/use-live-secrets-query";
import { secretChangeRefusalLine } from "@/lib/sandboxes/secret-change-refusal-copy";

/**
 * The row of a removed key still to be cleaned up, on a computer that does not
 * answer its read of a change. Only a server without the capabilities read
 * still lists such a key.
 */
async function openWaitingKey(
  targets: Parameters<typeof removedKey>[2],
  destroyRefused: boolean,
): Promise<{
  readonly page: MountedPage;
  readonly row: HTMLElement;
  readonly handOver: {
    readonly promise: Promise<void>;
    readonly resolve: () => void;
  };
  readonly versionReads: () => number;
}> {
  const entry = removedKey(SECRET_1_ID, "WAITING_KEY", targets);
  const handOver = openGate();
  servingComputer.serves = true;
  const page = mountSecretsPage({
    source: personalPoolSource(),
    secrets: [],
    removed: [entry],
    setup: (state) => {
      state.capabilitiesAbsent = true;
      state.versionsRemoval = entry.removal;
      state.destroyRefused = destroyRefused;
      state.readNowGate = handOver.promise;
    },
  });
  const row = await screen.findByTestId("removed-secret-row");
  await settled(page.harness);
  return {
    page,
    row,
    handOver,
    versionReads: () =>
      page.harness.paramsOf("environment.secrets.versions").length,
  };
}

function retryButton(row: HTMLElement): HTMLElement {
  return within(row).getByRole("button", { name: "Retry" });
}

beforeEach(() => {
  toastCall.mockClear();
});

describe("Retry cleanup while the computer has not read the removal", () => {
  it("shows why the Retry was refused at once", async () => {
    const { page, row, handOver } = await openWaitingKey(
      [host("dev-box", "requested", false)],
      true,
    );

    await userEvent.setup().click(retryButton(row));

    expect((await screen.findByRole("alert")).textContent).toBe(
      secretChangeRefusalLine("destroy", "version_current"),
    );
    expect(retryButton(row)).toHaveProperty("disabled", false);
    handOver.resolve();
    await settled(page.harness);
    expect(page.state.readNowReceived).toBe(1);
  });

  it("ends at once when no computer was waited for", async () => {
    const { page, row, handOver } = await openWaitingKey([], false);

    await userEvent.setup().click(retryButton(row));

    await waitFor(() => expect(page.state.readNowReceived).toBe(1));
    await waitFor(() =>
      expect(retryButton(row)).toHaveProperty("disabled", false),
    );
    handOver.resolve();
    await settled(page.harness);
    expect(page.state.readNowReceived).toBe(1);
  });

  it("reads what a waiting computer did only once it has read the removal", async () => {
    const { page, row, handOver, versionReads } = await openWaitingKey(
      [host("dev-box", "requested", false)],
      false,
    );
    const before = versionReads();

    await userEvent.setup().click(retryButton(row));

    await waitFor(() => expect(page.state.readNowReceived).toBe(1));
    await drawn();
    // The one versions read before the destroy, and none after it yet.
    expect(versionReads()).toBe(before + 1);
    expect(retryButton(row)).toHaveProperty("disabled", true);

    handOver.resolve();
    await waitFor(() =>
      expect(retryButton(row)).toHaveProperty("disabled", false),
    );
    expect(versionReads()).toBeGreaterThan(before + 1);
    await settled(page.harness);
    expect(page.state.readNowReceived).toBe(1);
  });

  it("reads what the computers did only once the app's active one has read the removal too", async () => {
    const { page, row, handOver, versionReads } = await openWaitingKey(
      [host("dev-box", "requested", false)],
      false,
    );
    handOver.resolve();
    // The page is another computer's than the app's active one.
    const binding = requireTeamHostBinding();
    const own = binding.hostClient.createRequester(mockRemoteHostEntry);
    const activeAnswer = openGate();
    const active = otherComputerClient(async () => {
      await activeAnswer.promise;
      return { applied: true };
    });
    vi.spyOn(own, "createRequesterForHostId").mockReturnValue(active);
    Object.assign(binding, {
      hostClient: own,
      hostId: mockRemoteHostEntry.hostId,
    });
    const before = versionReads();

    await userEvent.setup().click(retryButton(row));

    await waitFor(() => expect(page.state.readNowReceived).toBe(1));
    await drawn();
    expect(versionReads()).toBe(before + 1);
    expect(retryButton(row)).toHaveProperty("disabled", true);

    activeAnswer.resolve();
    await waitFor(() =>
      expect(retryButton(row)).toHaveProperty("disabled", false),
    );
    expect(versionReads()).toBeGreaterThan(before + 1);
  });

  it("says who it still waits for when another page has read the keys' names alone", async () => {
    const { page, row, handOver } = await openWaitingKey(
      [host("dev-box", "requested", false)],
      false,
    );
    const names = renderHook(
      () =>
        useLiveSecretsQuery({
          environmentId: ENV,
          secretId: null,
          enabled: true,
        }),
      { wrapper: page.harness.Wrapper },
    );
    await waitFor(() => expect(names.result.current.data).toEqual([]));
    handOver.resolve();

    await userEvent.setup().click(retryButton(row));

    await waitFor(() =>
      expect(toastCall.mock.calls).toEqual([
        [
          "Still waiting for dev-box. It deletes its copy the next time it's reachable.",
        ],
      ]),
    );
    expect(screen.queryByRole("alert")).toBeNull();
    await settled(page.harness);
  });
});
