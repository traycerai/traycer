import { readFileSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, it } from "vitest";
import { unexcludedClientSources } from "./host-id-keyed-store-scan";

const CLIENTS_ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..");

// Under which registration, owner and access a computer was reached. A new one
// costs what is open a reconnect, which these files make. Anything that is
// shown, kept or sent is built on `remoteAwareOwnerIdentity` instead: one that
// compares these by itself is taken away from a person whose computer only
// moved to their team or registered again.
const CONNECTION_FACTS =
  /\b(?:connectionIdentity|hostGrantKey|remoteRegistrationRevisionOf|registrationRevision|useReactiveOwnerIdentityKey)\b/;

it("only what opens a connection reads the registration, owner and access it is opened under", () => {
  const readers = unexcludedClientSources(CLIENTS_ROOT)
    .map((file) => relative(CLIENTS_ROOT, file).replaceAll("\\", "/"))
    .filter(
      (file) =>
        file.startsWith("gui-app/src/") &&
        CONNECTION_FACTS.test(readFileSync(join(CLIENTS_ROOT, file), "utf8")),
    );
  expect(readers).toEqual([
    "gui-app/src/hooks/host/use-held-host-entry.ts",
    "gui-app/src/hooks/host/use-host-stream-client-for.ts",
    "gui-app/src/hooks/host/use-reactive-owner-identity-key.ts",
    // The card of a sandbox being set up, by the row it is about.
    "gui-app/src/hooks/sandboxes/use-sandbox-setup-held.ts",
    "gui-app/src/lib/host/durable-stream-transport.ts",
    "gui-app/src/lib/host/host-directory-service.ts",
    "gui-app/src/lib/host/host-messenger.ts",
    "gui-app/src/lib/host/host-stream-client-cache.ts",
    // The registrations the phone saves, for the directory's own decision.
    "gui-app/src/lib/host/phone-registrations.ts",
    "gui-app/src/lib/host/remembered-hosts.ts",
    "gui-app/src/lib/host/return-watch.ts",
    "gui-app/src/lib/host/stream-runtime.tsx",
    "gui-app/src/lib/host/transport-key.ts",
  ]);
});
