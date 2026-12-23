import { vi } from "vitest";
import { noopLogger } from "../../logger";
import type { CommandContext } from "../../runner/runner";

/** A runner context whose outputs are spies; the commands under test read nothing else from it. */
export function makeCtx(): CommandContext {
  return {
    runtime: {
      json: false,
      quiet: false,
      noProgress: false,
      noBootstrap: false,
      nonInteractive: false,
      environment: "production",
      logger: noopLogger,
    },
    output: {
      progress: vi.fn(),
      human: vi.fn(),
      humanRequired: vi.fn(),
      emitResult: vi.fn(),
      emitError: vi.fn(),
    },
    progress: vi.fn(),
  };
}
