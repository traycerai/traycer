import {
  mocks,
  toasts,
  openGive,
  CLAIM_LINE,
  giveUntilLineShows,
  startGiveThenLoseHost,
  closeGiveWhileStartIsPending,
  startRunningGiveThenClose,
  pressClaim,
  signInAs,
} from "@/components/settings/panels/__tests__/host-environment-section-harness";
import { act, fireEvent, screen, waitFor } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { HostRpcError } from "@traycer-clients/shared/host-transport/host-messenger";
import { authQueryKeys } from "@/lib/query-keys";
import type { HostOwnershipResult } from "@traycer-clients/shared/host-client/host-ownership";
import { GIVE_NEEDS_CONNECTION } from "@/lib/environment/computer-needs-connection";
import type { EnvironmentMoveStageResponse } from "@traycer/protocol/host/environment/move-contracts";
import type { EnvironmentMoveOutcomeAnswer } from "@traycer/protocol/host/environment/move-contracts";
import {
  GIVE_ACCEPTANCE_ID,
  GIVE_ATTEMPT_ID,
  GIVE_TARGET,
  giveMoveStatus,
} from "@/components/settings/panels/__tests__/team-give-test-support";
import {
  GIVE_LINE,
  PERSON_OWNER,
  TEAM_OWNER,
  giveCalls,
  giveHostHandlers,
  installGiveAcceptanceTransport,
  ownershipResult,
} from "@/components/settings/panels/__tests__/host-environment-section-test-support";

