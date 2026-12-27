import type { HostDirectoryService } from "@/lib/host/host-directory-service";

export type EmptyHostDirectory = Pick<
  HostDirectoryService,
  "awaitsFirstListing" | "findById" | "getLocalHostId" | "onChange" | "refresh"
>;

export function emptyHostDirectory(): EmptyHostDirectory {
  return {
    awaitsFirstListing: () => false,
    refresh: () => Promise.resolve([]),
    findById: () => null,
    getLocalHostId: () => null,
    onChange: () => ({ dispose: () => undefined }),
  };
}
