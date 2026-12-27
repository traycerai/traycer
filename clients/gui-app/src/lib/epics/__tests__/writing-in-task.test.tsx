import { act, cleanup, fireEvent, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import {
  useDictationInTask,
  useIsWritingInTask,
  noteWritingGone,
} from "@/lib/epics/writing-in-task";

afterEach(() => {
  cleanup();
});

describe("writing in a task", () => {
  it("holds for a running dictation of this task, even when focus is elsewhere", () => {
    const button = document.createElement("button");
    document.body.append(button);
    button.focus();
    const { result, unmount } = renderHook(
      ({
        taskId,
        pending,
      }: {
        readonly taskId: string;
        readonly pending: boolean;
      }) => {
        useDictationInTask(taskId, pending);
        return {
          dictatedTask: useIsWritingInTask(taskId),
          otherTask: useIsWritingInTask("task-b"),
        };
      },
      { initialProps: { taskId: "task-a", pending: false } },
    );

    expect(result.current).toEqual({ dictatedTask: false, otherTask: false });
    unmount();
    const active = renderHook(() => {
      useDictationInTask("task-a", true);
      return {
        dictatedTask: useIsWritingInTask("task-a"),
        otherTask: useIsWritingInTask("task-b"),
      };
    });
    expect(active.result.current).toEqual({
      dictatedTask: true,
      otherTask: false,
    });
    active.unmount();
    button.remove();
  });

  it("ends writing when the sent message clears the draft", () => {
    const field = document.createElement("textarea");
    document.body.append(field);
    const { result, unmount } = renderHook(() => useIsWritingInTask("task-a"));

    act(() => {
      field.focus();
      fireEvent.input(field, { target: { value: "A message" } });
    });
    expect(result.current).toBe(true);

    act(() => noteWritingGone(field));
    expect(result.current).toBe(false);
    unmount();
    field.remove();
  });

  it("clearing one written field leaves another written field known", () => {
    const sentField = document.createElement("textarea");
    const otherField = document.createElement("textarea");
    const outside = document.createElement("button");
    document.body.append(sentField, otherField, outside);
    const { result, unmount } = renderHook(() => useIsWritingInTask("task-a"));

    act(() => {
      sentField.focus();
      fireEvent.input(sentField, { target: { value: "sent" } });
      otherField.focus();
      fireEvent.input(otherField, { target: { value: "still here" } });
    });
    expect(result.current).toBe(true);

    act(() => noteWritingGone(sentField));
    act(() => outside.focus());
    expect(result.current).toBe(false);
    act(() => otherField.focus());
    expect(result.current).toBe(true);

    unmount();
    sentField.remove();
    otherField.remove();
    outside.remove();
  });

  it("does not hold writing when a press starts outside a written field", () => {
    const field = document.createElement("textarea");
    const outside = document.createElement("button");
    document.body.append(field, outside);
    const { result, unmount } = renderHook(() => useIsWritingInTask("task-a"));

    act(() => {
      field.focus();
      fireEvent.input(field, { target: { value: "draft" } });
      outside.focus();
      fireEvent.pointerDown(outside);
    });
    expect(result.current).toBe(false);

    unmount();
    field.remove();
    outside.remove();
  });
});
