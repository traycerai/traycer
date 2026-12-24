import { describe, expect, it } from "vitest";
import {
  assistantTaskIdFor,
  isAssistantTaskId,
} from "@traycer/protocol/host/epic/assistant-task";

describe("assistant task id", () => {
  it("derives the value its namespace fixes for good", () => {
    // uuid5 of the id under 1716ed61-0788-4b2d-a9b0-c4ab2a7386e5, computed with Python's uuid module.
    expect(assistantTaskIdFor("0b6f0c1e-7d52-4c3a-9a11-2f5d8e4b7c90")).toBe(
      "715334c1-c902-55ad-92d3-09abcc6bcffc",
    );
  });

  it("recognises a person's own id, and not when asked of another person", () => {
    const userId = "0b6f0c1e-7d52-4c3a-9a11-2f5d8e4b7c90";
    const otherUserId = "5e2a9d47-1c83-4f6b-8a20-7b9e3c4d1f65";
    const taskId = assistantTaskIdFor(userId);

    expect(isAssistantTaskId(taskId, userId)).toBe(true);
    expect(isAssistantTaskId(taskId, otherUserId)).toBe(false);
  });
});
