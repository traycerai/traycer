import { z } from "zod";
import { lazySchema } from "@traycer/protocol/framework/lazy-schema";
import { defineRpcContract } from "@traycer/protocol/framework/versioned-rpc";

export const TASK_SKILLS_FOLDER = "skills";

export const taskSkillNameSchema = z.string().min(1).max(128).regex(/^[a-zA-Z0-9_-]+$/);
export const taskSkillContentSchema = z.string().max(131072);
export const taskSkillsListRequestSchema = lazySchema(() => z.object({ epicId: z.string().min(1) }));
export const taskSkillsListResponseSchema = lazySchema(() => z.object({
  skills: z.array(z.object({ name: taskSkillNameSchema, description: z.string().nullable() })),
}));
export const taskSkillReadRequestSchema = lazySchema(() => z.object({ epicId: z.string().min(1), name: taskSkillNameSchema }));
export const taskSkillReadResponseSchema = lazySchema(() => z.object({ content: taskSkillContentSchema.nullable() }));
export const taskSkillWriteRequestSchema = lazySchema(() => z.object({ epicId: z.string().min(1), name: taskSkillNameSchema, content: taskSkillContentSchema }));
export const taskSkillRemoveRequestSchema = taskSkillReadRequestSchema;
export const taskSkillMutationResponseSchema = lazySchema(() => z.object({}));
export type TaskSkillsListRequest = z.infer<typeof taskSkillsListRequestSchema>;
export type TaskSkillsListResponse = z.infer<typeof taskSkillsListResponseSchema>;
export type TaskSkillReadRequest = z.infer<typeof taskSkillReadRequestSchema>;
export type TaskSkillReadResponse = z.infer<typeof taskSkillReadResponseSchema>;
export type TaskSkillWriteRequest = z.infer<typeof taskSkillWriteRequestSchema>;
export type TaskSkillRemoveRequest = z.infer<typeof taskSkillRemoveRequestSchema>;
export const epicSkillsListV10 = defineRpcContract({ method: "epic.skills.list", schemaVersion: { major: 1, minor: 0 } as const, requestSchema: taskSkillsListRequestSchema, responseSchema: taskSkillsListResponseSchema });
export const epicSkillsReadV10 = defineRpcContract({ method: "epic.skills.read", schemaVersion: { major: 1, minor: 0 } as const, requestSchema: taskSkillReadRequestSchema, responseSchema: taskSkillReadResponseSchema });
export const epicSkillsWriteV10 = defineRpcContract({ method: "epic.skills.write", schemaVersion: { major: 1, minor: 0 } as const, requestSchema: taskSkillWriteRequestSchema, responseSchema: taskSkillMutationResponseSchema });
export const epicSkillsRemoveV10 = defineRpcContract({ method: "epic.skills.remove", schemaVersion: { major: 1, minor: 0 } as const, requestSchema: taskSkillRemoveRequestSchema, responseSchema: taskSkillMutationResponseSchema });
