import { globSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { runInThisContext } from "node:vm";
import { gunzipSync, gzipSync } from "node:zlib";
import { afterEach, describe, expect, it, vi } from "vitest";

type Phone = "android" | "ios";

interface NativeCall {
  readonly pluginId: string;
  readonly options: { readonly data: unknown; readonly dataType: string };
}

const capacitorPackages = resolve(
  import.meta.dirname,
  "../node_modules/@capacitor",
);

/** The bridge script Capacitor injects into the page on this phone. */
function shippedBridge(phone: Phone): string {
  const root = resolve(capacitorPackages, phone);
  const [path, ...others] = globSync("**/native-bridge.js", {
    cwd: root,
    exclude: ["**/build/**"],
  });
  expect(others).toEqual([]);
  return readFileSync(resolve(root, path), "utf8");
}

/** Posts `body` through the bridge's `fetch`; resolves with what reaches native. */
function postedToNative(phone: Phone, body: ArrayBuffer): Promise<NativeCall> {
  return new Promise((resolveCall) => {
    // Only what survives JSON crosses to the native side.
    const receive = (json: string): void => {
      const call: NativeCall = JSON.parse(json);
      if (call.pluginId === "CapacitorHttp") resolveCall(call);
    };
    if (phone === "android") {
      vi.stubGlobal("androidBridge", { postMessage: receive });
    } else {
      vi.stubGlobal("webkit", {
        messageHandlers: {
          bridge: {
            postMessage: (call: unknown) => receive(JSON.stringify(call)),
          },
        },
      });
    }
    // `CapacitorHttp.enabled`, in each form a Capacitor version has read it.
    vi.stubGlobal("CapacitorNativeConfig", { httpEnabled: true });
    vi.stubGlobal("CapacitorHttpAndroidInterface", { isEnabled: () => true });
    vi.stubGlobal("prompt", () => "true");
    // The bridge replaces `fetch`; stubbing it first lets the cleanup restore it.
    vi.stubGlobal("fetch", vi.fn());
    runInThisContext(shippedBridge(phone));
    void fetch("https://reports.invalid/e/", {
      method: "POST",
      headers: { "Content-Type": "text/plain" },
      body,
    });
  });
}

afterEach(() => {
  vi.unstubAllGlobals();
});

// PostHog posts its reports as a gzipped `ArrayBuffer`. Capacitor 8 passed that
// to native as an empty object, so no phone report arrived.
describe("a compressed report sent through Capacitor's native HTTP", () => {
  it.each<Phone>(["android", "ios"])(
    "reaches native whole on %s",
    async (phone) => {
      const report = JSON.stringify({ event: "app_opened" });
      const call = await postedToNative(
        phone,
        Uint8Array.from(gzipSync(report)).buffer,
      );

      // Native decodes base64 only for this type.
      expect(call.options.dataType).toBe("file");
      const received = Buffer.from(String(call.options.data), "base64");
      expect(gunzipSync(received).toString()).toBe(report);
    },
  );
});
