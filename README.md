# SEO Toolkit for EmDash CMS

An all-in-one, **sandboxed** SEO & AI Optimization (AIO) plugin for [EmDash CMS](https://emdashcms.com) — built for EmDash's least-privilege runtime with **zero external network requests**, **zero template modifications**, and **native English & Japanese (CJK) support**.

EmDash CMS 向けのオールインワン SEO・AI 対策（AIO）プラグインです。**外部通信ゼロ・最小権限** で安全に動作し、**日本語記事の文字数判定** と **日本語／英語の管理画面自動切替** に完全対応しています。

- **Official Website / 公式サイト（LP）**: https://www.diverstage.biz/seo-toolkit/
- **EmDash Registry**: https://plugins.emdashcms.com/plugins/@diverstage.bsky.social/seo-toolkit

---

## Features (English)

- **Site-wide SEO & AIO Check**: Score all SEO-enabled collections in one click for both SEO and AI citation readiness (0–100), see exact deduction reasons for every entry, and detect missing meta descriptions, duplicate titles, thin content, H1 misuse, and missing image `alt` text.
- **AI Optimization (AIO), `llms.txt` & Clean Markdown Delivery**: Automatically publish an `llmstxt.org`-compliant `llms.txt` directory and clean per-entry Markdown (with YAML frontmatter) while excluding drafts and `noindex` pages. Manage settings and preview output from the dedicated **AI / llms.txt** tab.
- **Editor SEO & AIO Analyzer Panel**: Real-time 0–100 SEO and AIO scores, pass/warning/error checklists, focus keyword & main topic (`about`) tracking, per-entry Schema.org type selector, and smart title/description suggestions.
- **Unified Structured Data (JSON-LD) & Social Meta**: Automatically outputs a single deduplicated Schema.org `@graph` (`Organization` / `Person`, `WebSite`, `BreadcrumbList`, `BlogPosting` / `Article` / `NewsArticle` / `TechArticle` / `WebPage`, auto-detected `FAQPage`, `inLanguage`, `speakable`, `about`, and enriched `author` profiles), optional `nlweb` discovery link, Twitter/X cards, and customizable `og:title` / `twitter:title` templates.
- **Optional Pre-Publish SEO Quality Gate**: Enforce a minimum SEO score and/or required meta description before publishing (disabled by default).
- **Multilingual Admin UI**: Automatically switches between Japanese (`ja`) and English (`en`) based on the admin locale, with an integrated in-app Guide tab.
- **AI-Ready MCP Tools (6 Tools)**: Exposes `analyzeContentSeo`, `analyzeContentAio`, `getLlmsTxtPreview`, `runSiteSeoAudit`, `getSeoAuditReport`, and `suggestSeoMetadata`.

---

## 主な機能（日本語）

- **サイト全体 SEO & AIO 診断**: SEO が有効なコレクション（Posts / Pages 等）を一括診断し、SEO スコア・AIO スコア（0〜100 点）とページごとの減点理由を一覧および詳細パネルで表示します。
- **AI 対策（AIO）・`llms.txt`・記事 Markdown 配信**: AI 向けのサイト案内 `llms.txt` と公開記事のクリーン Markdown（YAML Frontmatter 付き）を自動配信します（下書き・`noindex` 記事は自動除外）。管理画面の「AI 対策 (AIO)」タブからプレビューや設定を行えます。
- **記事編集画面の SEO / AIO Analyzer パネル**: 各記事・固定ページの編集画面サイドバーから、SEO・AIO スコア、チェック項目、フォーカスキーワード、主要トピック（`about`）、Schema.org タイプ、おすすめタイトル／説明文案を確認できます。
- **統合 JSON-LD 構造化データ & SNS メタ**: デザインを編集せず、1 つの統合 JSON-LD（`Organization` / `Person`・`WebSite`・パンくずリスト・記事・自動検出 `FAQPage`・`inLanguage`・`speakable`・`about`・著者プロフィール強化）と X (Twitter) カード、任意で `nlweb` リンクを自動出力します。
- **公開前 SEO 品質ゲート（任意）**: 最低スコア未満やメタディスクリプション未設定の記事の公開をブロックできます（デフォルト OFF）。
- **日英自動切替 UI & 使い方ガイド**: 管理画面の言語設定に合わせて日本語／英語を自動で切り替え、画面内に「使い方ガイド」タブを備えています。
- **AI エージェント対応 MCP ツール（6 種）**: `analyzeContentSeo`、`analyzeContentAio`、`getLlmsTxtPreview`、`runSiteSeoAudit`、`getSeoAuditReport`、`suggestSeoMetadata` を提供します。

---

## Least-Privilege Trust Contract / 最小権限設計

SEO Toolkit requires **no external network access** (`allowedHosts: []`) and **no content write permissions**.
外部サーバーへの通信や記事の自動書き換え権限は一切要求しません。

| Capability | Purpose / 用途 |
| --- | --- |
| `schema:read` | Auto-discover SEO-enabled collections / SEO 有効なコレクションの自動取得 |
| `content:read` | Analyze entry content, headings, links, images, and SEO metadata / 記事本文・見出し・リンク・画像・SEO メタの診断 |
| `hooks.content-policy:register` | Enforce optional pre-publish SEO quality gate / 公開前 SEO 品質ゲート（任意設定） |

---

## Installation / インストール

1. Install **SEO Toolkit** (`@diverstage.bsky.social/seo-toolkit`) from the EmDash admin **Plugins Manager**.
2. Open **SEO Toolkit** in the sidebar and click **Run SEO Check**（「SEO 診断を実行」）.

## Feedback & Issues / 不具合報告・ご要望

Please open an issue at [GitHub Issues](https://github.com/diverstage/emdash-plugin-seo-toolkit/issues).

## Development / 開発

```bash
pnpm install
pnpm run typecheck
pnpm run test
pnpm run build
pnpm run bundle
```
