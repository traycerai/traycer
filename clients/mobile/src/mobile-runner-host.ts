import { readSandboxCostsForAccount } from "@traycer-clients/shared/host-client/sandbox-cost-list";
import { nativeEnvironmentTransport } from "./native-environment-transport";
import { signRs256WithWebCrypto } from "@traycer-clients/shared/auth/google-token-exchange";
import { createIapIdTokenProvider } from "@traycer-clients/shared/auth/iap-id-token";
import {
  MobileSandboxArtifacts,
  SandboxArtifacts,
} from "./sandbox-artifacts-plugin";
import { App } from "@capacitor/app";
import { Capacitor, type PluginListenerHandle } from "@capacitor/core";
import { AppLauncher } from "@capacitor/app-launcher";
import { Network, type ConnectionStatus } from "@capacitor/network";
import { SecureStoragePlugin } from "capacitor-secure-storage-plugin";
import type { DeviceClientId } from "@traycer-clients/shared/auth/device-auth";
import {
  createHostTokenSource,
  type IdentifyingHostTokenSource,
} from "@traycer-clients/shared/auth/host-token-source";
import { createSecureStorageHostTokenPersistence } from "@traycer-clients/shared/auth/host-token-secure-storage";
import { mintHostTokenViaHttp } from "@traycer-clients/shared/host-transport/remote/grant-client";
import {
  type AuthTokenRefreshResult,
  credentialsIdentityFromAuthenticatedUser,
  refreshOnceAbortable,
  validateAuthTokenIdentityAccessOnceAbortable,
} from "@traycer-clients/shared/auth/auth-validation";
import type {
  CredentialsMigrationOutcome,
  IDeviceDescriber,
  IFileSaveHost,
  ILinkCodeScanner,
  ILinkLoginDeepLinkSource,
  IWebhookLinkSource,
  INotificationHost,
  IDeviceDictationHost,
  IPushPermissionHost,
  IRunnerHost,
  ISecureStorage,
  IHapticsHost,
  IStatusBarTapHost,
  ISystemBackHost,
  AccountCredentialDeletion,
  ITokenStore,
  MicrophoneAccessStatus,
  NotificationShowOutcome,
  PushPermissionState,
  PushRegistrationState,
  PushSeverity,
  StoredAuthTokens,
  StoredCredentials,
  StoredCredentialsIdentity,
  SystemResumeEvent,
  SystemSuspendCause,
  TokenRotateResult,
  TokenStoreChange,
  SignInSaveResult,
  VisibleScreen,
} from "@traycer-clients/shared/platform/runner-host";
import type { HostPageViewBridge } from "@traycer-clients/shared/platform/host-page-view";
import {
  disposable,
  type Disposable,
} from "@traycer-clients/shared/platform/uri-callback";
import type {
  ConnectorReturnDelivery,
  ConnectorReturnStore,
} from "@traycer-clients/shared/platform/connector-return";
import type { ConnectorLink } from "@traycer-clients/shared/platform/connector-link";
import type { ConnectorAppLink } from "@traycer/protocol/environment/connector-app-links";
import type { MobileAuthSheet } from "./auth-sheet";
import type { MobileAppLinks } from "./app-links";
import type { MobileConnectorLinks } from "./connector-links";
import type { MobileConnectorReturns } from "./connector-returns";
import { MobileConnectorReturnStore } from "./connector-return-store";
import type { MobileVoiceAudio } from "./voice-audio";
import type { MobilePushRegistration } from "./push-registration";
import { approveVisibleScreen } from "@traycer-clients/shared/crash-reports/page-crash-reports";
import { RotationCodeStore } from "./rotation-code";
import { MobileAppIconBadge, type AppBadgePluginSlice } from "./app-badge";
import {
  MobileDeliveredNotifications,
  type DeliveredNotificationsPlatform,
  type DeliveredNotificationsPluginSlice,
} from "./delivered-notifications";
import { webCryptoSha256Hex } from "@traycer-clients/shared/cloud-chat/bytes";
import { readAccessTokenFamilyId } from "@traycer-clients/shared/auth/jwt-exp";
import type { CredentialCommit } from "./push-binding";
import {
  InPageRunnerHost,
  type InPageRunnerHostOptions,
} from "@traycer-clients/shared/host-client/in-page-runner-host";
import { InPageDeviceFlowHost } from "@traycer-clients/shared/auth/in-page-device-flow";

export interface MobileRunnerHostOptions {
  readonly signInUrl: string;
  /** The web app's public address (`IRunnerHost.webAppBaseUrl`). */
  readonly webAppBaseUrl: string | null;
  readonly authnBaseUrl: string;
  /** traycer-server, which serves the sandbox control plane. */
  readonly serverBaseUrl: string;
  /**
   * Reads the IAP service-account key a staging build packages
   * (`readPackagedIapKey`), or `null` where there is none to read (tests).
   * Every traycer-server call carries the `Proxy-Authorization` token minted
   * from it, since staging's traycer-server is fronted by IAP.
   */
  readonly iapKey: (() => Promise<string>) | null;
  /**
   * The token's audience, the baked `iapAudience`: `""` for a build not behind
   * IAP (production, the dev loop), whose calls then carry no proxy token.
   */
  readonly iapAudience: string;
  readonly hostLabel: string;
  /** The relay's fixed WS attach endpoint (`IRunnerHost.relayBaseUrl`). */
  readonly relayBaseUrl: string;
  /** The server pool's endpoint (`IRunnerHost.poolBaseUrl`); `""` for none. */
  readonly poolBaseUrl: string;
  /**
   * OS push lifecycle owner, or `null` where pushes cannot exist
   * (tests). Its click relay and its permission reads are consumed here -
   * registration itself follows the token store on its own once `start()` runs
   * in bootstrap.
   */
  readonly pushRegistration: MobilePushRegistration | null;
  /**
   * Jumps to this app's notification page in the OS Settings app - the only
   * repair path once the OS has remembered a refusal. Injected (rather than
   * called from here) so the native-settings plugin stays in the bootstrap
   * entry and these host tests stay plugin-free. `null` (tests) also makes
   * `pushPermission` itself `null` (see `buildPushPermission`).
   */
  readonly openPushSettings: (() => Promise<void>) | null;
  /**
   * The deep-link scheme this build's NATIVE shell registered (`traycer` from
   * Info.plist / AndroidManifest), threaded into the verification URL as
   * `return_scheme` so the cloud's /device approval page can bounce the OS
   * back to this app after approval. `null` where no scheme is registered
   * (tests).
   */
  readonly returnScheme: string | null;
  /**
   * The in-app sign-in sheet (see `auth-sheet.ts`), or `null` where no
   * scheme is registered for it to intercept - the same cases as
   * `returnScheme`. Constructed by the entry point so the plugin import stays
   * out of this module's web-safe dependency set.
   */
  readonly authSheet: MobileAuthSheet | null;
  /** The dev stack's own fleet, or `null` for the account's registry list. */
  readonly fleetHostIds: InPageRunnerHostOptions["fleetHostIds"];
  /**
   * Native QR scanner for link-login sign-in, or `null` where no camera
   * exists (tests). Constructed by the entry point so the
   * barcode-scanner plugin import stays out of this module's web-safe
   * dependency set.
   */
  readonly linkCodeScanner: ILinkCodeScanner | null;
  /**
   * Native device self-description for the approver's prompt, or `null`
   * (tests). Constructed by the entry point for the same web-safety reason as
   * the scanner.
   */
  readonly deviceDescriber: IDeviceDescriber | null;
  /**
   * OS-delivered link-login codes (a QR scanned by the system camera), or
   * `null` where no OS opens URLs into the app (tests). Constructed and
   * started by the entry point to buffer arrivals before the host exists.
   */
  readonly linkLoginDeepLinks: ILinkLoginDeepLinkSource | null;
  readonly webhookLinks: IWebhookLinkSource | null;
  readonly connectorReturns: MobileConnectorReturns | null;
  readonly connectorAppLinks: MobileAppLinks | null;
  readonly connectorLinks: MobileConnectorLinks | null;
  /**
   * Native save route for everything the GUI exports (artifact markdown, the
   * usage image, a Mermaid PNG, a chat image), or `null` where the plugins it
   * needs have no implementation (tests). Constructed by the entry point for
   * the same web-safety reason as the scanner above.
   */
  readonly fileSave: IFileSaveHost | null;
  /**
   * Whether this install's WebView actually puts an image on the system
   * clipboard - see `IRunnerHost.canCopyImages`. Decided by the entry point
   * rather than here, for the same reason as the members above: which platform
   * this shell runs on is the entry's business, and nothing downstream of it
   * may branch on the answer.
   */
  readonly canCopyImages: boolean;
  /**
   * The OS back request, or `null` where the OS raises none - see
   * `IRunnerHost.systemBack`. Decided by the entry point like the members
   * above: which platform this is stays the entry's business.
   */
  readonly systemBack: ISystemBackHost | null;
  /**
   * The status-bar tap, or `null` where the OS has none - see
   * `IRunnerHost.statusBarTap`. Decided by the entry point, like `systemBack`.
   */
  readonly statusBarTap: IStatusBarTapHost | null;
  /** The selection tick - see `IRunnerHost.haptics`. */
  readonly haptics: IHapticsHost | null;
  /**
   * The microphone permission, its settings page and a live voice session's
   * interruptions (see `voice-audio.ts`), or `null` where there is no OS to
   * ask (tests): access then resolves `"granted"`.
   */
  readonly voiceAudio: MobileVoiceAudio | null;
  /**
   * On-device dictation, or `null` where the app has no native recognizer -
   * see `IRunnerHost.deviceDictation`. Decided by the entry point.
   */
  readonly deviceDictation: IDeviceDictationHost | null;
  /**
   * The app icon count (see `app-badge.ts`), or `null` where the app has no
   * icon (tests). `plugin` is the native writer, `null`
   * where the OS has no badge call (Android): the count is then kept and
   * never written.
   */
  readonly appBadge: { readonly plugin: AppBadgePluginSlice | null } | null;
  /**
   * Opens a host's loopback page in the phone's own web view
   * (`host-page-view.ts`), or `null` where there is no native shell
   * (tests).
   */
  readonly hostPageView: HostPageViewBridge | null;
  /**
   * The OS list of delivered notifications (see `delivered-notifications.ts`),
   * or `null` where there is none (tests).
   */
  readonly deliveredNotifications: {
    readonly plugin: DeliveredNotificationsPluginSlice;
    readonly platform: DeliveredNotificationsPlatform;
  } | null;
}

