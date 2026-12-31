import { describe, expect, it, vi } from "vitest";

vi.mock("@/components/epics/epics-list", () => ({
  EpicsList: () => null,
}));

import { Route as EpicsIndexRoute } from "@/routes/epics/index";

type ValidateSearch = (
  search: Record<string, unknown>,
) => Record<string, unknown>;

const validateSearch = EpicsIndexRoute.options.validateSearch as ValidateSearch;

describe("/epics search", () => {
  it("drops a retired historyScope from an old link and keeps the rest", () => {
    const validated = validateSearch({
      historyQuery: "api",
      historyScope: "messages",
    });

    expect(validated).toMatchObject({ historyQuery: "api" });
    expect(validated.historyScope).toBeUndefined();
  });

  it("drops malformed historyKinds while preserving the other validated filters", () => {
    expect(
      validateSearch({
        historyKinds: ["not-a-kind"],
        historyQuery: "api",
        historyLabels: ["Ops"],
        historyRepos: ["traycer/gui-app"],
        historySort: "oldest",
        historyEnvironments: ["env-a"],
      }),
    ).toMatchObject({
      historyKinds: [],
      historyQuery: "api",
      historyLabels: ["Ops"],
      historyRepos: ["traycer/gui-app"],
      historySort: "oldest",
      historyEnvironments: ["env-a"],
    });
  });
});
