import { describe, expect, it } from "vitest";
import { HostRpcError } from "../../host-transport/host-messenger";
import { cutHostErrorTextInPlace } from "../host-error-report";

function hostFailure(message: string): HostRpcError {
  return new HostRpcError({
    code: "RPC_ERROR",
    message,
    requestId: "req-77",
    method: "epic.get",
    fatalDetails: null,
  });
}

function summaryOf(message: string): string {
  return `code=RPC_ERROR method=epic.get requestId=req-77 <${message.length} chars>`;
}

/** The exception values left after the cut, for an event saying `values`. */
function cut(
  values: readonly string[],
  originalException: unknown,
): (string | undefined)[] {
  const event = {
    exception: { values: values.map((value) => ({ value })) },
  };
  cutHostErrorTextInPlace(event, originalException);
  return event.exception.values.map((entry) => entry.value);
}

describe("cutHostErrorTextInPlace", () => {
  it("cuts the text from an app error that quotes its cause", () => {
    const failure = hostFailure("the secret plan");
    const quoting = new Error(`load failed: ${failure.message}`, {
      cause: failure,
    });

    expect(cut([failure.message, quoting.message], quoting)).toEqual([
      summaryOf(failure.message),
      `load failed: ${summaryOf(failure.message)}`,
    ]);
  });

  it("cuts the text of every grouped error", () => {
    const first = hostFailure("the first secret");
    const second = hostFailure("another secret plan");
    const group = new AggregateError([first, second], "two calls failed");

    expect(cut([first.message, second.message, group.message], group)).toEqual([
      summaryOf(first.message),
      summaryOf(second.message),
      "two calls failed",
    ]);
  });

  it("ends on a cause chain that loops back on itself", () => {
    const failure = hostFailure("the secret plan");
    const wrapper = new Error("app words", { cause: failure });
    failure.cause = wrapper;

    expect(cut([failure.message, wrapper.message], wrapper)).toEqual([
      summaryOf(failure.message),
      "app words",
    ]);
  });

  it("keeps the stack of an error whose message is one line", () => {
    const failure = hostFailure("the secret plan");
    const stacktrace = { frames: [{ filename: "app.js" }] };
    const event = {
      exception: { values: [{ value: failure.message, stacktrace }] },
    };

    cutHostErrorTextInPlace(event, failure);

    expect(event.exception.values).toEqual([
      { value: summaryOf(failure.message), stacktrace },
    ]);
  });

  it("keeps an ordinary app error's message and its cause's", () => {
    const cause = new Error("the disk is full");
    const failure = new Error("could not save", { cause });

    expect(cut([cause.message, failure.message], failure)).toEqual([
      "the disk is full",
      "could not save",
    ]);
  });
});
