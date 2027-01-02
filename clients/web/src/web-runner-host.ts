import { fetchRegisteredHostsUnpinned } from "@traycer-clients/shared/host-client/remote-fetcher";
import { InPageDeviceFlowHost } from "@traycer-clients/shared/auth/in-page-device-flow";
import { mintHostTokenViaHttp } from "@traycer-clients/shared/host-transport/remote/grant-client";
import {
  createHostTokenSource,
  createMemoryHostTokenPersistence,
} from "@traycer-clients/shared/auth/host-token-source";
import { WebTokenStore } from "@traycer-clients/shared/auth/web-session/web-token-store";
import { fetchEnvironmentTransport } from "@traycer-clients/shared/environment/environment-cloud";
import {
  InPageRunnerHost,
  type InPageRunnerHostOptions,
} from "@traycer-clients/shared/host-client/in-page-runner-host";
import { approveVisibleScreen } from "@traycer-clients/shared/crash-reports/page-crash-reports";
import { readBrowserSandboxCostsForAccount } from "@traycer-clients/shared/host-client/sandbox-cost-list";
import type { ConnectorReturnDelivery } from "@traycer-clients/shared/platform/connector-return";
import type { ConnectorLink } from "@traycer-clients/shared/platform/connector-link";
import type { ConnectorAppLink } from "@traycer/protocol/environment/connector-app-links";
import { LinkNeedsClickError } from "@traycer-clients/shared/platform/link-needs-click-error";
import type {
  IAppIconBadgeHost,
  INotificationHost,
  IRunnerHost,
  ISecureStorage,
  MicrophoneAccessStatus,
  SystemResumeEvent,
  SystemSuspendCause,
  VisibleScreen,
} from "@traycer-clients/shared/platform/runner-host";
import {
  disposable,
  type Disposable,
} from "@traycer-clients/shared/platform/uri-callback";
import type { HostKeyPins } from "./host-key-pins";
import { WebConnectorReturnStore } from "./web-connector-return-store";
import { PageVisibility } from "./page-visibility";
import { WebNotifications } from "./web-notifications";

interface WebRunnerHostOptions {
  readonly signInUrl: string;
  /** Traycer's own address for this page, or `null` when it runs elsewhere. */
  readonly webAppBaseUrl: string | null;
  readonly authnBaseUrl: string;
  readonly serverBaseUrl: string;
  readonly relayBaseUrl: string;
  /** The server pool's endpoint; `""` for none. */
  readonly poolBaseUrl: string;
  /** The dev stack's own fleet, or `null` for the account's registry list. */
  readonly fleetHostIds: InPageRunnerHostOptions["fleetHostIds"];
  /** Whether this build signs in to staging. */
  readonly staging: boolean;
  readonly hostKeyPins: Pick<HostKeyPins, "approve" | "temporary">;
  /** `null` for a build with no site of its own for the folder pages. */
  readonly sandboxArtifacts: IRunnerHost["sandboxArtifacts"];
}

/** The same three the desktop hands to the system browser. */
const EXTERNAL_LINK_SCHEMES: ReadonlySet<string> = new Set([
  "http:",
  "https:",
  "mailto:",
]);

/**
 * The website's `IRunnerHost`: a browser tab's few answers over
 * `InPageRunnerHost`, which picks the computer and makes every server call.
 *
 * Two rules. It is never put on `window.runnerHost`: gui-app reads that as
 * "this is Electron". And it never gains a member named `menu`, `windows`,
 * `appUpdates`, `power`, `support` or `globalShortcuts`: gui-app finds the
 * desktop's features by those names.
 */
export class WebRunnerHost extends InPageRunnerHost implements IRunnerHost {
  readonly signInUrl: string;
  readonly webAppBaseUrl: string | null;
  readonly relayBaseUrl: string;
  readonly deviceFlow: InPageDeviceFlowHost;
  readonly notifications: INotificationHost = new WebNotifications();
  // gui-app falls back to the browser's own save.
  readonly fileSave = null;
  readonly canCopyImages = true;
  // No scheme: nothing returns to a tab from the OS, so the person types the
  // code the sign-in server's return page shows.
  readonly connectorReturnScheme = null;
  readonly connectorReturnStore = new WebConnectorReturnStore();
  readonly sandboxArtifacts: IRunnerHost["sandboxArtifacts"];
  readonly hostPageView = null;
  readonly linkCodeScanner = null;
  readonly deviceDescriber = null;
  readonly linkLoginDeepLinks = null;
  // The OS opens no page of the website at an address of its own.
  readonly webhookLinks = null;
  readonly deviceDictation = null;
  readonly pushPermission = null;
  /** The bell's number, in the tab's title. */
  readonly appIconBadge: IAppIconBadgeHost = {
    countSource: "bell",
    setCount: async (count) => {
      document.title = count === 0 ? "Traycer" : `(${count}) Traycer`;
    },
  };
  readonly appStorefront = null;
  readonly deliveredNotifications = null;
  readonly systemBack = null;
  readonly statusBarTap = null;
  readonly haptics = null;
  readonly temporaryHostKeys: boolean;
  private readonly visibility: PageVisibility;
  private readonly hostKeyPins: WebRunnerHostOptions["hostKeyPins"];

