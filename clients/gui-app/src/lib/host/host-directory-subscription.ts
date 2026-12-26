import type { Disposable } from "@traycer-clients/shared/platform/uri-callback";
import type { HostDirectoryService } from "./host-directory-service";

interface DirectorySubscription {
  readonly listeners: Set<() => void>;
  readonly subscription: Disposable;
}

const subscriptions = new WeakMap<
  HostDirectoryService,
  DirectorySubscription
>();

/** Share the query's directory listener with synchronous listing readers. */
export function subscribeToHostDirectory(
  directory: HostDirectoryService,
  notify: () => void,
): Disposable {
  let shared = subscriptions.get(directory);
  if (shared === undefined) {
    const listeners = new Set<() => void>();
    shared = {
      listeners,
      subscription: directory.onChange(() => {
        for (const listener of listeners) listener();
      }),
    };
    subscriptions.set(directory, shared);
  }
  shared.listeners.add(notify);
  return {
    dispose: () => {
      if (!shared.listeners.delete(notify) || shared.listeners.size > 0) return;
      subscriptions.delete(directory);
      shared.subscription.dispose();
    },
  };
}
