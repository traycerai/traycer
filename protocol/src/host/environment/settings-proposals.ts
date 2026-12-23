import { z } from "zod";
import { lazySchema } from "@traycer/protocol/framework/lazy-schema";

/** A setting's value as a save carries it: any JSON value. */
export type SettingValue =
  | string
  | number
  | boolean
  | null
  | SettingValue[]
  | { [key: string]: SettingValue };

// `z.json()` spelled out member for member: its cycle runs through a const a
// `lazySchema` stand-in cannot carry.
export const settingValueSchema: z.ZodType<SettingValue, SettingValue> =
  lazySchema(() =>
    z.lazy(() =>
      z.union([
        z.string(),
        z.number(),
        z.boolean(),
        z.null(),
        z.array(settingValueSchema),
        z.record(z.string(), settingValueSchema),
      ]),
    ),
  );
