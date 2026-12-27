import { describe, expect, it } from "vitest";
import { skillLogSchema } from "../skill-store-answers";
import { changedWithoutApproval } from "../unapproved-changes";

const BY = { person: null, bot: { name: "Scribe" } };

describe("the bell's line about changes that nobody approved", () => {
  it("is as old as the newest change that it counts, not as a setting changed since", () => {
    const { entries } = skillLogSchema.parse({
      readAt: 30,
      seenUpTo: 0,
      entries: [
        {
          id: "setting",
          at: 20,
          by: BY,
          lines: [
            {
              about: "setting",
              change: { setting: "agents_change_skills", on: false },
            },
          ],
        },
        {
          id: "turned",
          at: 10,
          by: BY,
          lines: [
            {
              about: "skill",
              skillId: "notes",
              name: "notes",
              owner: { kind: "team", name: "Acme" },
              happened: { kind: "turned", on: false },
            },
          ],
        },
      ],
    });

    expect(changedWithoutApproval(entries, "Acme")).toMatchObject({
      text: "Scribe turned off notes",
      at: 10,
    });
  });
});
