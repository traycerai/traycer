import { globSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { runInThisContext } from "node:vm";
import { gzipSync } from "node:zlib";
import { afterEach, describe, expect, it, vi } from "vitest";

type Phone = "android" | "ios";

interface NativeCall {
  readonly pluginId: string;
  readonly options: {
    readonly method: string;
    readonly headers: Record<string, string>;
    readonly data: unknown;
    readonly dataType: string;
  };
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
    // The bridge replaces these; stubbing them first lets the cleanup restore them.
    vi.stubGlobal("fetch", vi.fn());
    vi.stubGlobal("XMLHttpRequest", XMLHttpRequest);
    vi.stubGlobal("Capacitor", undefined);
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
      const report = Uint8Array.from(gzipSync('{"event":"app_opened"}'));
      const { options } = await postedToNative(phone, report.buffer);

      // Native decodes `data` only for this type, and only from strict base64.
      expect(options.dataType).toBe("file");
      expect(options.data).toBe(Buffer.from(report).toString("base64"));
      // Without a content type or as a GET, native leaves the body out.
      expect(options.method).toBe("POST");
      expect(new Headers(options.headers).get("content-type")).toContain(
        "text/plain",
      );
    },
  );
});
