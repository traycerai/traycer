import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";

import type { JsonContent } from "../registry";
import {
  createArtifactMarkdownSerializer,
  jsonContentToArtifactMarkdown,
} from "../json-content-serializer";
import {
  ESCAPE_CONTEXTS,
  PARITY_OPTIONS,
  boundaryFixtures,
  escapedTexts,
  randomizedWindow,
} from "./json-content-serializer-parity-fixtures";

// Frozen SHA-256 digests from the prior full serializer at
// 2f3142ff07c4f165557eec3a1dc7af86ccf1b293. Fixtures use a deterministic
// LCG with seed 0x5eed + window; the committed test needs no prior implementation
// or repository history.
const RANDOM_WINDOW_DIGESTS = [
  "f672042aba657ba736ed8ed4f0e5e1455e07a1fea59d56f5868393811852da86",
  "8364c13e5c9089408e390ed3ae94d87b2d8be2d3c88c52be20b1995515450678",
  "8b152c4be296c6f448617024efd0b923a7c18fa690f5a5e67ee42c65419ced3a",
  "6f8b5349e0bc6091ed285c3b78b4d7a87a3f2c667f0e8cde02cbf9ba4ed2eb1e",
  "0306f1c6a2b3374f75e96af8f947a59dc90140f95f5e00cfcb80700060314783",
  "a905b90cfb733e8be56c17f123541d614ff855a4799b8a20baaa22a693fce318",
  "e0bb13b42a39fdaea058d85f52ff5823b5d68843cc1cd802958546872d5bae1c",
  "80c7ef854a0541cbf0031860cb00959b7b62c1473b06c4f6d0694c993f30b141",
  "9df90180ca06004f70ad4ec23f8d6346201fe36818ed7fd8d706b200695c8001",
  "fceb5a609d26de1d6e0eb95cdf69183e4714eaf1dd588f48265f049c6a929e5b",
  "fe42b43dae780b78f2b886e18cacecaa2ca6753b403ce2c117dff0b02785471d",
  "492acdc200f6d496e7438b3b9bf0dc785ea55a9d2be099ef0632b587c5d2f145",
  "2b3cc97a2d20c8fbe081c3f2172449533b4f0859980c83a31c123b91641feba1",
  "c9d38a02ac5de2d341b5afa6ac260fb15081605c4219b1aa9189e83aeba470b6",
  "e8409a9b28e2dffd19614f5a89ccb39455ec441fd035cd0c4f0949fa38c88811",
  "add4685444ff03de82e99cb52b9dc3e79900e24c22d33ecdfeb5af184574595b",
  "4794c6f6a7fa95b6ec4976dea0418d0cb90e68f4672db06b965dab5809548484",
  "546a4c830e28e6fd296d8c71351a21eef4c7580e6edbc50e7e658a44c614cff4",
  "2a5adf3c290f97a506bcf1123769af8bd5e382ec6302ca3e8d39f29529fc9719",
  "cbd8a35f81ebae47f363c18656a1769d8bf744b873cd4628e51e568b1d78945f",
  "548ac301ab7181591a50a507459a1b5dd96e681bb5bea208b58cdfff5a28bb37",
  "ece6acef7000bc0f1aa5735674c80c335112251f34ff0a5945120d7feb280b2a",
  "9b40640226ad09d1a7ed5ea1d03c619abeb202203d2227b193cf587a7fa0db57",
  "b9f1da18bff6c9c143572b687013a7954f8d1a3b76739ec85713adeeabcd8d79",
  "9cec3ddece079ad0e26cd33644cbc3b8245e34f8405fd1713eca81a158d79b7e",
  "23e6a5142151f57daf0632f5d16aaa8d4107c8bcb8b679925e73f5b7eef07425",
  "c89f4dbe8be5f09da2f6c88d05a1daf2a72da2ecb0ae59fdaf5159f47ef5b01e",
  "af166bc117e4b4f0b44523cd873632ff4451f0ebd58468171c32a2ef2da36864",
  "0ab321322c8729a85cb21fd9477de50f763b3a625baf5c623e486be333b72730",
  "9134b38c33c845d6b2a6a19159e639468616c1bbae3e752cb9c9e391f50196b2",
  "26e17862d18730a6356714bd273e4d3ba22e5b2ea7106bf10f4f92623c2cffb8",
  "5947bda3214399df6cadb6e410b575936d80cb285a2f08c82d79ac95b97161f6",
  "f65597d1d506800f2668bec9e1f929299849ad948162e457d74f8ff69cd78df7",
  "54ebc73f5b4268ed91cc40ece06993678fc4b9641046a428257363604b7313eb",
  "806dd0b7b285ce86502a4dfc513351463e7b538f066a032ec9c2b5c10f274f2f",
  "50a6936eb07949f8a0894461f44f8ec196be0552034635f28a11ef1d441408dd",
  "3eac1f33160e83f9e24e97c95df1f302271c0d56d68d6b072cba0aea329b1bb1",
  "d3492a78c06fb4ffa7ce5214aa44c83d39e7f40175f646508d36ba728a88c71b",
  "006d42b4a650b1fe80d8a46a9c814bf4871bca061b56de1bc34441498ff8522d",
  "a8b353df33c8c860f087655e4f21a47601c45fef8b8ba50f34e8b02c5674eeba",
  "9dcdfb95569ca4be7bdc2c1ba8b36a4d9a1ccc32fc994cfa35c55a804a8752b9",
  "b25e661da536c30e647af566c55dd1c0852603add73290b9b75fe4c200dbff0a",
  "10332091e3811266605efd3ccd57d26754aafa6ab72d7f4c15da8ee88032d655",
  "4c8a11340cab3e8cc5dead6682f43c128d60cd83ef46339b3372246769b121e1",
  "94f530fb0f693147a81f42f1c60034db70d049e829314b6f34ad8304c2f1dad2",
  "d52e54aa0378d780cd441c310541704952456beca70f02f0e2d15ef18236cb56",
  "bfee5a5e231440409d8d3e8e5dadfb08e4507629e9edfb802e7c4052905467b7",
  "406823e0a0af2311b43a3155d8d5f00b8c110310095edf9353a2ac4a47ddd0aa",
  "bd0822e8620315135cf6a89b9e3121b5d2bc15425bf46352273e7629ee58f3af",
  "c78aeb167fe9153135eccdb50582e48eee9f9c042aa359251fb6338c847efd4d",
  "0ccf7d376922e7ed4339ff4764ad80badcdc5e541c2777f5b943f3702a0308b0",
  "bdeeb3217ae6c20ad75f823ebc46dec200926b2fcb70b7d657c4c68d2bd8ffdb",
  "2b687f767492d090b496b7d60cf0cbda6f22ff62a5fdaaafefb5c4309bf9e3cc",
  "155349a66085a688a1dc459a5853e96f02c580d3d82d8bea51ad301c8703dde2",
  "16a1a4d4c35b950956f9589a4ad1217d5e97ef2c4991a537dcf215c0a1e3f6ef",
  "eec60dc07ddbb3667149bbc411acd546c4f8ce767b91ee52a3848c2d42e6e571",
  "985a241bb1cca06037ef56388cb8dcc922be5c5b0a3c50d4c68049ede45c50de",
  "a1e1b1f5ce811132e40e4b9cfb454ed5b8e3969f835f461fead6e7b90767c92f",
  "da33625038e7e92072d9de76d614b10a87feb93aaa0d5b2fa8457bfcb963b35b",
  "53906eee500786d7cea9df29740409bf7f88d35dbc9d32d2caf86b44822b85fb",
  "7be7a46e95f1f08c40144a54cb71272e48cbc22896b05bea0fef3ce899650225",
  "ffa391313a18129884876110ab6b5667dcc72a9df4599f0da6085aae8bc5b7cd",
  "3cc53105b07d288a505425c0d7bed52eb20fac3c9bd2475a2bac001a1451fcfa",
  "12ca75f14bd28cd0bf0b5658ff18e9866f9679399b623af146d343fd61fa42be",
] as const;

