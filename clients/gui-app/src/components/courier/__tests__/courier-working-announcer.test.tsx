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

  it.each<{
    readonly when: string;
    readonly from: CourierWorkPhase;
    readonly to: CourierWorkPhase;
    readonly workers: number;
    readonly message: string;
  }>([
    {
      when: "a turn starts",
      from: "idle",
      to: "working",
      workers: 0,
      message: "Working",
    },
    {
      when: "its turn ends with workers running",
      from: "working",
      to: "waiting",
      workers: 3,
      message: "Waiting on 3 workers",
    },
    {
      when: "its turn ends with one worker running",
      from: "working",
      to: "waiting",
      workers: 1,
      message: "Waiting on 1 worker",
    },
    {
      when: "the workers stop",
      from: "waiting",
      to: "idle",
      workers: 0,
      message: "Done",
    },
    {
      when: "the turn ends with no worker",
      from: "working",
      to: "idle",
      workers: 0,
      message: "Done",
    },
  ])("when $when, says $message", ({ from, to, workers, message }) => {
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
