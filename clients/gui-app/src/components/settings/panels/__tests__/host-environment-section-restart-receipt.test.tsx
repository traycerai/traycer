import {
  CLAIM_LINE,
  pressClaim,
} from "@/components/settings/panels/__tests__/host-environment-section-harness";
import { act, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";

describe("HostEnvironmentSection's give and claim receipt across the computer's restart", () => {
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
});
