import {
  ADD_FLOW_DEFAULTS,
  PROFILE_ID,
  renderAddFlow,
  SIGNED_IN,
  workProfile,
  PICKED_COLOR,
  pickColorAndPressAccount,
} from "./provider-profile-add-flow-sign-in-outcomes-test-support";
import { fireEvent, screen, waitFor } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { REMOVED_PROFILE_PIN_TEXT } from "@/components/providers/profile-sync-copy";
import type { ProviderLoginProfileOutcome } from "@traycer/protocol/host/provider-schemas";

const LIVE_ID = "live-b";
const CANONICAL_ID = "canonical-c";

async function pressSignIn(): Promise<void> {
  fireEvent.click(await screen.findByRole("button", { name: "Sign in" }));
}

const NAMED_OUTCOMES = [
  { name: "signed-in", outcome: { kind: "signed-in", profileId: PROFILE_ID } },
  {
    name: "already-signed-in",
    outcome: { kind: "already-signed-in", profileId: PROFILE_ID },
  },
] as const satisfies ReadonlyArray<{
  readonly name: string;
  readonly outcome: ProviderLoginProfileOutcome;
}>;

describe("Add a profile whose named sign-in the list records as removed", () => {
  it.each(NAMED_OUTCOMES)(
    "$name shows Was removed with Done and selects neither the removed nor the other live account",
    async ({ outcome }) => {
      const harness = renderAddFlow({
        ...ADD_FLOW_DEFAULTS,
        offers: true,
        profilesBefore: [],
        profilesAfter: [
          { ...workProfile(), profileId: LIVE_ID, label: "Live B" },
        ],
        removedProfiles: [
          { providerId: "claude-code", profileId: PROFILE_ID, aliases: [] },
        ],
        outcome,
      });
      await pressSignIn();
      expect(await screen.findByText(REMOVED_PROFILE_PIN_TEXT)).toBeTruthy();
      expect(screen.getByRole("button", { name: "Done" })).toBeTruthy();
      expect(screen.queryByText(SIGNED_IN)).toBeNull();
      expect(harness.created).not.toHaveBeenCalled();
    },
  );

  it("selects the live canonical row the named id is an alias of", async () => {
    const harness = renderAddFlow({
      ...ADD_FLOW_DEFAULTS,
      offers: true,
      profilesBefore: [],
      profilesAfter: [
        { ...workProfile(), profileId: CANONICAL_ID, aliases: [PROFILE_ID] },
      ],
      outcome: { kind: "signed-in", profileId: PROFILE_ID },
    });
    await pickColorAndPressAccount(PICKED_COLOR);
    expect(await screen.findByText(SIGNED_IN)).toBeTruthy();
    harness.releaseRecolor();
    await waitFor(() => {
      expect(harness.created).toHaveBeenCalledWith(CANONICAL_ID);
    });
    expect(harness.created).toHaveBeenCalledTimes(1);
  });
});
