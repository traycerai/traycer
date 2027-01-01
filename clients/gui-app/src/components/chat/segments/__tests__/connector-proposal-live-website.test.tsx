/**
 * The chat's Connect card on the website, where nothing comes back from the
 * operating system and a browser may refuse to open the sign-in tab.
 */
import { fireEvent, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, onTestFinished } from "vitest";
import {
  installLiveHarness,
  proposalDirectory,
} from "@/components/chat/segments/__tests__/connector-proposal-live-test-support";
import {
  LAUNCH_URL,
  SLACK_CONNECTED,
  firstCall,
  mountCard,
  newReturnsWire,
  pressConnect,
  serveUnconnected,
  wireCalls,
} from "@/components/chat/segments/__tests__/connector-proposal-live-wire-test-support";
import { setWebApp } from "@/lib/mobile-app";

installLiveHarness();

const TYPE_THE_CODE =
  "Sign in at Slack in the new tab, then type the code it shows here";

describe("the chat's Connect card on the website", () => {
  beforeEach(() => {
    setWebApp(true);
    onTestFinished(() => setWebApp(false));
    serveUnconnected("slack");
  });

  it("opens the code box itself, shapes what is typed, and sends it on form submission", async () => {
    const wire = newReturnsWire(["slack"]);
    wire.redeem = () => SLACK_CONNECTED;
    const card = await mountCard({
      wire,
      catalogueId: "slack",
      directory: proposalDirectory,
    });

    await pressConnect("Slack");

    const input = await screen.findByRole<HTMLInputElement>("textbox", {
      name: "Return code",
    });
    expect(screen.getByText(TYPE_THE_CODE)).toBeTruthy();
    expect(
      screen.queryByRole("button", { name: "Enter return code" }),
    ).toBeNull();
    await waitFor(() => expect(card.runner.launchUrls).toEqual([LAUNCH_URL]));
    fireEvent.change(input, { target: { value: "abcdefgh" } });
    expect(input.value).toBe("ABCD-EFGH");
    await screen.findByText("Slack · Northstar");
    const form = input.closest("form");
    if (form === null) throw new Error("the code box has no form");
    fireEvent.submit(form);

    await waitFor(() => expect(wireCalls(wire, "redeem")).toHaveLength(1));
    expect(firstCall(wire, "redeem").body).toMatchObject({
      proof: { kind: "code", code: "ABCDEFGH" },
    });
  });

  it("offers Try again when the browser blocks the new tab", async () => {
    const card = await mountCard({
      wire: newReturnsWire(["slack"]),
      catalogueId: "slack",
      directory: proposalDirectory,
    });
    card.runner.blockNextLaunch();

    await pressConnect("Slack");

    const again = await screen.findByRole("button", { name: "Try again" });
    expect(screen.getByRole("alert").textContent).toBe(
      "Your browser needs a click to open this. Copy the link instead.",
    );
    expect(screen.queryByRole("textbox", { name: "Return code" })).toBeNull();
    expect(card.runner.launchUrls).toEqual([]);
    fireEvent.click(again);

    await waitFor(() => expect(card.runner.launchUrls).toEqual([LAUNCH_URL]));
    expect(
      await screen.findByRole("textbox", { name: "Return code" }),
    ).toBeTruthy();
  });
});