describe("HostEnvironmentSection's give and claim receipt across the computer's restart", () => {
  it("keeps a give's line when the computer goes away after the dialog confirmed and comes back", async () => {
    const section = await giveUntilLineShows();

    act(() => section.setHostUsable(false));
    expect(screen.queryByText(GIVE_LINE)).toBeNull();
    act(() => section.setHostUsable(true));

    expect(await screen.findByText(GIVE_LINE)).toBeTruthy();
  });

  it("shows the give receipt after its closed dialog's start succeeds and the owner read names the team", async () => {
    const ownershipReadback = Promise.withResolvers<HostOwnershipResult>();
    const readbackStarted = Promise.withResolvers<void>();
    let ownershipReads = 0;
    mocks.auth.readHostOwnership.mockImplementation(() => {
      ownershipReads += 1;
      if (ownershipReads === 1)
        return Promise.resolve(ownershipResult(PERSON_OWNER));
      readbackStarted.resolve();
      return ownershipReadback.promise;
    });
    const start = Promise.withResolvers<EnvironmentMoveOutcomeAnswer>();
    const { section, events } = await closeGiveWhileStartIsPending(
      start.promise,
    );

    await act(async () => {
      start.resolve({
        state: "running",
        attemptId: GIVE_ATTEMPT_ID,
        acceptanceId: GIVE_ACCEPTANCE_ID,
      });
      await start.promise;
    });
    await waitFor(() => expect(events).toContain("status:done"));
    const ownershipRead = section.queryClient.invalidateQueries({
      queryKey: authQueryKeys.hostOwnership(mocks.auth, "user-me", "host-a"),
    });
    await readbackStarted.promise;
    await act(async () => {
      ownershipReadback.resolve(ownershipResult(TEAM_OWNER));
      await ownershipRead;
    });

    expect(await screen.findByText(GIVE_LINE)).toBeTruthy();
    expect(screen.getAllByText(GIVE_LINE)).toHaveLength(1);
    expect(toasts.error).not.toHaveBeenCalled();
  });

  it.each([
    [
      "unreachable",
      "E_CLOUD_UNREACHABLE",
      "cloud is unavailable",
      GIVE_NEEDS_CONNECTION,
    ],
    [
      "another refusal",
      "RPC_ERROR",
      "the host refused the stage",
      "the host refused the stage",
    ],
  ] as const)(
    "shows the %s stage failure once after the dialog closes",
    async (_name, code, message, expected) => {
      const calls = giveCalls();
      const events: string[] = [];
      const stage = Promise.withResolvers<EnvironmentMoveStageResponse>();
      await openGive({
        ...giveHostHandlers(calls, events),
        "environment.move.stage": (request) => {
          calls.stages.push(request);
          return stage.promise;
        },
      });
      installGiveAcceptanceTransport(() => true, events);
      fireEvent.click(
        screen.getByRole("button", { name: "Confirm at this computer" }),
      );
      await waitFor(() => expect(calls.stages).toHaveLength(1));
      fireEvent.keyDown(document, { key: "Escape", code: "Escape" });
      await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
      await act(async () => {
        stage.reject(
          new HostRpcError({
            code,
            message,
            requestId: "stage",
            method: "environment.move.stage",
            fatalDetails: null,
          }),
        );
        await stage.promise.catch(() => undefined);
      });
      await waitFor(() =>
        expect(toasts.error).toHaveBeenCalledExactlyOnceWith(expected),
      );
    },
  );

  it("shows one toast when its closed dialog's give start fails", async () => {
    const start = Promise.withResolvers<EnvironmentMoveOutcomeAnswer>();
    await closeGiveWhileStartIsPending(start.promise);

    await act(async () => {
      start.reject(new Error("The computer could not start the transfer."));
      await start.promise.catch(() => undefined);
    });

    await waitFor(() =>
      expect(toasts.error).toHaveBeenCalledWith(
        "The computer could not start the transfer.",
      ),
    );
    expect(toasts.error).toHaveBeenCalledOnce();
  });

  it("shows one unfinished-give toast when its closed dialog's start needs a person", async () => {
    const start = Promise.withResolvers<EnvironmentMoveOutcomeAnswer>();
    await closeGiveWhileStartIsPending(start.promise);

    await act(async () => {
      start.resolve({
        state: "needs_person",
        reason: "consumed",
        attemptId: GIVE_ATTEMPT_ID,
        acceptanceId: GIVE_ACCEPTANCE_ID,
      });
      await start.promise;
    });

    await waitFor(() =>
      expect(toasts.error).toHaveBeenCalledWith(
        "Giving this computer to Acme was not finished.",
      ),
    );
    expect(toasts.error).toHaveBeenCalledOnce();
  });

  it("shows one unfinished-give toast when its closed running attempt later needs a person", async () => {
    const { section, setStatus } = await startRunningGiveThenClose();
    setStatus(giveMoveStatus("needs_person", GIVE_ATTEMPT_ID, GIVE_TARGET));

    await act(async () => {
      await section.queryClient.invalidateQueries({
        predicate: (query) => query.queryKey.includes("environment.status"),
      });
    });

    await waitFor(() =>
      expect(toasts.error).toHaveBeenCalledWith(
        "Giving this computer to Acme was not finished.",
      ),
    );
    expect(toasts.error).toHaveBeenCalledOnce();
  });

  it("keeps a give start failure inline while its dialog is open", async () => {
    const calls = giveCalls();
    const events: string[] = [];
    await openGive({
      ...giveHostHandlers(calls, events),
      "environment.move.start": (request) => {
        events.push("start");
        calls.starts.push(request);
        throw new Error("The computer could not start the transfer.");
      },
    });
    installGiveAcceptanceTransport(() => true, events);
    fireEvent.click(
      screen.getByRole("button", { name: "Confirm at this computer" }),
    );

    expect((await screen.findByRole("alert")).textContent).toBe(
      "The computer could not start the transfer.",
    );
    expect(screen.getByRole("dialog")).toBeTruthy();
    expect(toasts.error).not.toHaveBeenCalled();
    expect(calls.starts).toHaveLength(1);
  });

  it("keeps a claim's line when the computer goes away and comes back", async () => {
    const { section, finish } = await pressClaim();
    await finish();
    expect(await screen.findByText(CLAIM_LINE)).toBeTruthy();

    act(() => section.setHostUsable(false));
    expect(screen.queryByText(CLAIM_LINE)).toBeNull();
    act(() => section.setHostUsable(true));

    expect(await screen.findByText(CLAIM_LINE)).toBeTruthy();
  });

  it("shows a claim's line once the computer is back when the claim answered after the card was gone", async () => {
    const { section, finish } = await pressClaim();

    act(() => section.setHostUsable(false));
    await finish();
    expect(screen.queryByText(CLAIM_LINE)).toBeNull();
    act(() => section.setHostUsable(true));

    expect(await screen.findByText(CLAIM_LINE)).toBeTruthy();
  });

  it("shows a give's line without any action when the computer dropped before the dialog confirmed and the owner read names the team", async () => {
    const section = await startGiveThenLoseHost(TEAM_OWNER);
    expect(screen.queryByText(GIVE_LINE)).toBeNull();

    act(() => section.setHostUsable(true));

    expect(await screen.findByText(GIVE_LINE)).toBeTruthy();
    expect(mocks.auth.readHostOwnership).toHaveBeenCalledTimes(2);
  });

  it("shows no line for a give that did not complete when the computer returns and the owner is still the person", async () => {
    const section = await startGiveThenLoseHost(PERSON_OWNER);

    act(() => section.setHostUsable(true));

    expect(await screen.findByTestId("host-settings-source")).toBeTruthy();
    await waitFor(() =>
      expect(mocks.auth.readHostOwnership).toHaveBeenCalledTimes(2),
    );
    await act(async () => {
      await Promise.resolve();
    });
    expect(screen.queryByText(/now belongs to Acme/)).toBeNull();
    expect(screen.queryByRole("status")).toBeNull();
  });

  it("does not show a finished give's line to a different sign-in", async () => {
    const section = await giveUntilLineShows();

    signInAs("user-other");
    expect(screen.queryByText(GIVE_LINE)).toBeNull();
    act(() => section.setHostUsable(false));
    act(() => section.setHostUsable(true));

    expect(await screen.findByTestId("host-settings-source")).toBeTruthy();
    expect(screen.queryByText(GIVE_LINE)).toBeNull();
  });

  it("does not show a held give's line to a different sign-in when the computer returns", async () => {
    const section = await startGiveThenLoseHost(TEAM_OWNER);

    signInAs("user-other");
    act(() => section.setHostUsable(true));

    expect(await screen.findByTestId("host-settings-source")).toBeTruthy();
    await waitFor(() =>
      expect(mocks.auth.readHostOwnership).toHaveBeenCalledTimes(2),
    );
    await act(async () => {
      await Promise.resolve();
    });
    expect(screen.queryByText(GIVE_LINE)).toBeNull();
  });
});
