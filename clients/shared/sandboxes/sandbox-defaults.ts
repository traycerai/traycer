import { z } from "zod";
import type { SandboxConfigurationDefaults } from "./sandbox-stage-shape";

interface SandboxDefaultsItem {
  readonly kind: string;
  readonly key: string;
  readonly value: unknown;
  readonly revision: number;
}

/** The item every reader and the defaults card address. */
export const SANDBOX_DEFAULTS_KIND = "sandbox_defaults";
export const SANDBOX_DEFAULTS_KEY = "sandbox";

/** The item's value as authn validates it (`items.ts`); anything else reads as none. */
const sandboxDefaultsValueSchema = z.strictObject({
  os: z.enum(["linux", "windows"]),
  cpus: z.number().positive(),
  memoryMb: z.number().int().positive(),
  diskMb: z.number().int().positive(),
  idleMinutes: z.number().int().min(2),
  restingMinutes: z.number().int().min(1).nullable(),
});

/** A configuration's defaults as last read, with the revision a save quotes. */
export interface ConfigurationSandboxDefaults {
  /** `null`: none set, so a create takes the built-in defaults. */
  readonly defaults: SandboxConfigurationDefaults | null;
  /** `null` when there is no item yet: a save creates it. */
  readonly revision: number | null;
}

export function sandboxDefaultsOf(
  items: readonly SandboxDefaultsItem[],
): ConfigurationSandboxDefaults {
  const item = items.find(
    (row) =>
      row.kind === SANDBOX_DEFAULTS_KIND && row.key === SANDBOX_DEFAULTS_KEY,
  );
  if (item === undefined) return { defaults: null, revision: null };
  const parsed = sandboxDefaultsValueSchema.safeParse(item.value);
  return {
    defaults: parsed.success ? parsed.data : null,
    revision: item.revision,
  };
}
