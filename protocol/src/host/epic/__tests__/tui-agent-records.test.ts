import { describe, expect, it } from "vitest";
import {
  tuiAgentRecordSummaryV11Schema,
  tuiAgentRecordSummaryV12Schema,
  type TuiAgentRecordSummaryV11,
} from "@traycer/protocol/host/epic/tui-agent-records";

/** A full-shaped `@1.1` row, the shape both local origins still carry at `@1.2`. */
const V11_ROW: TuiAgentRecordSummaryV11 = {
  tuiAgentId: "tui-1",
  ownerUserId: "user-1",
  hostId: "host-1",
  harnessId: "claude",
  harnessSessionId: null,
  parentId: null,
  title: "An agent",
  isTitleEditedByUser: false,
  createdAt: 1,
  updatedAt: 2,
  archived: false,
  archivedAt: null,
  workspaceFolders: [],
  workspaceMode: null,
  model: null,
  reasoningEffort: null,
  agentMode: "regular",
  profileId: null,
  terminalAgentArgs: null,
  terminalShellCommand: null,
  terminalShellArgs: null,
  revision: 1,
  docResident: false,
};

describe("terminal-agent record summary @1.2 origin union", () => {
  it("admits the two full-shaped local arms and keeps them distinguishable", () => {
    const registry = tuiAgentRecordSummaryV12Schema.parse({
      ...V11_ROW,
      origin: "registry",
    });
    const doc = tuiAgentRecordSummaryV12Schema.parse({
      ...V11_ROW,
      docResident: true,
      origin: "doc",
    });

    expect(registry.origin).toBe("registry");
    expect(doc.origin).toBe("doc");
    // `docResident` survives the widening, because a `@1.1` peer's schema
    // still requires it and there is no per-minor response downgrade.
    expect(registry).toHaveProperty("docResident", false);
    expect(doc).toHaveProperty("docResident", true);
  });

  it("admits the narrow cloud arm WITHOUT the fields a replica cannot answer", () => {
    const cloud = tuiAgentRecordSummaryV12Schema.parse({
      origin: "cloud",
      tuiAgentId: "tui-2",
      ownerUserId: "user-1",
      hostId: "host-2",
      harnessId: "claude",
      parentId: null,
      title: "A remote agent",
      isTitleEditedByUser: false,
      createdAt: 1,
      updatedAt: 2,
      archived: false,
      revision: 7,
    });

    expect(cloud.origin).toBe("cloud");
    // The absences are the contract, not an oversight: no resume metadata
    // crosses the cloud metadata projection, which is what makes cloning a
    // replica structurally impossible rather than merely unimplemented.
    expect(cloud).not.toHaveProperty("harnessSessionId");
    expect(cloud).not.toHaveProperty("workspaceFolders");
    expect(cloud).not.toHaveProperty("agentMode");
    expect(cloud).not.toHaveProperty("archivedAt");
  });

  it("accepts a cloud row whose harness the cloud projection never carried", () => {
    // `harnessId` is read off `runSettingsSummary`, which a row written before
    // that field existed does not have. Nullable here and required on the
    // local arms: the roster shows the agent without a harness mark rather
    // than dropping it.
    const parsed = tuiAgentRecordSummaryV12Schema.safeParse({
      origin: "cloud",
      tuiAgentId: "tui-2",
      ownerUserId: "user-1",
      hostId: "host-2",
      harnessId: null,
      parentId: null,
      title: "",
      isTitleEditedByUser: false,
      createdAt: 1,
      updatedAt: 2,
      archived: false,
      revision: 7,
    });

    expect(parsed.success).toBe(true);
  });

  it("refuses a cloud row that omits its binding host", () => {
    // The binding host is how the row is ADDRESSED - live attach, and the
    // offline banner alike. A replica with no host could not be either.
    const parsed = tuiAgentRecordSummaryV12Schema.safeParse({
      origin: "cloud",
      tuiAgentId: "tui-2",
      ownerUserId: "user-1",
      hostId: "",
      harnessId: "claude",
      parentId: null,
      title: "",
      isTitleEditedByUser: false,
      createdAt: 1,
      updatedAt: 2,
      archived: false,
      revision: 7,
    });

    expect(parsed.success).toBe(false);
  });

  it("keeps the @1.1 row parseable, so a @1.1 client is unaffected by the widening", () => {
    // The registry arm is the `@1.1` row plus one key, and an added plain
    // object key is stripped by an older peer's schema. This is the property
    // the minor's additivity rests on.
    const served = tuiAgentRecordSummaryV12Schema.parse({
      ...V11_ROW,
      origin: "registry",
    });

    expect(tuiAgentRecordSummaryV11Schema.parse(served)).toEqual(V11_ROW);
  });
});
