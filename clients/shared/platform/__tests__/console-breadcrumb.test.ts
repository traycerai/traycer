import { describe, expect, it } from "vitest";
import {
  reduceConsoleBreadcrumbInPlace,
  type ConsoleBreadcrumb,
} from "../console-breadcrumb";

describe("reduceConsoleBreadcrumbInPlace", () => {
  it("keeps only the length of a logger line that is not JSON", () => {
    const line = "[traycer-gui] {cut off in the middle of a sentence";
    const breadcrumb: ConsoleBreadcrumb = {
      category: "console",
      message: line,
      data: { arguments: [line] },
    };

    reduceConsoleBreadcrumbInPlace(breadcrumb);

    const reduced = `[traycer-gui] <${"{cut off in the middle of a sentence".length} chars>`;
    expect(breadcrumb.message).toBe(reduced);
    expect(breadcrumb.data?.arguments).toEqual([reduced]);
  });

  it("does not throw on an argument that throws when it is read", () => {
    const failure = new Error("unread");
    Object.defineProperty(failure, "message", {
      get: () => {
        throw new Error("no reading");
      },
    });
    // No prototype, so it cannot be turned into text.
    const bare: unknown = Object.create(null);
    const breadcrumb: ConsoleBreadcrumb = {
      category: "console",
      data: { arguments: ["label", failure, bare] },
    };

    reduceConsoleBreadcrumbInPlace(breadcrumb);

    expect(breadcrumb.message).toBe("label [error] [object]");
    expect(breadcrumb.data?.arguments).toEqual(["label", "[error]", bare]);
  });

  it("names an error held in an argument's plain object", () => {
    const failure = new Error("a whole sentence");
    const breadcrumb: ConsoleBreadcrumb = {
      category: "console",
      data: { arguments: ["label", { error: failure }] },
    };

    reduceConsoleBreadcrumbInPlace(breadcrumb);

    expect(breadcrumb.data?.arguments).toEqual([
      "label",
      { error: `Error <${failure.message.length} chars>` },
    ]);
  });

  it("drops an error nested deeper than the scrub walks", () => {
    let nested: unknown = new Error("a whole sentence");
    for (let level = 0; level < 8; level += 1) {
      nested = [nested];
    }
    const breadcrumb: ConsoleBreadcrumb = {
      category: "console",
      data: { arguments: ["label", nested] },
    };

    reduceConsoleBreadcrumbInPlace(breadcrumb);

    expect(breadcrumb.message).toBe("label <depth-limit>");
    expect(breadcrumb.data?.arguments).toEqual([
      "label",
      [[[[[["<depth-limit>"]]]]]],
    ]);
  });

  it("leaves a breadcrumb that is not a console one as it is", () => {
    const line = `[traycer-gui] {"fields":{"error":"a whole sentence"}}`;
    const failure = new Error("a whole sentence");
    const breadcrumb: ConsoleBreadcrumb = {
      category: "ui.click",
      message: line,
      data: { arguments: [line, failure] },
    };

    reduceConsoleBreadcrumbInPlace(breadcrumb);

    expect(breadcrumb.message).toBe(line);
    expect(breadcrumb.data?.arguments).toEqual([line, failure]);
  });
});
