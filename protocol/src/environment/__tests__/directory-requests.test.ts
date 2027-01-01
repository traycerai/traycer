import { describe, expect, it } from "vitest";
import type { DirectoryLookup } from "../environment-operations";
import {
  directoryAuthorizedLookupSchema,
  directoryContinuationSchema,
} from "../directory-requests";
import { directoryPageSchema } from "../multi-environment";
import {
  authorizedLookupBytes,
  continuationBytes,
  firstPageBytes,
  nextPageBytes,
} from "./directory-requests-fixtures";

describe("directory requests", () => {
  it("carries the page cursor into a continuation and ends on the next page", () => {
    const firstPage = directoryPageSchema.parse(JSON.parse(firstPageBytes));
    const continuation = directoryContinuationSchema.parse(
      JSON.parse(continuationBytes),
    );
    const nextPage = directoryPageSchema.parse(JSON.parse(nextPageBytes));

    expect(continuation.cursor).toBe(firstPage.nextCursor);
    expect(firstPage.nextCursor).toBe("page+2/opaque==");
    expect(directoryContinuationSchema.safeParse({}).success).toBe(false);
    expect(directoryContinuationSchema.safeParse({ cursor: "" }).success).toBe(
      false,
    );
    expect(nextPage.nextCursor).toBeNull();
  });

  it("decodes an authorized lookup with the complete second-page version", () => {
    const secondPage = directoryPageSchema.parse(JSON.parse(nextPageBytes));
    const lookup: DirectoryLookup = directoryAuthorizedLookupSchema.parse(
      JSON.parse(authorizedLookupBytes),
    );

    expect(secondPage.authorized).toEqual([lookup.version]);
    expect(lookup.version.capabilities).toEqual(["read", "changeSettings"]);
    const { capabilities: _capabilities, ...versionWithoutCapabilities } =
      lookup.version;
    expect(
      directoryAuthorizedLookupSchema.safeParse({
        kind: "authorized",
        version: versionWithoutCapabilities,
      }).success,
    ).toBe(false);
  });
});
