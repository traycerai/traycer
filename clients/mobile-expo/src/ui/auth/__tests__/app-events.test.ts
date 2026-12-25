import type { AppStateStatus } from "react-native";
import { expect, it, vi } from "vitest";
import { App } from "../runner/plugins/app";

const changes = vi.hoisted(() => new Set<(state: AppStateStatus) => void>());
vi.mock("../../../native/diagnostics/record", () => ({
  recordStep: () => undefined,
  recordFailure: () => undefined,
}));
vi.mock("react-native", () => ({
  AppState: {
    currentState: "active",
    addEventListener: (
      _type: string,
      listener: (state: AppStateStatus) => void,
    ) => changes.add(listener),
  },
  Linking: { addEventListener: () => undefined },
}));

it("pauses and resumes for the background, not for inactive", async () => {
  const sent: string[] = [];
  await App.addListener("pause", () => sent.push("pause"));
  await App.addListener("resume", () => sent.push("resume"));
  const report = (state: AppStateStatus) => {
    for (const listener of changes) listener(state);
  };

  report("inactive");
  report("active");
  expect(sent).toEqual([]);

  report("inactive");
  report("background");
  report("inactive");
  report("active");
  expect(sent).toEqual(["pause", "resume"]);
});
