import { scopedPersistKey } from "@/lib/persist/keys";

export interface ReconnectOwnerKey {
  readonly userId: string;
  readonly epicId: string;
  readonly chatId: string;
}

export interface ReconnectOwner {
  readonly blocked: (key: ReconnectOwnerKey) => boolean;
  readonly claim: (key: ReconnectOwnerKey) => boolean;
  /** Await once per batch before dispatch. A release cancels a pending grant. */
  readonly ready: () => Promise<boolean>;
  readonly release: () => void;
  readonly subscribe: (listener: () => void) => () => void;
}

function ownerName(key: ReconnectOwnerKey): string {
  return scopedPersistKey(
    "reconnect-send-owner",
    JSON.stringify([key.userId, key.epicId, key.chatId]),
  );
}

const localOwners = new Set<string>();
const requests = new Map<string, Promise<void>>();
const watching = new Set<string>();
const listeners = new Set<(name: string) => void>();

function notify(name: string): void {
  for (const listener of listeners) listener(name);
}

function clearMarker(name: string, token: string): void {
  try {
    if (window.localStorage.getItem(name) === token)
      window.localStorage.removeItem(name);
  } catch {
    // A later reader can retire the marker under the Web Lock.
  }
}

// A marker makes a live press synchronous even in a just-opened window.
// Only the Web Lock proves ownership. Queue a reader behind the holder so
// a crashed window's marker cannot keep a chat blocked after the lock dies.
function watchRelease(locks: LockManager, name: string, token: string): void {
  if (watching.has(name)) return;
  watching.add(name);
  void locks
    .request(name, () => clearMarker(name, token))
    .then(
      () => {
        watching.delete(name);
        notify(name);
      },
      () => watching.delete(name),
    );
}

// release() ends the tile's ownership synchronously. A new local batch can
// start before the browser has finished dropping the previous Web Lock.
function requestOwner(
  locks: LockManager,
  name: string,
  acquire: (lock: Lock | null) => Promise<void> | undefined,
  failed: () => void,
): void {
  const ask = (): Promise<void> =>
    locks.request(name, { ifAvailable: true }, acquire);
  const previous = requests.get(name);
  const request = (previous ? previous.then(ask) : ask()).catch(failed);
  requests.set(name, request);
  void request.then(() => {
    if (requests.get(name) === request) requests.delete(name);
  });
}

/** One tile holds a chat through the last waiting send's acknowledgement. */
export function createReconnectOwner(): ReconnectOwner {
  const browser: { readonly locks?: LockManager } = navigator;
  const locks = browser.locks;
  let waitingFor: string | null = null;
  let held: string | null = null;
  let ready = Promise.resolve(false);
  let end: (() => void) | null = null;

  function blocked(key: ReconnectOwnerKey): boolean {
    const name = ownerName(key);
    if (held === name) return false;
    if (!localOwners.has(name)) {
      if (!locks) return false;
      try {
        const token = window.localStorage.getItem(name);
        if (token === null) return false;
        watchRelease(locks, name, token);
      } catch {
        // A window without storage cannot advertise a cross-window claim.
        return false;
      }
    }
    waitingFor = name;
    return true;
  }

  function release(): void {
    if (end) end();
    else ready = Promise.resolve(false);
  }

  function claim(key: ReconnectOwnerKey): boolean {
    const name = ownerName(key);
    if (held !== null) return held === name;
    if (blocked(key)) return false;
    const token = crypto.randomUUID();
    const grant = Promise.withResolvers<boolean>();
    const done = Promise.withResolvers<void>();
    waitingFor = null;
    localOwners.add(name);
    held = name;
    ready = grant.promise;

    function finish(contended: boolean): void {
      if (ready !== grant.promise) return;
      end = null;
      held = null;
      localOwners.delete(name);
      window.removeEventListener("pagehide", release);
      grant.resolve(false);
      done.resolve();
      if (locks && contended) {
        waitingFor = name;
        watchRelease(locks, name, token);
      } else {
        if (locks) clearMarker(name, token);
        notify(name);
      }
    }

    end = () => {
      finish(false);
      if (ready === grant.promise) ready = Promise.resolve(false);
    };
    window.addEventListener("pagehide", release);
    if (!locks) {
      grant.resolve(true);
      return true;
    }
    try {
      window.localStorage.setItem(name, token);
      requestOwner(
        locks,
        name,
        (lock) => {
          if (ready !== grant.promise) return;
          if (lock === null) {
            finish(true);
            return;
          }
          // Two windows can both have observed an empty slot. Republish the
          // winner before allowing its first dispatch.
          window.localStorage.setItem(name, token);
          grant.resolve(true);
          return done.promise;
        },
        () => finish(false),
      );
      return true;
    } catch {
      finish(false);
      return false;
    }
  }

  return {
    blocked,
    claim,
    ready: () => ready,
    release,
    subscribe(listener) {
      const onRelease = (name: string): void => {
        if (waitingFor === name) listener();
      };
      listeners.add(onRelease);
      return () => {
        listeners.delete(onRelease);
      };
    },
  };
}
