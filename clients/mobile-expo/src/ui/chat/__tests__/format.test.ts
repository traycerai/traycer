import { beforeEach, expect, it } from "vitest";
import { forgetDocuments } from "../markdown/document";
import { plainText } from "../parse-markdown";

beforeEach(forgetDocuments);

it("reads a reply as plain words without its syntax", () => {
  expect(
    plainText(
      "Steps for **today**:\n\n- read [the guide](https://example.com/guide)\n  - then `check`\n\n3. build\n4. ship\n\n```sh\nls -a\n```",
    ),
  ).toBe(
    "Steps for today:\n\n• read the guide\n  • then check\n\n3. build\n4. ship\n\nls -a",
  );
});

it("reads a table as one line a row with tabs between the cells", () => {
  expect(
    plainText("| Name | Count |\n| --- | --- |\n| pear | 2 |\n| fig | 10 |"),
  ).toBe("Name\tCount\npear\t2\nfig\t10");
});
