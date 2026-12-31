import { describe, expect, it, vi } from "vitest";
import { createDocumentArrivals } from "../document-arrivals";

describe("createDocumentArrivals", () => {
  it("runs what waits for a document once, when it is accepted", () => {
    const arrivals = createDocumentArrivals(vi.fn());
    const run = vi.fn();
    arrivals.wait("spec-1", run);

    arrivals.accepted("spec-2");
    expect(run).not.toHaveBeenCalled();
    arrivals.accepted("spec-1");
    arrivals.accepted("spec-1");

    expect(run).toHaveBeenCalledTimes(1);
  });

  it("leaves a wait started while an arrival is announced for the next arrival", () => {
    const arrivals = createDocumentArrivals(vi.fn());
    const next = vi.fn();
    arrivals.wait("spec-1", () => {
      arrivals.wait("spec-1", next);
    });

    arrivals.accepted("spec-1");
    expect(next).not.toHaveBeenCalled();

    arrivals.accepted("spec-1");
    expect(next).toHaveBeenCalledTimes(1);
  });

  it("does not run a wait that was ended, also when another wait ends it", () => {
    const arrivals = createDocumentArrivals(vi.fn());
    const ended = vi.fn();
    const stops: (() => void)[] = [];
    arrivals.wait("spec-1", () => {
      for (const stop of stops) stop();
    });
    stops.push(arrivals.wait("spec-1", ended));
    const early = vi.fn();
    arrivals.wait("spec-1", early)();

    arrivals.accepted("spec-1");

    expect(ended).not.toHaveBeenCalled();
    expect(early).not.toHaveBeenCalled();
  });

  it("runs the other waits when one of them throws, and reports it", () => {
    const reportFault = vi.fn();
    const arrivals = createDocumentArrivals(reportFault);
    const fault = new Error("a wait failed");
    const other = vi.fn();
    arrivals.wait("spec-1", () => {
      throw fault;
    });
    arrivals.wait("spec-1", other);

    arrivals.accepted("spec-1");

    expect(other).toHaveBeenCalledTimes(1);
    expect(reportFault).toHaveBeenCalledExactlyOnceWith("spec-1", fault);
  });
});