/** The one scheme this app declares that it asks the OS about. */
const TELEGRAM_SCHEME = "tg";

/** Native lifecycle, storage and OS services for the shared in-page runner. */
export class MobileRunnerHost extends InPageRunnerHost implements IRunnerHost {
  readonly signInUrl: string;
  readonly webAppBaseUrl: string | null;
  readonly relayBaseUrl: string;
  readonly notifications: INotificationHost;
  readonly fileSave: IFileSaveHost | null;
  readonly canCopyImages: boolean;
  readonly hostPageView: HostPageViewBridge | null;
  readonly sandboxArtifacts = Capacitor.isNativePlatform()
    ? new MobileSandboxArtifacts(
        SandboxArtifacts,
        Capacitor.getPlatform() === "android" ? "android" : "ios",
      )
    : null;
  readonly linkCodeScanner: ILinkCodeScanner | null;
  readonly deviceDescriber: IDeviceDescriber | null;
  readonly linkLoginDeepLinks: ILinkLoginDeepLinkSource | null;
  readonly webhookLinks: IWebhookLinkSource | null;
  private readonly connectorReturns: MobileConnectorReturns | null;
  private readonly connectorAppLinks: MobileAppLinks | null;
  private readonly connectorLinks: MobileConnectorLinks | null;
  readonly connectorReturnStore: ConnectorReturnStore;
  readonly deviceFlow: InPageDeviceFlowHost;
  private readonly authSheet: MobileAuthSheet | null;
  private readonly voiceAudio: MobileVoiceAudio | null;
  readonly deviceDictation: IDeviceDictationHost | null;
  /**
   * The phone's own notification switch. `null` wherever this shell cannot
   * both read the permission AND open the OS page to repair it
   * (tests) - so the GUI's one branch on `null` hides the Settings row
   * wherever it would have nothing to report or no working button.
   */
  readonly pushPermission: IPushPermissionHost | null;
  readonly appIconBadge: MobileAppIconBadge | null;
  readonly deliveredNotifications: MobileDeliveredNotifications | null;
  readonly systemBack: ISystemBackHost | null;
  readonly statusBarTap: IStatusBarTapHost | null;
  readonly haptics: IHapticsHost | null;
  // One evidence pair per platform - see `resumeEvidenceModeFor` and the
  // MobileSystemResume class doc for why the same Capacitor event names mean
  // different things on iOS, Android, and Web.
  private readonly systemResume: MobileSystemResume;
  private readonly networkPath: MobileNetworkPathWatcher;

  constructor(options: MobileRunnerHostOptions) {
    const secureStorage = buildSecureStorage();
    const systemResume = new MobileSystemResume(
      resumeEvidenceModeFor(Capacitor.getPlatform()),
    );
    const networkPath = new MobileNetworkPathWatcher(systemResume);
    const iapProxyToken = createIapIdTokenProvider({
      readKey: options.iapKey,
      audience: options.iapAudience,
      sign: signRs256WithWebCrypto,
      // Google's token endpoint through the native request, which follows no
      // redirect and is given up at the exchange's own deadline: the
      // installed `fetch` sends a manual-redirect request that way
      // (`manual-redirect-fetch.ts`).
      fetch: (input, init) => fetch(input, { ...init, redirect: "manual" }),
      now: Date.now,
      warn: (message) => {
        console.warn(`[mobile] ${message}`);
      },
    });
    const hostPageView = options.hostPageView;
    const tokenStore = new MobileTokenStore(
      secureStorage,
      options.authnBaseUrl,
      hostPageView === null
        ? null
        : () => {
            void hostPageView.close();
          },
    );
    super({
      authnBaseUrl: options.authnBaseUrl,
      serverBaseUrl: options.serverBaseUrl,
      poolBaseUrl: options.poolBaseUrl,
      environmentTransport: nativeEnvironmentTransport,
      proxyToken: iapProxyToken,
      tokenStore,
      secureStorage,
      hostTokens: tokenStore.hostTokens,
      systemResume,
      networkPath,
      readSandboxCosts: async (principal, timezone) =>
        readSandboxCostsForAccount(
          options.serverBaseUrl,
          await iapProxyToken(),
          principal,
          timezone,
        ),
      fleetHostIds: options.fleetHostIds,
      blockedHosts: null,
      listReads: {
        fleet: "phone-fleet:reconcile",
        directory: "phone-directory:user-action",
      },
    });
    this.systemResume = systemResume;
    this.networkPath = networkPath;
    this.signInUrl = options.signInUrl;
    this.webAppBaseUrl = options.webAppBaseUrl;
    this.relayBaseUrl = options.relayBaseUrl;
    this.linkCodeScanner = options.linkCodeScanner;
    this.deviceDescriber = options.deviceDescriber;
    this.linkLoginDeepLinks = options.linkLoginDeepLinks;
    this.webhookLinks = options.webhookLinks;
    this.connectorReturns = options.connectorReturns;
    this.connectorAppLinks = options.connectorAppLinks;
    this.connectorLinks = options.connectorLinks;
    this.fileSave = options.fileSave;
    this.canCopyImages = options.canCopyImages;
    this.systemBack = options.systemBack;
    this.statusBarTap = options.statusBarTap;
    this.haptics = options.haptics;
    this.authSheet = options.authSheet;
    this.voiceAudio = options.voiceAudio;
    this.deviceDictation = options.deviceDictation;
    this.notifications = buildNotifications(options.pushRegistration);
    this.hostPageView = hostPageView;
    this.connectorReturnStore = tokenStore.connectorReturnStore;
    let observedCredentialVersion = tokenStore.credentialVersion();
    tokenStore.subscribeCommits(() => {
      const version = tokenStore.credentialVersion();
      if (version === observedCredentialVersion) return;
      observedCredentialVersion = version;
      this.listChecks.clear();
      const snapshot = this.selectionFleet.snapshot();
      if (snapshot.registryComplete === true) {
        this.selectionFleet.publishRegistry(
          snapshot.identityGeneration,
          snapshot.localHostId,
          snapshot.hosts,
          null,
        );
      }
    });
    this.pushPermission = buildPushPermission(
      options.pushRegistration,
      options.openPushSettings,
      systemResume,
      tokenStore,
    );
    this.appIconBadge =
      options.appBadge === null
        ? null
        : new MobileAppIconBadge(
            options.appBadge.plugin,
            tokenStore,
            systemResume,
          );
    this.deliveredNotifications =
      options.deliveredNotifications === null
        ? null
        : new MobileDeliveredNotifications({
            plugin: options.deliveredNotifications.plugin,
            platform: options.deliveredNotifications.platform,
            signIn: tokenStore,
            lookup: (bearerToken, entryIds) =>
              this.getNotificationEntryStates(bearerToken, entryIds),
            foreground: systemResume,
            networkRecovered: networkPath,
            sha256Hex: webCryptoSha256Hex,
          });
    this.deliveredNotifications?.start();
    this.deviceFlow = new InPageDeviceFlowHost(
      options.authnBaseUrl,
      DEVICE_FLOW_CLIENT_ID,
      options.hostLabel,
      options.returnScheme,
      options.authSheet,
    );
  }

  setVoiceSessionLive(live: boolean): Promise<void> {
    // The phone has one window and no close, so nothing keeps a live session
    // alive here; its background edge ends one (`onSystemSuspended`). Live is
    // when the OS interruptions are watched.
    return this.voiceAudio?.setLive(live) ?? Promise.resolve();
  }

  reportVisibleScreen(screen: VisibleScreen): void {
    approveVisibleScreen(screen);
  }

  async openExternalLink(url: string): Promise<void> {
    // The sign-in approval page goes to the in-app auth sheet (see
    // `auth-sheet.ts`): the OS web-auth surface that shares the browser's
    // cookies, password manager and passkeys and intercepts the return link
    // itself. It is recognised by URL because the shared AuthService opens it
    // through this same method, and the device-flow host owns the live
    // attempt's URL - nothing in gui-app has to know the phone does this.
    if (this.authSheet !== null && this.deviceFlow.isLiveVerificationUrl(url)) {
      if (await this.authSheet.open(url)) {
        return;
      }
      // The OS refused to present the sheet; the browser app still works.
    }
    // Every other link opens in the system default browser, NOT an in-app
    // SFSafariViewController sheet: since iOS 11 that sheet gets an
    // app-isolated cookie jar, so a GitHub or Google link there opens signed
    // out. The user's own browser brings their sessions.
    await AppLauncher.openUrl({ url });
  }

