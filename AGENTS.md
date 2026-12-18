# Agent instructions

Before editing this plugin, read `skills/creating-plugins/SKILL.md` completely. Codex discovers the same directory through `.agents/skills`; Claude discovers it through `.claude/skills` and reads these instructions through `.claude/CLAUDE.md`.
Keep `emdash-plugin.jsonc` aligned with the runtime implementation, declare every capability and host the plugin uses, and run the generated validation, typecheck, test, and build scripts after changes.

## Public routes & registry release guardrails

- **Opt-in & strict scoping for `public: true` routes**: Any unauthenticated route serving site content (e.g. `llms`, `markdown`) must be **opt-in (disabled by default)**, validate all query parameters, restrict access to non-hidden SEO-enabled (or explicitly configured target) collections, serve only `published` & non-`noIndex` entries, cap pagination scans, and set `X-Content-Type-Options: nosniff`. Missing collection checks or default-on public content exposure can trigger an automated `policy-finding` that holds the release in `needs review`.
- **Always verify listing approval after publish**: After running `pnpm run publish`, always run `pnpm exec emdash-plugin info diverstage.bsky.social seo-toolkit --version <version> --watch` until `listing-passed` is confirmed. If the release enters `needs review`, inspect `emdash-plugin info ... --version <version> --json` for `reasonCodes` (such as `policy-finding`), fix the root cause, and publish a patch release rather than leaving it stalled.
- **Sync package metadata / changelog**: Subsequent `publish` calls do not overwrite existing package profile fields (`sections`, `description`, `keywords`, etc.). Whenever `emdash-plugin.jsonc` metadata or `sections.changelog` changes, also run `pnpm exec emdash-plugin update-package --yes`.
