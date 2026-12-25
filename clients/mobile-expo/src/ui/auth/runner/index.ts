import { MobileAuthSheet } from "../../../../../mobile/src/auth-sheet";
import { MobileConnectorReturns } from "../../../../../mobile/src/connector-returns";
import { MobileDeviceDescriber } from "../../../../../mobile/src/device-describer";
import { MobileLinkLoginDeepLinks } from "../../../../../mobile/src/link-login-deep-links";
import { MobileRunnerHost } from "../../../../../mobile/src/mobile-runner-host";
import { iapAudience, readIapKey } from "../../../native/iap";
import { shellCapabilities } from "../../../native/shell";
import { environment } from "../environment";
import { authSession, openForReturn } from "./auth-session";
import { connectorReturnStorage } from "./connector-storage";
import { App } from "./plugins/app";
import { providePlugin } from "./plugins/core";

providePlugin("AuthSession", authSession);
providePlugin("ConnectorReturnStorage", connectorReturnStorage);

const linkLoginDeepLinks = new MobileLinkLoginDeepLinks(App);
const connectorReturns = new MobileConnectorReturns(environment);
linkLoginDeepLinks.start(connectorReturns);
void connectorReturns.checkRegistration(authSession);

/** Opens a connector's sign-in page and delivers the link it returns with. */
export async function openConnectorPage(url: string): Promise<void> {
  const returned = await openForReturn(
    url,
    `${environment.returnScheme}://connector/return`,
  );
  if (returned !== null) connectorReturns.offer(returned);
}

/**
 * The shell tracks background and foreground only where a `document` exists,
 * and reads it once, as its first subscriber registers during construction.
 */
function withDocument<T>(run: () => T): T {
  if ("document" in globalThis) return run();
  Reflect.set(globalThis, "document", {});
  try {
    return run();
  } finally {
    Reflect.deleteProperty(globalThis, "document");
  }
}

const capabilities = shellCapabilities(environment.authnBaseUrl);

/** Today's phone shell, over the Expo plugins in `./plugins`. */
export const runnerHost = withDocument(
  () =>
    new MobileRunnerHost({
      signInUrl: environment.signInUrl,
      authnBaseUrl: environment.authnBaseUrl,
      serverBaseUrl: environment.serverBaseUrl,
      iapKey: readIapKey,
      iapAudience,
      hostLabel: environment.hostLabel,
      relayBaseUrl: environment.relayBaseUrl,
      poolBaseUrl: environment.poolBaseUrl,
      ...capabilities,
      returnScheme: environment.returnScheme,
      authSheet: new MobileAuthSheet(
        authSession,
        App,
        environment.returnScheme,
      ),
      fleetHostIds: null,
      linkCodeScanner: null,
      deviceDescriber: new MobileDeviceDescriber(),
      linkLoginDeepLinks,
      connectorReturns,
      canCopyImages: true,
      systemBack: null,
      statusBarTap: null,
      voiceAudio: null,
      deviceDictation: null,
      hostPageView: null,
    }),
);

capabilities.pushRegistration?.start(runnerHost.tokenStore, runnerHost);