  async requestMicrophoneAccess(): Promise<MicrophoneAccessStatus> {
    return this.voiceAudio === null
      ? "granted"
      : this.voiceAudio.requestAccess();
  }

  async openMicrophoneSettings(): Promise<void> {
    await this.voiceAudio?.openSettings();
  }

  get connectorReturnScheme(): string | null {
    return this.connectorReturns?.connectorReturnScheme ?? null;
  }

  onConnectorReturn(
    handler: (delivery: ConnectorReturnDelivery) => void,
  ): Disposable {
    return this.connectorReturns?.onConnectorReturn(handler) ?? disposable();
  }

  override async getRegisteredUrlSchemes(
    schemes: readonly string[],
  ): Promise<readonly string[]> {
    if (!schemes.includes(TELEGRAM_SCHEME)) return [];
    const { value } = await AppLauncher.canOpenUrl({
      url: `${TELEGRAM_SCHEME}://resolve`,
    });
    return value ? [TELEGRAM_SCHEME] : [];
  }

  onConnectorLink(handler: (link: ConnectorLink) => void): Disposable {
    return this.connectorLinks?.onConnectorLink(handler) ?? disposable();
  }

  onConnectorAppLink(handler: (link: ConnectorAppLink) => void): Disposable {
    return this.connectorAppLinks?.onConnectorAppLink(handler) ?? disposable();
  }

  onAuthCallback(handler: () => void): Disposable {
    // The browser-return signal is payload-free (see
    // `IRunnerHost.onAuthCallback`): the `traycer://auth/callback` link the
    // approval page fires carries nothing, and the token always arrives
    // through the device-flow poll. Two sources feed it here. The
    // foreground-resume edge covers the browser-app round trip and the manual
    // return - the user switching back by hand after the manual-code page,
    // where no link fires at all. The auth sheet adds its own edges, because
    // under it the app never backgrounds: its completion on iOS, and the
    // return link's `appUrlOpen` on Android - see `MobileAuthSheet.onReturn`.
    // (The link-login deep link, which DOES carry a payload, is
    // `link-login-deep-links.ts`.) A signal with no in-flight attempt is a
    // no-op in the consumer (`AuthService.handleReturnSignal` only collapses
    // an active poll wait).
    const resume = this.systemResume.subscribe(handler);
    const sheet = this.authSheet?.onReturn(handler) ?? null;
    return {
      dispose: () => {
        resume.dispose();
        sheet?.dispose();
      },
    };
  }

  onSystemResumed(handler: (event: SystemResumeEvent) => void): Disposable {
    return this.systemResume.subscribe(handler);
  }

  onSystemSuspended(handler: (cause: SystemSuspendCause) => void): Disposable {
    // The same background edge the resume is paired with, so the screen lock
    // and an app switch end a voice session and a transient overlay (Control
    // Center, a permission prompt) does not. Interruptions come from the OS
    // audio session, and only while a session is live.
    const background = this.systemResume.subscribeBackground(() =>
      handler("background"),
    );
    const interrupted =
      this.voiceAudio?.onInterrupted(() => handler("interrupted")) ?? null;
    return {
      dispose: () => {
        background.dispose();
        interrupted?.dispose();
      },
    };
  }

  onNetworkPathChanged(handler: () => void): Disposable {
    return this.networkPath.subscribe(handler);
  }
}

// The client kind this app signs in as. It labels the minted session on the
// sessions page, keys the approval-page copy, and gates push-token
// registration. The cloud /device page fires the return-to-app deep link for
// either kind, so `return_scheme` behaves the same both ways. Every authn
// deployment accepts it, so every environment sends the honest kind.
const DEVICE_FLOW_CLIENT_ID: DeviceClientId = "mobile";

// Must not be "traycer.token"/"traycer.refresh-token": AuthService owns those
// as the retired legacy per-window slots and wipes them at startup after its
// migration pre-step, which would destroy this store's credentials.
const MOBILE_TOKEN_STORE_KEY = "traycer.credentials";
const MOBILE_HOST_TOKENS_KEY = "traycer.host-tokens";
const MISSING_STORAGE_ITEM = "Item with given key does not exist";

function buildSecureStorage(): ISecureStorage {
  return {
    get: async (key) => {
      const keys = await SecureStoragePlugin.keys();
      if (!keys.value.includes(key)) return null;
      return SecureStoragePlugin.get({ key })
        .then((result) => result.value)
        .catch((error: unknown) => {
          // Android 0.15 evicts an entry it cannot decrypt and reports it
          // missing. iOS reports errSecDecode for unreadable data. Leave
          // transient failures (including a locked keychain) retryable.
          if (isMissingStorageItem(error) || isUnreadableStorageItem(error)) {
            return null;
          }
          throw error;
        });
    },
    set: async (key, value) => {
      await SecureStoragePlugin.set({ key, value });
    },
    delete: async (key) => {
      const keys = await SecureStoragePlugin.keys();
      if (!keys.value.includes(key)) return;
      await SecureStoragePlugin.remove({ key }).catch((error: unknown) => {
        if (!isMissingStorageItem(error)) throw error;
      });
    },
  };
}

function isUnreadableStorageItem(error: unknown): boolean {
  if (!(error instanceof Error)) return false;
  // A malformed Android preference can fail Base64 decoding before
  // decryption. Neither case calls for deleting anything from JS.
  return (
    error.message === "bad base-64" ||
    ("code" in error && error.code === "-26275")
  );
}

function isMissingStorageItem(error: unknown): boolean {
  return error instanceof Error && error.message.includes(MISSING_STORAGE_ITEM);
}

/**
 * Secure-storage-backed `ITokenStore` holding the full `StoredCredentials`
 * JSON under a single key. Mirrors the shared mock's rotate/migration
 * semantics (same guards, real HTTP refresh) - the installed app has a single
 * JS runtime and no shared credentials file, so there is no cross-process
 * lock; the sequential guards inside `rotate` are the whole protocol, with the
 * saved rotation code (`rotation-code.ts`) covering a lost reply. For the
 * same reason this store's own writes are the only changes to its item, so the
 * item is read from storage once per process and served from memory after
 * that: on Android every read decrypts it block by block with the keystore
 * key.
 */
class MobileTokenStore implements ITokenStore {
  readonly hostTokens: IdentifyingHostTokenSource;
  readonly connectorReturnStore: MobileConnectorReturnStore;
  private readonly listeners = new Set<(change: TokenStoreChange) => void>();
  private readonly commitListeners = new Set<
    (commit: CredentialCommit) => void
  >();
  private readonly rotationCodes = new RotationCodeStore();
  private revision = 0;
  private commitSeq = 0;
  private committedCredentialVersion = 0;
  /**
   * The stored credential as this process last read or wrote it. Readers that
   * arrive while the first storage read is in flight share it. Every write and
   * delete reads through here first, so it waits for that read and then
   * replaces the value once its own storage call resolves. `null` means storage
   * must be read: before the first read, and after a read, write or delete
   * that threw, when what storage holds is unknown.
   */
  private cachedCredential: Promise<StoredCredentials | null> | null = null;
  // The resolved value of that same promise. A conditional send must
  // establish ownership synchronously, before attaching the list proof.
  private resolvedCredential: StoredCredentials | null = null;
  /**
   * Every write, delete and announced read runs on this chain in call order,
   * so each commit's sequence number and value are those of the write that
   * resolved, never of a read that started earlier and resolved later.
   */
  private chain: Promise<void> = Promise.resolve();
  private beforeDestructiveChange:
    | ((current: StoredCredentials) => Promise<void>)
    | null = null;

  constructor(
    private readonly secureStorage: ISecureStorage,
    private readonly authnBaseUrl: string,
    private readonly onSignInEnded: (() => void) | null,
  ) {
    this.hostTokens = createHostTokenSource({
      persistence: createSecureStorageHostTokenPersistence(
        secureStorage,
        MOBILE_HOST_TOKENS_KEY,
        (run) => this.serialize(async () => run(await this.get())),
      ),
      mint: (hostId, signInToken, signal) =>
        mintHostTokenViaHttp(authnBaseUrl, hostId, signInToken, signal),
      signIn: null,
      now: Date.now,
    });
    this.connectorReturnStore = new MobileConnectorReturnStore(
      authnBaseUrl,
      (run) => this.serialize(async () => run(await this.get())),
    );
  }

  subscribeSignInStorageLow(): Disposable {
    return { dispose: () => undefined };
  }

  getSignInStorageLow(): Promise<boolean> {
    return Promise.resolve(false);
  }

  credentialVersion(): number {
    return this.committedCredentialVersion;
  }

  matches(userId: string | null, bearer: string): boolean {
    return (
      this.resolvedCredential?.user.id === userId &&
      this.resolvedCredential.token === bearer
    );
  }

  async get(): Promise<StoredCredentials | null> {
    if (this.cachedCredential === null) {
      const read = this.secureStorage
        .get(MOBILE_TOKEN_STORE_KEY)
        .then((value) => {
          const stored = parseStoredCredentials(value);
          this.resolvedCredential = stored;
          return stored;
        })
        .catch((error: unknown) => {
          if (this.cachedCredential === read) this.cachedCredential = null;
          throw error;
        });
      this.cachedCredential = read;
    }
    return this.cachedCredential;
  }

