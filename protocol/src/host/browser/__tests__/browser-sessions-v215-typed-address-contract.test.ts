import { describe, expect, it } from "vitest";
import {
  browserSessionsV214,
  browserSessionsV215,
  browserSessionsV216,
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

describe("browser.sessions@2.16", () => {
  it("is the registered head of the line", () => {
    const line = hostStreamRpcRegistry["browser.sessions"][2];
    expect(line.latestMinor).toBe(16);
    expect(line.versions[16].contract).toBe(browserSessionsV216);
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

  it("keeps native picture proofs and stamps on 2.16 only", () => {
    const checkNativePicture: BrowserSessionsServerFrame = {
      kind: "checkNativePicture",
      hasBinaryPayload: false,
      requestId: "picture-1",
      registrationId: "registration-1",
      tabId: "tab-1",
      frameDocument: {
        captureGeneration: 1,
        navigationGeneration: 2,
        viewGeneration: 3,
      },
      remainingMs: 300,
      proof: {
        kind: "typing",
        miniature: "AQID",
        documentToken: "x",
        targetToken: "y",
      },
    };
    const nativePictureResult: BrowserSessionsClientFrame = {
      kind: "nativePictureResult",
      hasBinaryPayload: false,
      requestId: "picture-1",
      matched: true,
    };
    const cdpRequest: BrowserSessionsServerFrame = {
      kind: "cdpRequest",
      hasBinaryPayload: false,
      requestId: "picture-2",
      tabId: "tab-1",
      registrationId: "registration-1",
      target: { kind: "root" },
      command: { kind: "cdpGetNavigationHistory" },
      pictureStamp: "stamp-1",
    };

    for (const frame of [checkNativePicture, cdpRequest]) {
      expect(browserSessionsV216.serverFrameSchema.parse(frame)).toEqual(frame);
      expect(
        browserSessionsV215.serverFrameSchema.safeParse(frame).success,
      ).toBe(false);
      expect(projectBrowserSessionsServerFrameToV211(frame)).toBeNull();
      expect(projectBrowserSessionsServerFrameToV210(frame)).toBeNull();
      expect(projectBrowserSessionsServerFrameToV28(frame)).toBeNull();
    }
    expect(
      browserSessionsV216.clientFrameSchema.parse(nativePictureResult),
    ).toEqual(nativePictureResult);
    expect(
      browserSessionsV215.clientFrameSchema.safeParse(nativePictureResult)
        .success,
    ).toBe(false);
    expect(
      projectBrowserSessionsClientFrameToV214(nativePictureResult),
    ).toBeNull();
    expect(
      projectBrowserSessionsClientFrameToV212(nativePictureResult),
    ).toBeNull();
    expect(
      projectBrowserSessionsClientFrameToV29(nativePictureResult),
    ).toBeNull();
  });

  it("keeps the answer's cookies in the desktop's main process", () => {
    expect(isBrowserSessionsJarServerFrame(RESULT)).toBe(true);
  });
});
