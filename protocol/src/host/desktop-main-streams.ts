import { defineVersionedStreamRpcRegistry } from "@traycer/protocol/framework/versioned-stream-rpc";
import {
  browserSessionsV20,
  browserSessionsV21,
  browserSessionsV22,
  browserSessionsV23,
  browserSessionsV24,
  browserSessionsV25,
  browserSessionsV26,
  browserSessionsV27,
  browserSessionsV28,
  browserSessionsV29,
  browserSessionsV210,
  browserSessionsV211,
  browserSessionsV212,
  browserSessionsV213,
  browserSessionsV214,
} from "@traycer/protocol/host/browser/contracts";
import { browserSessionsV10 } from "@traycer/protocol/host/browser/contracts-v1";
import { browserDesktopControlV10 } from "@traycer/protocol/host/browser/desktop-control";
import {
  nativeCaptureOpenV10,
  nativeCaptureOpenV11,
  nativeCaptureOpenV12,
  nativeCaptureOpenV13,
} from "@traycer/protocol/host/browser/native-capture";
import {
  hostInventorySubscribeV10,
  hostInventorySubscribeV11,
  hostInventorySubscribeV12,
  hostInventorySubscribeV13,
} from "@traycer/protocol/host/host-inventory";

/**
 * The streams the desktop's main process opens to its own computer's host.
 * `registry.ts` spreads these same objects into the list of every stream, so a
 * method has one definition; main carries this one alone, because loading the
 * whole list costs every launch. A host checks a direct `/stream` connection
 * method by method, so a caller may name only what it opens. The relay checks
 * the whole list, and a connection over it carries `registry.ts`.
 */

// A literal of its own, so declaration emission can retain each version's
// precise type without hitting TS7056.
export const BROWSER_SESSIONS_STREAM_DEFINITION = {
  // Two majors, and both served, as for `browser.screencast`: `@1.0` is what
  // the v1.3.0 release shipped, frozen in `browser/contracts-v1.ts` and
  // addressed by `epicId`; `@2.0` is the live line in `browser/contracts.ts`,
  // addressed by a scope so the Start Page can speak for the device's
  // epic-less inventory, and carrying the placement handoff token,
  // window-bound tabs and the `attachTab` / `moveTab` frames. A major rather
  // than a minor because the open request changed shape and the released
  // peer's `.strict()` frame schemas reject every added field - version-gated
  // emission cannot reach a client that drops the frame. The GUI
  // feature-detects browser support by these two NAMES in the host's openAck
  // manifest, so a served major is the only way to evolve them
  // (`released-stream-surface-compat.test.ts`).
  "browser.sessions": {
    1: {
      latestMinor: 0,
      versions: {
        0: {
          contract: browserSessionsV10,
        },
      },
    },
    2: {
      latestMinor: 14,
      versions: {
        0: {
          contract: browserSessionsV20,
        },
        1: {
          contract: browserSessionsV21,
        },
        2: {
          contract: browserSessionsV22,
        },
        // Native capture of desktop-app tabs, history navigation, reload and
        // dialog control. Emitted only at a negotiated 2.3; a sender projects
        // for a 2.2 peer with `projectBrowserSessions*FrameToV22`.
        3: {
          contract: browserSessionsV23,
        },
        // Jar-free remote desktop lifecycle readiness, acceptance, and explicit
        // `openTabOnWindow` placement. Emitted only at a negotiated 2.4; a
        // sender projects for a 2.3 peer with `projectBrowserSessions*FrameToV23`.
        4: {
          contract: browserSessionsV24,
        },
        // Explicit "Continue here" / "Continue on phone" (`reopenTabHere`),
        // `nativePlacement` on tab info and `openedBy` on session info.
        // Emitted only at a negotiated 2.5; projected down via
        // `projectBrowserSessions*FrameToV24`.
        5: {
          contract: browserSessionsV25,
        },
        // Per-account remote-partition cookie write-back. Emitted only at a
        // negotiated 2.6; a sender projects for a 2.5 or older peer with
        // `projectBrowserSessionsClientFrameToV25`.
        6: {
          contract: browserSessionsV26,
        },
        // A witnessed cookie removal carries the removed value's digest, so a
        // home removes only the copy it ended, and a remote partition's
        // removal is answered once the home holds it. Emitted only at a
        // negotiated 2.7; a sender projects for a 2.6 or older peer with
        // `projectBrowserSessions*FrameToV26`.
        7: {
          contract: browserSessionsV27,
        },
        8: {
          contract: browserSessionsV28,
        },
        9: { contract: browserSessionsV29 },
        10: { contract: browserSessionsV210 },
        11: { contract: browserSessionsV211 },
        12: { contract: browserSessionsV212 },
        13: { contract: browserSessionsV213 },
        14: { contract: browserSessionsV214 },
      },
    },
  },
} as const;

export const DESKTOP_MAIN_STREAM_DEFINITION = {
  "host.browserPreparation.subscribe": {
    1: {
      latestMinor: 0,
      versions: { 0: { contract: browserDesktopControlV10 } },
    },
  },
  // Binary JPEG frames of one desktop-app tab, desktop to host on the local
  // link. Not a `browser.*` name: that namespace is frozen to its two
  // streams. Rationale in `browser/native-capture.ts`'s file-level doc.
  "nativeCapture.open": {
    1: {
      latestMinor: 3,
      versions: {
        0: {
          contract: nativeCaptureOpenV10,
        },
        1: {
          contract: nativeCaptureOpenV11,
        },
        2: { contract: nativeCaptureOpenV12 },
        3: { contract: nativeCaptureOpenV13 },
      },
    },
  },
  // Additive, post-v1.0.0 OPTIONAL stream method: the account's host registry,
  // pushed by the viewer's own host instead of fetched by every window. The
  // rows are the cloud's own `HostListItem`s, so a client keeps the projection
  // it already runs. A host that predates it never advertises it and the
  // client's subscription degrades to `unsupported`, whose contract is simply
  // that the app's 60s `GET /api/v3/hosts` poll remains the directory's only
  // refresh - one extra read per window, never a missing fleet. Never add it
  // to the unary released floor - that list is fail-closed on the name set.
  // @1.1 carries the live registry row (the sandbox fields, and `kind:
  // sandbox` rows). @1.0 stays installed and FROZEN on the pre-sandbox row;
  // the host strips the fields and drops sandbox rows for a 1.0 subscriber.
  "host.hostInventory.subscribe": {
    1: {
      latestMinor: 3,
      versions: {
        0: {
          contract: hostInventorySubscribeV10,
        },
        1: {
          contract: hostInventorySubscribeV11,
        },
        // @1.2 may carry a team's own computer (`kind: machine`, Tracy Bots
        // T141); the serving host drops those rows for a 1.1 subscriber.
        2: {
          contract: hostInventorySubscribeV12,
        },
        3: {
          contract: hostInventorySubscribeV13,
        },
      },
    },
  },
} as const;

export const desktopMainStreamRpcRegistry = defineVersionedStreamRpcRegistry({
  ...BROWSER_SESSIONS_STREAM_DEFINITION,
  ...DESKTOP_MAIN_STREAM_DEFINITION,
});

export type DesktopMainStreamRpcRegistry = typeof desktopMainStreamRpcRegistry;
