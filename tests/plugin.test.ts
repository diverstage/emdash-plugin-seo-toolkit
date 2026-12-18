import { afterEach, describe, expect, it } from "vitest";
import {
	createPluginRuntimeTestHost,
	createPluginTestHost,
	type PluginRuntimeTestHost,
	type PluginTestHost,
} from "@emdash-cms/plugin-test";
import {
	analyzeEntryAio,
	entryToCleanMarkdown,
	extractAioIssueTags,
	generateLlmsTxt,
} from "../src/aio.js";
import { analyzeEntrySeo, suggestSeoMetadata } from "../src/analyzer.js";
import { buildPageMetadataContributions } from "../src/structured-data.js";
import {
	DEFAULT_AIO_SETTINGS,
	DEFAULT_SCHEMA_SETTINGS,
	DEFAULT_SEO_SETTINGS,
} from "../src/types.js";

let host: PluginTestHost | undefined;
let runtimeHost: PluginRuntimeTestHost | undefined;

afterEach(async () => {
	await host?.dispose();
	host = undefined;
	await runtimeHost?.dispose();
	runtimeHost = undefined;
});

describe("SEO Analyzer (unit)", () => {
	it("scores a well-optimized English Portable Text post as good (>= 80)", () => {
		const longBody = Array.from({ length: 12 }, (_, i) => ({
			_type: "block",
			style: "normal",
			children: [
				{
					_type: "span",
					text: `EmDash SEO guide paragraph ${i + 1} explains how structured data, clean URLs, and fast Astro rendering improve organic search visibility and reader engagement across modern web publishing workflows.`,
				},
			],
		}));

		const result = analyzeEntrySeo(
			{
				collection: "posts",
				slug: "emdash-seo-guide",
				data: {
					title: "Complete EmDash SEO Guide for Modern Astro Sites",
					content: [
						{
							_type: "block",
							style: "normal",
							children: [
								{
									_type: "span",
									text: "This EmDash SEO guide covers meta tags, JSON-LD structured data, headings, and performance tips.",
								},
							],
							markDefs: [
								{ _key: "l1", _type: "link", href: "/docs/seo" },
								{ _key: "l2", _type: "link", href: "https://schema.org" },
							],
						},
						{
							_type: "block",
							style: "h2",
							children: [{ _type: "span", text: "Why Structured Data Matters?" }],
						},
						...longBody,
						{
							_type: "image",
							alt: "SEO dashboard screenshot showing score 95",
						},
					],
				},
				seo: {
					title: "Complete EmDash SEO Guide for Modern Astro Sites",
					description:
						"Learn how to optimize your EmDash CMS site with this EmDash SEO guide covering meta tags, JSON-LD structured data, and site-wide audits.",
					image: "/og.png",
					canonical: null,
					noIndex: false,
				},
				focusKeyword: "EmDash SEO",
			},
			DEFAULT_SEO_SETTINGS,
		);

		expect(result.score).toBeGreaterThanOrEqual(80);
		expect(result.grade).toBe("good");
		expect(result.errorCount).toBe(0);
		expect(result.metrics.headingCounts.h2).toBe(1);
		expect(result.metrics.imageCount).toBe(1);
		expect(result.metrics.imagesMissingAlt).toBe(0);
		expect(result.metrics.internalLinkCount).toBe(1);
		expect(result.metrics.externalLinkCount).toBe(1);
		expect(result.metrics.faqItems.length).toBe(1);
	});

	it("handles Japanese (CJK) content metrics, FAQ extraction, and smart metadata suggestions", () => {
		const jaParagraph =
			"EmDash CMSはAstroとTypeScriptで構築されたモダンなヘッドレスCMSです。SEO対策として適切なタイトル文字数、メタディスクリプション、見出し構造、そして構造化データの出力が非常に重要になります。";
		const entry = {
			collection: "posts",
			slug: "emdash-seo-tips",
			data: {
				title: "EmDash CMSのSEO対策完全ガイド：スコア改善と構造化データ",
				content: [
					{
						_type: "block",
						style: "h2",
						children: [{ _type: "span", text: "EmDashのSEO対策で重要なことは？" }],
					},
					{
						_type: "block",
						style: "normal",
						children: [{ _type: "span", text: jaParagraph.repeat(4) }],
					},
					{
						_type: "block",
						style: "h2",
						children: [{ _type: "span", text: "構造化データは自動出力できますか？" }],
					},
					{
						_type: "block",
						style: "normal",
						children: [
							{
								_type: "span",
								text: "はい、SEO Toolkitプラグインを導入するだけでテンプレートを編集せずにJSON-LDを自動出力できます。",
							},
						],
					},
				],
			},
			seo: {
				title: null,
				description: null,
				image: null,
				canonical: null,
				noIndex: false,
			},
			focusKeyword: "EmDash",
		};

		const analysis = analyzeEntrySeo(entry, DEFAULT_SEO_SETTINGS);
		expect(analysis.metrics.isCjkDominant).toBe(true);
		expect(analysis.metrics.cjkCharCount).toBeGreaterThan(300);
		expect(analysis.metrics.faqItems).toHaveLength(2);
		expect(analysis.checks.some((c) => c.id === "meta-description" && c.severity === "error")).toBe(
			true,
		);

		const suggestion = suggestSeoMetadata(entry, {
			...DEFAULT_SEO_SETTINGS,
			titleSuffix: "| My Blog",
		});
		expect(suggestion.suggestedTitle.length).toBeLessThanOrEqual(
			DEFAULT_SEO_SETTINGS.titleMaxLength,
		);
		expect(suggestion.suggestedDescription.length).toBeGreaterThan(40);
		expect(suggestion.suggestedDescription.length).toBeLessThanOrEqual(
			DEFAULT_SEO_SETTINGS.descriptionMaxLength,
		);
	});

	it("flags missing meta description, thin content, H1 in body, and missing alt text", () => {
		const result = analyzeEntrySeo({
			collection: "posts",
			slug: "short",
			data: {
				title: "Hi",
				content: [
					{ _type: "block", style: "h1", children: [{ _type: "span", text: "Duplicate H1" }] },
					{ _type: "block", style: "normal", children: [{ _type: "span", text: "Too short." }] },
					{ _type: "image" },
				],
			},
		});

		expect(result.grade).toBe("poor");
		expect(result.score).toBeLessThan(50);
		expect(result.metrics.imagesMissingAlt).toBe(1);
		expect(result.checks.find((c) => c.id === "heading-structure")?.severity).toBe("warning");
		expect(result.checks.find((c) => c.id === "image-alt")?.severity).toBe("warning");
	});
});

