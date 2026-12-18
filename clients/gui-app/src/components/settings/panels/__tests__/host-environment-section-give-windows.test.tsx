import {
  mocks,
  toasts,
  mountSection,
} from "@/components/settings/panels/__tests__/host-environment-section-harness";
import { useHandedGivesStore } from "@/stores/settings/handed-gives-store";
import { act, render, screen } from "@testing-library/react";
import { QueryClientProvider } from "@tanstack/react-query";
import { describe, expect, it } from "vitest";
import { environmentStatusFixture } from "@/lib/environment/__tests__/environment-test-support";
import {
  GIVE_ATTEMPT_ID,
  GIVE_TARGET,
  giveMoveStatus,
} from "@/components/settings/panels/__tests__/team-give-test-support";
import {
  PERSON_OWNER,
  TEAM_OWNER,
  giveCalls,
  giveHostHandlers,
  giveNegotiatedHostMethods,
  ownershipResult,
} from "@/components/settings/panels/__tests__/host-environment-section-test-support";
import { HandedGiveEndings } from "@/components/settings/move/handed-give-endings";

describe("a give observed in another window", () => {
  it("finishes an unmounted observed give silently when given", async () => {
    giveNegotiatedHostMethods();
    let status = giveMoveStatus("running", GIVE_ATTEMPT_ID, GIVE_TARGET);
    const calls = giveCalls();
    const read = Promise.withResolvers<void>();
    mocks.state.status = status;
    const section = mountSection("personal", {
      owner: PERSON_OWNER,
      isLocalMachine: true,
      handlers: {
        ...giveHostHandlers(calls, []),
        "environment.status": () => {
          read.resolve();
          return status;
        },
      },
    });
    await screen.findByText("Giving this computer to Acme");
    await read.promise;
    section.unmount();
    expect(useHandedGivesStore.getState().gives).toHaveLength(0);
    mocks.auth.readHostOwnership.mockResolvedValue(ownershipResult(TEAM_OWNER));
    status = environmentStatusFixture({ move: null });
    render(
      <QueryClientProvider client={section.queryClient}>
        <HandedGiveEndings />
      </QueryClientProvider>,
    );
    await act(async () => {
      await section.queryClient.invalidateQueries({
        predicate: (query) => query.queryKey.includes("environment.status"),
      });
    });
    expect(useHandedGivesStore.getState().gives).toHaveLength(0);
    expect(toasts.error).not.toHaveBeenCalled();
    expect(toasts.success).not.toHaveBeenCalled();
    expect(calls.starts).toEqual([]);
  });
});
