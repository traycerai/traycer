import { z } from "zod";
import { lazySchema } from "@traycer/protocol/framework/lazy-schema";

/** The OS axis of an item (`EnvironmentItem.os`). */
export const environmentOsSchema = lazySchema(() =>
  z.enum(["any", "linux", "macos", "windows"]),
);
export type EnvironmentOs = z.infer<typeof environmentOsSchema>;
