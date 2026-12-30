import { act, cleanup, render, renderHook } from "@testing-library/react";
import { Check } from "lucide-react";
import { Profiler } from "react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { ChatMessageTimestamp } from "../chat-message-timestamp";
import { RequestShell } from "../segments/request-shell";
import { useMessageTime } from "@/lib/relative-time";

const noon = new Date(2026, 5, 3, 12).getTime();

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(noon);
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

function Stamp({ at }: { at: number }) {
  return (
    <ChatMessageTimestamp
      timestamp={at}
      separated={false}
      instanceId={String(at)}
    />
  );
}

function Request({ settled }: { settled: boolean }) {
  return (
    <RequestShell
      label="Test"
      kind="Permission"
      askedAt={noon}
      aside={null}
      footer={null}
      find={null}
      settled={
        settled
          ? {
              icon: Check,
              tone: "success",
              verdict: "Allowed",
              subject: "Test",
              mono: false,
              at: noon,
              answerLink: null,
              notice: null,
              facts: null,
            }
          : null
      }
    >
      Test
    </RequestShell>
  );
}

it("keeps existing message and request stamps still when a row mounts or the minute ticks", () => {
  const commit = vi.fn();
  const view = render(
    <Profiler id="existing" onRender={commit}>
      {Array.from({ length: 17 }, (_, i) => (
        <Stamp key={i} at={noon - i * 60_000} />
      ))}
      <Request settled={false} />
      <Request settled />
    </Profiler>,
  );
  expect(view.container.querySelectorAll("time")).toHaveLength(19);
  commit.mockClear();
  act(() => {
    vi.advanceTimersByTime(1000);
  });
  const extra = render(<Stamp at={noon + 1000} />);
  expect(extra.container.querySelector("time")).not.toBeNull();
  expect(commit).not.toHaveBeenCalled();
  act(() => {
    vi.advanceTimersByTime(60_000);
  });
  expect(commit).not.toHaveBeenCalled();
});

it("shares the wall clock formatter across a screen of messages", () => {
  const local = vi.spyOn(Date.prototype, "toLocaleTimeString");
  const create = vi.spyOn(Intl, "DateTimeFormat");
  const stamps = Array.from({ length: 19 }, (_, i) =>
    renderHook(() => useMessageTime(noon - i * 60_000)),
  );
  expect(stamps[0].result.current).not.toBe(stamps[1].result.current);
  expect(local).not.toHaveBeenCalled();
  expect(create.mock.calls.length).toBeLessThanOrEqual(2);
});

it("refreshes the mounted label when the default time zone or locale changes within the day", () => {
  // Start a distinct sample even if another test stopped the clock at noon.
  vi.setSystemTime(noon + 5_000);
  const Formatter = Intl.DateTimeFormat;
  let zone = "UTC";
  let locale = "en-US";
  vi.spyOn(Intl, "DateTimeFormat").mockImplementation(function (_, options) {
    return new Formatter(locale, { ...options, timeZone: zone });
  });
  const expected = () =>
    new Formatter(locale, {
      timeZone: zone,
      hour: "numeric",
      minute: "2-digit",
    }).format(noon);
  const { result } = renderHook(() => useMessageTime(noon));
  expect(result.current).toBe(expected());
  zone = "Asia/Kolkata";
  act(() => {
    vi.advanceTimersByTime(60_000);
  });
  expect(result.current).toBe(expected());
  locale = "ar-EG";
  act(() => {
    vi.advanceTimersByTime(60_000);
  });
  expect(result.current).toBe(expected());
});
