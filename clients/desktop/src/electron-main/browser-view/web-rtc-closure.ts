import { join } from "node:path";
import type { Session } from "electron";
import {
  WEB_RTC_POLICY,
  WEB_RTC_POLICY_HEADER,
} from "../../ipc-contracts/web-rtc-policy";

const closedSessions = new WeakSet<object>();

/**
 * Closes WebRTC in every page of a session, for the rest of the run. WebRTC
 * does not use the session's proxy for all it does: it looks up the names a
 * page gives it, and sends to them, from this computer.
 *
 * Two parts, and neither is enough alone (Electron 45.8.2):
 *
 * - Every page comes with a policy that refuses WebRTC. Chromium then ignores
 *   the servers a page names, also in the blank pages it opens. It still looks
 *   up a computer named in a session description.
 * - A preload takes the constructor out of every page, embedded ones
 *   included. No preload runs in a frame's blank page.
 *
 * Under this policy Chromium closes a tab whose page uses WebRTC in a frame of
 * its own site. The preload keeps that from pages that reach the frame in the
 * usual way.
 *
 * A page only gets the policy from a response, so the ones that would come
 * without it are refused (`isFetchedAhead`, signed exchanges) or given it by
 * the service worker that makes them.
 */
export function closeWebRtc(target: Session): void {
  if (closedSessions.has(target)) return;
  closedSessions.add(target);
  // `dist/main/index.js` → `dist/preload/`.
  const preloads = join(__dirname, "..", "preload");
  target.registerPreloadScript({
    type: "frame",
    filePath: join(preloads, "web-rtc-frame.js"),
  });
  target.registerPreloadScript({
    type: "service-worker",
    filePath: join(preloads, "web-rtc-service-worker.js"),
  });
  target.webRequest.onHeadersReceived(
    { urls: ["<all_urls>"], types: ["mainFrame", "subFrame", "object"] },
    (details, callback) => {
      const headers = Object.entries(details.responseHeaders ?? {});
      // The page inside a signed exchange has its own headers, not these.
      if (
        valuesOf(headers, "content-type").some((value) =>
          value.toLowerCase().startsWith("application/signed-exchange"),
        )
      ) {
        callback({ cancel: true });
        return;
      }
      if (bringsNoPage(details.statusCode, headers)) {
        callback({});
        return;
      }
      // Only the first policy counts, so a page's own one goes.
      const kept = headers.filter(
        ([name]) => name.toLowerCase() !== WEB_RTC_POLICY_HEADER.toLowerCase(),
      );
      callback({
        responseHeaders: {
          ...Object.fromEntries(kept),
          [WEB_RTC_POLICY_HEADER]: [WEB_RTC_POLICY],
        },
      });
    },
  );
}

type HeaderLines = readonly (readonly [string, readonly string[]])[];

function valuesOf(headers: HeaderLines, name: string): readonly string[] {
  return headers.flatMap(([key, values]) =>
    key.toLowerCase() === name ? values : [],
  );
}

/**
 * Whether Chromium follows this response to another address or saves it as a
 * file. Those keep their headers as they came: Electron garbles every byte
 * that is not UTF-8 in headers it is given back, and some sites send such an
 * address or file name. Never wider than Chromium's own conditions: a page let
 * through here would have no policy.
 */
function bringsNoPage(statusCode: number, headers: HeaderLines): boolean {
  if (
    [301, 302, 303, 307, 308].includes(statusCode) &&
    valuesOf(headers, "location").some((value) => value !== "")
  ) {
    return true;
  }
  const dispositions = valuesOf(headers, "content-disposition");
  return (
    dispositions.length === 1 && /^attachment[ \t]*(;|$)/i.test(dispositions[0])
  );
}

export function isWebRtcClosed(target: object): boolean {
  return closedSessions.has(target);
}

/**
 * Whether Chromium asks for this page before the person visits it. Such a page
 * loses the headers `closeWebRtc` adds; refused, the visit loads it afresh.
 */
export function isFetchedAhead(
  requestHeaders: Readonly<Record<string, string>>,
): boolean {
  return Object.entries(requestHeaders).some(
    ([name, value]) =>
      name.toLowerCase() === "sec-purpose" && value.includes("prefetch"),
  );
}