  async signIn(
    tokens: StoredAuthTokens,
    identity: StoredCredentialsIdentity,
  ): Promise<SignInSaveResult> {
    await this.write(
      {
        token: tokens.token,
        refreshToken: tokens.refreshToken,
        savedAt: new Date().toISOString(),
        user: identity,
      },
      null,
    );
    return "saved";
  }

  async rotate(expected: {
    readonly userId: string;
    readonly token: string;
  }): Promise<TokenRotateResult> {
    const stored = await this.get();
    if (stored === null) {
      return {
        outcome: "deleted",
        pair: null,
        diskPressure: null,
        rejection: null,
      };
    }
    if (stored.user.id !== expected.userId) {
      return {
        outcome: "user-mismatch",
        pair: stored,
        diskPressure: null,
        rejection: null,
      };
    }
    if (stored.token !== expected.token) {
      return {
        outcome: "superseded",
        pair: stored,
        diskPressure: null,
        rejection: null,
      };
    }
    const stillStored = (current: StoredCredentials | null): boolean =>
      current !== null &&
      current.user.id === stored.user.id &&
      current.token === stored.token;
    const refreshed = await this.refreshUnlessRefused(stored, stillStored);
    if (refreshed === null) return this.overtakenRotation(expected.userId);
    if (refreshed.kind === "network-error") {
      return {
        outcome: "refresh-network",
        pair: null,
        diskPressure: null,
        rejection: null,
      };
    }
    if (refreshed.kind === "rejected") {
      // Carried through rather than collapsed. `refreshOnceAbortable` already
      // knows WHAT the rejection was about - 403/404 is a statement about the
      // ACCOUNT, 400/401 about the TOKEN - and that distinction is only
      // knowable at the HTTP boundary. Collapsing it here would land the
      // renderer three layers up with no way to decide whether to keep serving
      // this device's own epics from disk, which is the defect the split
      // exists to fix.
      return {
        outcome:
          refreshed.rejection.kind === "account"
            ? "refresh-rejected-account"
            : "refresh-rejected-credential",
        pair: null,
        diskPressure: null,
        rejection: refreshed.rejection,
      };
    }
    const next: StoredCredentials = {
      ...stored,
      token: refreshed.token,
      refreshToken: refreshed.refreshToken,
      savedAt: new Date().toISOString(),
    };
    // The refresh was a network round trip: a sign-out or another sign-in may
    // have committed meanwhile. The rotated pair is written only over the
    // exact pair it rotated, re-checked on the chain immediately before the
    // write, so an old completion can never bring a signed-out login back.
    const written = await this.write(next, stillStored);
    if (!written) {
      return this.overtakenRotation(expected.userId);
    }
    return {
      outcome: "applied",
      pair: next,
      diskPressure: null,
      rejection: null,
    };
  }

  /** The answer to a rotation whose pair is no longer the stored one. */
  private async overtakenRotation(userId: string): Promise<TokenRotateResult> {
    const now = await this.get();
    if (now === null) {
      return {
        outcome: "deleted",
        pair: null,
        diskPressure: null,
        rejection: null,
      };
    }
    return {
      outcome: now.user.id === userId ? "superseded" : "user-mismatch",
      pair: now,
      diskPressure: null,
      rejection: null,
    };
  }

  // Keep network I/O outside the storage chain. An explicit refusal belongs
  // only to the attempted credential, even if sign-in won during the request.
  private async refreshUnlessRefused(
    pair: StoredAuthTokens,
    guard: (current: StoredCredentials | null) => boolean,
  ): Promise<AuthTokenRefreshResult | null> {
    const intent = await this.serialize(async () => {
      if (!guard(await this.get())) return null;
      return this.rotationCodes.loadOrCreate(pair.refreshToken);
    });
    if (intent === null) return null;
    if (intent.refused !== undefined) {
      return {
        kind: "rejected",
        rejection: { kind: "credential", revocation: intent.refused },
      };
    }
    const result = await refreshOnceAbortable({
      authnBaseUrl: this.authnBaseUrl,
      token: pair.token,
      refreshToken: pair.refreshToken,
      rotationCode: intent.rotationCode,
      clientKind: null,
      signal: null,
    });
    if (
      result.kind === "rejected" &&
      result.needsReauth &&
      result.rejection.kind === "credential"
    ) {
      const { revocation } = result.rejection;
      await this.serialize(async () => {
        if (guard(await this.get()))
          await this.rotationCodes.refuse(intent.rotationCode, revocation);
      });
    }
    return result;
  }

  delete(expectedToken: string | null | undefined): Promise<"kept" | void> {
    return this.serialize(async () => {
      const current = await this.get();
      if (
        expectedToken !== undefined &&
        (current?.token ?? null) !== expectedToken
      )
        return "kept";
      await this.removeStoredCredential(current);
    });
  }

  // Single-window store: no cross-process writers exist on mobile, so a
  // read-compare-delete on the chain is already the store's own authority.
  async deleteIfToken(expectedToken: string): Promise<"deleted" | "kept"> {
    return this.serialize(async () => {
      const stored = await this.get();
      if (stored === null || stored.token !== expectedToken) {
        return "kept";
      }
      await this.removeStoredCredential(stored);
      return "deleted";
    });
  }

  deleteIfAccount(
    accountId: string,
    expectedToken: string | null | undefined,
  ): Promise<AccountCredentialDeletion> {
    return this.serialize(async () => {
      const stored = await this.get();
      if (
        expectedToken !== undefined &&
        (stored?.token ?? null) !== expectedToken
      )
        return { kind: "kept", credentials: stored };
      if (stored === null) return { kind: "absent" };
      if (stored.user.id !== accountId) {
        return { kind: "kept", credentials: stored };
      }
      await this.removeStoredCredential(stored);
      return {
        kind: "deleted",
        accountId: stored.user.id,
        token: stored.token,
        refreshToken: stored.refreshToken,
      };
    });
  }

  private async removeStoredCredential(
    current: StoredCredentials | null,
  ): Promise<void> {
    if (current !== null) await this.prepareDestructiveChange(current);
    try {
      await this.secureStorage.delete(MOBILE_TOKEN_STORE_KEY);
    } catch (error) {
      this.cachedCredential = null;
      this.resolvedCredential = null;
      throw error;
    }
    this.cachedCredential = Promise.resolve(null);
    this.resolvedCredential = null;
    this.onSignInEnded?.();
    this.commit(null, true);
    if (current !== null) await this.retireHostTokens(current);
    await this.rotationCodes.forget();
    await this.connectorReturnStore.endSession();
  }

  subscribe(listener: (change: TokenStoreChange) => void): Disposable {
    this.listeners.add(listener);
    return {
      dispose: () => {
        this.listeners.delete(listener);
      },
    };
  }

  /**
   * Every committed credential state, in commit order, with the value the
   * commit wrote (push registration's native transitions,
   * `push-registration.ts`).
   */
  subscribeCommits(listener: (commit: CredentialCommit) => void): Disposable {
    this.commitListeners.add(listener);
    return {
      dispose: () => {
        this.commitListeners.delete(listener);
      },
    };
  }

  /**
   * Announces the stored state as a commit, on the chain: startup
   * reconciliation, ordered against every write that follows it.
   */
  announceCurrent(): Promise<void> {
    return this.serialize(async () => {
      // A read, not a change: commit listeners hear it, the change feed not.
      this.commit(await this.get(), false);
    });
  }

  /**
   * Runs before a delete, or a write that replaces one login with another,
   * with the login about to go: push registration stages that login's
   * sign-out cleanup ahead of the change. A failure never blocks the change.
   */
  setBeforeDestructiveChange(
    hook: ((current: StoredCredentials) => Promise<void>) | null,
  ): void {
    this.beforeDestructiveChange = hook;
  }

  async migrateLegacyCredentials(
    legacy: StoredAuthTokens,
  ): Promise<CredentialsMigrationOutcome> {
    // Same branches as the shared mock: an existing credential wins, an
    // absent one adopts the spent legacy pair after a real probe + refresh.
    // The empty state is read on the chain with its commit number, so any
    // commit meanwhile (a sign-in, and a sign-out after it) wins below.
    const start = await this.serialize(async () => ({
      existing: await this.get(),
      seq: this.commitSeq,
    }));
    if (start.existing !== null) {
      return "file-wins";
    }
    const probe = await validateAuthTokenIdentityAccessOnceAbortable({
      authnBaseUrl: this.authnBaseUrl,
      token: legacy.token,
      signal: null,
    });
    if (probe.kind === "network-error") return "retryable";
    if (probe.kind !== "valid") return "identity-unknown";
    // Network round trips follow the read above: any commit meanwhile wins
    // exactly as an existing credential does there, even one that left the
    // store empty.
    const stillEmpty = (current: StoredCredentials | null): boolean =>
      current === null && this.commitSeq === start.seq;
    const refreshed = await this.refreshUnlessRefused(legacy, stillEmpty);
    if (refreshed === null) return "file-wins";
    if (refreshed.kind === "network-error") return "retryable";
    if (refreshed.kind === "rejected") return "terminal-dead";
    const written = await this.write(
      {
        token: refreshed.token,
        refreshToken: refreshed.refreshToken,
        savedAt: new Date().toISOString(),
        user: credentialsIdentityFromAuthenticatedUser(probe.user),
      },
      stillEmpty,
    );
    return written ? "committed" : "file-wins";
  }

