import { defineConfig } from "oxlint";
import baseConfig from "./.oxlintrc.json" with { type: "json" };
import eslintConfig from "./eslint.config.mjs";
import { adaptOxlintConfig } from "../../eslint/oxlint-config-adapter.mjs";
import { platformFloorOxlint } from "../../eslint/platform-floor-compat.mjs";

// The bundle's code is held to the platform floor (`platform-floor-compat.mjs`).
const platformFloor = platformFloorOxlint(["src/**/*.{ts,tsx}"]);

// The adapter carries every composed no-restricted-syntax dimension, including
// all seven shared type-safety selectors for production and test overrides.
export default defineConfig(
  adaptOxlintConfig({
    baseConfig: { ...baseConfig, settings: platformFloor.settings },
    eslintConfig,
    jsPlugin: "../../eslint/oxlint-restricted-syntax-plugin.mjs",
    jsPlugins: platformFloor.jsPlugins,
    additionalOverrides: platformFloor.overrides,
  }),
);
