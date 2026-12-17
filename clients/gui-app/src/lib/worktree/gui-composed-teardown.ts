import type { TeardownStopTarget } from "@/lib/worktree/owner-teardown-snapshot";

export type HolderTeardownFailure = {
  readonly holderKey: string;
  readonly message: string;
};

export function failuresByHolderKey(
  failures: readonly HolderTeardownFailure[],
): Readonly<Record<string, string>> {
  const record: Record<string, string> = {};
  for (const failure of failures) {
    record[failure.holderKey] = failure.message;
  }
  return record;
}

export function teardownErrorMessage(error: unknown): string {
  if (error instanceof Error && error.message.length > 0) return error.message;
  return "Couldn't stop it.";
}

export async function runGuiComposedTeardown(input: {
  readonly stopTargets: readonly TeardownStopTarget[];
  readonly stopShell: (commandId: string) => Promise<unknown>;
  readonly isCancelled: () => boolean;
}): Promise<readonly HolderTeardownFailure[]> {
  const failures: HolderTeardownFailure[] = [];
  for (const target of input.stopTargets) {
    if (input.isCancelled()) return failures;
    try {
      if (target.kind === "chat-turn") {
        throw new Error("Folder removal cannot stop a running turn.");
      }
      await input.stopShell(target.commandId);
    } catch (error: unknown) {
      failures.push({
        holderKey: target.holderKey,
        message: teardownErrorMessage(error),
      });
    }
    if (input.isCancelled()) return failures;
  }
  return failures;
}
