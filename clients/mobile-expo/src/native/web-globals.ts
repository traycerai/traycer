/**
 * The browser globals the shared `@/…` modules read while they load. Imported
 * first in `index.ts`: a store reads its saved value as its module runs.
 */
import "expo-sqlite/localStorage/install";
import { Platform } from "react-native";
import app from "../../app.json";
import { copyText, readText } from "./clipboard";
import { EnglishListFormat } from "./list-format";
import { createLocks } from "./locks";
import { Segmenter } from "./segmenter";

declare global {
  var __ExpoImportMetaRegistry: object;
}

// Expo rewrites `import.meta` to this object, which has no `env` of its own.
Object.assign(globalThis.__ExpoImportMetaRegistry, {
  env: {
    DEV: false,
    PROD: true,
    MODE: "production",
    VITE_APP_VERSION: app.expo.version,
    VITE_APP_BUILD_REVISION: undefined,
  },
});

// What an iPhone's own web view answers, which is what today's app reads.
if (navigator.userAgent === undefined) {
  Object.assign(navigator, {
    userAgent: `Mozilla/5.0 (iPhone; CPU iPhone OS ${String(Platform.Version).replaceAll(".", "_")} like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148`,
    clipboard: { writeText: copyText, readText },
  });
}

const events = new EventTarget();
Object.assign(globalThis, {
  addEventListener: events.addEventListener.bind(events),
  removeEventListener: events.removeEventListener.bind(events),
  dispatchEvent: events.dispatchEvent.bind(events),
});

// The one array method the phone's engine lacks. Not enumerable, so `for…in`
// over an array still sees only its items.
if (!("toSorted" in Array.prototype)) {
  Object.defineProperty(Array.prototype, "toSorted", {
    configurable: true,
    writable: true,
    value: function toSorted<T>(
      this: ArrayLike<T>,
      compare: ((a: T, b: T) => number) | undefined,
    ): T[] {
      return Array.from(this).sort(compare);
    },
  });
}

if (!("Segmenter" in Intl)) Object.assign(Intl, { Segmenter });
if (!("ListFormat" in Intl)) {
  Object.assign(Intl, { ListFormat: EnglishListFormat });
}

// The shared draft stores save only while they hold a named lock.
if (!("locks" in navigator)) Object.assign(navigator, { locks: createLocks() });

if (!("groupBy" in Map)) {
  Object.assign(Map, {
    groupBy<K, T>(items: Iterable<T>, keyOf: (item: T, index: number) => K) {
      const groups = new Map<K, T[]>();
      let index = 0;
      for (const item of items) {
        const key = keyOf(item, index);
        const group = groups.get(key);
        if (group === undefined) groups.set(key, [item]);
        else group.push(item);
        index += 1;
      }
      return groups;
    },
  });
}

if (!("withResolvers" in Promise)) {
  Object.assign(Promise, {
    withResolvers<T>() {
      let resolve: (value: T | PromiseLike<T>) => void = () => undefined;
      let reject: (reason: unknown) => void = () => undefined;
      const promise = new Promise<T>((onResolve, onReject) => {
        resolve = onResolve;
        reject = onReject;
      });
      return { promise, resolve, reject };
    },
  });
}
