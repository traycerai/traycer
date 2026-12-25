import { contextBridge } from "electron";
import {
  WEB_RTC_POLICY,
  WEB_RTC_POLICY_HEADER,
} from "../ipc-contracts/web-rtc-policy";

interface PageFetchEvent {
  readonly request: Request;
  respondWith(response: Response | PromiseLike<Response>): void;
}

declare const FetchEvent: { readonly prototype: PageFetchEvent };
declare const InstallEvent: { readonly prototype: object };

/**
 * Gives a page that a service worker answers with the policy every other page
 * gets from its response. For sessions
 * `electron-main/browser-view/web-rtc-closure.ts` closed.
 *
 * All it needs is taken from the browser now, before the worker's own script
 * can replace any of it.
 */
contextBridge.executeInMainWorld({
  func: (policyHeader: string, policy: string) => {
    const { apply } = Reflect;
    const NativeHeaders = Headers;
    const NativeResponse = Response;
    const setHeader = Headers.prototype.set;
    const respondWith = FetchEvent.prototype.respondWith;
    const reader = <Owner extends object, Key extends keyof Owner>(
      owner: Owner,
      key: Key,
    ): ((self: Owner) => Owner[Key]) => {
      const read = Object.getOwnPropertyDescriptor(owner, key)?.get;
      if (read === undefined) throw new Error(`${String(key)} has no getter`);
      return (self) => apply(read, self, []);
    };
    const requestOf = reader(FetchEvent.prototype, "request");
    const modeOf = reader(Request.prototype, "mode");
    const typeOf = reader(Response.prototype, "type");
    const bodyOf = reader(Response.prototype, "body");
    const statusOf = reader(Response.prototype, "status");
    const statusTextOf = reader(Response.prototype, "statusText");
    const headersOf = reader(Response.prototype, "headers");

    const withPolicy = async (
      answer: Response | PromiseLike<Response>,
    ): Promise<Response> => {
      const response = await answer;
      // The browser follows this redirect itself and asks for the next page.
      if (typeOf(response) === "opaqueredirect") return response;
      const headers = new NativeHeaders(headersOf(response));
      apply(setHeader, headers, [policyHeader, policy]);
      return new NativeResponse(bodyOf(response), {
        status: statusOf(response),
        statusText: statusTextOf(response),
        headers,
      });
    };
    FetchEvent.prototype.respondWith = function (this: PageFetchEvent, answer) {
      apply(respondWith, this, [
        modeOf(requestOf(this)) === "navigate" ? withPolicy(answer) : answer,
      ]);
    };
    // A static route answers from a cache without asking the worker.
    Reflect.deleteProperty(InstallEvent.prototype, "addRoutes");
  },
  args: [WEB_RTC_POLICY_HEADER, WEB_RTC_POLICY],
});
