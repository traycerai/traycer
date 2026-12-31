import {
  tseslint,
  globals,
  commonIgnores,
  linterOptionsConfig,
} from "../../eslint/flat-base.mjs";
import { traycerTypeSafetyRestrictions } from "../../eslint/traycer-type-safety-rules.mjs";
import { traycerClientsImportBoundaryRestrictions } from "../../eslint/traycer-clients-import-boundary-rules.mjs";
import {
  cloudBearerFenceAllowlist,
  cloudBearerFenceRestrictions,
} from "../../eslint/traycer-cloud-bearer-fence-rules.mjs";

// Modules the host-lifecycle probe must not reach, by request path.
//
// Desktop owns the SMAppService mutators. Even importing a start-time
// comparator through host-lock/process-identity.ts would bring in
// node:child_process one hop away. Keep comparison logic spawn-free.
const FORBIDDEN_MODULE_PATH_GROUPS = [
  "**/traycer-cli/**",
  "**/service/platforms/**",
  "**/installer/**",
  "**/host-login-item*",
  "**/desktop/**",
  "**/host-lock/**",
];

const FORBIDDEN_MODULE_MESSAGE =
  "host-lifecycle must not import CLI/desktop mutators or a sibling that spawns; keep the probe read-only.";

const CHILD_PROCESS_MESSAGE =
  "host-lifecycle is read-only: inject ProbeCommandRunner; do not spawn mutators here.";

// `no-restricted-imports` only sees static `import`/`export` declarations.
// Dynamic import() and require() need separate checks.
// These selectors cover the two dynamic forms for the same module set.
// esquery parses `[value=/…/]` by splitting on `/`, so these selector regexes
// must not contain a literal slash — `service/platforms` is matched as
// `platforms`, which is equally specific inside host-lifecycle/**.
const dynamicModuleSource = String.raw`^(node:)?child_process$`;
const forbiddenPathSource = String.raw`(traycer-cli|platforms|installer|host-login-item|desktop|host-lock)`;

const hostLifecycleDynamicImportRestrictions = [
  {
    selector: `ImportExpression > Literal[value=/${dynamicModuleSource}/]`,
    message: CHILD_PROCESS_MESSAGE,
  },
  {
    selector: `CallExpression[callee.name="require"] > Literal[value=/${dynamicModuleSource}/]`,
    message: CHILD_PROCESS_MESSAGE,
  },
  {
    selector: `ImportExpression > Literal[value=/${forbiddenPathSource}/]`,
    message: FORBIDDEN_MODULE_MESSAGE,
  },
  {
    selector: `CallExpression[callee.name="require"] > Literal[value=/${forbiddenPathSource}/]`,
    message: FORBIDDEN_MODULE_MESSAGE,
  },
];

export default tseslint.config(
  { ignores: [...commonIgnores, "dist-sea/**"] },
  linterOptionsConfig,
  {
    files: ["**/*.ts"],
    languageOptions: {
      parser: tseslint.parser,
      ecmaVersion: "latest",
      sourceType: "module",
      globals: { ...globals.node, ...globals.browser, ...globals.es2021 },
    },
    plugins: { "@typescript-eslint": tseslint.plugin },
    rules: {
      "no-restricted-syntax": [
        "error",
        ...traycerTypeSafetyRestrictions,
        ...cloudBearerFenceRestrictions,
      ],
      "@typescript-eslint/no-restricted-imports": [
        "error",
        traycerClientsImportBoundaryRestrictions,
      ],
    },
  },
  // The cloud-bearer fence's allowlist — the suites that test the credential
  // lease's own contract by reading a bearer through a context. See
  // `traycer-cloud-bearer-fence-rules.mjs` for why the fence is scoped to the
  // `.credentials.` reach rather than to the method name; widening this list is
  // a scope decision, not a lint fix.
  //
  // Restates the type-safety selectors for the reason the block below does:
  // flat config REPLACES a rule's options rather than merging them, so an
  // exemption written as the fence alone would silently lift `as any`,
  // optional-parameter and default-argument enforcement from these three files
  // as well. Only the fence is being lifted here.
  {
    files: cloudBearerFenceAllowlist,
    rules: {
      "no-restricted-syntax": ["error", ...traycerTypeSafetyRestrictions],
    },
  },
  // host-lifecycle world probe is read-only by construction (T3). Ban
  // mutation-oriented packages and CLI service controllers so actuators
  // cannot be imported into the probe module by accident.
  {
    files: ["host-lifecycle/**/*.ts"],
    rules: {
      "no-restricted-syntax": [
        "error",
        ...traycerTypeSafetyRestrictions,
        ...cloudBearerFenceRestrictions,
        ...hostLifecycleDynamicImportRestrictions,
      ],
      "no-restricted-imports": [
        "error",
        {
          paths: [
            {
              name: "node:child_process",
              message: CHILD_PROCESS_MESSAGE,
            },
            {
              name: "child_process",
              message: CHILD_PROCESS_MESSAGE,
            },
          ],
          patterns: [
            {
              group: FORBIDDEN_MODULE_PATH_GROUPS,
              message: FORBIDDEN_MODULE_MESSAGE,
            },
          ],
        },
      ],
    },
  },
  // The real-supervisor suites exist to drive actual launchd / schtasks /
  // systemd, which the platform annexes require and which cannot be done
  // without spawning. The exemption is scoped to those files by name — NOT to
  // `__tests__/**`, because a probe *unit* test reaching for child_process
  // would be a real violation of the rule's intent, and a blanket test
  // exemption would erase exactly what the boundary protects.
  {
    files: ["host-lifecycle/__tests__/real-supervisor-*.ts"],
    rules: {
      "no-restricted-syntax": [
        "error",
        ...traycerTypeSafetyRestrictions,
        ...cloudBearerFenceRestrictions,
      ],
      "no-restricted-imports": "off",
    },
  },
);
