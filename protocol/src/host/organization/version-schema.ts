import { lazySchema } from "@traycer/protocol/framework/lazy-schema";
import { z } from "zod";

// Decimal strings preserve all signed BIGINT values through JSON.
export const organizationVersionSchema = lazySchema(() =>
  z
    .string()
    .regex(/^(0|[1-9][0-9]{0,18})$/, { abort: true })
    .refine(
      (value) => BigInt(value) <= BigInt("9223372036854775807"),
      "Version is too large",
    ),
);
