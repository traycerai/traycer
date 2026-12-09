import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { removeUrlCanParse } from "@/__tests__/remove-url-can-parse";
import { retrospectiveSheetLinkHostId } from "../retrospective-sheet-link-host";

describe("retrospectiveSheetLinkHostId on a WebView without URL.canParse", () => {
  let restoreCanParse = (): void => undefined;

  beforeEach(() => {
    restoreCanParse = removeUrlCanParse();
  });

  afterEach(() => {
    restoreCanParse();
  });

  it("names the host of a matching relative link", () => {
    expect(
      retrospectiveSheetLinkHostId("/task/environment/retrospective?host=h1"),
    ).toBe("h1");
  });

  it("gives null for a malformed link", () => {
    expect(retrospectiveSheetLinkHostId("http://[")).toBeNull();
  });

  it("gives null for an absolute URL", () => {
    expect(
      retrospectiveSheetLinkHostId(
        "https://example.test/task/environment/retrospective?host=h1",
      ),
    ).toBeNull();
  });
});
