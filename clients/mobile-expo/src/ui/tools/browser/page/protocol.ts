import type {
  BrowserScreencastOpenRequest,
  BrowserSessionInfo,
} from "@traycer/protocol/host/browser/contracts";
import type { BrowserViewportState } from "@traycer/protocol/host/browser/viewport";
import type { BrowserSessionsState } from "@/lib/browser-view/sessions/browser-sessions-coordinator";
import type { ScreencastDialog } from "@/lib/browser-view/sessions/screencast-controller";
import type {
  ShownTouchAction,
  TouchUiPlatform,
} from "@/components/browser-tile/browser-touch-labels";
import type { SharedCommand } from "../../page/types";

/** The tab this page shows. It never changes while the page lives. */
export interface PageOptions {
  readonly epicId: string;
  readonly hostId: string;
  readonly hostLabel: string;
  /** The computer's system, as the registry names it: `darwin`, `linux`… */
  readonly hostPlatform: string | null;
  readonly sessionId: string;
  readonly tabId: string;
  readonly initialUrl: string;
  /** This phone's window id, the same for every tab it shows. */
  readonly windowId: string;
  readonly instanceId: string;
  /** Proof that this phone opened the tab, for its first subscription. */
  readonly handoffToken: string | null;
  readonly platform: TouchUiPlatform;
}

export interface KeyboardFacts {
  readonly open: boolean;
  readonly transitioning: boolean;
  readonly height: number;
  /** How much of this page the keyboard covers. */
  readonly inset: number;
}

/** What the tile reads of the sessions inventory; its calls travel apart. */
export type SessionsFacts = Pick<
  BrowserSessionsState,
  | "hostId"
  | "lifecycle"
  | "inventoryReady"
  | "supportsNativeBrowserShape"
  | "supportsSharedAgentInput"
  | "connectionGeneration"
  | "errorMessage"
> & {
  readonly session: BrowserSessionInfo | null;
  readonly viewport: BrowserViewportState | null;
  readonly canReopenHere: boolean;
};

export type SessionsCall =
  | {
      readonly method: "setViewport";
      readonly args: Parameters<BrowserSessionsState["setViewport"]>;
    }
  | {
      readonly method: "reportViewport";
      readonly args: Parameters<BrowserSessionsState["reportViewport"]>;
    }
  | {
      readonly method: "retryCrashedTab";
      readonly args: Parameters<
        NonNullable<BrowserSessionsState["retryCrashedTab"]>
      >;
    };

export interface ViewportSize {
  readonly width: number;
  readonly height: number;
}

/** App to page. */
export type Command =
  | SharedCommand
  | { readonly type: "keyboard"; readonly keyboard: KeyboardFacts }
  | { readonly type: "sessions"; readonly sessions: SessionsFacts }
  | { readonly type: "handoff"; readonly token: string }
  | { readonly type: "networkChanged" }
  | { readonly type: "navigate"; readonly url: string }
  | { readonly type: "back" | "forward" | "reload" }
  | { readonly type: "paste" }
  | {
      readonly type: "answerDialog";
      readonly generation: number;
      readonly accept: boolean;
      readonly text: string | null;
    }
  | { readonly type: "menuAction"; readonly action: ShownTouchAction }
  | { readonly type: "dismissMenu" }
  | { readonly type: "fit" }
  | { readonly type: "resize"; readonly size: ViewportSize }
  | {
      readonly type: "result";
      readonly id: number;
      readonly value: string | null;
      readonly error: {
        readonly refused: boolean;
        readonly message: string;
      } | null;
    };

/** What the bar around the page shows. */
export interface Chrome {
  readonly url: string;
  /** The address as typed or submitted, until its navigation ends. */
  readonly address: string;
  readonly canGoBack: boolean;
  readonly canGoForward: boolean;
  readonly disabled: boolean;
  readonly loading: boolean;
  readonly private: boolean;
  readonly viewport: {
    readonly fit: boolean;
    readonly fitOwnedHere: boolean;
    readonly size: ViewportSize | null;
    readonly pending: boolean;
    readonly disabled: boolean;
    readonly error: string | null;
  } | null;
}

export interface PageMenu {
  readonly target: "link" | "image";
  readonly address: string;
  readonly linkText: string | null;
}

/** The stream's request, for a computer that takes the current one or not. */
export interface ScreencastRequest {
  readonly current: BrowserScreencastOpenRequest;
  readonly legacy: BrowserScreencastOpenRequest;
}

/** Page to app. */
export type PageEvent =
  | {
      readonly type: "call";
      readonly id: number;
      readonly call: SessionsCall;
    }
  | { readonly type: "chrome"; readonly chrome: Chrome }
  | { readonly type: "startPage"; readonly shown: boolean }
  | {
      readonly type: "dialog";
      readonly dialog:
        | (Pick<
            ScreencastDialog,
            "generation" | "type" | "message" | "defaultValue"
          > & { readonly maxLength: number | null })
        | null;
    }
  | { readonly type: "menu"; readonly menu: PageMenu | null }
  | { readonly type: "elsewhere"; readonly shown: boolean }
  | { readonly type: "canPaste"; readonly value: boolean }
  | { readonly type: "readClipboard"; readonly id: number }
  | { readonly type: "writeClipboard"; readonly text: string }
  | { readonly type: "longPress" }
  | {
      readonly type: "toast";
      readonly message: string;
      readonly tone: "plain" | "success" | "error";
    }
  | { readonly type: "newTab" };
