import type { z } from "zod";
import { authenticatedUserResponseRecordV310 } from "@traycer/protocol/auth/registry";

export * from "./directory";
export * from "./standing";

export const authenticatedUser31Schema =
  authenticatedUserResponseRecordV310.schema;
export type AuthenticatedUser31 = z.infer<typeof authenticatedUser31Schema>;