  constructor(options: WebRunnerHostOptions) {
    const visibility = new PageVisibility();
    super({
      authnBaseUrl: options.authnBaseUrl,
      serverBaseUrl: options.serverBaseUrl,
      poolBaseUrl: options.poolBaseUrl,
      environmentTransport: fetchEnvironmentTransport,
      proxyToken: () => Promise.resolve(null),
      tokenStore: new WebTokenStore(options.authnBaseUrl),
      secureStorage: pageStorage,
      // Memory only: a computer's pass is never written to the browser's
      // storage, where every tab of this origin could read it.
      hostTokens: createHostTokenSource({
        persistence: createMemoryHostTokenPersistence(),
        mint: (hostId, signInToken, signal) =>
          mintHostTokenViaHttp(
            options.authnBaseUrl,
            hostId,
            signInToken,
            signal,
          ),
        signIn: null,
        now: Date.now,
      }),
      systemResume: visibility,
      networkPath: { subscribe: disposable },
      readSandboxCosts: (principal, timezone) =>
        readBrowserSandboxCostsForAccount(
          options.serverBaseUrl,
          principal,
          timezone,
        ),
      fleetHostIds: options.fleetHostIds,
      blockedHosts: { staging: options.staging },
      listReads: {
        fleet: "shared-client:reconcile",
        directory: "registry-directory:user-action",
      },
    });
    // A renewal invalidates list proofs. The same person's offline computers
    // stay visible until the next read. An identity change clears the fleet.
    this.tokenStore.subscribe(() => this.listChecks.clear());
    this.visibility = visibility;
    this.hostKeyPins = options.hostKeyPins;
    this.temporaryHostKeys = options.hostKeyPins.temporary;
    this.signInUrl = options.signInUrl;
    this.webAppBaseUrl = options.webAppBaseUrl;
    this.relayBaseUrl = options.relayBaseUrl;
    this.sandboxArtifacts = options.sandboxArtifacts;
    this.deviceFlow = new InPageDeviceFlowHost(
      options.authnBaseUrl,
      "web",
      // Authn shows this on the approval page as who is asking.
      "Traycer Web",
      null,
      null,
    );
  }

  /**
   * Who may be approved is decided here and not by the list the page shows:
   * anything on the page can call this. The list this class answers has already
   * dropped the refused computer, so the account's own list is read again.
   */
  async verifyHostKey(hostId: string, code: string): Promise<boolean> {
    const version = this.tokenStore.credentialVersion();
    const signIn = await this.tokenStore.get();
    if (signIn === null) return false;
    return this.hostKeyPins.approve({
      hostId,
      code,
      isCurrent: () => this.tokenStore.credentialVersion() === version,
      readHost: async () => {
        const listed = await fetchRegisteredHostsUnpinned(
          this.authnBaseUrl,
          signIn.token,
          "host-directory:user-action",
          undefined,
        );
        if (listed.kind !== "ok") return null;
        const rows = listed.response.hosts.filter(
          (row) => row.hostId === hostId,
        );
        const [host] = rows;
        return rows.length === 1 &&
          host.owner?.kind === "user" &&
          host.owner.id === signIn.user.id
          ? host
          : null;
      },
    });
  }

  async openExternalLink(url: string): Promise<void> {
    const target = new URL(url);
    if (!EXTERNAL_LINK_SCHEMES.has(target.protocol)) {
      throw new Error(`A ${target.protocol} link is not opened from a page`);
    }
    // With `noopener` the browser never says that it blocked the tab, so ask
    // first whether the person clicked a moment ago.
    const browser: { readonly userActivation?: UserActivation } = navigator;
    if (browser.userActivation?.isActive === false) {
      throw new LinkNeedsClickError();
    }
    window.open(target.href, "_blank", "noopener");
  }

  onAuthCallback(handler: () => void): Disposable {
    return this.visibility.subscribe(handler);
  }

  onSystemResumed(handler: (event: SystemResumeEvent) => void): Disposable {
    return this.visibility.subscribe(handler);
  }

  onSystemSuspended(handler: (cause: SystemSuspendCause) => void): Disposable {
    return this.visibility.subscribeHidden(() => handler("background"));
  }

  /** gui-app follows the page's own `online` event. */
  onNetworkPathChanged(handler: () => void): Disposable {
    void handler;
    return disposable();
  }

  onConnectorReturn(
    handler: (delivery: ConnectorReturnDelivery) => void,
  ): Disposable {
    void handler;
    return disposable();
  }

  onConnectorLink(handler: (link: ConnectorLink) => void): Disposable {
    void handler;
    return disposable();
  }

  onConnectorAppLink(handler: (link: ConnectorAppLink) => void): Disposable {
    void handler;
    return disposable();
  }

  /**
   * Not the person's answer: the browser asks them itself when the microphone
   * starts, and its refusal is what counts.
   */
  async requestMicrophoneAccess(): Promise<MicrophoneAccessStatus> {
    return "granted";
  }

  async openMicrophoneSettings(): Promise<void> {
    // A page cannot open the browser's settings.
  }

  async setVoiceSessionLive(live: boolean): Promise<void> {
    void live;
  }

  /** So a crash report says which screen was open. */
  reportVisibleScreen(screen: VisibleScreen): void {
    approveVisibleScreen(screen);
  }
}

const PAGE_STORAGE_PREFIX = "traycer.web.";

/** The browser's own storage, in the clear: a page has nowhere safer. */
const pageStorage: ISecureStorage = {
  get: async (key) => localStorage.getItem(PAGE_STORAGE_PREFIX + key),
  set: async (key, value) => {
    localStorage.setItem(PAGE_STORAGE_PREFIX + key, value);
  },
  delete: async (key) => {
    localStorage.removeItem(PAGE_STORAGE_PREFIX + key);
  },
};
