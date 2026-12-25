const fs = require("node:fs");
const path = require("node:path");
const { getDefaultConfig } = require("expo/metro-config");
const { packages, files, shared } = require("./src/native/module-map.cjs");
// Draws the web app's settings pages with native views.
const { replacement } = require("./src/ui/settings/agents/render/map.cjs");

const config = getDefaultConfig(__dirname);
const at = (file) => path.join(__dirname, file);
const stub = (name) => at(`src/native/stubs/${name}.js`);

// Workspace packages carry their own React and React Native copies. The native
// renderer refuses a second React, and a second React Native or Expo registers
// its modules twice, so these always load the app's own copy.
const appOwned =
  /^(?:react|scheduler|expo|expo-[^/]+|@expo\/ui|react-native|react-native-[^/]+|@react-navigation\/[^/]+)(?:\/.*)?$/;
const expoOwned = /^(?:expo-modules-core|expo-asset|expo-constants)(?:\/.*)?$/;
// Packages the shared `@/…` code installs. Several keep state in their own
// module, so the app must load the same copy.
const sharedOwned =
  /^(?:@tanstack\/react-query|@tiptap\/y-tiptap|zustand|sonner|yjs|y-protocols|date-fns|zod)(?:\/.*)?$/;

// These publish separate files for `import` and `require`. Loading both gives two
// copies, which reject each other's documents and nodes.
const oneEntry =
  /^(?:yjs|lib0|y-protocols|@tiptap\/[^/]+|prosemirror-[^/]+|orderedmap|rope-sequence|w3c-keyname)(?:\/.*)?$/;

const appOrigin = at("index.ts");
const expoOrigin = require.resolve("expo/package.json");
const sharedOrigin = at("../gui-app/package.json");
// Two versions are installed. This is the one the editor's other packages use.
const transformOrigin = fs.realpathSync(
  at("../gui-app/node_modules/@tiptap/pm/package.json"),
);

// Libraries that draw web pages. A shared module may import one beside the logic
// this app uses, so only shared code gets the stub, which throws when called.
const webOnly =
  /^(?:react-dom|radix-ui|@radix-ui|vaul|cmdk|motion|react-virtuoso|react-markdown|react-remove-scroll|react-zoom-pan-pinch|html-to-image|echarts|mermaid|pdfjs-dist|pdfmake|docx-preview|shiki|shadcn|@tanstack\/react-router|@tanstack\/react-virtual|@tanstack\/react-query-devtools|@xyflow|@xterm|@pierre|@dnd-kit|@codemirror|@uiw|@number-flow|@floating-ui|@tiptap\/react|@fontsource-variable)(?:\/.*)?$/;

function originFor(name) {
  if (expoOwned.test(name)) return expoOrigin;
  if (appOwned.test(name)) return appOrigin;
  if (sharedOwned.test(name)) return sharedOrigin;
  if (name === "prosemirror-transform") return transformOrigin;
  return null;
}

function resolve(request, name, platform) {
  const context = oneEntry.test(name)
    ? { ...request, isESMImport: true }
    : request;
  if (Object.hasOwn(packages, name)) {
    return { type: "sourceFile", filePath: packages[name] };
  }
  if (context.originModulePath.startsWith(shared)) {
    if (webOnly.test(name)) {
      return { type: "sourceFile", filePath: stub("web-only") };
    }
    // Sounds, and files Vite turns into a URL, a worker or their own text.
    if (/\.wav$|\?(?:worker|url|raw|inline|no-inline)/.test(name)) {
      return { type: "sourceFile", filePath: stub("web-file") };
    }
  }
  if (name === "lib0/webcrypto") {
    // lib0's React Native entry expects an obsolete shim. Its browser entry uses
    // the WebCrypto globals that src/runtime installs before the registry loads.
    return context.resolveRequest(
      {
        ...context,
        unstable_conditionNames: ["browser"],
        unstable_conditionsByPlatform: {},
      },
      name,
      platform,
    );
  }
  if (name === "jsonc-parser") {
    // Its `main` build asks for its own files in a way Metro cannot follow.
    return context.resolveRequest(
      { ...context, mainFields: ["module"] },
      name,
      platform,
    );
  }
  const originModulePath = originFor(name);
  if (originModulePath !== null) {
    try {
      return context.resolveRequest(
        { ...context, originModulePath },
        name,
        platform,
      );
    } catch {
      // A package only its importer depends on is not visible from that origin.
    }
  }
  return context.resolveRequest(context, name, platform);
}

config.resolver.resolveRequest = (request, name, platform) => {
  const importer = request.originModulePath;
  const drawn = replacement(importer, name, null);
  if (drawn !== null) return { type: "sourceFile", filePath: drawn };
  const found = resolve(request, name, platform);
  if (found.type !== "sourceFile") return found;
  const swapped =
    replacement(importer, name, found.filePath) ?? files[found.filePath];
  return swapped === undefined
    ? found
    : { type: "sourceFile", filePath: swapped };
};

// The web app ships one connector's mark as an icon file.
config.resolver.assetExts.push("ico");

// Every copy of the project on a computer shares one cache. Two of its Babel
// plugins write full paths into what they transform, so the results are only good
// for this folder and these versions of them.
config.cacheVersion = [
  config.cacheVersion,
  __dirname,
  fs.readFileSync(at("babel.config.js"), "utf8"),
  fs.readFileSync(at("src/native/import-glob.cjs"), "utf8"),
  fs.readFileSync(at("src/ui/settings/agents/render/dom.cjs"), "utf8"),
].join("\n");

// Loads a module when it is first used, so start-up runs only the first screen.
config.transformer.getTransformOptions = async () => ({
  transform: { experimentalImportSupport: true, inlineRequires: true },
});

module.exports = config;
