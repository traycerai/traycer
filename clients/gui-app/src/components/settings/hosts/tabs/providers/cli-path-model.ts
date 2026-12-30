import { z } from "zod";
import type { HostOverrideRow } from "@traycer-clients/shared/environment/host-overrides";
const cliPathOverrideValueSchema = z.discriminatedUnion("selection", [
  z.object({
    selection: z.enum(["path", "custom"]),
    path: z.string().min(1),
    customPaths: z.array(z.string()).optional(),
  }),
  z.strictObject({
    selection: z.literal("inherit"),
    customPaths: z.array(z.string().min(1).max(4096)).min(1).max(32),
  }),
]);

export type CliPathOverrideValue = z.infer<typeof cliPathOverrideValueSchema>;

export function parseCliOverride(
  cliOverride: HostOverrideRow | null,
): CliPathOverrideValue | null {
  if (cliOverride === null) return null;
  const parsed = cliPathOverrideValueSchema.safeParse(cliOverride.value);
  return parsed.success ? parsed.data : null;
}
