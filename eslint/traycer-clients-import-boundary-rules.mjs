/**
 * The patterns below define the permitted import surface for `clients/*`.
 *
 * Wire via `@typescript-eslint/no-restricted-imports`:
 * `["error", traycerClientsImportBoundaryRestrictions]`.
 */
import { protocolBoundaryRestrictions } from "./protocol-boundary-rules.mjs";

export const traycerClientsImportBoundaryRestrictions = {
  patterns: [
    ...protocolBoundaryRestrictions.patterns,
    {
      group: ["@traycerai/**"],
      message:
        "Client packages must not import `@traycerai/*` (for example packages/common). " +
        "Use `@traycer/protocol/*` or `@traycer-clients/*` instead.",
    },
    {
      group: [
        "@traycer/**",
        "!@traycer/protocol",
        "!@traycer/protocol/**",
        // Browser-safe, source-preserving HTML edits shared by the GUI and host.
        "!@traycer/html-source",
      ],
      message:
        "Client packages may only import `@traycer` through `@traycer/protocol/*`. " +
        "Use the protocol path alias or `@traycer-clients/*` for other shared code.",
    },
  ],
};
