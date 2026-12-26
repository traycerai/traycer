import { describe, expect, it } from "vitest";
import {
  browserSessionsV214,
  browserSessionsV215,
  isBrowserSessionsJarServerFrame,
  projectBrowserSessionsClientFrameToV214,
  projectBrowserSessionsClientFrameToV212,
  projectBrowserSessionsClientFrameToV29,
  projectBrowserSessionsServerFrameToV210,
  projectBrowserSessionsServerFrameToV211,
  projectBrowserSessionsServerFrameToV28,
  type BrowserSessionsClientFrame,
  type BrowserSessionsServerFrame,
} from "../contracts";
import { hostStreamRpcRegistry } from "../../registry";

const REQUEST: BrowserSessionsClientFrame = {
  kind: "electronTabSeedRequest",
  hasBinaryPayload: false,
  requestId: "seed-1",
  sessionId: "session-1",
  tabId: "tab-1",
  registrationId: "registration-1",
  url: "https://example.com/",
};
const RESULT: BrowserSessionsServerFrame = {
  kind: "electronTabSeedResult",
  hasBinaryPayload: false,
  requestId: "seed-1",
  seedStorageState: { cookies: [], origins: [] },
};

describe("browser.sessions@2.15", () => {
  it("is the registered head of the line", () => {
    const line = hostStreamRpcRegistry["browser.sessions"][2];
    expect(line.latestMinor).toBe(15);
    expect(line.versions[15].contract).toBe(browserSessionsV215);
  });

  it("carries the request and its answer, which 2.14 does not", () => {
    expect(browserSessionsV215.clientFrameSchema.parse(REQUEST)).toEqual(
      REQUEST,
    );
    expect(browserSessionsV215.serverFrameSchema.parse(RESULT)).toEqual(RESULT);
    expect(
      browserSessionsV214.clientFrameSchema.safeParse(REQUEST).success,
    ).toBe(false);
    expect(
      browserSessionsV214.serverFrameSchema.safeParse(RESULT).success,
    ).toBe(false);
  });

  it("sends neither to an older peer", () => {
    expect(projectBrowserSessionsClientFrameToV214(REQUEST)).toBeNull();
    expect(projectBrowserSessionsClientFrameToV212(REQUEST)).toBeNull();
    expect(projectBrowserSessionsClientFrameToV29(REQUEST)).toBeNull();
    expect(projectBrowserSessionsServerFrameToV211(RESULT)).toBeNull();
    expect(projectBrowserSessionsServerFrameToV210(RESULT)).toBeNull();
    expect(projectBrowserSessionsServerFrameToV28(RESULT)).toBeNull();
  });

  it("keeps the answer's cookies in the desktop's main process", () => {
    expect(isBrowserSessionsJarServerFrame(RESULT)).toBe(true);
  });
});
