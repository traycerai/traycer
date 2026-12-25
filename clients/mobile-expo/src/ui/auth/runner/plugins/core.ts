/**
 * Expo implementations of the native plugins today's phone shell
 * (`clients/mobile/src`) imports. Metro resolves `@capacitor/*` to this folder,
 * so the shell's own runner host runs here unchanged.
 */
import { Platform } from "react-native";

export interface PluginListenerHandle {
  remove(): Promise<void>;
}

export interface HttpResponse {
  readonly status: number;
  readonly headers: Record<string, string>;
  readonly url: string;
  readonly data: string;
}

const provided = new Map<string, object>();

/** Backs `registerPlugin(name)`. A plugin nobody provided rejects each call. */
export function providePlugin(name: string, plugin: object): void {
  provided.set(name, plugin);
}

export const Capacitor = {
  isNativePlatform: (): boolean => true,
  getPlatform: (): string => Platform.OS,
  isPluginAvailable: (name: string): boolean => provided.has(name),
};

export function registerPlugin(name: string): object {
  return new Proxy(
    {},
    {
      get(_target, method) {
        // An awaited value is asked for `then`; a plugin is not a promise.
        if (method === "then") return undefined;
        return async (...args: readonly unknown[]): Promise<unknown> => {
          const plugin = provided.get(name);
          const run: unknown =
            plugin === undefined ? undefined : Reflect.get(plugin, method);
          if (plugin === undefined || typeof run !== "function")
            throw new Error(`${name}.${String(method)} is not implemented`);
          return Reflect.apply(run, plugin, args);
        };
      },
    },
  );
}

/** Follows no redirect: a request sent here carries a credential. */
export const CapacitorHttp = {
  async request(options: {
    readonly url: string;
    readonly method: string;
    readonly headers: Record<string, string>;
    readonly data?: unknown;
  }): Promise<HttpResponse> {
    const { data } = options;
    const response = await fetch(options.url, {
      method: options.method,
      headers: options.headers,
      redirect: "manual",
      ...(data === undefined || data === null
        ? {}
        : { body: typeof data === "string" ? data : JSON.stringify(data) }),
    });
    return {
      status: response.status,
      headers: Object.fromEntries(response.headers.entries()),
      url: response.url,
      data: await response.text(),
    };
  },
};