  /**
   * Writes `credentials` on the chain when `guard` (if any) accepts the
   * stored value at that moment; false when it did not.
   */
  private async write(
    credentials: StoredCredentials,
    guard: ((current: StoredCredentials | null) => boolean) | null,
  ): Promise<boolean> {
    return this.serialize(async () => {
      const current = await this.get();
      if (guard !== null && !guard(current)) {
        return false;
      }
      const replaced = current !== null && !sameLogin(current, credentials);
      if (replaced) {
        await this.prepareDestructiveChange(current);
      }
      try {
        await this.secureStorage.set(
          MOBILE_TOKEN_STORE_KEY,
          JSON.stringify(credentials),
        );
      } catch (error) {
        this.cachedCredential = null;
        this.resolvedCredential = null;
        throw error;
      }
      this.cachedCredential = Promise.resolve(credentials);
      this.resolvedCredential = credentials;
      if (current !== null && current.user.id !== credentials.user.id) {
        this.onSignInEnded?.();
      }
      this.commit(credentials, true);
      if (replaced) await this.retireHostTokens(current);
      // Only a sign-in writes unguarded. A rotated pair keeps its code: if the
      // write stored nothing (Android), the old token still needs it.
      if (guard === null) await this.rotationCodes.forget();
      if (replaced) await this.connectorReturnStore.endSession();
      return true;
    });
  }

  private async retireHostTokens(departing: StoredCredentials): Promise<void> {
    // A failed cache cleanup cannot undo a committed credential change.
    await this.hostTokens
      .forgetSession(
        departing.user.id,
        readAccessTokenFamilyId(departing.token),
      )
      .catch(() => undefined);
  }

  private async prepareDestructiveChange(
    current: StoredCredentials,
  ): Promise<void> {
    const hook = this.beforeDestructiveChange;
    if (hook === null) return;
    try {
      await hook(current);
    } catch (error) {
      // Push cleanup is best-effort: signing out must never fail because of it.
      console.warn("[push] staging the sign-out cleanup failed", error);
    }
  }

  /** Records a commit: its listeners hear it now, in order; the change feed after. */
  private commit(
    credentials: StoredCredentials | null,
    changed: boolean,
  ): void {
    this.commitSeq += 1;
    if (changed) this.committedCredentialVersion += 1;
    const commit: CredentialCommit = { seq: this.commitSeq, credentials };
    for (const listener of this.commitListeners) {
      listener(commit);
    }
    if (changed) {
      this.notifyAfterMutation();
    }
  }

  private serialize<T>(run: () => Promise<T>): Promise<T> {
    const result = this.chain.then(run);
    this.chain = result.then(
      () => undefined,
      () => undefined,
    );
    return result;
  }

  // Self-writes notify on a microtask so the caller's apply path finishes
  // before the change event lands, matching the watcher-after-write ordering
  // the shared AuthService expects (see mock-runner-host.ts).
  private notifyAfterMutation(): void {
    queueMicrotask(() => {
      void this.get().then((stored) => {
        this.revision += 1;
        const change: TokenStoreChange = {
          present: stored !== null,
          userId: stored?.user.id ?? null,
          revision: this.revision,
        };
        for (const listener of this.listeners) {
          listener(change);
        }
      });
    });
  }
}

/** The same login: one account and one session family (a refresh keeps both). */
function sameLogin(a: StoredCredentials, b: StoredCredentials): boolean {
  return (
    a.user.id === b.user.id &&
    readAccessTokenFamilyId(a.token) === readAccessTokenFamilyId(b.token)
  );
}

function parseStoredCredentials(raw: string | null): StoredCredentials | null {
  if (raw === null) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }
  if (parsed === null || typeof parsed !== "object") return null;
  const record = parsed as Record<string, unknown>;
  const user = record.user;
  if (user === null || user === undefined || typeof user !== "object") {
    return null;
  }
  const userRecord = user as Record<string, unknown>;
  if (
    typeof record.token !== "string" ||
    record.token.length === 0 ||
    typeof record.refreshToken !== "string" ||
    typeof record.savedAt !== "string" ||
    typeof userRecord.id !== "string" ||
    typeof userRecord.email !== "string" ||
    typeof userRecord.name !== "string"
  ) {
    // A pre-cutover `{token, refreshToken}` pair deliberately parses as
    // invalid: it reads as signed out and the user re-auths via device flow.
    return null;
  }
  return {
    token: record.token,
    refreshToken: record.refreshToken,
    savedAt: record.savedAt,
    user: {
      id: userRecord.id,
      email: userRecord.email,
      name: userRecord.name,
    },
  };
}

function buildNotifications(
  push: MobilePushRegistration | null,
): INotificationHost {
  return {
    // Phones expose permission state and the OS repair link together through
    // `pushPermission`; duplicating that link here would split one capability.
    systemSettings: null,
    browserPermission: null,
    // `show` stays a no-op ON PURPOSE: OS-level notifications on the phone
    // arrive as remote pushes from the cloud fan-out, not from the renderer's
    // display path - a foregrounded app shows its in-app surfaces instead.
    show: async (
      title,
      body,
      payload,
      replaceKey,
      deliveryKey,
      feedSource,
      foregroundAppLocal,
    ): Promise<NotificationShowOutcome> => {
      void title;
      void body;
      void payload;
      void replaceKey;
      void deliveryKey;
      void feedSource;
      void foregroundAppLocal;
      // Not `undeliverable`: on the phone an alert surface DOES exist - the
      // cloud push fan-out owns the OS banner and the foregrounded app owns
      // its in-app surfaces - so the caller's fallback cue would double the
      // push sound.
      return "presented";
    },
    // The click sink is REAL here: tapped pushes re-enter the GUI through the
    // same channel a desktop native-notification click uses, buffered across
    // cold start by the push-registration module.
    onClick: (handler) =>
      push === null ? disposable() : push.onClick(handler),
    onForegroundDisplay: (handler) => {
      // The cross-window relay exists because a desktop shell can have another
      // Traycer window focused. A phone shows one surface at a time, so nothing
      // ever emits here.
      void handler;
      return disposable();
    },
  };
}

/**
 * BOTH halves of the capability or none of it.
 *
 * A `pushPermission` that could read the OS answer but not open the OS page
 * would render the Settings row with a repair button that resolves
 * successfully and does nothing - the mutation's error toast, the one thing
 * that would report it, can never fire on a resolved promise. The two inputs
 * come from independent platform branches in `main.tsx` (the registration
 * target and the settings opener), so the agreement between them is asserted
 * HERE, once, instead of being assumed twice.
 */
function buildPushPermission(
  push: MobilePushRegistration | null,
  openPushSettings: (() => Promise<void>) | null,
  systemResume: MobileSystemResume,
  tokenStore: ITokenStore,
): IPushPermissionHost | null {
  if (push === null || openPushSettings === null) return null;
  return new MobilePushPermissionHost(
    push,
    openPushSettings,
    systemResume,
    tokenStore,
  );
}

/**
 * `IRunnerHost.pushPermission` on the phone: a thin adapter over the object
 * that already owns the plugin and the registration guard
 * (`MobilePushRegistration`) plus the shell's own resume edge.
 *
 * `onChange` deliberately carries no state - it says "this MAY have changed,
 * re-read it". Two things can change it without this app doing anything: the
 * person flipping the switch in the OS Settings app (observed as the
 * foreground-resume edge on the way back, the same edge registration follows)
 * and the OS prompt a `request()` just raised. Neither tells us the new value,
 * so the reader's `get()` is what settles it. A stored muted set fires it too,
 * so the rows re-read through the one signal they already follow, and so does
 * a change of login session: the muted set is kept per account, so a sign-in
 * on a phone whose rows are already showing has a different answer.
 */
class MobilePushPermissionHost implements IPushPermissionHost {
  private readonly handlers = new Set<() => void>();

  constructor(
    private readonly registration: MobilePushRegistration,
    private readonly openPushSettings: () => Promise<void>,
    private readonly systemResume: MobileSystemResume,
    private readonly tokenStore: ITokenStore,
  ) {}

  get(): Promise<PushPermissionState> {
    return this.registration.permissionState();
  }

  getRegistrationState(): PushRegistrationState {
    return this.registration.registrationState();
  }

  retryRegistration(): Promise<void> {
    return this.registration.retryRegistration();
  }

  async request(): Promise<PushPermissionState> {
    const state = await this.registration.requestPermission();
    // The prompt has settled (either way) - tell subscribers to re-read rather
    // than trusting them to correlate this with the value returned above.
    this.notifyChange();
    return state;
  }

  getMutedSeverities(userId: string): Promise<readonly PushSeverity[]> {
    return this.registration.getMutedSeverities(userId);
  }

  async setMutedSeverities(
    userId: string,
    set: readonly PushSeverity[],
  ): Promise<void> {
    await this.registration.setMutedSeverities(userId, set);
    this.notifyChange();
  }

  private notifyChange(): void {
    for (const handler of Array.from(this.handlers)) {
      handler();
    }
  }

