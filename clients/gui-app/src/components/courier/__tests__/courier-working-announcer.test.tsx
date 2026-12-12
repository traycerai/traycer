import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import {
  CourierWorkingAnnouncer,
  type CourierWorkPhase,
} from "@/components/courier/courier-working-announcer";

function announcer(phase: CourierWorkPhase, workers: number) {
  return <CourierWorkingAnnouncer phase={phase} workers={workers} />;
}

function heard(): string | null {
  return screen.getByTestId("courier-working-announcer").textContent;
}

describe("CourierWorkingAnnouncer", () => {
  afterEach(cleanup);

  it("is a polite, visually hidden status region", () => {
    render(announcer("idle", 0));

    const region = screen.getByRole("status");
    expect(region.getAttribute("aria-live")).toBe("polite");
    expect(region.classList.contains("sr-only")).toBe(true);
  });

  it.each<readonly [CourierWorkPhase, number]>([
    ["idle", 0],
    ["working", 0],
    ["waiting", 3],
  ])("says nothing for the phase it mounts in (%s)", (phase, workers) => {
    render(announcer(phase, workers));

    expect(heard()).toBe("");
  });

  it.each<
    readonly [string, CourierWorkPhase, CourierWorkPhase, number, string]
  >([
    ["a turn starts", "idle", "working", 0, "Working"],
    [
      "its turn ends with workers running",
      "working",
      "waiting",
      3,
      "Waiting on 3 workers",
    ],
    [
      "its turn ends with one worker running",
      "working",
      "waiting",
      1,
      "Waiting on 1 worker",
    ],
    ["the workers stop", "waiting", "idle", 0, "Done"],
    ["the turn ends with no worker", "working", "idle", 0, "Done"],
  ])("when %s, says %s", (_name, from, to, workers, message) => {
    const view = render(announcer(from, workers));

    view.rerender(announcer(to, workers));

    expect(heard()).toBe(message);
  });

  it("stays quiet when the count changes within a phase", () => {
    const view = render(announcer("working", 3));
    view.rerender(announcer("waiting", 3));
    expect(heard()).toBe("Waiting on 3 workers");

    view.rerender(announcer("waiting", 2));

    expect(heard()).toBe("Waiting on 3 workers");
  });
});
