"use strict";

// Run inside each Bun CLI process. A deploy can restamp this checkout
// between commands. The runner consumes this same cached config module.
const path = require("node:path");
const src = path.dirname(process.argv[1]);
const { config } = require(path.join(src, "config.ts"));
const { serviceLabelFor } = require(path.join(src, "service", "label.ts"));
const slot = process.env.DEV_DESKTOP_SLOT;
const label = serviceLabelFor(config.environment);

if (
  !slot ||
  config.environment !== "dev" ||
  label.devSlot !== slot ||
  label.id !== `ai.traycer.host.dev.${slot}`
) {
  console.error(
    `[dev-desktop] Refusing to run the CLI outside dev slot "${slot}". Restore the dev checkout before trying again.`,
  );
  process.exit(1);
}