describe("Structured Data Generator (unit)", () => {
	it("emits Organization, WebSite with SearchAction, and Twitter card on homepage", () => {
		const contributions = buildPageMetadataContributions({
			page: {
				url: "https://example.com/",
				path: "/",
				locale: "en",
				kind: "custom",
				pageType: "home",
				title: "Example Site",
				description: "Welcome",
				canonical: "https://example.com/",
				image: null,
				breadcrumbs: [],
			},
			schemaSettings: {
				...DEFAULT_SCHEMA_SETTINGS,
				entityName: "Example Inc.",
				entityUrl: "https://example.com",
				logoUrl: "/logo.png",
				sameAs: ["https://github.com/example"],
				searchUrlTemplate: "https://example.com/search?q={search_term_string}",
				twitterSite: "example",
			},
			siteName: "Example Site",
			siteUrl: "https://example.com",
		});

		const jsonldContributions = contributions.filter(
			(c): c is Extract<typeof c, { kind: "jsonld" }> => c.kind === "jsonld",
		);
		// Emits a single unified @graph with id: "primary" to avoid duplicate JSON-LD tags
		expect(jsonldContributions).toHaveLength(1);
		expect(jsonldContributions[0].id).toBe("primary");

		const graphNodes = (jsonldContributions[0].graph as { "@graph": Array<Record<string, unknown>> })[
			"@graph"
		];
		const types = graphNodes.map((node) => node["@type"]);

		expect(types).toContain("Organization");
		expect(types).toContain("WebSite");
		expect(types).not.toContain("BreadcrumbList");
		expect(
			contributions.some(
				(c) => c.kind === "meta" && c.name === "twitter:site" && c.content === "@example",
			),
		).toBe(true);
	});

	it("derives BreadcrumbList from path and emits BlogPosting + FAQPage on content pages", () => {
		const contributions = buildPageMetadataContributions({
			page: {
				url: "https://example.com/blog/seo-guide",
				path: "/blog/seo-guide",
				locale: "en",
				kind: "content",
				pageType: "post",
				title: "SEO Guide | Example",
				pageTitle: "SEO Guide",
				description: "Guide description",
				canonical: "https://example.com/blog/seo-guide",
				image: "/cover.png",
				content: { collection: "posts", id: "post-1", slug: "seo-guide" },
			},
			schemaSettings: DEFAULT_SCHEMA_SETTINGS,
			siteName: "Example",
			siteUrl: "https://example.com",
			faqItems: [
				{ question: "What is EmDash?", answer: "An Astro-native CMS." },
				{ question: "Is SEO Toolkit sandboxed?", answer: "Yes, it runs in a sandbox." },
			],
			wordCount: 520,
		});

		const jsonldContributions = contributions.filter(
			(c): c is Extract<typeof c, { kind: "jsonld" }> => c.kind === "jsonld",
		);
		expect(jsonldContributions).toHaveLength(1);
		expect(jsonldContributions[0].id).toBe("primary");

		const graphNodes = (jsonldContributions[0].graph as { "@graph": Array<Record<string, unknown>> })[
			"@graph"
		];
		expect(graphNodes.some((g) => g["@type"] === "BreadcrumbList")).toBe(true);
		expect(graphNodes.some((g) => g["@type"] === "BlogPosting" && g.wordCount === 520)).toBe(true);
		expect(graphNodes.some((g) => g["@type"] === "FAQPage")).toBe(true);
	});

	it("emits enhanced AIO JSON-LD (inLanguage, speakable, about, author) and nlweb link", () => {
		const contributions = buildPageMetadataContributions({
			page: {
				url: "https://example.com/posts/aio-guide",
				path: "/posts/aio-guide",
				locale: "ja",
				kind: "content",
				pageType: "post",
				title: "AIO 完全ガイド | Example",
				pageTitle: "AIO 完全ガイド",
				description: "AI検索時代の最適化手法",
				canonical: "https://example.com/posts/aio-guide",
				image: "/aio-cover.png",
				content: { collection: "posts", id: "post-aio", slug: "aio-guide" },
			},
			schemaSettings: {
				...DEFAULT_SCHEMA_SETTINGS,
				entityName: "Example Inc.",
				entityUrl: "https://example.com",
			},
			aioSettings: {
				...DEFAULT_AIO_SETTINGS,
				enableSpeakable: true,
				speakableSelectors: "h1, article p:first-of-type",
				nlwebUrl: "https://example.com/nlweb",
				authorName: "Taro Yamada",
				authorUrl: "/authors/taro",
				authorJobTitle: "Principal Engineer",
				authorSameAs: ["https://github.com/taro"],
			},
			entryAboutTopic: "AI Search Optimization",
			inLanguage: "ja",
			siteName: "Example",
			siteUrl: "https://example.com",
		});

		const nlwebLink = contributions.find((c) => c.kind === "link" && c.rel === "nlweb");
		expect(nlwebLink).toEqual({
			kind: "link",
			rel: "nlweb",
			href: "https://example.com/nlweb",
		});

		const jsonld = contributions.find(
			(c): c is Extract<typeof c, { kind: "jsonld" }> => c.kind === "jsonld",
		);
		expect(jsonld?.id).toBe("primary");
		const graphNodes = (jsonld!.graph as { "@graph": Array<Record<string, unknown>> })["@graph"];

		const website = graphNodes.find((n) => n["@type"] === "WebSite");
		expect(website?.inLanguage).toBe("ja");

		const article = graphNodes.find((n) => n["@type"] === "BlogPosting");
		expect(article).toBeDefined();
		expect(article?.inLanguage).toBe("ja");
		expect(article?.isPartOf).toEqual({ "@id": "https://example.com/#website" });
		expect(article?.mainEntityOfPage).toEqual({
			"@type": "WebPage",
			"@id": "https://example.com/posts/aio-guide",
		});
		expect(article?.about).toEqual({
			"@type": "Thing",
			name: "AI Search Optimization",
		});
		expect(article?.speakable).toEqual({
			"@type": "SpeakableSpecification",
			cssSelector: ["h1", "article p:first-of-type"],
		});
		expect(article?.author).toEqual({
			"@type": "Person",
			name: "Taro Yamada",
			url: "https://example.com/authors/taro",
			jobTitle: "Principal Engineer",
			sameAs: ["https://github.com/taro"],
		});

		// Non-http(s) nlwebUrl must not emit a link
		const unsafeContributions = buildPageMetadataContributions({
			page: {
				url: "https://example.com/",
				path: "/",
				locale: "en",
				kind: "custom",
				pageType: "home",
				title: "Home",
				description: "Desc",
				canonical: "https://example.com/",
				image: null,
				breadcrumbs: [],
			},
			schemaSettings: DEFAULT_SCHEMA_SETTINGS,
			aioSettings: { ...DEFAULT_AIO_SETTINGS, nlwebUrl: "javascript:alert(1)" },
			siteName: "Example",
			siteUrl: "https://example.com",
		});
		expect(unsafeContributions.some((c) => c.kind === "link" && c.rel === "nlweb")).toBe(false);
	});
});

