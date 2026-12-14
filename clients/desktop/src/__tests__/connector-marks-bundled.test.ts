import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { ConnectorMarkImage } from "@/components/settings/environment/connector-mark";
import { CONNECTOR_PROVIDER_IDS } from "@traycer/protocol/environment/connector-bindings";
import {
  CONNECTOR_CATALOGUE,
  CONNECTOR_SERVICE_ONLY_CATALOGUE,
} from "@traycer/protocol/environment/connector-catalogue";

// The desktop build resolves gui-app's source under its own Vite root, so the
// marks must be found from that root as well as from gui-app's.

const FALLBACK = '<span data-fallback="true"></span>';

/** Ids the catalogue lists that legitimately carry no mark. */
const IDS_WITHOUT_MARK: ReadonlySet<string> = new Set(["webhook"]);
/** Provider ids with no mark. */
const PROVIDERS_WITHOUT_MARK: ReadonlySet<string> = new Set([
  "jira",
  "webhook",
]);

function render(id: string): string {
  return renderToStaticMarkup(
    createElement(ConnectorMarkImage, {
      id,
      className: "size-6",
      fallback: createElement("span", { "data-fallback": "true" }),
    }),
  );
}

function expectImage(id: string): void {
  const html = render(id);
  expect(html, `mark for ${id} should render an image`).toContain("<img");
  expect(html, `mark for ${id} fell back`).not.toContain("data-fallback");
  expect(html, `mark for ${id} has no src`).toMatch(/src="[^"]+"/);
}

describe("connector marks are bundled under the desktop root", () => {
  const catalogueIds = [
    ...CONNECTOR_CATALOGUE.map((entry) => entry.id),
    ...CONNECTOR_SERVICE_ONLY_CATALOGUE.map((entry) => entry.id),
  ];

  it.each(catalogueIds.filter((id) => !IDS_WITHOUT_MARK.has(id)))(
    "catalogue id %s renders its bundled image",
    (id) => {
      expectImage(id);
    },
  );

  it.each([...IDS_WITHOUT_MARK])(
    "catalogue id %s renders the fallback",
    (id) => {
      expect(render(id)).toBe(FALLBACK);
    },
  );

  it.each([...CONNECTOR_PROVIDER_IDS])(
    "provider id %s renders without throwing",
    (id) => {
      if (PROVIDERS_WITHOUT_MARK.has(id)) {
        expect(render(id)).toBe(FALLBACK);
      } else {
        expectImage(id);
      }
    },
  );

  it("renders the fallback for an unknown id", () => {
    expect(render("not-a-real-connector")).toBe(FALLBACK);
  });
});
