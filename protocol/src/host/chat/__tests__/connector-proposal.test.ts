import { describe, expect, it } from "vitest";
import { upgradeRequestToVersion } from "@traycer/protocol/framework/index";
import { hostRpcRegistry } from "@traycer/protocol/host/registry";

const line = hostRpcRegistry["chat.connectorProposal"];
const request = {
  epicId: "epic-1",
  chatId: "chat-1",
  blockId: "block-1",
};

describe("chat.connectorProposal versions", () => {
  it("takes a 1.0 dismissal on 1.1", () => {
    const sent = line[1].versions[0].contract.requestSchema.parse({
      ...request,
      action: "dismiss",
    });
    const upgraded = upgradeRequestToVersion(
      line,
      { major: 1, minor: 0 },
      { major: 1, minor: 1 },
      sent,
    );

    expect(line[1].versions[1].contract.requestSchema.parse(upgraded)).toEqual({
      ...request,
      action: "dismiss",
    });
  });

  it("refuses `added` on 1.0", () => {
    const added = { ...request, action: "added" };

    expect(
      line[1].versions[0].contract.requestSchema.safeParse(added).success,
    ).toBe(false);
    expect(
      line[1].versions[1].contract.requestSchema.safeParse(added).success,
    ).toBe(true);
  });

  it("only lets a 1.2 caller reopen a dismissed proposal", () => {
    const reopen = { ...request, action: "reopen" };

    expect(
      line[1].versions[1].contract.requestSchema.safeParse(reopen).success,
    ).toBe(false);
    expect(line[1].versions[2].contract.requestSchema.parse(reopen)).toEqual(
      reopen,
    );
  });
});
