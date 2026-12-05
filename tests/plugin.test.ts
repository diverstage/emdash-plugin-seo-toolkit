import { afterEach, describe, expect, it } from "vitest";
import { createPluginTestHost, type PluginTestHost } from "@emdash-cms/plugin-test";
import { analyzeEntrySeo, suggestSeoMetadata } from "../src/analyzer.js";
import { buildPageMetadataContributions } from "../src/structured-data.js";
import { DEFAULT_SCHEMA_SETTINGS, DEFAULT_SEO_SETTINGS } from "../src/types.js";

let host: PluginTestHost | undefined;

afterEach(async () => {
	await host?.dispose();
	host = undefined;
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
			"analyzeContentSeo",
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
});
