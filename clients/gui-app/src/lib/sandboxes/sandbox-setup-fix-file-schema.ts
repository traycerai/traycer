import { z } from "zod";

export const sandboxSetupFixFileSchema = z.object({
  environmentId: z.string().min(1),
  versionId: z.string().min(1),
  buildId: z.string().min(1),
  nodeId: z.string().min(1),
});
export type SandboxSetupFixFile = z.infer<typeof sandboxSetupFixFileSchema>;

export const BUILD_LOG_FILE_NAME = "build-log.txt";
