/**
 * The phone's push-token calls, sent by the native layer rather than by this
 * WebView (`ios/App/App/PushRegistrationSenderPlugin.swift`,
 * `android/app/src/main/java/com/traycer/app/PushRegistrationSenderPlugin.java`).
 *
 * Two things need native here:
 *
 *   - The background last mile. A Push switch change must reach authn even
 *     when the person leaves the app right after it, but the OS may freeze
 *     this WebView, timers and all, until the next foreground. So the
 *     registration the phone wants is staged with native at once
 *     (`MobilePushRegistration.stageWanted`), and native sends it itself when
 *     the app goes to the background, inside the background time iOS allows.
 *   - One queue. Every register and remove goes through the same native
 *     sender, one request at a time, and each call settles when the native
 *     request does. Two requests can then never be on the wire together, and
 *     the latest set is the last one authn sees: the staged send waits for
 *     any request already out, and the caller's one-in-flight guard follows
 *     the request itself rather than a JS deadline it may outlive.
 *
 * Results map exactly as the browser fetcher's (`pushTokenResultForStatus`);
 * a request that never got an answer is a `network-error`. Native keeps the
 * staged request, bearer included, in memory and writes none of it to
 * storage. Like every authenticated CapacitorHttp call, the bridge message
 * carries the bearer, which Capacitor's bridge logging prints in debug
 * builds only.
 */
import { registerPlugin } from "@capacitor/core";
import {
  pushTokenResultForStatus,
  pushTokensApiUrl,
  REGISTER_DEVICE_PUSH_TOKEN_PATH,
  REMOVE_DEVICE_PUSH_TOKEN_PATH,
  type PushTokenFetchResult,
  type RegisterDevicePushTokenFn,
  type RegisterDevicePushTokenInput,
  type RemoveDevicePushTokenFn,
} from "@traycer-clients/shared/auth/push-token-fetcher";
import type {
  StagePushRegistrationFn,
  StagedPushRegistration,
} from "./push-registration";

/** One authn call, exactly as native sends it: a JSON POST with a bearer. */
export interface NativePushRequest {
  readonly url: string;
  readonly bearer: string;
  readonly body: string;
}

/** The native plugin's surface. Tests fake this boundary. */
export interface PushRegistrationSenderPluginSlice {
  /** Sends now, or after the request already on the wire; resolves with its status. */
  send(request: NativePushRequest): Promise<{ readonly status: number }>;
  /** Holds the latest registration for the background send; `null` clears it. */
  stage(options: { readonly request: NativePushRequest | null }): Promise<void>;
}

export const PushRegistrationSender =
  registerPlugin<PushRegistrationSenderPluginSlice>("PushRegistrationSender");

export interface NativePushTokenCalls {
  readonly registerToken: RegisterDevicePushTokenFn;
  readonly removeToken: RemoveDevicePushTokenFn;
  readonly stageRegistration: StagePushRegistrationFn;
}

/**
 * The register request for `input`. The staged copy and the sent copy are
 * built here alike, byte for byte, so native can tell a staged request that
 * is already on the wire or already accepted from a newer one.
 */
function registerRequest(
  authnBaseUrl: string,
  bearer: string,
  input: RegisterDevicePushTokenInput,
): NativePushRequest {
  return {
    url: pushTokensApiUrl(authnBaseUrl, REGISTER_DEVICE_PUSH_TOKEN_PATH),
    bearer,
    body: JSON.stringify({
      token: input.token,
      platform: input.platform,
      environment: input.environment,
      mutedSeverities: input.mutedSeverities,
    }),
  };
}

export function nativePushTokenCalls(
  plugin: PushRegistrationSenderPluginSlice,
): NativePushTokenCalls {
  const send = async (
    request: NativePushRequest,
  ): Promise<PushTokenFetchResult> => {
    try {
      const { status } = await plugin.send(request);
      return pushTokenResultForStatus(status);
    } catch {
      return { kind: "network-error" };
    }
  };
  return {
    registerToken: (authnBaseUrl, bearer, input) =>
      send(registerRequest(authnBaseUrl, bearer, input)),
    removeToken: (authnBaseUrl, bearer, token) => {
      // The remove ends this login on the phone: nothing staged may follow it,
      // whatever the caller last staged. Posted first, so native has it
      // before the remove reaches its queue.
      plugin.stage({ request: null }).catch((error: unknown) => {
        console.warn("[push] clearing the staged registration failed", error);
      });
      return send({
        url: pushTokensApiUrl(authnBaseUrl, REMOVE_DEVICE_PUSH_TOKEN_PATH),
        bearer,
        body: JSON.stringify({ token }),
      });
    },
    stageRegistration: (
      authnBaseUrl: string,
      staged: StagedPushRegistration | null,
    ) =>
      plugin.stage({
        request:
          staged === null
            ? null
            : registerRequest(authnBaseUrl, staged.bearer, staged.input),
      }),
  };
}
