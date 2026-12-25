import { beforeEach, describe, expect, it, vi } from "vitest";
import { session } from "electron";
import {
  WEB_RTC_POLICY,
  WEB_RTC_POLICY_HEADER,
} from "../../../ipc-contracts/web-rtc-policy";
import { closeWebRtc } from "../web-rtc-closure";

interface ReceivedDetails {
  readonly statusCode: number;
  readonly responseHeaders: Record<string, string[]>;
}

type ReceivedListener = (
  details: ReceivedDetails,
  callback: (response: object) => void,
) => void;

const registered = vi.hoisted(() => ({
  preloads: [] as object[],
  listeners: [] as ReceivedListener[],
}));

vi.mock("electron", () => ({
  session: {
    // A new object each time: a session is closed once for the whole run.
    fromPartition: () => ({
      registerPreloadScript: (script: object): string => {
        registered.preloads.push(script);
        return "preload";
      },
      webRequest: {
        onHeadersReceived: (
          _filter: object,
          listener: ReceivedListener,
        ): void => {
          registered.listeners.push(listener);
        },
      },
    }),
  },
}));

function answerTo(details: ReceivedDetails): object[] {
  closeWebRtc(session.fromPartition("closed"));
  const listener = registered.listeners.at(-1);
  if (listener === undefined) throw new Error("headers listener missing");
  const answers: object[] = [];
  listener(details, (response) => answers.push(response));
  return answers;
}

beforeEach(() => {
  registered.preloads.length = 0;
  registered.listeners.length = 0;
});

describe("WebRTC closure of a session", () => {
  it("gives a page the policy in place of its own, whatever its letter case", () => {
    const answers = answerTo({
      statusCode: 200,
      responseHeaders: {
        "content-type": ["text/html"],
        "connection-allowlist": ["webrtc=allow"],
        "CONNECTION-ALLOWLIST": ["webrtc=allow"],
      },
    });

    expect(answers).toStrictEqual([
      {
        responseHeaders: {
          "content-type": ["text/html"],
          [WEB_RTC_POLICY_HEADER]: [WEB_RTC_POLICY],
        },
      },
    ]);
  });

  it("refuses a signed exchange", () => {
    const answers = answerTo({
      statusCode: 200,
      responseHeaders: {
        "Content-Type": ["Application/Signed-Exchange;v=b3"],
      },
    });

    expect(answers).toStrictEqual([{ cancel: true }]);
  });

  it.each<[string, number, Record<string, string[]>]>([
    ["a 301 redirect", 301, { location: ["/next"] }],
    ["a 302 redirect", 302, { Location: ["/next"] }],
    ["a 303 redirect", 303, { location: ["/next"] }],
    ["a 307 redirect", 307, { location: ["/next"] }],
    ["a 308 redirect", 308, { location: ["/next"] }],
    [
      "a download",
      200,
      { "Content-Disposition": ["attachment; filename=a.html"] },
    ],
  ])("leaves the headers of %s as they came", (_name, statusCode, headers) => {
    expect(answerTo({ statusCode, responseHeaders: headers })).toStrictEqual([
      {},
    ]);
  });

  it.each<[string, number, Record<string, string[]>]>([
    ["a 302 without a location", 302, {}],
    ["a 302 with an empty location", 302, { location: [""] }],
    ["a 300 with a location", 300, { location: ["/next"] }],
    [
      "two dispositions",
      200,
      { "content-disposition": ["attachment", "inline"] },
    ],
    [
      "two dispositions under differently cased names",
      200,
      {
        "Content-Disposition": ["inline"],
        "content-disposition": ["attachment"],
      },
    ],
    [
      "attachment before a no-break space",
      200,
      { "content-disposition": ["attachment\u00a0"] },
    ],
    [
      "attachment only as a parameter",
      200,
      { "content-disposition": ["inline; x=attachment;"] },
    ],
  ])("gives the policy to %s", (_name, statusCode, headers) => {
    expect(answerTo({ statusCode, responseHeaders: headers })).toStrictEqual([
      {
        responseHeaders: {
          ...headers,
          [WEB_RTC_POLICY_HEADER]: [WEB_RTC_POLICY],
        },
      },
    ]);
  });

  it("registers once for a session closed twice", () => {
    const target = session.fromPartition("closed");

    closeWebRtc(target);
    closeWebRtc(target);

    expect(registered.listeners).toHaveLength(1);
    expect(registered.preloads).toEqual([
      expect.objectContaining({ type: "frame" }),
      expect.objectContaining({ type: "service-worker" }),
    ]);
  });
});
