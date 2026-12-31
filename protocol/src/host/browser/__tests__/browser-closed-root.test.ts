import { describe, expect, it } from "vitest";
import { resolveClosedRoot } from "@traycer/protocol/host/browser/cdp-dispatch";

const OPEN = { shadowRootType: "open", backendNodeId: 40 };
const BROWSERS_OWN = { shadowRootType: "user-agent", backendNodeId: 41 };
const CLOSED = { shadowRootType: "closed", backendNodeId: 42 };

function resolveAmong(shadowRoots: unknown, resolved: () => unknown) {
  const calls: { method: string; params: unknown }[] = [];
  const root = resolveClosedRoot(
    async (method, params) => {
      calls.push({ method, params });
      return method === "DOM.describeNode"
        ? { node: { shadowRoots } }
        : resolved();
    },
    "host-1",
    21,
  );
  return { root, calls };
}

const closedRoot = () => ({ object: { objectId: "closed-root" } });

describe("resolveClosedRoot", () => {
  it("resolves the closed root among an element's shadow roots into the asked world", async () => {
    const { root, calls } = resolveAmong([BROWSERS_OWN, CLOSED], closedRoot);

    await expect(root).resolves.toBe("closed-root");
    expect(calls).toEqual([
      { method: "DOM.describeNode", params: { objectId: "host-1" } },
      {
        method: "DOM.resolveNode",
        params: { backendNodeId: 42, executionContextId: 21 },
      },
    ]);
  });

  it.each([
    { name: "no shadow root", shadowRoots: undefined },
    {
      name: "an open and a browser's own root",
      shadowRoots: [OPEN, BROWSERS_OWN],
    },
  ])("answers null for $name", async ({ shadowRoots }) => {
    const { root, calls } = resolveAmong(shadowRoots, closedRoot);

    await expect(root).resolves.toBeNull();
    expect(calls).toHaveLength(1);
  });

  it("rejects when the browser cannot resolve the closed root", async () => {
    const { root } = resolveAmong([CLOSED], () => {
      throw new Error("No node with given id found");
    });

    await expect(root).rejects.toThrow("No node with given id found");
  });

  it("rejects a closed root the browser gives no node id for", async () => {
    const { root } = resolveAmong([{ shadowRootType: "closed" }], closedRoot);

    await expect(root).rejects.toThrow("backendNodeId");
  });
});