// The same from 0737246e38a71b24fe984701fe69f3fc2a29d3db, which looked at the
// text one character after the other.
const ESCAPE_DIGESTS = {
  paragraph: "828f6537914232d516dd0f367c53dbbcba93efb546a6c8576eb294c0693d3535",
  "paragraph with bold text behind it":
    "cb8b408b9c899df19d96155393ef862f004e30915f76c7d73af33ab71a640300",
  // Link labels also escape each opening parenthesis directly after a closing bracket.
  link: "3d52b3bb300ebafe6a9377501c7b3da6bfea46d96aa846461afa64a3d1f686ed",
  code: "f8251f2f8ab4d0b819001b29fde54a7dab647edd9d0de7d27809bb260f30a7c8",
  heading: "36a2c05aced22337024ff4eb7506274b10eaccebfcc2040f67e3e940fc086dbf",
  "list item":
    "011e7f79b70be5387d01f9d08e3fd3b72882d9f4341244094353c1a201ff91d5",
  "table cell":
    "d22ec441d9d507555ccaf84ec1ee1ec0287718585e25aa8cd1d9ef6c420fe560",
} as const;

function digest(markdown: string): string {
  return createHash("sha256").update(markdown, "utf8").digest("hex");
}

function incremental(blocks: JsonContent[]): string {
  const chunks: string[] = [];
  const serializer = createArtifactMarkdownSerializer(PARITY_OPTIONS, (chunk) =>
    chunks.push(chunk),
  );
  for (const block of blocks) serializer.block(block);
  serializer.finish();
  return chunks.join("");
}

