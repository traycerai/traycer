import { join } from "node:path";
import type { SentryVitePluginOptions } from "@sentry/vite-plugin";

/**
 * The Sentry release a mobile build reports under, on both platforms and in
 * both layers: the page's sourcemaps are filed under it, and `cap sync` hands
 * the same name to the native SDKs (`capacitor.config.ts`). The prefix is
 * needed because Sentry release names are shared across the whole
 * organization, and the desktop app already uses bare versions.
 */
export function mobileSentryRelease(appVersion: string): string {
  return `traycer-mobile@${appVersion}`;
}

/**
 * The release named by the build's `VITE_APP_VERSION`, or `""` when it sets
 * none (every local build). The page bakes it and sets it explicitly, upload
 * or not, and `cap sync` hands it to the native SDKs: both layers name the
 * same release even when no sourcemaps are uploaded.
 */
export function mobileSentryReleaseFromEnv(env: NodeJS.ProcessEnv): string {
  const appVersion = env.VITE_APP_VERSION?.trim() ?? "";
  return appVersion.length > 0 ? mobileSentryRelease(appVersion) : "";
}

/**
 * The upload plugin's options, or `null` when the build should not upload -
 * every local build, and any CI lane that has not exported all three
 * credentials. Mirrors the desktop renderer's gate (`vite.renderer.config.ts`),
 * except that here the answer ALSO decides whether sourcemaps are emitted at
 * all: see the `build.sourcemap` note in `vite.config.ts`.
 *
 * The release is named `traycer-mobile@<version>` from the lanes'
 * `VITE_APP_VERSION`, the same on iPhone and Android. The plugin injects that
 * name as the `SENTRY_RELEASE` global the SDK reads, and files the uploaded
 * sourcemaps under it, so events and sourcemaps agree by construction. Left
 * unnamed, the plugin would fall back to the release run's commit.
 *
 * A lane that uploads without a version fails the build rather than quietly
 * filing its release under a commit hash again.
 *
 * `filesToDeleteAfterUpload` removes the `.map` files once Sentry has them:
 * `webDir` is copied wholesale into both native projects by `cap sync`, so
 * anything left in `dist/web` ships inside the IPA/APK.
 */
export function sentryUploadOptionsFromEnv(
  env: NodeJS.ProcessEnv,
  webOutDir: string,
): SentryVitePluginOptions | null {
  const org = env.SENTRY_ORG?.trim() ?? "";
  const project = env.SENTRY_PROJECT?.trim() ?? "";
  const authToken = env.SENTRY_AUTH_TOKEN?.trim() ?? "";
  if (org.length === 0 || project.length === 0 || authToken.length === 0) {
    return null;
  }
  const appVersion = env.VITE_APP_VERSION?.trim() ?? "";
  if (appVersion.length === 0) {
    throw new Error(
      "VITE_APP_VERSION is required to upload sourcemaps: it names the Sentry release",
    );
  }
  return {
    org,
    project,
    authToken,
    telemetry: false,
    release: { name: mobileSentryRelease(appVersion) },
    sourcemaps: {
      filesToDeleteAfterUpload: [join(webOutDir, "**", "*.map")],
    },
  };
}

/**
 * The plugin's options inside a worker build, given the page build's.
 *
 * Vite builds each worker apart from the page, with `worker.plugins` alone, so
 * without a plugin there a worker chunk carries no debug id: the page build's
 * upload skips it, its map is deleted unsent, and a frame from worker code
 * cannot be matched to source. This instance only stamps the debug id: an
 * empty `assets` is the plugin's own "upload nothing", and it creates,
 * finalises and injects no release - the worker runs no Sentry client to read
 * one. The page build's upload then sends the worker chunk and its map with
 * everything else in `dist/web`, and its cleanup deletes the map. This
 * instance names no files of its own to delete, so it cannot remove a map
 * before the page build has sent it. (`"disable-upload"` would stamp the map
 * as well, and makes Vite emit each worker map twice.)
 */
export function sentryWorkerPluginOptions(
  pageBuild: SentryVitePluginOptions,
): SentryVitePluginOptions {
  return {
    org: pageBuild.org,
    project: pageBuild.project,
    authToken: pageBuild.authToken,
    telemetry: false,
    release: { inject: false, create: false, finalize: false },
    sourcemaps: { assets: [] },
  };
}
