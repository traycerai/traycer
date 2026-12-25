import type { Look } from "./types";

/** Text in a script element ends at the first closing tag, quoted or not. */
const inScript = (value: unknown) =>
  JSON.stringify(value).replaceAll("<", "\\u003c");

export const pageHtml = (
  { script, styles }: { readonly script: string; readonly styles: string },
  options: unknown,
  look: Look,
) => `<!doctype html>
<html class="${look.dark ? "dark" : ""}"><head><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src blob: data:; media-src blob: mediastream:">
<meta name="viewport" content="width=device-width,initial-scale=1,maximum-scale=1,user-scalable=no">
<style>${styles}</style><style>:root{--background:${look.background}}</style></head>
<body><div id="page"></div>
<script>window.appPage=${inScript({ options, look })}</script>
<script>${script}</script></body></html>`;
