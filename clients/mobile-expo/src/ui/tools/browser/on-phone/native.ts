import { requireOptionalNativeModule } from "expo";

/** `modules/host-page-view`: one page at a time over the whole screen. */
interface HostPageViewEvents {
  /**
   * A view started, loading `url`; views open in the order `open` was called.
   * An IP-literal loopback page loads at `localhost`.
   */
  viewOpened: (event: {
    readonly viewId: string;
    readonly url: string;
  }) => void;
  connection: (event: {
    readonly viewId: string;
    readonly connectionId: number;
    readonly host: string;
    readonly port: number;
  }) => void;
  /** `data` is base64. */
  data: (event: {
    readonly connectionId: number;
    readonly data: string;
  }) => void;
  end: (event: { readonly connectionId: number }) => void;
  connectionClosed: (event: {
    readonly connectionId: number;
    readonly orderly: boolean;
  }) => void;
}

export interface HostPageViewModule {
  addListener<Name extends keyof HostPageViewEvents>(
    name: Name,
    listener: HostPageViewEvents[Name],
  ): unknown;
  supported(): boolean;
  /** Resolves with why the view closed. */
  open(url: string): Promise<string>;
  close(): Promise<void>;
  accept(connectionId: number): Promise<void>;
  refuse(connectionId: number): Promise<void>;
  /** Resolves with whether the bytes reached the page's socket. */
  write(connectionId: number, bytes: Uint8Array): Promise<boolean>;
  /** The page's side may send `slices` more. */
  consumed(connectionId: number, slices: number): Promise<void>;
  /** The host half-closed. */
  end(connectionId: number): Promise<void>;
}

const module = requireOptionalNativeModule<HostPageViewModule>("HostPageView");

/** `null` before iOS 18, and in a build made before the module was added. */
export const hostPageView = module?.supported() === true ? module : null;