  async openSettings(): Promise<void> {
    // Always a real jump: this object only exists where an opener was
    // injected, so a rejection here means the OS refused, which is exactly
    // what the caller's error toast is for.
    await this.openPushSettings();
  }

  onChange(handler: () => void): Disposable {
    const resumeSubscription = this.systemResume.subscribe(handler);
    const registrationSubscription =
      this.registration.onRegistrationChange(handler);
    const sessionSubscription = this.tokenStore.subscribe(() => {
      handler();
    });
    this.handlers.add(handler);
    return {
      dispose: () => {
        resumeSubscription.dispose();
        registrationSubscription.dispose();
        sessionSubscription.dispose();
        this.handlers.delete(handler);
      },
    };
  }
}

/**
 * The phone's `IRunnerHost.onSystemResumed` source.
 *
 * On this platform "the machine woke up" is not a power event - it is the app
 * coming back to the foreground. The OS suspends the WebView on every app
 * switch, which kills its sockets and freezes its timers, so the shared wake
 * consumers (host-stream re-dial, the auth refresh scheduler) need exactly the
 * signal a desktop gets from `powerMonitor`. Without it every wake consumer
 * falls back to the cross-platform `window 'online'` event, which does NOT
 * fire on an app switch: the network never went anywhere, only this runtime
 * did.
 *
 * EXACTLY ONE paired evidence source is selected per platform, because
 * Capacitor's identically-named events mean different things on each - and
 * because no callback-only algorithm can distinguish a source's late-replayed
 * event from the genuine first event of the next episode, fusing two sources
 * over one episode is unsound by construction (a delayed callback from the
 * source that missed the completed episode is indistinguishable from a new
 * episode's opener). One source, one level-triggered pair, no fusion:
 *
 *  - iOS (`ios-lifecycle`): App `pause`/`resume`, which map to UIKit
 *    did-enter-background / will-enter-foreground - the OS's own statement
 *    that the app really left and returned. `pause` stamps `Date.now()`, so
 *    the paired resume reports a NUMERIC dwell. DOM visibility is not a
 *    participant. (`appStateChange(false)` is not used here: on iOS it is
 *    will-resign-active, which also fires under Control Center, Face ID, and
 *    permission overlays where the app never backgrounds.)
 *  - Android (`android-app-state`): App `appStateChange` - `false` fires at
 *    `onStop` (no longer visible), `true` at resume. Android's `pause` is
 *    Activity `onPause`, which the lifecycle contract allows while the app
 *    is still fully visible (multi-window, a dialog), so counting paused
 *    dwell would force-drop a healthy mux under a permission dialog. The
 *    dwell reported is specifically invisibility time (onStop -> onResume),
 *    deliberately shorter than total inactivity.
 *  - Web/dev (`dom`): DOM `hidden` opens, DOM `visible` closes, dwell is
 *    `null` - a hidden document proves invisibility, not real backgrounding,
 *    so no number is fabricated. The Web App plugin's `pause`/`resume` are
 *    emitted FROM this same DOM event and are not registered - a duplicate
 *    source with a native label.
 *
 * If installing the selected native pair FAILS (no plugin bridge), the
 * tracker disposes whatever half registered and switches exclusively to the
 * DOM pair - degraded to unknown dwell, never to two owners of one episode.
 *
 * Level-triggered semantics on the selected pair: a duplicate background or
 * foreground report is ignored, a cold-start foreground is ignored, and one
 * background followed by its paired foreground emits exactly one resume.
 * `isBackgrounded()` (the network watcher's suppression gate) reflects only
 * the selected source.
 *
 * The resume event carries the measured dwell
 * (`SystemResumeEvent.backgroundedForMs`) - what lets the wake policy
 * distinguish a quick app switch (the socket may have survived - probe it
 * fast) from a long one (the OS has torn the socket down - redial without
 * asking). `null` keeps the conservative default downstream.
 *
 * The shell's plugin set is kept SMALL rather than fixed at a number, and each
 * member earns its place by being the only way to reach an OS capability:
 * core, keyboard, push-notifications, app-launcher, secure-storage,
 * native-settings, device, barcode-scanner, network, app, and the
 * filesystem/share pair a WKWebView save has no browser route to (see
 * `file-save.ts`). `@capacitor/app`
 * first earned its place because a URL the OS opens (a QR scanned by the
 * system camera) has no other route into JS (see `link-login-deep-links.ts`);
 * its lifecycle events are the second capability it is the only route to.
 */

/** Which paired evidence source owns background/foreground on this platform. */
type ResumeEvidenceMode = "ios-lifecycle" | "android-app-state" | "dom";

/** The selected evidence pair for `Capacitor.getPlatform()`'s answer. */
function resumeEvidenceModeFor(platform: string): ResumeEvidenceMode {
  if (platform === "ios") {
    return "ios-lifecycle";
  }
  if (platform === "android") {
    return "android-app-state";
  }
  return "dom";
}

class MobileSystemResume {
  private readonly handlers = new Set<(event: SystemResumeEvent) => void>();
  private readonly backgroundHandlers = new Set<() => void>();
  private listening = false;
  private background = false;
  /** Stamped only by the numeric modes; `null` dwell everywhere else. */
  private enteredAt: number | null = null;
  /**
   * Ownership token for the native pair. Every native callback checks it
   * before acting, and the FIRST registration failure bumps it SYNCHRONOUSLY -
   * so a successfully-registered half whose handle removal is still in
   * flight, or whose events were already queued, is retired the instant the
   * pair is known broken, before the DOM fallback can take over. Without
   * this there is a real interval with two owners: a late partial `pause`
   * could stamp numeric state under DOM ownership, sticking the network gate
   * or making the null-dwell fallback report a number.
   */
  private nativeOwnerToken = 0;

  constructor(private readonly mode: ResumeEvidenceMode) {}

  private readonly onVisibilityChange = (): void => {
    if (document.visibilityState === "hidden") {
      this.noteBackground(false);
    } else {
      this.noteForeground();
    }
  };

  /** Whether the selected source currently reports the app backgrounded. */
  isBackgrounded(): boolean {
    return this.background;
  }

  subscribe(handler: (event: SystemResumeEvent) => void): Disposable {
    this.ensureTracking();
    this.handlers.add(handler);
    return {
      dispose: () => {
        this.handlers.delete(handler);
      },
    };
  }

  /**
   * The background edge itself, once per episode on the selected source: what
   * ends a live voice session. Synchronous with the edge, so the microphone
   * is released before the OS suspends the WebView.
   */
  subscribeBackground(handler: () => void): Disposable {
    this.ensureTracking();
    this.backgroundHandlers.add(handler);
    return {
      dispose: () => {
        this.backgroundHandlers.delete(handler);
      },
    };
  }

  private noteBackground(stampDwell: boolean): void {
    if (this.background) {
      // Level-triggered: a duplicate background report says nothing new.
      return;
    }
    this.background = true;
    this.enteredAt = stampDwell ? Date.now() : null;
    for (const handler of Array.from(this.backgroundHandlers)) {
      try {
        handler();
      } catch (error) {
        console.error("[mobile] system-background handler threw", error);
      }
    }
  }

  /**
   * Invoked synchronously on every background -> foreground transition,
   * BEFORE any resume handler runs. The network watcher registers here: its
   * quarantine generation must be open before the resume wake is issued, or
   * a queued network callback delivered between the wake and the watcher's
   * own (unordered) resume handler could fire a second forced drop against
   * the mux that wake just recovered.
   */
  private epochBoundaryListener: (() => void) | null = null;

  setEpochBoundaryListener(listener: () => void): void {
    this.epochBoundaryListener = listener;
  }

  private noteForeground(): void {
    if (!this.background) {
      // A duplicate foreground, or a cold start's first active report.
      return;
    }
    this.background = false;
    if (this.epochBoundaryListener !== null) {
      this.epochBoundaryListener();
    }
    const enteredAt = this.enteredAt;
    this.enteredAt = null;
    const event: SystemResumeEvent = {
      backgroundedForMs:
        enteredAt === null ? null : Math.max(0, Date.now() - enteredAt),
      screenLocked: false,
    };
    for (const handler of Array.from(this.handlers)) {
      try {
        handler(event);
      } catch (error) {
        // One bad subscriber must not cost the others their wake.
        console.error("[mobile] system-resume handler threw", error);
      }
    }
  }

  /**
   * Installs the selected pair on first subscription and keeps it: this
   * object lives as long as the shell, and the level state has to stay
   * tracked across a window with no subscribers or the next edge is read
   * against a stale baseline.
   *
   * Public (not folded into `subscribe`) because the network watcher reads
   * `isBackgrounded()` without ever subscribing to resumes, and that read is
   * only meaningful while the state is actually being tracked - it must be
   * able to start the tracking itself rather than depend on some unrelated
   * consumer having subscribed first.
   */
  ensureTracking(): void {
    if (this.listening || typeof document === "undefined") {
      return;
    }
    this.listening = true;
    if (this.mode === "dom") {
      this.installDomPair();
      return;
    }
    this.installNativePair(this.mode);
  }

  /**
   * The DOM pair - the `dom` mode's whole tracker, and the exclusive
   * fallback when native registration fails. Seeding from the CURRENT state
   * (rather than at construction) is what keeps a cold start from counting
   * as a resume - and a boot-hidden seed carries no entry stamp, so a resume
   * measured against it honestly reports `null` rather than counting time
   * before the listener existed.
   */
  private installDomPair(): void {
    if (document.visibilityState === "hidden") {
      this.noteBackground(false);
    }
    document.addEventListener("visibilitychange", this.onVisibilityChange);
  }

