import { packedScript } from "./generated";

/** Unpacks the script inside the page, so the app never holds it unpacked. */
export const pageHtml = () => `<!doctype html><html><head>
<meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data:">
<meta name="viewport" content="width=device-width,initial-scale=1">
</head><body><script>
(async () => {
  const bytes = Uint8Array.from(atob("${packedScript}"), (c) => c.charCodeAt(0));
  const text = await new Response(
    new Blob([bytes]).stream().pipeThrough(new DecompressionStream("gzip")),
  ).text();
  const script = document.createElement("script");
  script.textContent = text;
  document.body.append(script);
})();
</script></body></html>`;
