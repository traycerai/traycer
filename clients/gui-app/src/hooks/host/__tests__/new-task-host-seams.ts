import type { AccountFacts } from "@/lib/composer/new-bot-account-facts";
import { newBotHost } from "@/lib/composer/new-bot-host";
import { installNewTaskHostReader } from "@/lib/composer/new-task-host-reader";
import { useStagedSandboxStore } from "@/stores/composer/staged-sandbox-store";
import { useSelectionAuthorityStore } from "@/stores/host/selection-authority-store";

/**
 * Seams for a test that renders the Start page's placement without the
 * providers `useNewTaskHost` reads its facts through (query client, runner
 * host, readiness). The rule itself, `newBotHost`, runs for real. Its facts
 * come from the stores the test already drives (authority leases, staged
 * sandboxes, auth), plus `accountFactsOverride` for the ones a test sets
 * (`hosts`, `sandboxList`, `viewerId`). The test file mocks two modules:
 *
 *     vi.mock("@/lib/composer/new-bot-account-facts", async (importOriginal) =>
 *       (await import("./new-task-host-seams")).newAccountFactsModule(await importOriginal()));
 *     vi.mock("@/hooks/host/use-new-bot-host", async () =>
 *       (await import("./new-task-host-seams")).newBotHostModule());
 *
 * and calls `resetAccountFacts()` in `afterEach`.
 */
export const accountFactsOverride: { current: Partial<AccountFacts> } = {
  current: {},
};

export function resetAccountFacts(): void {
  accountFactsOverride.current = {};
}

type AccountFactsModule = typeof import("@/lib/composer/new-bot-account-facts");

export function newAccountFactsModule(
  original: AccountFactsModule,
): AccountFactsModule {
  // `readNewTaskHost` of the original calls its own `readAccountFacts`, so it
  // is rebuilt over the overridden one.
  const readAccountFacts = (): AccountFacts => ({
    ...original.readAccountFacts(),
    ...accountFactsOverride.current,
  });
  const readNewTaskHost: AccountFactsModule["readNewTaskHost"] = (
    stagedAhead,
  ) => newBotHost({ ...readAccountFacts(), ...original.NEW_TASK, stagedAhead });
  installNewTaskHostReader(readNewTaskHost);
  return { ...original, readAccountFacts, readNewTaskHost };
}

export async function newBotHostModule(): Promise<
  Pick<typeof import("@/hooks/host/use-new-bot-host"), "useNewTaskHost">
> {
  const { readNewTaskHost } =
    await import("@/lib/composer/new-bot-account-facts");
  return {
    useNewTaskHost: (stagedAhead) => {
      // The stores the facts are read from; the read itself is imperative.
      useSelectionAuthorityStore((state) => state.leases);
      useSelectionAuthorityStore((state) => state.servingPeer);
      useStagedSandboxStore((state) => state.bySurface);
      return readNewTaskHost(stagedAhead);
    },
  };
}
