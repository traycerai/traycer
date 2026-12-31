import { describe, expect, it } from "vitest";
import { rebasePhoneDraft } from "@/lib/persist/phone-draft-edits";

const OWNER = "account-1";
const BASE = { content: null, generation: 1, revision: 1, lastTouchedAt: 1 };

describe("rebasePhoneDraft on the New bot dialog draft's host", () => {
  it("keeps the host a phone edit chose when the saved draft has none", () => {
    const merged = rebasePhoneDraft(
      BASE,
      { ...BASE, placedHost: { hostId: "host-1", chosenBy: "person" } },
      BASE,
      OWNER,
    );

    expect(merged).toMatchObject({
      placedHost: { hostId: "host-1", chosenBy: "person" },
    });
  });

  it("keeps a host the saved draft gained when the edit never touched it", () => {
    const latest = {
      ...BASE,
      placedHost: { hostId: "host-1", chosenBy: "hold" },
    };

    const merged = rebasePhoneDraft(
      BASE,
      { ...BASE, content: { type: "doc" } },
      latest,
      OWNER,
    );

    expect(merged).toMatchObject({
      content: { type: "doc" },
      placedHost: { hostId: "host-1", chosenBy: "hold" },
    });
  });

  it("keeps the folders set aside the same way", () => {
    const kept = { folders: ["/repo"], primaryPath: "/repo" };

    const merged = rebasePhoneDraft(
      BASE,
      { ...BASE, keptWorkspace: kept },
      BASE,
      OWNER,
    );

    expect(merged).toMatchObject({ keptWorkspace: kept });
  });

  it("keeps the two documents apart when both sides chose a different host", () => {
    const merged = rebasePhoneDraft(
      BASE,
      { ...BASE, placedHost: { hostId: "host-1", chosenBy: "person" } },
      { ...BASE, placedHost: { hostId: "host-2", chosenBy: "person" } },
      OWNER,
    );

    expect(merged).toBeNull();
  });
});
