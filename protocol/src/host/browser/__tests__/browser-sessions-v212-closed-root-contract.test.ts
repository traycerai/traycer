import { describe, expect, it } from "vitest";
import { dispatchCuratedCdp } from "@traycer/protocol/host/browser/cdp-dispatch";
import {
  BROWSER_SESSIONS_CLOSED_ROOT_MINOR,
  browserSessionsV211,
  browserSessionsV212,
  projectBrowserSessionsServerFrameToV210,
  projectBrowserSessionsServerFrameToV211,
} from "@traycer/protocol/host/browser/contracts";
import { hostStreamRpcRegistry } from "@traycer/protocol/host/registry";

const COMMAND = {
  kind: "cdpResolveClosedRoot",
  objectId: "host-1",
  executionContextId: 21,
} as const;

describe("browser.sessions@2.12 closed shadow root contract", () => {
  it("carries the command and its answer on 2.12 only", () => {
    const request = {
      kind: "cdpRequest",
      hasBinaryPayload: false,
      requestId: "request-1",
      tabId: "tab-1",
      registrationId: "registration-1",
      target: { kind: "root" },
      command: COMMAND,
    };
    const line = hostStreamRpcRegistry["browser.sessions"][2];
    expect(line.versions[BROWSER_SESSIONS_CLOSED_ROOT_MINOR]?.contract).toBe(
      browserSessionsV212,
    );

    const live = browserSessionsV212.serverFrameSchema.parse(request);
    expect(live).toEqual(request);
    expect(
      browserSessionsV211.serverFrameSchema.safeParse(request).success,
    ).toBe(false);
    expect(projectBrowserSessionsServerFrameToV211(live)).toBeNull();
    expect(projectBrowserSessionsServerFrameToV210(live)).toBeNull();

    for (const objectId of ["closed-root", null]) {
      const result = {
        kind: "cdpResult",
        hasBinaryPayload: false,
        requestId: "request-1",
        result: { kind: "cdpResolveClosedRoot", ok: true, objectId },
      };
      expect(browserSessionsV212.clientFrameSchema.parse(result)).toEqual(
        result,
      );
      expect(
        browserSessionsV211.clientFrameSchema.safeParse(result).success,
      ).toBe(false);
    }
  });

  const resolveWith = async (shadowRoots: unknown) => {
    const calls: { method: string; params: unknown }[] = [];
    const result = await dispatchCuratedCdp(async (method, params) => {
      calls.push({ method, params });
      return method === "DOM.describeNode"
        ? { node: { shadowRoots } }
        : { object: { objectId: "closed-root" } };
    }, COMMAND);
    return { calls, result };
  };

  it("resolves the closed root among an element's shadow roots into the asked world", async () => {
    const { calls, result } = await resolveWith([
      { shadowRootType: "user-agent", backendNodeId: 41 },
      { shadowRootType: "closed", backendNodeId: 42 },
    ]);
    expect(result).toEqual({
      kind: "cdpResolveClosedRoot",
      ok: true,
      objectId: "closed-root",
    });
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
      shadowRoots: [
        { shadowRootType: "open", backendNodeId: 40 },
        { shadowRootType: "user-agent", backendNodeId: 41 },
      ],
    },
  ])("answers null for $name", async ({ shadowRoots }) => {
    const { calls, result } = await resolveWith(shadowRoots);
    expect(result).toMatchObject({ ok: true, objectId: null });
    expect(calls).toHaveLength(1);
  });

  it("rejects a closed root the browser gives no node id for", async () => {
    await expect(resolveWith([{ shadowRootType: "closed" }])).rejects.toThrow(
      "backendNodeId",
    );
  });
});