describe("AIO Analyzer, llms.txt & Clean Markdown (unit)", () => {
	it("evaluates English AIO signals (conclusion-first, structured blocks, quantitative data, Q&A)", () => {
		const result = analyzeEntryAio(
			{
				collection: "posts",
				slug: "emdash-aio-guide",
				data: {
					title: "Complete EmDash AIO Guide",
					content: [
						{
							_type: "block",
							style: "normal",
							children: [
								{
									_type: "span",
									text: "EmDash AIO is a practical framework that prepares Astro content for AI answer engines. In short, structured blocks, quantitative benchmarks, and clear entity signals increase citation rates by 35% in 2026 across major generative search platforms.",
								},
							],
							markDefs: [
								{ _key: "l1", _type: "link", href: "/docs/aio" },
								{ _key: "l2", _type: "link", href: "https://llmstxt.org" },
							],
						},
						{
							_type: "block",
							style: "h2",
							children: [{ _type: "span", text: "What is EmDash AIO?" }],
						},
						{
							_type: "block",
							style: "normal",
							children: [
								{
									_type: "span",
									text: "It combines llms.txt discovery, clean Markdown output, and rich Schema.org metadata with sub-50ms edge latency.",
								},
							],
						},
						{
							_type: "block",
							style: "normal",
							listItem: "bullet",
							children: [{ _type: "span", text: "Auto-generated llms.txt directory" }],
						},
						{
							_type: "block",
							style: "h2",
							children: [{ _type: "span", text: "How to optimize content for AI citations?" }],
						},
						{
							_type: "block",
							style: "normal",
							children: [
								{
									_type: "span",
									text: "Add 3 or more quantitative facts such as 99.9% uptime, 120kb bundle budgets, and structured comparison tables.",
								},
							],
						},
						{
							_type: "code",
							language: "json",
							code: '{"enableLlmsTxt": true}',
						},
						{
							_type: "block",
							style: "blockquote",
							children: [
								{
									_type: "span",
									text: "Structured, verifiable passages are 2x more likely to be cited.",
								},
							],
						},
					],
				},
				seo: {
					title: "Complete EmDash AIO Guide",
					description: "Learn how to optimize EmDash content for AI search engines.",
					image: null,
					canonical: null,
					noIndex: false,
				},
				aboutTopic: "EmDash AIO",
				updatedAt: new Date().toISOString(),
			},
			DEFAULT_SEO_SETTINGS,
			{ ...DEFAULT_AIO_SETTINGS, authorName: "Jane Doe", authorSameAs: ["https://github.com/jane"] },
			{ ...DEFAULT_SCHEMA_SETTINGS, entityName: "EmDash Labs" },
		);

		expect(result.score).toBeGreaterThanOrEqual(90);
		expect(result.grade).toBe("good");
		expect(result.errorCount).toBe(0);
		expect(result.checks.find((c) => c.id === "aio-intro-summary")?.severity).toBe("pass");
		expect(result.checks.find((c) => c.id === "aio-structured-blocks")?.severity).toBe("pass");
		expect(result.checks.find((c) => c.id === "aio-qa-headings")?.severity).toBe("pass");
		expect(result.checks.find((c) => c.id === "aio-data-citations")?.severity).toBe("pass");
	});

	it("evaluates Japanese AIO signals and extracts issue tags for weak entries", () => {
		const jaGood = analyzeEntryAio(
			{
				collection: "posts",
				slug: "emdash-aio-ja",
				data: {
					title: "EmDash AIO 対策ガイド",
					content: [
						{
							_type: "block",
							style: "normal",
							children: [
								{
									_type: "span",
									text: "EmDash AIO とは、生成AI検索エンジンに正確に引用されるための最適化手法です。結論として、冒頭の要約、箇条書きや表などの構造ブロック、2026年時点の具体的な数値データ（改善率40%・応答速度50ms・導入数100社）を組み合わせることで引用率を大幅に高められます。",
								},
							],
							markDefs: [
								{ _key: "l1", _type: "link", href: "/guide/seo" },
								{ _key: "l2", _type: "link", href: "https://schema.org" },
							],
						},
						{
							_type: "block",
							style: "h2",
							children: [{ _type: "span", text: "EmDash AIO とは" }],
						},
						{
							_type: "block",
							style: "normal",
							children: [
								{
									_type: "span",
									text: "llms.txt やクリーン Markdown 出力と構造化データを連携する仕組みです。",
								},
							],
						},
						{
							_type: "block",
							style: "h2",
							children: [{ _type: "span", text: "EmDash AIO 設定の方法" }],
						},
						{
							_type: "block",
							style: "normal",
							children: [
								{
									_type: "span",
									text: "管理画面の AI 対策タブから 3 ステップで有効化できます。",
								},
							],
						},
						{
							_type: "block",
							style: "normal",
							listItem: "bullet",
							children: [{ _type: "span", text: "llms.txt を公開する" }],
						},
						{
							_type: "table",
							rows: [
								{ cells: ["項目", "効果"] },
								{ cells: ["llms.txt", "巡回効率 2倍"] },
							],
						},
					],
				},
				seo: {
					title: "EmDash AIO 対策ガイド",
					description: "日本語サイト向けの EmDash AIO 対策を解説します。",
					image: null,
					canonical: null,
					noIndex: false,
				},
				aboutTopic: "EmDash AIO",
				updatedAt: new Date().toISOString(),
			},
			DEFAULT_SEO_SETTINGS,
			{ ...DEFAULT_AIO_SETTINGS, authorName: "山田太郎" },
			{ ...DEFAULT_SCHEMA_SETTINGS, entityName: "EmDash Japan" },
		);

		expect(jaGood.score).toBeGreaterThanOrEqual(85);
		expect(jaGood.grade).toBe("good");
		expect(jaGood.checks.find((c) => c.id === "aio-intro-summary")?.severity).toBe("pass");
		expect(jaGood.checks.find((c) => c.id === "aio-structured-blocks")?.severity).toBe("pass");
		expect(jaGood.checks.find((c) => c.id === "aio-qa-headings")?.severity).toBe("pass");
		expect(jaGood.checks.find((c) => c.id === "aio-data-citations")?.severity).toBe("pass");

		const weak = analyzeEntryAio({
			collection: "posts",
			slug: "weak",
			data: { title: "Memo", content: "短いメモです。" },
		});
		expect(weak.score).toBeLessThan(55);
		const tags = extractAioIssueTags(weak);
		expect(tags.en).toContain("No Q&A headings");
		expect(tags.ja).toContain("Q&A見出しなし");
		expect(tags.en).toContain("No data/quotes");
		expect(tags.ja).toContain("定量データなし");
	});

	it("generates llms.txt excluding noindex and draft entries and respecting maxEntries", () => {
		const llms = generateLlmsTxt({
			siteName: "EmDash Docs",
			siteUrl: "https://docs.example.com",
			summary: "Official documentation for EmDash CMS.",
			maxEntries: 2,
			entries: [
				{
					collection: "posts",
					title: "Getting Started",
					url: "https://docs.example.com/posts/getting-started",
					description: "Quick start guide.",
					status: "published",
					noIndex: false,
				},
				{
					collection: "posts",
					title: "Secret NoIndex Post",
					url: "https://docs.example.com/posts/secret",
					description: "Should be excluded.",
					status: "published",
					noIndex: true,
				},
				{
					collection: "posts",
					title: "Unpublished Draft",
					url: "https://docs.example.com/posts/draft",
					description: "Should also be excluded.",
					status: "draft",
					noIndex: false,
				},
				{
					collection: "guides",
					title: "SEO Best Practices",
					url: "https://docs.example.com/guides/seo",
					description: "Optimize for search and AI.",
					status: "published",
					noIndex: false,
				},
				{
					collection: "guides",
					title: "Third Published Entry (Trimmed by maxEntries)",
					url: "https://docs.example.com/guides/trimmed",
					status: "published",
					noIndex: false,
				},
			],
		});

		expect(llms).toContain("# EmDash Docs");
		expect(llms).toContain("> Official documentation for EmDash CMS.");
		expect(llms).toContain("## Posts");
		expect(llms).toContain("- [Getting Started](https://docs.example.com/posts/getting-started): Quick start guide.");
		expect(llms).toContain("## Guides");
		expect(llms).toContain("- [SEO Best Practices](https://docs.example.com/guides/seo): Optimize for search and AI.");
		expect(llms).not.toContain("Secret NoIndex Post");
		expect(llms).not.toContain("Unpublished Draft");
		expect(llms).not.toContain("Third Published Entry");
	});

	it("converts Portable Text entry to clean Markdown with YAML frontmatter", () => {
		const md = entryToCleanMarkdown(
			{
				collection: "posts",
				slug: "clean-md-test",
				publishedAt: "2026-01-10T00:00:00Z",
				updatedAt: "2026-02-15T00:00:00Z",
				aboutTopic: "Markdown Export",
				seo: {
					title: "Clean Markdown Export",
					description: "YAML frontmatter and Portable Text conversion.",
					image: null,
					canonical: null,
					noIndex: false,
				},
				data: {
					title: "Clean Markdown Export",
					content: [
						{
							_type: "block",
							style: "h2",
							children: [{ _type: "span", text: "Overview" }],
						},
						{
							_type: "block",
							style: "normal",
							children: [
								{ _type: "span", text: "Visit " },
								{ _type: "span", text: "EmDash", marks: ["strong", "lnk1"] },
							],
							markDefs: [{ _key: "lnk1", _type: "link", href: "https://example.com" }],
						},
						{
							_type: "block",
							style: "normal",
							listItem: "bullet",
							children: [{ _type: "span", text: "Bullet item" }],
						},
						{
							_type: "code",
							language: "ts",
							code: "export const ok = true;",
						},
						{
							_type: "table",
							rows: [
								{ cells: ["Col A", "Col B"] },
								{ cells: ["Val 1", "Val 2"] },
							],
						},
					],
				},
			},
			"https://example.com",
		);

		expect(md).toContain("---\ntitle: \"Clean Markdown Export\"");
		expect(md).toContain('url: "https://example.com/posts/clean-md-test"');
		expect(md).toContain('datePublished: "2026-01-10T00:00:00Z"');
		expect(md).toContain('dateModified: "2026-02-15T00:00:00Z"');
		expect(md).toContain('about: "Markdown Export"');
		expect(md).toContain("# Clean Markdown Export");
		expect(md).toContain("## Overview");
		expect(md).toContain("Visit [**EmDash**](https://example.com)");
		expect(md).toContain("- Bullet item");
		expect(md).toContain("```ts\nexport const ok = true;\n```");
		expect(md).toContain("| Col A | Col B |\n| --- | --- |\n| Val 1 | Val 2 |");
	});
});

