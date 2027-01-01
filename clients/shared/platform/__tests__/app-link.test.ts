import { describe, expect, it } from "vitest";
import { parseAppLink } from "../app-link";

const TASK_ID = "550e8400-e29b-41d4-a716-446655440000";

describe("task app links", () => {
  it("parses one task id and rejects adjacent malformed addresses", () => {
    expect(parseAppLink(`traycer://open/${TASK_ID}`, "traycer")).toEqual({
      kind: "taskLink",
      epicId: TASK_ID,
    });
    for (const url of [
      `traycer://open/${TASK_ID}/`,
      `traycer://open/${TASK_ID}/extra`,
      "traycer://open/not-a-uuid",
      `traycer://open/${TASK_ID.toUpperCase()}`,
    ]) {
      expect(parseAppLink(url, "traycer")).toBeNull();
    }
    expect(parseAppLink(`traycer://open/${TASK_ID}`, null)).toBeNull();
    expect(
      parseAppLink(
        `traycer://open/${TASK_ID}/6ba7b810-9dad-41d1-80b4-00c04fd430c8/7c9e6679-7425-40de-944b-e07fc1f90ae7`,
        "traycer",
      )?.kind,
    ).toBe("chatLink");
    expect(
      parseAppLink(
        "traycer://connector/open?environment=env_01M58F897MYSJ077J7VCBWSRW2&service=sentry",
        "traycer",
      )?.kind,
    ).toBe("connectorLink");
  });
});
