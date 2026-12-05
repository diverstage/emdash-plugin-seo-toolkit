# SEO Toolkit for EmDash CMS

An all-in-one, **sandboxed** SEO plugin for [EmDash CMS](https://emdashcms.com) inspired by WordPress's All in One SEO and Yoast SEO — built specifically for EmDash's capability-gated runtime with **zero external network requests**, **zero template modifications**, and **native Japanese (CJK) + English support**.

## Features

- **Real-time Editor SEO Analyzer Panel**: Inspect every saved entry directly from the EmDash editor sidebar with a 0–100 SEO score, pass/warning/error checklist, focus keyword tracking, per-entry Schema.org type selector, and smart SEO title/description suggestions.
- **Site-wide SEO Audit Dashboard & Widget**: Scan all SEO-enabled and routable collections in one click to detect missing meta descriptions, duplicate titles, thin content, H1 misuse, and missing image `alt` attributes — with direct links to edit each entry.
- **Automatic Structured Data (JSON-LD) & Social Meta**: Automatically outputs `Organization` / `Person`, `WebSite` (with optional `SearchAction`), `BreadcrumbList` (honoring theme-provided breadcrumbs), `BlogPosting` / `Article` / `NewsArticle` / `TechArticle` / `WebPage`, auto-detected `FAQPage` from Q&A headings, and Twitter/X cards via `<EmDashHead />`.
- **Optional Pre-Publish SEO Quality Gate**: Enforce a minimum SEO score and/or required meta description before publishing (`content:beforePublish`, disabled by default).
- **Multilingual Admin UI**: Automatically switches between Japanese (`ja`) and English (`en`) based on the admin locale (`routeCtx.ui.locale`).
- **AI-Ready MCP Tools**: Exposes `analyzeContentSeo`, `runSiteSeoAudit`, `getSeoAuditReport`, and `suggestSeoMetadata` for MCP-connected AI assistants.

## Least-Privilege Trust Contract

SEO Toolkit requires no external network access (`allowedHosts: []`) and no content write permissions:

| Capability | Purpose |
| --- | --- |
| `schema:read` | Auto-discover routable and SEO-enabled collections |
| `content:read` | Analyze entry content, headings, links, images, and SEO metadata |
| `hooks.content-policy:register` | Enforce optional pre-publish SEO quality gate |

## Development

```bash
pnpm install
pnpm run typecheck
pnpm run test
pnpm run build
```

## Publishing to the EmDash Plugin Registry

1. Replace `"publisher"` in `emdash-plugin.jsonc` with your Atmosphere handle (e.g. `alice.example.com`) or DID (`did:plc:...`), and update `"author"`, `"security"`, and `"repo"`.
2. Authenticate and publish via `@emdash-cms/plugin-cli`:

```bash
pnpm run login <your-atmosphere-handle>
pnpm run publish
```

Or configure automated GitHub Actions releases with:

```bash
pnpm run release:setup
```