describe("SEO Toolkit sandbox integration", () => {
	it("registers manifest surfaces, capabilities, and MCP tools", async () => {
		host = await createPluginTestHost();
		expect(host.manifest.id).toBe("seo-toolkit");
		expect(new Set(host.manifest.capabilities)).toEqual(
			new Set(["schema:read", "content:read", "hooks.content-policy:register"]),
		);
		expect(host.manifest.allowedHosts).toEqual([]);
		expect(
			(host.manifest.mcp?.tools ?? []).map((tool) => tool.name).sort(),
		).toEqual([
			"analyzeContentAio",
			"analyzeContentSeo",
			"getLlmsTxtPreview",
			"getSeoAuditReport",
			"runSiteSeoAudit",
			"suggestSeoMetadata",
		]);
	});

	it("renders admin pages, saves settings, and returns localized Block Kit UI", async () => {
		host = await createPluginTestHost();

		const auditRes = (await host.invokeRoute(
			"admin",
			{ type: "page_load", page: "/audit" },
			{ ui: { locale: "ja", direction: "ltr", surface: "admin-page" } },
		)) as { blocks: Array<{ type: string; text?: string }> };
		expect(auditRes.blocks.some((b) => b.type === "header" && b.text?.includes("SEO 診断"))).toBe(
			true,
		);

		const saveRes = (await host.invokeRoute("admin", {
			type: "form_submit",
			action_id: "save_seo_settings",
			values: {
				titleMinLength: 30,
				titleMaxLength: 55,
				descriptionMinLength: 80,
				descriptionMaxLength: 155,
				minWordCount: 400,
				minCjkCharCount: 800,
				titleSuffix: "| Demo",
				autoAuditOnSave: true,
				weeklyAuditCron: false,
				enforcePublishGate: true,
				publishMinScore: 70,
				requireMetaDescriptionOnPublish: true,
			},
		})) as { toast?: { type: string } };
		expect(saveRes.toast?.type).toBe("success");

		const widgetRes = (await host.invokeRoute("admin", {
			type: "widget_load",
			widget: "seo-overview",
		})) as { blocks: unknown[] };
		expect(Array.isArray(widgetRes.blocks)).toBe(true);
		expect(widgetRes.blocks.length).toBeGreaterThan(0);
	});

	it("emits JSON-LD and meta contributions through page:metadata hook", async () => {
		host = await createPluginTestHost();
		const result = (await host.invokeHook("page:metadata", {
			page: {
				url: "https://example.com/posts/hello",
				path: "/posts/hello",
				locale: "en",
				kind: "content",
				pageType: "post",
				title: "Hello World",
				pageTitle: "Hello World",
				description: "First post",
				canonical: "https://example.com/posts/hello",
				image: null,
				content: { collection: "posts", id: "p1", slug: "hello" },
			},
		})) as Array<{ kind: string }>;

		expect(Array.isArray(result)).toBe(true);
		expect(result.some((item) => item.kind === "jsonld")).toBe(true);
		expect(result.some((item) => item.kind === "meta")).toBe(true);
	});

	it("enforces pre-publish SEO quality gate only when enabled", async () => {
		host = await createPluginTestHost();

		const poorEvent = {
			collection: "posts",
			origin: "api",
			content: {
				id: "draft-1",
				slug: "x",
				data: { title: "Hi", content: "Too short" },
			},
		};

		// Disabled by default -> allows publishing
		const allowed = await host.invokeHook("content:beforePublish", poorEvent);
		expect(allowed).toBeUndefined();

		// Enable gate via settings form -> cancels poor entry
		await host.invokeRoute("admin", {
			type: "form_submit",
			action_id: "save_seo_settings",
			values: {
				...DEFAULT_SEO_SETTINGS,
				enforcePublishGate: true,
				publishMinScore: 65,
			},
		});

		const rejected = (await host.invokeHook("content:beforePublish", poorEvent)) as {
			cancel?: boolean;
			reason?: string;
		};
		expect(rejected?.cancel).toBe(true);
		expect(rejected?.reason).toContain("SEO Toolkit");
	});

	it("runs site-wide audit, analyze, report, and suggest routes against seeded content", async () => {
		host = await createPluginTestHost();
		await host.createCollection({
			slug: "posts",
			label: "Posts",
			hasSeo: true,
			routable: true,
			fields: [
				{ slug: "title", label: "Title", type: "string", required: true },
				{ slug: "body", label: "Body", type: "text" },
			],
		});
		await host.seedContent("posts", [
			{
				id: "post-good",
				slug: "emdash-seo-best-practices",
				status: "published",
				title: "EmDash SEO Best Practices for High-Traffic Blogs",
				body:
					"## Why SEO Matters\n\n" +
					"EmDash makes content management fast and structured. ".repeat(40),
			},
			{
				id: "post-thin",
				slug: "wip",
				status: "draft",
				title: "EmDash SEO Best Practices for High-Traffic Blogs",
				body: "Short draft.",
			},
		]);

		const auditRes = (await host.invokeRoute("api/audit", {})) as {
			ok: boolean;
			summary: { totalEntries: number; duplicateTitleCount: number };
		};
		expect(auditRes.ok).toBe(true);
		expect(auditRes.summary.totalEntries).toBe(2);
		expect(auditRes.summary.duplicateTitleCount).toBe(2);

		const reportRes = (await host.invokeRoute("api/report", { grade: "all" })) as {
			ok: boolean;
			items: Array<{ entryId: string; slug: string | null }>;
		};
		expect(reportRes.ok).toBe(true);
		expect(reportRes.items).toHaveLength(2);

		const targetEntry = reportRes.items[reportRes.items.length - 1];
		expect(targetEntry).toBeDefined();

		const analyzeRes = (await host.invokeRoute("api/analyze", {
			collection: "posts",
			id: targetEntry!.entryId,
			focusKeyword: "EmDash",
		})) as { ok: boolean; analysis: { score: number } };
		expect(analyzeRes.ok).toBe(true);
		expect(analyzeRes.analysis.score).toBeGreaterThan(0);

		const suggestRes = (await host.invokeRoute("api/suggest", {
			collection: "posts",
			id: targetEntry!.entryId,
		})) as { ok: boolean; suggestion: { suggestedTitle: string; suggestedDescription: string } };
		expect(suggestRes.ok).toBe(true);
		expect(suggestRes.suggestion.suggestedTitle).toContain("EmDash SEO");
		expect(suggestRes.suggestion.suggestedDescription.length).toBeGreaterThan(20);
	});

	it("renders AIO admin page, saves AIO settings, and serves llms & AIO API routes", async () => {
		runtimeHost = await createPluginRuntimeTestHost();
		await runtimeHost.fixtures.collection({
			slug: "posts",
			label: "Posts",
			hasSeo: true,
			routable: true,
			fields: [
				{ slug: "title", label: "Title", type: "string", required: true },
				{ slug: "body", label: "Body", type: "text" },
			],
		});
		await runtimeHost.fixtures.collection({
			slug: "internal_notes",
			label: "Internal Notes",
			hasSeo: false,
			routable: false,
			fields: [
				{ slug: "title", label: "Title", type: "string", required: true },
				{ slug: "body", label: "Body", type: "text" },
			],
		});
		const published = await runtimeHost.fixtures.content("posts", {
			slug: "aio-ready-post",
			status: "published",
			data: {
				title: "EmDash AIO Optimization Guide",
				body:
					"EmDash AIO is a concise framework that improves AI citations by 30% in 2026.\n\n" +
					"## What is EmDash AIO?\n\nIt publishes llms.txt and clean Markdown.\n\n" +
					"- Bullet one\n- Bullet two",
			},
		});
		const draftEntry = await runtimeHost.fixtures.content("posts", {
			slug: "secret-draft",
			status: "draft",
			data: {
				title: "Unpublished Draft Entry",
				body: "Should not appear in llms.txt.",
			},
		});
		const internalNote = await runtimeHost.fixtures.content("internal_notes", {
			slug: "private-memo",
			status: "published",
			data: {
				title: "Internal Only Memo",
				body: "Should never be exposed via public markdown route.",
			},
		});

		// 0. Public llms & markdown routes are disabled (opt-in) by default
		const defaultLlmsRes = (await runtimeHost.transport.invokeRoute("llms", undefined, {
			method: "GET",
		})) as { status?: number };
		expect(defaultLlmsRes.status).toBe(404);

		const defaultMdRes = (await runtimeHost.transport.invokeRoute(
			"markdown",
			{ collection: "posts", id: published.id },
			{ method: "GET" },
		)) as { status?: number };
		expect(defaultMdRes.status).toBe(404);

		// 1. Navigate to AIO admin page
		const aioPage = (await runtimeHost.transport.invokeRoute(
			"admin",
			{ type: "block_action", action_id: "nav_aio" },
			{ ui: { locale: "ja", direction: "ltr", surface: "admin-page" } },
		)) as { blocks: Array<{ type: string; text?: string }> };
		expect(aioPage.blocks.some((b) => b.type === "header" && b.text?.includes("AI"))).toBe(true);

		// 2. Save AIO settings
		const saveAio = (await runtimeHost.transport.invokeRoute(
			"admin",
			{
				type: "form_submit",
				action_id: "save_aio_settings",
				values: {
					enableLlmsTxt: true,
					enableMarkdownEndpoint: true,
					llmsSiteSummary: "Curated EmDash knowledge base.",
					llmsMaxEntries: 25,
					enableSpeakable: true,
					speakableSelectors: "h1, article p:first-of-type",
					nlwebUrl: "https://example.com/nlweb",
					authorName: "Alice",
					authorUrl: "https://example.com/alice",
					authorJobTitle: "Editor",
					authorSameAs: "https://github.com/alice",
				},
			},
			{ ui: { locale: "ja", direction: "ltr", surface: "admin-page" } },
		)) as { toast?: { type: string } };
		expect(saveAio.toast?.type).toBe("success");

		// 3. Public llms raw route (serves llms.txt)
		const llmsRes = (await runtimeHost.transport.invokeRoute("llms", undefined, {
			method: "GET",
		})) as {
			status?: number;
			headers?: Record<string, string>;
			body?: { kind?: string; value?: string } | string;
		};
		const llmsText =
			typeof llmsRes === "string"
				? llmsRes
				: typeof llmsRes.body === "string"
					? llmsRes.body
					: (llmsRes.body?.value ?? "");
		expect(llmsText).toContain("Curated EmDash knowledge base.");
		expect(llmsText).toContain("EmDash AIO Optimization Guide");
		expect(llmsText).not.toContain("Unpublished Draft Entry");

		// 4. Private api/aio/analyze route
		const aioAnalyze = (await runtimeHost.transport.invokeRoute("api/aio/analyze", {
			collection: "posts",
			id: published.id,
			aboutTopic: "EmDash AIO",
		})) as {
			ok: boolean;
			aio: { score: number; grade: string; checks: Array<{ id: string }> };
			issueTags: { en: string[]; ja: string[] };
		};
		expect(aioAnalyze.ok).toBe(true);
		expect(aioAnalyze.aio.score).toBeGreaterThan(0);
		expect(aioAnalyze.aio.checks).toHaveLength(8);
		expect(Array.isArray(aioAnalyze.issueTags.en)).toBe(true);
		expect(Array.isArray(aioAnalyze.issueTags.ja)).toBe(true);

		// 5. Private api/aio/llms-preview route (with entry markdown)
		const llmsPreview = (await runtimeHost.transport.invokeRoute("api/aio/llms-preview", {
			maxEntries: 10,
			collection: "posts",
			id: published.id,
		})) as {
			ok: boolean;
			enabled: boolean;
			markdownEnabled: boolean;
			llmsTxt: string;
			markdown?: string;
		};
		expect(llmsPreview.ok).toBe(true);
		expect(llmsPreview.enabled).toBe(true);
		expect(llmsPreview.markdownEnabled).toBe(true);
		expect(llmsPreview.llmsTxt).toContain("EmDash AIO Optimization Guide");
		expect(llmsPreview.llmsTxt).not.toContain("Unpublished Draft Entry");
		expect(llmsPreview.markdown).toContain('title: "EmDash AIO Optimization Guide"');
		expect(llmsPreview.markdown).toContain("## What is EmDash AIO?");

		// 6. Public markdown route serves published SEO-enabled entry and blocks drafts & non-SEO collections
		const allowedMdRes = (await runtimeHost.transport.invokeRoute(
			"markdown",
			{ collection: "posts", id: published.id },
			{ method: "GET" },
		)) as { status?: number; body?: { kind?: string; value?: string } | string };
		expect(allowedMdRes.status).toBe(200);
		const allowedMdText =
			typeof allowedMdRes.body === "string" ? allowedMdRes.body : (allowedMdRes.body?.value ?? "");
		expect(allowedMdText).toContain("EmDash AIO Optimization Guide");

		const draftMdRes = (await runtimeHost.transport.invokeRoute(
			"markdown",
			{ collection: "posts", id: draftEntry.id },
			{ method: "GET" },
		)) as { status?: number };
		expect(draftMdRes.status).toBe(404);

		const internalMdRes = (await runtimeHost.transport.invokeRoute(
			"markdown",
			{ collection: "internal_notes", id: internalNote.id },
			{ method: "GET" },
		)) as { status?: number };
		expect(internalMdRes.status).toBe(404);
	});
});
