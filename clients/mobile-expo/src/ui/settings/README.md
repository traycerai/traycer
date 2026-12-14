# Native Settings

The mobile index follows the production mobile list in `origin/main:clients/gui-app/src/lib/settings-sections.ts`. It has 25 sections for Personal and adds Members for a team. Environment pages with no target parameter in their RPC require the selected environment to match the connected host. Account reads come from the account lifetime through `createAccountReads`. Sample controls are scoped to a sample Settings visit. Theme mode, palette, greeting and start page history visibility use the app's device preferences.

The prototype has no flow for remote session revocation, credit claims, enrolling a host, moving a computer or destructive host maintenance. Account deletion opens the public request form after confirmation on a live account. The getting-started task link opens the task composer. App controls without consumers show availability in live mode. Some lists, policy details and settings are read-only. Usage covers all hosts or the connected host.

Checked the order of all 26 index labels against the mobile list. Six focused tests cover navigation, search and account reads. Settings passed a local syntax bundle, focused formatting and ordinary lint. The coordinator runs the integrated type check. No simulator or live account was used.
