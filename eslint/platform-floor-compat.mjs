// The lint that keeps the bundle within the platform floor:
// `eslint-plugin-compat` for Web APIs and the prototype methods its
// compatibility snapshot knows, and `platform-floor/static-member` for static
// members of global built-ins, which that snapshot lacks. Both read their
// browsers from `clients/mobile/platform-floor.json`, the file the native
// projects are held to (`clients/mobile/__tests__/platform-floor.test.ts`).
//
// Neither sees a prototype method missing from the plugin's snapshot: the
// receiver's type is unknown to a lint without types.
import compat from "eslint-plugin-compat";
import platformFloor from "../clients/mobile/platform-floor.json" with { type: "json" };
import platformFloorPlugin from "./platform-floor-plugin.mjs";

/**
 * Uses above the floor that are guarded where they run, in a form the lint
 * cannot see. The list trusts each guard it names, for every use of the
 * name. A use `eslint-plugin-compat` can see guarded (an `if` testing
 * `typeof` or `in`, as for `requestIdleCallback`) needs no entry: unguarded,
 * it is reported.
 */
const GUARDED = [
  // `shared/host-client/timeout-signal.ts` falls back to a timer without it.
  "AbortSignal.timeout",
  // `gui-app/src/lib/keybindings/platform.ts` reads it through `?.` and falls
  // back to the user agent string.
  "navigator.userAgentData",
  // `gui-app/src/lib/soundtrack/mix-capture.ts`: `openMixCapture` refuses
  // before building either where `AudioEncoder` is undefined.
  "AudioEncoder",
  "AudioData",
  // `gui-app/src/lib/simulator-view/simulator-stream-controller.ts` asks
  // `isWebCodecsSupported` before it builds a decoder.
  "VideoDecoder",
  "VideoDecoder.isConfigSupported",
  "EncodedVideoChunk",
  // `web/src/web-notifications.ts`: an iPhone's Safari has no `Notification` in
  // a tab. It calls this inside a `try` that answers "unsupported".
  "Notification.requestPermission",
  // `gui-app/src/lib/sandbox/page-finder.ts` asks for `Highlight` before it
  // paints a hit; Firefox has neither before 140.
  "Highlight",
  "CSS.highlights",
];

// The browserslist names the floor's values stand for: Safari and iOS Safari
// at the iOS floor, Chrome and Android Chrome (the WebView) at the Android
// one, and Firefox, which only the website runs in.
const FLOOR_BROWSERS = [
  `safari ${platformFloor.ios}`,
  `ios_saf ${platformFloor.ios}`,
  `chrome ${platformFloor.androidWebView}`,
  `and_chr ${platformFloor.androidWebView}`,
  `firefox ${platformFloor.firefox}`,
];

const settings = {
  browsers: FLOOR_BROWSERS,
  lintAllEsApis: true,
  polyfills: GUARDED,
};

const rules = {
  "compat/compat": "error",
  "platform-floor/static-member": "error",
};

// Tests run in Node, never in a phone's WebView.
const TESTS = [
  "**/__tests__/**",
  "**/*.{test,spec}.{ts,tsx}",
  "**/test-support/**",
];

/** For an oxlint config: the plugins, their settings and the rules over `files`. */
export function platformFloorOxlint(files) {
  return {
    jsPlugins: [
      "eslint-plugin-compat",
      "../../eslint/platform-floor-plugin.mjs",
    ],
    settings,
    overrides: [
      { files, rules },
      {
        files: TESTS,
        rules: Object.fromEntries(Object.keys(rules).map((id) => [id, "off"])),
      },
    ],
  };
}

/** For an ESLint flat config: the same rules over `files`. */
export function platformFloorEslint(files) {
  return {
    files,
    ignores: TESTS,
    plugins: { compat, "platform-floor": platformFloorPlugin },
    settings,
    rules,
  };
}
