/** The call's Mute and End in the app's chrome, on the real controller. */
import {
  CALL,
  dialLive,
  order,
  setUpCall,
  settle,
  tearDownCall,
  track,
  world,
} from "./call-controller-harness";
import { fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { TooltipProvider } from "@/components/ui/tooltip";
import { useVoiceSessionStore } from "@/stores/voice/voice-session-store";
import { HeaderCallControl } from "../header-call-control";

beforeEach(setUpCall);
afterEach(tearDownCall);

describe("<HeaderCallControl /> with the call's controller", () => {
  it("turns the microphone off on Mute, and lets it go and ends the session on End", async () => {
    await dialLive(CALL);
    render(
      <TooltipProvider>
        <HeaderCallControl place="header" />
      </TooltipProvider>,
    );
    expect(track.enabled).toBe(true);

    fireEvent.click(screen.getByTestId("header-call-mute"));
    await settle();

    expect(track.enabled).toBe(false);
    expect(order).not.toContain("mic.stop");

    fireEvent.click(screen.getByTestId("header-call-end"));
    await settle();

    expect(order).toContain("mic.stop");
    expect(world().endRoute.mock.calls).toEqual([["user-1-token", "vs1"]]);
    expect(useVoiceSessionStore.getState().phase).toBe("idle");
    expect(screen.queryByTestId("header-call-control")).toBeNull();
  });
});
