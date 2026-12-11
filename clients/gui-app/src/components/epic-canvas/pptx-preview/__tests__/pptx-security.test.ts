/**
 * The previewer's untrusted-input gates: `pptx-xml.ts` (DTD refusal,
 * `mc:AlternateContent` unwrapping, internal vs external relationships, the
 * link scheme allow-list) and `pptx-image-safety.ts` (magic-byte sniffing and
 * the 50 MP decompression-bomb budget).
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  childElements,
  parseOoxmlXml,
  parseRelationships,
  relsPathForPart,
  resolveInternalRel,
  sanitizeExternalLinkUrl,
} from "../pptx-xml";
import { sniffSafeEmbeddedImage } from "../pptx-image-safety";
import { pngHeader } from "./pptx-fixtures";

afterEach(() => {
  vi.restoreAllMocks();
});

describe("parseOoxmlXml", () => {
  it.each([
    [
      "a DOCTYPE",
      '<!DOCTYPE p:sld [<!ENTITY a "b">]><p:sld xmlns:p="urn:p">&a;</p:sld>',
    ],
    ["a bare ENTITY declaration", '<!ENTITY a "b"><root/>'],
    ["a lower-case doctype", "<!doctype html><root/>"],
  ])("rejects %s before DOMParser sees it", (_label, xml) => {
    const parse = vi.spyOn(DOMParser.prototype, "parseFromString");

    expect(() => parseOoxmlXml(xml)).toThrow(
      "OOXML part contains disallowed DTD declaration",
    );
    expect(parse).not.toHaveBeenCalled();
  });

  it("rejects malformed XML", () => {
    expect(() => parseOoxmlXml("<a><b></a>")).toThrow();
  });

  it("parses well-formed XML", () => {
    const doc = parseOoxmlXml('<root><child id="1"/></root>');

    expect(doc.documentElement.localName).toBe("root");
    expect(doc.documentElement.firstElementChild?.getAttribute("id")).toBe("1");
  });
});

describe("childElements", () => {
  const MC =
    'xmlns:mc="http://schemas.openxmlformats.org/markup-compatibility/2006"';

  it("replaces mc:AlternateContent with its Fallback children and drops the Choice", () => {
    const root = parseOoxmlXml(
      `<root ${MC}><before/><mc:AlternateContent><mc:Choice Requires="x"><choiceOnly/></mc:Choice><mc:Fallback><fallbackA/><fallbackB/></mc:Fallback></mc:AlternateContent><after/></root>`,
    ).documentElement;

    expect(childElements(root).map((el) => el.localName)).toEqual([
      "before",
      "fallbackA",
      "fallbackB",
      "after",
    ]);
  });

  it("uses the Choice only when there is no Fallback", () => {
    const root = parseOoxmlXml(
      `<root ${MC}><mc:AlternateContent><mc:Choice Requires="x"><choiceOnly/></mc:Choice></mc:AlternateContent></root>`,
    ).documentElement;

    expect(childElements(root).map((el) => el.localName)).toEqual([
      "choiceOnly",
    ]);
  });
});

describe("relationships", () => {
  const rels = parseRelationships(
    `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
      <Relationship Id="rId1" Type="t/image" Target="../media/image1.png"/>
      <Relationship Id="rId2" Type="t/hyperlink" Target="https://example.com/" TargetMode="External"/>
      <Relationship Id="rId3" Type="t/image" Target="https://evil.example/pixel.png" TargetMode="external"/>
      <Relationship Id="rId4" Type="t/image" Target="../../../../etc/passwd"/>
      <Relationship Type="t/image" Target="no-id.png"/>
    </Relationships>`,
  );

  it("separates TargetMode External from internal targets and skips entries without an Id", () => {
    expect([...rels.values()].map((rel) => [rel.id, rel.external])).toEqual([
      ["rId1", false],
      ["rId2", true],
      ["rId3", true],
      ["rId4", false],
    ]);
  });

  it("resolves an internal target against the part and never resolves an external one", () => {
    expect(resolveInternalRel(rels, "rId1", "ppt/slides/slide1.xml")).toBe(
      "ppt/media/image1.png",
    );
    expect(
      resolveInternalRel(rels, "rId2", "ppt/slides/slide1.xml"),
    ).toBeNull();
    expect(
      resolveInternalRel(rels, "rId3", "ppt/slides/slide1.xml"),
    ).toBeNull();
  });

  it("returns null for a path-escaping target, an unknown id and no id", () => {
    expect(
      resolveInternalRel(rels, "rId4", "ppt/slides/slide1.xml"),
    ).toBeNull();
    expect(
      resolveInternalRel(rels, "rId99", "ppt/slides/slide1.xml"),
    ).toBeNull();
    expect(resolveInternalRel(rels, null, "ppt/slides/slide1.xml")).toBeNull();
  });

  it("treats a part with no .rels file as having no relationships", () => {
    expect(parseRelationships(null).size).toBe(0);
  });

  it("finds a part's .rels next to it", () => {
    expect(relsPathForPart("ppt/slides/slide1.xml")).toBe(
      "ppt/slides/_rels/slide1.xml.rels",
    );
    expect(relsPathForPart("presentation.xml")).toBe(
      "_rels/presentation.xml.rels",
    );
  });
});

describe("sanitizeExternalLinkUrl", () => {
  it.each([
    ["https://example.com/a?b=1", "https://example.com/a?b=1"],
    ["  http://example.com  ", "http://example.com/"],
    ["mailto:someone@example.com", "mailto:someone@example.com"],
  ])("allows %j", (raw, href) => {
    expect(sanitizeExternalLinkUrl(raw)).toBe(href);
  });

  it.each([
    "javascript:alert(1)",
    "JaVaScRiPt:alert(1)",
    "data:text/html,<script>alert(1)</script>",
    "file:///etc/passwd",
    "ftp://example.com/file",
    "vbscript:msgbox(1)",
    "/relative/path",
    "not a url",
    "   ",
    "",
  ])("rejects %j", (raw) => {
    expect(sanitizeExternalLinkUrl(raw)).toBeNull();
  });
});

describe("sniffSafeEmbeddedImage", () => {
  function jpegHeader(width: number, height: number): Uint8Array {
    return Uint8Array.from([
      0xff,
      0xd8,
      0xff,
      0xc0,
      0x00,
      0x11,
      0x08,
      height >> 8,
      height & 0xff,
      width >> 8,
      width & 0xff,
      0x03,
      0x01,
      0x22,
      0x00,
      0x02,
      0x11,
      0x01,
      0x03,
      0x11,
      0x01,
    ]);
  }

  function gifHeader(width: number, height: number): Uint8Array {
    return Uint8Array.from([
      0x47,
      0x49,
      0x46,
      0x38,
      0x39,
      0x61,
      width & 0xff,
      width >> 8,
      height & 0xff,
      height >> 8,
      0,
      0,
      0,
    ]);
  }

  function webpHeader(width: number, height: number): Uint8Array {
    const w = width - 1;
    const h = height - 1;
    return Uint8Array.from([
      0x52,
      0x49,
      0x46,
      0x46,
      0x1e,
      0,
      0,
      0,
      0x57,
      0x45,
      0x42,
      0x50,
      0x56,
      0x50,
      0x38,
      0x58,
      0x0a,
      0,
      0,
      0,
      0,
      0,
      0,
      0,
      w & 0xff,
      (w >> 8) & 0xff,
      (w >> 16) & 0xff,
      h & 0xff,
      (h >> 8) & 0xff,
      (h >> 16) & 0xff,
    ]);
  }

  it.each([
    ["PNG", pngHeader(640, 480), "image/png"],
    ["JPEG", jpegHeader(640, 480), "image/jpeg"],
    ["GIF", gifHeader(640, 480), "image/gif"],
    ["WebP", webpHeader(640, 480), "image/webp"],
  ])(
    "accepts a normal-sized %s by its magic bytes, whatever the path says",
    (_label, bytes, mediaType) => {
      expect(sniffSafeEmbeddedImage(bytes, "ppt/media/misnamed.dat")).toEqual({
        kind: "image",
        mediaType,
      });
    },
  );

  it.each([
    ["PNG", pngHeader(10_000, 6_000)],
    ["JPEG", jpegHeader(20_000, 4_000)],
    ["WebP", webpHeader(8_000, 8_000)],
  ])("refuses a %s over the 50 MP budget", (_label, bytes) => {
    expect(sniffSafeEmbeddedImage(bytes, "ppt/media/huge.png")).toEqual({
      kind: "unsupported",
      label: "Image too large to preview",
    });
  });

  it("accepts a PNG exactly at the 50 MP pixel budget", () => {
    expect(
      sniffSafeEmbeddedImage(pngHeader(10_000, 5_000), "ppt/media/edge.png"),
    ).toEqual({ kind: "image", mediaType: "image/png" });
  });

  it("refuses a PNG whose header is truncated before its dimensions", () => {
    expect(
      sniffSafeEmbeddedImage(pngHeader(10, 10).subarray(0, 16), "a.png"),
    ).toEqual({ kind: "unsupported", label: "Unsupported image" });
  });

  it.each([
    ["bare", '<svg xmlns="http://www.w3.org/2000/svg"/>'],
    [
      "with an XML prolog, comment and script",
      '﻿<?xml version="1.0"?><!-- c --><svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>',
    ],
  ])(
    "recognises an SVG (%s) so it can be shown only as an <img>",
    (_label, text) => {
      expect(
        sniffSafeEmbeddedImage(
          new TextEncoder().encode(text),
          "ppt/media/a.svg",
        ),
      ).toEqual({ kind: "image", mediaType: "image/svg+xml" });
    },
  );

  it("classifies EMF and WMF graphics as unsupported placeholders", () => {
    const wmfPlaceable = Uint8Array.from([0xd7, 0xcd, 0xc6, 0x9a, 0, 0, 0, 0]);

    expect(
      sniffSafeEmbeddedImage(new Uint8Array(8), "ppt/media/a.emf"),
    ).toEqual({
      kind: "unsupported",
      label: "EMF graphic",
    });
    expect(sniffSafeEmbeddedImage(wmfPlaceable, "ppt/media/a.bin")).toEqual({
      kind: "unsupported",
      label: "WMF graphic",
    });
  });

  it("refuses markup that is not an SVG document or has an unclosed comment", () => {
    expect(
      sniffSafeEmbeddedImage(
        new TextEncoder().encode("<html><svg/></html>"),
        "ppt/media/a.svg",
      ),
    ).toEqual({ kind: "unsupported", label: "Unsupported image" });
    expect(
      sniffSafeEmbeddedImage(
        new TextEncoder().encode("<!-- unclosed <svg/>"),
        "ppt/media/a.svg",
      ),
    ).toEqual({ kind: "unsupported", label: "Unsupported image" });
  });
});
