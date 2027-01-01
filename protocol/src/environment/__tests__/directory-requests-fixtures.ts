import type { DirectoryContinuation } from "../directory-requests";
import { directory } from "./multi-environment-fixtures";

const firstPage = { ...directory, nextCursor: "page+2/opaque==" };
const nextEntry = {
  ...directory.authorized[0],
  environmentId: "env_00000000000000000000000002",
  isDefault: false,
  name: "Production",
  orderKey: "b",
  capabilities: ["read", "changeSettings"],
};

export const firstPageBytes = JSON.stringify(firstPage);
export const continuationBytes = JSON.stringify({
  cursor: firstPage.nextCursor,
} satisfies DirectoryContinuation);
export const nextPageBytes = JSON.stringify({
  ...directory,
  authorized: [nextEntry],
});
export const authorizedLookupBytes = JSON.stringify({
  kind: "authorized",
  version: nextEntry,
});
