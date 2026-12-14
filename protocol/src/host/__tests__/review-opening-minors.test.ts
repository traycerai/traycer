import { expect, it } from "vitest";
import { validateVersionedStreamRpcRegistry } from "@traycer/protocol/framework/versioned-stream-rpc";
import { hostStreamRpcRegistry } from "../registry";

it("keeps bound Git and PR negotiation compatible with the released stream minors", () => {
  expect(() =>
    validateVersionedStreamRpcRegistry({
      "git.subscribeStatus": hostStreamRpcRegistry["git.subscribeStatus"],
      "pr.subscribeDetail": hostStreamRpcRegistry["pr.subscribeDetail"],
    }),
  ).not.toThrow();
});