describe("incremental artifact serializer parity", () => {
  it.each([false, true])(
    "keeps a table picture with inline code (quoted %s)",
    (quoted) => {
      const table: JsonContent = {
        type: "table",
        content: [
          {
            type: "tableRow",
            content: ["h", "i"].map((text) => ({
              type: "tableHeader",
              content: [
                { type: "paragraph", content: [{ type: "text", text }] },
              ],
            })),
          },
          {
            type: "tableRow",
            content: [
              {
                type: "tableCell",
                content: [
                  { type: "image", attrs: { src: "x`|y", alt: "[a]\\\\`" } },
                ],
              },
              {
                type: "tableCell",
                content: [
                  {
                    type: "paragraph",
                    content: [
                      { type: "text", text: "LAST", marks: [{ type: "code" }] },
                    ],
                  },
                ],
              },
            ],
          },
        ],
      };
      const blocks = quoted
        ? [{ type: "blockquote", content: [table] }]
        : [table];
      const expected = [
        "| h | i |",
        "| --- | --- |",
        "| ![\\[a\\]\\\\\\`](x\\`\\|y) | `LAST` |",
      ]
        .map((line) => (quoted ? "> " + line : line))
        .join("\n");
      expect(incremental(blocks)).toBe(expected);
      expect(
        jsonContentToArtifactMarkdown(
          { type: "doc", content: blocks },
          PARITY_OPTIONS,
        ),
      ).toBe(expected);
    },
  );

  it.each(
    RANDOM_WINDOW_DIGESTS.map((expected, index) => [index + 1, expected]),
  )(
    "matches the frozen prior serializer digest for a randomized %i-block window",
    (window, expected) => {
      const blocks = randomizedWindow(Number(window));
      const content: JsonContent = { type: "doc", content: blocks };
      expect(digest(incremental(blocks))).toBe(expected);
      expect(
        digest(jsonContentToArtifactMarkdown(content, PARITY_OPTIONS)),
      ).toBe(expected);
    },
  );

  it("matches frozen prior bytes for boundary fixtures", () => {
    const blocks = boundaryFixtures();
    const content: JsonContent = { type: "doc", content: blocks };
    expect(digest(incremental(blocks))).toBe(
      "f1d474275de7e94cd4cbcf3a42b0301d2f7830bae77536595d0e732fb4929ff6",
    );
    expect(digest(jsonContentToArtifactMarkdown(content, PARITY_OPTIONS))).toBe(
      "f1d474275de7e94cd4cbcf3a42b0301d2f7830bae77536595d0e732fb4929ff6",
    );
  });

  it.each(Object.entries(ESCAPE_DIGESTS))(
    "matches frozen prior bytes for texts with markup in a %s",
    (context, expected) => {
      const written = escapedTexts().map((value) =>
        incremental([ESCAPE_CONTEXTS[context](value)]),
      );
      expect(digest(JSON.stringify(written))).toBe(expected);
    },
  );
});
