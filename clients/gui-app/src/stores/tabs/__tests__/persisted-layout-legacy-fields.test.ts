import { describe, expect, it } from "vitest";
import { migrateTabsPersistedState } from "@/stores/tabs/store";

describe("a tab layout saved while tasks could be grouped on this device", () => {
  it("loads its tabs and carries no group or customization into the store", () => {
    const migrated = migrateTabsPersistedState({
      version: 2,
      items: [
        {
          kind: "tab",
          id: "tab:epic:epic-a",
          ref: { kind: "epic", id: "epic-a" },
        },
      ],
      activeItemId: "tab:epic:epic-a",
      systemTabs: { history: null, settings: null },
      customizations: {
        "epic:epic-a": { color: "#8ab4f8", icon: null, groupId: "work" },
      },
      groups: { work: { name: "Work", color: "#8ab4f8", collapsed: true } },
    });

    expect(migrated.items.map((item) => item.id)).toEqual(["tab:epic:epic-a"]);
    expect(migrated.activeItemId).toBe("tab:epic:epic-a");
    expect(migrated).not.toHaveProperty("groups");
    expect(migrated).not.toHaveProperty("customizations");
  });
});
