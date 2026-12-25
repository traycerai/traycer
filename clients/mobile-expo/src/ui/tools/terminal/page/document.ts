import { script, styles } from "./generated";
import type { Look } from "./protocol";

export const pageHtml = (look: Look) => `<!doctype html><html><head>
<meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'">
<meta name="viewport" content="width=device-width,initial-scale=1,maximum-scale=1,user-scalable=no">
<style>${styles}
html{-webkit-text-size-adjust:100%;text-size-adjust:100%}
html,body{margin:0;height:100%;overflow:hidden;background:${look.theme.background ?? "transparent"};-webkit-user-select:none;user-select:none;-webkit-touch-callout:none;-webkit-tap-highlight-color:transparent}
#terminal{position:absolute;inset:8px;overflow:hidden}</style></head>
<body><div id="terminal"></div>
<script>window.terminalOptions=${JSON.stringify({ look })}</script>
<script>${script}</script></body></html>`;
