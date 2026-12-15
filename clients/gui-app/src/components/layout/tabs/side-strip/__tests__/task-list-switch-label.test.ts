import { describe, expect, it } from "vitest";
import {
  environmentSwitchLabel,
  taskListEnvironments,
} from "../task-list-grouping";
import { PERSONAL, TEAM } from "./task-list-sections-world";

const ENVIRONMENTS = taskListEnvironments(
  [PERSONAL, TEAM],
  [
    { hostId: "host-a", label: "Ada's Mac" },
    { hostId: "host-b", label: "Build box" },
  ],
);
const IDS = ENVIRONMENTS.map((environment) => environment.id);

describe("what the environment switcher says", () => {
  it("says All when every environment is ticked", () => {
    expect(environmentSwitchLabel(ENVIRONMENTS, new Set(IDS))).toEqual({
      kind: "all",
      text: "All",
      tooltip: "All environments",
      ariaLabel: "Environments: All",
    });
  });

  it("says the name when one is ticked", () => {
    expect(
      environmentSwitchLabel(ENVIRONMENTS, new Set([TEAM.environmentId])),
    ).toEqual({
      kind: "one",
      text: "acme",
      tooltip: "acme",
      ariaLabel: "Environments: acme",
    });
  });

  it("draws the bare count when some are ticked, and says it in full beside it", () => {
    expect(
      environmentSwitchLabel(ENVIRONMENTS, new Set(IDS.slice(0, 3))),
    ).toEqual({
      kind: "some",
      text: "3",
      tooltip: "3 environments",
      ariaLabel: "Environments: 3 environments",
    });
  });
});
