// Reports a static member of a global built-in (`Promise.withResolvers`,
// `AbortSignal.any`, `URL.canParse`) that a browser at the declared floor
// lacks. `eslint-plugin-compat` checks Web APIs and prototype methods, but
// from a snapshot of compatibility data that has none of these, and a
// missing static is a `TypeError` thrown where the call runs, before any
// error reporting has started if it runs as the bundle loads.
//
// The floor is `settings.browsers`, which `platform-floor-compat.mjs` fills
// from `clients/mobile/platform-floor.json`; `settings.polyfills` names the
// uses that are guarded.
import { createRequire } from "node:module";

const bcd = createRequire(import.meta.url)("@mdn/browser-compat-data");

// browserslist name -> compatibility-data browsers. A phone's WebView is
// Chrome's engine at the same version, so Chrome for Android stands for both.
const BROWSERS = {
  safari: { ids: ["safari"], label: "Safari" },
  ios_saf: { ids: ["safari_ios"], label: "Safari on iOS" },
  chrome: { ids: ["chrome"], label: "Chrome" },
  and_chr: {
    ids: ["chrome_android", "webview_android"],
    label: "Chrome for Android and Android WebView",
  },
  firefox: { ids: ["firefox"], label: "Firefox" },
};

function parseTargets(browsers) {
  return browsers.map((query) => {
    const [name, version] = query.split(" ");
    const browser = BROWSERS[name];
    if (browser === undefined || version === undefined)
      throw new Error(`platform-floor: unsupported browser query "${query}"`);
    return { ...browser, version, query };
  });
}

function versionParts(version) {
  return version
    .replace(/^≤/, "")
    .split(".")
    .map((part) => Number(part));
}

function isBelow(version, floor) {
  const a = versionParts(version);
  const b = versionParts(floor);
  for (let index = 0; index < Math.max(a.length, b.length); index += 1) {
    const difference = (a[index] ?? 0) - (b[index] ?? 0);
    if (difference !== 0) return difference < 0;
  }
  return false;
}

/** The version a browser shipped the member in, in full and unflagged. */
function shippedIn(support) {
  const entry = [support ?? []]
    .flat()
    .find(
      (each) =>
        each.flags === undefined &&
        each.prefix === undefined &&
        each.alternative_name === undefined &&
        each.partial_implementation !== true &&
        each.version_removed === undefined,
    );
  const version = entry?.version_added;
  return typeof version === "string" && version !== "preview" ? version : null;
}

/** The compatibility entry for `object.property` as a static member. */
function staticMember(object, property) {
  const builtin = bcd.javascript.builtins[object]?.[property]?.__compat;
  const specs = [builtin?.spec_url ?? []].flat();
  if (specs.length > 0 && specs.every((url) => !/\.prototype\./i.test(url)))
    return builtin;
  return bcd.api[object]?.[`${property}_static`]?.__compat ?? null;
}

/** Whether `name` resolves to a declaration in the code, not the global. */
function isDeclared(scope, name) {
  for (let current = scope; current !== null; current = current.upper) {
    const variable = current.set.get(name);
    if (variable !== undefined) return variable.defs.length > 0;
  }
  return false;
}

function memberName(node) {
  if (!node.computed && node.property.type === "Identifier")
    return node.property.name;
  if (node.computed && node.property.type === "Literal")
    return typeof node.property.value === "string" ? node.property.value : null;
  return null;
}

const staticMemberRule = {
  meta: {
    type: "problem",
    docs: {
      description:
        "Report a global built-in's static member that the platform floor lacks",
    },
    schema: [],
  },
  create(context) {
    const targets = parseTargets(context.settings.browsers ?? []);
    const guarded = new Set(context.settings.polyfills ?? []);
    return {
      MemberExpression(node) {
        if (node.object.type !== "Identifier") return;
        const object = node.object.name;
        const property = memberName(node);
        if (property === null || guarded.has(`${object}.${property}`)) return;
        const compat = staticMember(object, property);
        if (compat === null) return;
        if (isDeclared(context.sourceCode.getScope(node), object)) return;
        for (const target of targets) {
          const lacking = target.ids.some((id) => {
            const shipped = shippedIn(compat.support[id]);
            return shipped === null || isBelow(target.version, shipped);
          });
          if (!lacking) continue;
          context.report({
            node,
            message: `${object}.${property} is not in ${target.label} ${target.version}, the platform floor (clients/mobile/platform-floor.json)`,
          });
          return;
        }
      },
    };
  },
};

export default {
  meta: { name: "platform-floor" },
  rules: { "static-member": staticMemberRule },
};
