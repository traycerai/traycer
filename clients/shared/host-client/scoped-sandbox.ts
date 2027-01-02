import { z } from "zod";
import { scopedSandboxCreateRequestSchema } from "@traycer/protocol/environment/scoped-sandbox";

export const scopedSandboxCallSchema = z
  .strictObject({
    method: z.literal("scoped.work.createTarget"),
    path: z.string(),
    payload: scopedSandboxCreateRequestSchema,
  })
  .refine(({ path, payload }) => {
    const { environmentId } = payload.operation.target;
    return (
      path === "/api/environments/" + environmentId + "/sandboxes" &&
      (payload.request.environmentId === null ||
        payload.request.environmentId === environmentId)
    );
  });