  /**
   * The selected native pair, with an exclusive-fallback contract: if either
   * registration rejects (no plugin bridge), the
   * half that DID register is disposed before the DOM pair takes over, so
   * two sources can never own one episode.
   */
  private installNativePair(mode: "ios-lifecycle" | "android-app-state"): void {
    const token = ++this.nativeOwnerToken;
    const owned = (callback: () => void) => (): void => {
      if (token !== this.nativeOwnerToken) {
        // A retired owner's callback - a queued event from a half-registered
        // pair, delivered after fallback. Inert by contract.
        return;
      }
      callback();
    };
    const registrations =
      mode === "ios-lifecycle"
        ? [
            App.addListener(
              "pause",
              owned(() => {
                this.noteBackground(true);
              }),
            ),
            App.addListener(
              "resume",
              owned(() => {
                this.noteForeground();
              }),
            ),
          ]
        : [
            App.addListener("appStateChange", (state) => {
              if (token !== this.nativeOwnerToken) {
                return;
              }
              if (state.isActive) {
                this.noteForeground();
              } else {
                this.noteBackground(true);
              }
            }),
          ];
    void (async () => {
      try {
        await Promise.all(registrations);
        return;
      } catch (error) {
        console.warn(
          "[mobile] native lifecycle listeners unavailable - falling back to DOM visibility",
          error,
        );
      }
      // Ownership changes FIRST, synchronously with learning of the failure:
      // every native callback above is inert from this line on, however long
      // the handle removals below take and whatever the bridge already
      // queued.
      this.nativeOwnerToken += 1;
      // Reset anything a partial native callback wrote before retirement -
      // the DOM pair must seed from a clean slate, and a native-stamped
      // number must never ride out through the null-dwell fallback.
      this.background = false;
      this.enteredAt = null;
      const settled = await Promise.allSettled(registrations);
      await Promise.allSettled(
        settled
          .filter(
            (
              outcome,
            ): outcome is PromiseFulfilledResult<PluginListenerHandle> =>
              outcome.status === "fulfilled",
          )
          .map((outcome) => outcome.value.remove()),
      );
      this.installDomPair();
    })();
  }
}

/**
 * The phone's `IRunnerHost.onNetworkPathChanged` source: Capacitor
 * `networkStatusChange`, filtered down to the two transitions under which an
 * existing socket is dead (or about to behave like it) with no DOM `online`
 * event and no resume edge to notice:
 *
 *  - connectivity REGAINED (`connected` false -> true);
 *  - the interface TYPE changing while staying connected (Wi-Fi -> cellular).
 *    The OS migrates the route out from under the socket and the enum never
 *    passes through "offline", so every other trigger stays silent while
 *    sends quietly die.
 *
 * Suppressed while the app is backgrounded: a backgrounded phone hopping
 * networks must not reopen a relay splice nobody is looking at, and the
 * resume edge owns recovery on the way back (its duration gate already
 * forces a redial after any background long enough for a network hop to be
 * likely). The tracked status still updates while backgrounded, so a change
 * that happened mid-background is not replayed as a stale edge on the next
 * foreground change.
 *
 * Bootstrap is READ-LISTEN-READ with a single reconciliation, because the
 * native side monitors and emits independently of this JS registration:
 * a transition can land after snapshot A but before the listener is live
 * (invisible to both A and the callback stream), and a callback can describe
 * the same post-transition state a later snapshot also reports. So: snapshot
 * A, register the listener (buffering callbacks), snapshot B, then walk the
 * observed chain A -> buffered... -> B ONCE - if any step is a
 * regained/type-change transition, at most ONE recovery signal is emitted
 * (a transient flap observed inside the buffer still counts: the socket it
 * killed stays dead however briefly the path flapped), the newest
 * observation becomes the live baseline, and only then do callbacks flow
 * straight through. A chain with no qualifying step - including callbacks
 * that merely re-announce B - emits nothing. Failed reads degrade to
 * whatever the chain did observe, without an unhandled rejection.
 */
class MobileNetworkPathWatcher {
  private readonly handlers = new Set<() => void>();
  private lastStatus: ConnectionStatus | null = null;
  /**
   * Observations buffered during bootstrap, each tagged with the lifecycle
   * tracker's state AT ARRIVAL - a transition observed while backgrounded
   * belongs to that background episode, and the resume edge (not this
   * watcher) owns that episode's recovery. `null` once bootstrap has
   * reconciled and callbacks flow straight through.
   */
  private preSeedObservations: Array<{
    readonly status: ConnectionStatus;
    readonly backgrounded: boolean;
  }> | null = [];
  /**
   * Bumped on EVERY callback arrival, buffered or live. A snapshot may be
   * adopted as a baseline only if it resolved with no intervening callback
   * (its captured value could otherwise be OLDER than an already-delivered
   * observation - the native read races the event stream).
   */
  private callbackRevision = 0;
  /** Whether a resume completed while bootstrap was still reconciling. */
  private bootstrapSawResume = false;
  /**
   * True from a resume event until the post-resume rebaseline read settles.
   * Callbacks arriving inside this window are retired into the baseline
   * silently: they describe (or race with) the background episode the resume
   * just recovered from, and the resume wake is that episode's single
   * recovery owner.
   */
  private rebaselineActive = false;
  /**
   * THE single commit owner for live confirmations. Bumped on every live
   * callback arrival and on every resume boundary; a confirmation may only
   * commit (write the baseline, fire the wake) if the sequence it captured
   * at arrival is still current when its read settles. This is what makes
   * overlapping confirmations converge on exactly one commit - without it,
   * two raced callbacks could each compare the same stale baseline against
   * the current truth and force twice, and an OLDER confirmation exhausting
   * its quiet reads could overwrite a newer observation.
   */
  private liveCommitSeq = 0;
  /**
   * Whether `lastStatus` was established by a CONFIRMED read (a quiet
   * snapshot or a confirmed commit) rather than a raw callback adopted when
   * confirmation was unavailable. An untrusted baseline may be superseded
   * but never serve as the predecessor of a forced wake: the next confirmed
   * status SEEDS from it silently. Without this, a failed confirmation would
   * promote its own unconfirmed observation into a trusted predecessor and
   * the following confirmed status could ride a false edge.
   */
  private baselineTrusted = true;
  /**
   * Which resume owns the current rebaseline read. A second resume during
   * the read supersedes the first: only the newest generation may adopt the
   * post-resume baseline and close the quarantine window.
   */
  private resumeGeneration = 0;
  private listening = false;

  constructor(private readonly systemResume: MobileSystemResume) {}

  subscribe(handler: () => void): Disposable {
    this.ensureListening();
    this.handlers.add(handler);
    return {
      dispose: () => {
        this.handlers.delete(handler);
      },
    };
  }

  /** The two transitions under which an existing socket is dead - see doc. */
  private static isRecoveryTransition(
    previous: ConnectionStatus,
    status: ConnectionStatus,
  ): boolean {
    const regained = !previous.connected && status.connected;
    const pathMoved =
      previous.connected &&
      status.connected &&
      previous.connectionType !== status.connectionType;
    return regained || pathMoved;
  }

  private emitPathChanged(): void {
    for (const handler of Array.from(this.handlers)) {
      try {
        handler();
      } catch (error) {
        // One bad subscriber must not cost the others the signal.
        console.error("[mobile] network-path handler threw", error);
      }
    }
  }

  /**
   * Applies one live observation with CONFIRMATION: the observed status is
   * validated against a revision-guarded current read before it may change
   * the baseline or force a redial. JS delivery order is not occurrence
   * order - a native event queued during a background episode can be
   * delivered long after resume, and a stale `offline` followed by a late
   * `online` must collapse against the confirmed current status instead of
   * manufacturing a recovery edge. Confirmation is UNIVERSAL rather than
   * scoped to a could-still-be-stale window because no callback-side
   * property bounds that window; the cost is one native round trip per
   * (rare) network event. The accepted trade: a genuine flap shorter than
   * that round trip also collapses - the resume/probe machinery, not this
   * edge, owns sub-roundtrip blips.
   *
   * A read that never goes quiet means newer callbacks are already in
   * flight and each will run its own confirmation - this one folds the raw
   * observation into the baseline WITHOUT forcing (conservative: an
   * unconfirmable edge must not tear down a possibly-healthy mux).
   */
  private async confirmAndApply(
    observed: ConnectionStatus,
    commitSeq: number,
  ): Promise<void> {
    const confirmed = await this.settleQuietRead();
    if (commitSeq !== this.liveCommitSeq) {
      // A newer callback - or a resume boundary - owns the commit now. This
      // confirmation writes NOTHING: committing here would either double the
      // wake (both raced confirmations comparing the same stale baseline) or
      // let an older observation overwrite a newer one after its quiet reads
      // ran out.
      return;
    }
    if (confirmed === null) {
      // No quiet read - but the ownership check above just proved this IS
      // the newest observation, so it may move the baseline. It moves it as
      // UNTRUSTED: an unconfirmed raw callback must never become the
      // predecessor a later confirmed status fires against.
      this.lastStatus = observed;
      this.baselineTrusted = false;
      return;
    }
    // `previous` is read AT COMMIT, not at arrival: an arrival-time capture
    // is exactly what let two overlapping confirmations both see the old
    // baseline.
    const previous = this.lastStatus;
    const previousTrusted = this.baselineTrusted;
    this.lastStatus = confirmed;
    this.baselineTrusted = true;
    if (previous === null || !previousTrusted) {
      // Seeding (or re-seeding after an untrusted interval): adopt silently.
      return;
    }
    if (!MobileNetworkPathWatcher.isRecoveryTransition(previous, confirmed)) {
      return;
    }
    if (this.systemResume.isBackgrounded()) {
      return;
    }
    this.emitPathChanged();
  }

