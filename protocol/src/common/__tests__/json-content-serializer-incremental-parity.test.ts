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

// Each window includes mark-edge whitespace in a deterministic sequence
// (seed 0x5eed + window). Both writing paths must emit these exact bytes.
const RANDOM_WINDOW_DIGESTS = [
  "f672042aba657ba736ed8ed4f0e5e1455e07a1fea59d56f5868393811852da86",
  "8364c13e5c9089408e390ed3ae94d87b2d8be2d3c88c52be20b1995515450678",
  "fe6724bebdfd07e27f0462f4d98b9fd2a0a403a7b3b0c7f530c81a703127ee57",
  "6f8b5349e0bc6091ed285c3b78b4d7a87a3f2c667f0e8cde02cbf9ba4ed2eb1e",
  "4a85c08a1d31d5113a638aa4682882d1f4a794949d9a7e5534a452c8bedf0441",
  "a905b90cfb733e8be56c17f123541d614ff855a4799b8a20baaa22a693fce318",
  "d900b97bb8a15ff9404d612ac4f4a67e923bfffaa5f68fe0c4926647d0f25630",
  "adae7ddee407cfdd44ce7eb2d89df52551ab4d2be3591cf481a992f1cd225468",
  "9df90180ca06004f70ad4ec23f8d6346201fe36818ed7fd8d706b200695c8001",
  "c5001bb4c38ed35eb21472b6324b03652da15f4d672682c8c8e39e5c9f907b5a",
  "208c3c23fb6db8948a485587be0a9710f8215d4f1cd14dd2f210e2a8a7bd14f3",
  "5cd5b1a6ef9293096a03ab11a8177f5b4e05aeb714a59a936e6f29e37d634c72",
  "0ec2dd546e1e2cdaa475363898d40ef659ce048117783136d071d3616bc1a8a1",
  "a44f0b77f363295673901f5ac46d11b070145591e393d2fb75116468114a07a4",
  "4d136fee85c3df0d53ff88d4bbae03055e39e85b7984a940223a0f3ed5191e16",
  "add4685444ff03de82e99cb52b9dc3e79900e24c22d33ecdfeb5af184574595b",
  "d9c44e771e4ca131e1de1e1dbcfe5b358a1f35c34d16f20bd3d9b65600487cd4",
  "183e720cc086c7d5da2e4e07e8460a7fec1efd9ffadc447f29912112cc847d7a",
  "b3d7b72592dc4785c3cb7057111f2b8c13391b3b48f7976298a70bb1839629c6",
  "0a197c09835f0b629a1e8e7d0ddc3ae76bfa01f335a818ed4fb998db3058dba7",
  "136ade57a062af384a2bcff73339b9702f09f5fd8a63ed350e0d64288f3484b8",
  "ef634f5f3c6b136201d3b882e7a84913bffcd35cf2e5047f688254d3fc82637b",
  "4e5daa1b426bb8801a54731ce01a50aa720ac30ea8834b764f01136f5c246c72",
  "1f38849a8c4feb43a39014416b5d7b5ad6ef0b82b512125cb314973f95723940",
  "1e1d463b85a89db4be538aaa3a00693002dbff030d52974291007b67e1468505",
  "76addc1d43096d41e2d1b435ced1d28f8268b5eb1b08a4fffce914ed74f5bb9c",
  "c89f4dbe8be5f09da2f6c88d05a1daf2a72da2ecb0ae59fdaf5159f47ef5b01e",
  "56e08ad91954cf507f89aa0784670b40b89c21fd90b279653a4d5fb9e41771e2",
  "a2e54aad6fe6c7a9d1230057427d862141edf46cbce1f5bd483480a020b97e4d",
  "763b02eb12400ac9e36820e22aaed05b4a6ec274f0a6c20cb17546ad9a8b5d28",
  "6dbe437389c3da357681c13d2d00f9a6bc2ef55fe934f350e0b3273e7aeafdb2",
  "b502d03ffacfb9d064363bec2a6f1b100ee671f18d4cc55a5a6745b3c0e8380a",
  "29b8b73ec0889185a3121169e792a510c5ab95c97d1604ad4e0d62c334a1f8bc",
  "e58b882992e963f7cb3170ba7254c6f9094d1a251ab59f73ebc6c8e0e2a6c0f0",
  "8e60d210520c611946c9472a2ba1ad67b2571df2dd0c102161c499bc24b3f053",
  "b3e8755035ad3bb5de1192ca3b9521593591519197f3dc0cbb48675e7b66918d",
  "fb24ba1bda264b619aa7d0077260456baaf620196a7b030e256a6fc5d98923dd",
  "fdf76c335940a05a12841066f5059db00fd4d19f1d4ac4daef3a320866eb0aa0",
  "965c6bfaf02b04a50a3f7b65de8f1a29bc1b196c3cc198238d923be2eb408e48",
  "2e4aef44f999dcd466450777fe0b19b653cce5c0a2f1d91d9161ebe79649ab78",
  "9dcdfb95569ca4be7bdc2c1ba8b36a4d9a1ccc32fc994cfa35c55a804a8752b9",
  "4b0b5293e4ac79847eb44f2f7329f5f58770f3739eb42b4afce4dd541229c7d2",
  "8c60c13f247c58d021d9b6ef07c92c591fe5ed1ca2d25809063b8206a2fedba1",
  "31602ce9c85b4e0779318aaca30e33f19902c6c028b10a220b6d5771ddadaf99",
  "227a027aa7dfa4bc1f5133a8b8038d22a587e37fe9e094678c19c2a0bee803bf",
  "2f57c6a635a21ee462679e92b6eea117ae91a6ea7dfb70a6e4f225c8c1853741",
  "dfa8619a523cee10ca83308e82769e818eccd6d3647b41039cf420d3a69605fe",
  "269409183a69df5ffa0434a242545da374ab34f2ebfe676742516e245971e298",
  "b4febfde74f3e5c98db686a879974581198e338ffa81a0bc1b35cac86afdbe73",
  "8e4f167edd0dbf0b6931b21068b798887919b38c93a8df293295693400df36bc",
  "e3a69a7e3e7e5e6d8be780db7edcd5e3e73f22f551e92438dcceff0995fda6da",
  "3b67743e8d5785a419c6111a25f9de2a33d0f75943380a51e18ff288b2a80ea5",
  "45f12d8e720cb3647a07fa0591e1aa63361f00e3e4eeb906096a13bbc5f95f7c",
  "f5e46bf8d725c1a287449bf7cae2c72fcd91b2c5e28348540959dcf7c8c59146",
  "e5971fa642b5ea4ba733f23b1a1f8a942fd513f4ebd01ecf06da7bd0d787143f",
  "2c11576697128bac48dfe99fb849decf0348791ed0f9c65c8a63295ca68fe5ac",
  "d5443420a574ee72a2f867aceddf97f75c763ad2e0772eab2bcbb4ef90f49aff",
  "57547399e3f62d4299d65890d3aa74d2a2b576d041a1dfdaefd2d02c19675d5e",
  "6c73722cd55f5eeab2d58a0c86726e61169247a34c933f0e7d81cc68468afc3a",
  "2ffbcb05d74f28ae32938749c0a2a08d64ab7d544e3460dd54f29a4f2ca27e25",
  "c295f2dcb07469c18e4449c020f68bf8dc5277292a1c87377143cc025d731d81",
  "3f6192e18f47dd84487ac29a59993cf101a4cf20c654e5071528d25c914ce3b4",
  "c2e89f4318631049789fc0c9afea11ab5d27c87aff0c197aad51bb3a4f490879",
  "0f01c293bba324a9288a5bd532648f869ff443d9cee4e03af64abb728550b2df",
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
