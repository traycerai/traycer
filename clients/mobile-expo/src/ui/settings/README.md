# Settings

`index.tsx` owns the frame: its own navigation inside the app's Settings sheet, the section list and search. The list, its order and its labels come from the shared `@/lib/settings-sections`, and search from the shared `@/lib/settings-search`, so neither is kept here.

A section is a component in one of four folders, registered by id in that folder's `panels.tsx`:

- `app/`: General, Customization, Opening behavior, Alerts and the getting started guide.
- `account/`: Sessions, Usage, Credits, Members and Delete account.
- `agents/`: providers, connectors, skills, permissions, agents and model routing.
- `machine/`: environments, hosts, worktrees, variables, secrets, sandboxes, storage and browser.

A section calls `useSettings()` from `frame.tsx` for the connected computer, the account, the chosen environment and navigation, and builds its page from `controls.tsx`. It returns its own scroll container: `Page`, or a list spread with `useListProps()` whose header starts with `ScopeLine`.

Each section reads and writes through the same calls and stores as the web app. `AccountReads` holds the account's calls. It asks for the sign-in token on every request, so an ended sign-in stops them.

`legacy.tsx`, `environment.tsx`, `providers.tsx` and `application.tsx` are the first prototype's pages. Delete them once no `panels.tsx` calls `legacyPanel`.