  private ensureListening(): void {
    if (this.listening) {
      return;
    }
    this.listening = true;
    // The resume edge is this watcher's epoch boundary, wired through the
    // tracker's SYNCHRONOUS pre-handler seam rather than an ordinary resume
    // subscription: the quarantine below must already be open when the
    // resume wake is issued, and subscriber iteration order guarantees
    // nothing.
    this.systemResume.setEpochBoundaryListener(() => {
      this.onResumed();
    });
    this.systemResume.ensureTracking();
    // Failure-isolated read-listen-read bootstrap; see the class doc. The
    // rejection handler attaches to snapshot A IMMEDIATELY - a listener
    // registration failure must not leave A as an unhandled rejection.
    const snapshotARead: Promise<ConnectionStatus | null> =
      Network.getStatus().catch((error: unknown): null => {
        console.warn("[mobile] network snapshot A unavailable", error);
        return null;
      });
    const listenerReady = Network.addListener(
      "networkStatusChange",
      (status) => {
        this.callbackRevision += 1;
        if (this.preSeedObservations !== null) {
          // Bootstrap has not reconciled - hold the observation, tagged with
          // the lifecycle state it arrived under, instead of letting it
          // BECOME the baseline.
          this.preSeedObservations.push({
            status,
            backgrounded: this.systemResume.isBackgrounded(),
          });
          return;
        }
        if (this.rebaselineActive) {
          // Inside the post-resume quarantine: retire into the baseline. The
          // resume wake owns this episode's recovery.
          this.lastStatus = status;
          return;
        }
        this.liveCommitSeq += 1;
        void this.confirmAndApply(status, this.liveCommitSeq);
      },
    );
    void (async () => {
      let listenerInstalled = false;
      try {
        await listenerReady;
        listenerInstalled = true;
      } catch (error) {
        console.warn(
          "[mobile] networkStatusChange listener unavailable",
          error,
        );
      }
      const snapshotA = await snapshotARead;
      // Snapshot B exists to close the A-to-registration gap, so it is
      // attempted whenever the listener actually installed - INDEPENDENT of
      // whether A failed. A quiet read (no callback landing during its round
      // trip) is required before its value may serve as an ordering anchor.
      const snapshotB = listenerInstalled ? await this.settleQuietRead() : null;
      this.reconcileBootstrap(snapshotA, snapshotB);
    })();
  }

  /**
   * Bounds the quiet-read retry loop: after this many reads that each raced
   * a callback, the newest CALLBACK is simply the freshest observation there
   * is, and it becomes the baseline instead.
   */
  private static readonly QUIET_READ_ATTEMPTS = 3;

  /**
   * Reads the current status until one read completes with NO callback
   * arriving during its native round trip, or the attempt bound is hit
   * (`null` - the caller falls back to the newest buffered/live callback).
   * The revision check is what makes adoption LINEARIZABLE: a snapshot's
   * value is captured native-side at call time, so a callback delivered
   * before the promise resolves can be NEWER than the snapshot - adopting
   * such a read as the baseline would resurrect a state the event stream
   * already superseded.
   */
  private async settleQuietRead(): Promise<ConnectionStatus | null> {
    for (
      let attempt = 0;
      attempt < MobileNetworkPathWatcher.QUIET_READ_ATTEMPTS;
      attempt += 1
    ) {
      const revisionAtCall = this.callbackRevision;
      let value: ConnectionStatus;
      try {
        value = await Network.getStatus();
      } catch (error) {
        console.warn("[mobile] network snapshot unavailable", error);
        return null;
      }
      if (this.callbackRevision === revisionAtCall) {
        return value;
      }
    }
    return null;
  }

  /**
   * The single bootstrap walk: chain the observations in order (snapshot A,
   * every buffered callback, quiet snapshot B), emit at most ONE recovery
   * signal, and adopt the newest observation as the live baseline. A flap
   * that returned to the starting state still signals - the socket it killed
   * stays dead - and a callback that merely re-announces a snapshot
   * contributes no step.
   *
   * A step is signal-worthy only if BOTH its endpoints were observed in the
   * foreground and no resume completed during bootstrap: an observation made
   * (or raced) under a background episode belongs to that episode, and the
   * resume edge is that episode's single recovery owner - reconciliation
   * re-baselines from it, never re-announces it.
   */
  private reconcileBootstrap(
    snapshotA: ConnectionStatus | null,
    snapshotB: ConnectionStatus | null,
  ): void {
    const buffered = this.preSeedObservations ?? [];
    this.preSeedObservations = null;
    const chain: Array<{
      readonly status: ConnectionStatus;
      readonly backgrounded: boolean;
    }> = [];
    if (snapshotA !== null) {
      chain.push({
        status: snapshotA,
        backgrounded: this.systemResume.isBackgrounded(),
      });
    }
    chain.push(...buffered);
    if (snapshotB !== null) {
      chain.push({
        status: snapshotB,
        backgrounded: this.systemResume.isBackgrounded(),
      });
    }
    if (chain.length === 0) {
      // Nothing observed at all (reads failed, no callbacks): the first live
      // callback will seed the baseline, exactly as an unbuffered listener
      // would have. A resume seen during bootstrap still needs its
      // rebaseline started - nothing else will.
      if (this.bootstrapSawResume) {
        this.baselineTrusted = false;
        this.beginRebaseline();
      }
      return;
    }
    let sawForegroundRecovery = false;
    for (let i = 1; i < chain.length; i += 1) {
      if (
        !chain[i - 1].backgrounded &&
        !chain[i].backgrounded &&
        MobileNetworkPathWatcher.isRecoveryTransition(
          chain[i - 1].status,
          chain[i].status,
        )
      ) {
        sawForegroundRecovery = true;
        break;
      }
    }
    this.lastStatus = chain[chain.length - 1].status;
    if (this.bootstrapSawResume) {
      // A resume completed while bootstrap was reconciling: every bootstrap
      // observation is CROSS-EPOCH - snapshot B may have been captured on
      // the far side of the suspend and resolved after it, so trusting it
      // would let a late background-era callback confirm the new path
      // against a stale trusted baseline and duplicate the resume-owned
      // recovery. The newest observation still places the baseline, but
      // only as untrusted, and the post-resume rebaseline (deferred until
      // this walk placed its baseline) establishes the trusted one.
      this.baselineTrusted = false;
      this.beginRebaseline();
      return;
    }
    // Trust follows provenance: a SNAPSHOT tail (quiet B, or A with nothing
    // after it) is a confirmed read; a buffered-callback tail is raw, so the
    // first live confirmation re-seeds from it silently.
    this.baselineTrusted = snapshotB !== null || buffered.length === 0;
    if (!sawForegroundRecovery || this.systemResume.isBackgrounded()) {
      return;
    }
    this.emitPathChanged();
  }

  /**
   * The resume edge's hand-off: the completed background episode's recovery
   * belongs to the resume wake, so the network baseline is re-read (quietly,
   * same linearizable rule as bootstrap) and every observation delivered in
   * the window - including the episode's own queued callbacks arriving after
   * the foreground flip - is retired into the baseline rather than
   * re-announced as a second forced wake against the freshly recovered mux.
   */
  private onResumed(): void {
    // Every resume is a commit boundary: confirmations already in flight
    // belong to the epoch the app just left and must not commit against the
    // post-resume world.
    this.liveCommitSeq += 1;
    this.resumeGeneration += 1;
    if (this.preSeedObservations !== null) {
      // Bootstrap is still reconciling: record the epoch handoff. The
      // reconcile walk consumes this by refusing to trust ANY bootstrap
      // snapshot (they may straddle the suspend) and by starting the
      // post-resume rebaseline itself once its baseline is placed.
      this.bootstrapSawResume = true;
      return;
    }
    this.beginRebaseline();
  }

  /**
   * Starts the generation-owned post-resume rebaseline read. The newest
   * resume generation owns both the adopted baseline and the closing of the
   * quarantine window; a superseded read does neither.
   */
  private beginRebaseline(): void {
    this.rebaselineActive = true;
    const generation = this.resumeGeneration;
    void this.settleQuietRead().then((status) => {
      if (generation !== this.resumeGeneration) {
        // A newer resume superseded this read; that resume's own rebaseline
        // owns the baseline and the window.
        return;
      }
      if (status !== null) {
        this.lastStatus = status;
        this.baselineTrusted = true;
      } else {
        // The read never went quiet (or failed). Whatever the baseline holds
        // - the newest quarantine fold, or, with no folds at all, the
        // PRE-background status - it does not describe a confirmed
        // post-resume network. Mark it untrusted: the next confirmed
        // observation seeds silently instead of firing a second forced wake
        // against a baseline from the wrong side of the suspend.
        this.baselineTrusted = false;
      }
      this.rebaselineActive = false;
    });
  }
}
