import type { HostDirectoryService } from "@/lib/host/host-directory-service";

export type EmptyHostDirectory = Pick<
  HostDirectoryService,
  "findById" | "getLocalHostId" | "onChange" | "refresh"
>;

export function emptyHostDirectory(): EmptyHostDirectory {
  return {
    refresh: () => Promise.resolve([]),
    findById: () => null,
    getLocalHostId: () => null,
    onChange: () => ({ dispose: () => undefined }),
  };
}
