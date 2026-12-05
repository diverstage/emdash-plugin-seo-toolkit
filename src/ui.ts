import type { Block, BlockResponse } from "@emdash-cms/blocks/server";
import type { PluginContext } from "emdash/plugin";
import { analyzeEntrySeo, applyTitleTemplate, suggestSeoMetadata } from "./analyzer.js";
import { detectUiLang, t, type UiLang } from "./i18n.js";
import {
	getCachedSummary,
	getEntrySeoMeta,
	getSchemaSettings,
	getSeoSettings,
} from "./storage.js";
import type {
	ContentSchemaType,
	SeoCheckResult,
	SeoGrade,
	StoredAuditRecord,
	TitlePreset,
} from "./types.js";
import { TITLE_PRESET_TEMPLATES } from "./types.js";

function gradeLabel(lang: UiLang, grade: SeoGrade): string {
	if (grade === "good") return t(lang, "gradeGood");
	if (grade === "needs-work") return t(lang, "gradeNeedsWork");
	return t(lang, "gradePoor");
}

function buildTopNav(lang: UiLang, active: "audit" | "schema" | "settings" | "guide"): Block[] {
	return [
		{
			type: "actions",
			elements: [
				{
					type: "button",
					label: lang === "ja" ? "SEO 診断" : "SEO Check",
					action_id: "nav_audit",
					style: active === "audit" ? "primary" : "secondary",
				},
				{
					type: "button",
					label: lang === "ja" ? "構造化データ" : "Structured Data",
					action_id: "nav_schema",
					style: active === "schema" ? "primary" : "secondary",
				},
				{
					type: "button",
					label: lang === "ja" ? "設定" : "Settings",
					action_id: "nav_settings",
					style: active === "settings" ? "primary" : "secondary",
				},
				{
					type: "button",
					label: lang === "ja" ? "使い方ガイド" : "Guide",
					action_id: "nav_guide",
					style: active === "guide" ? "primary" : "secondary",
				},
			],
		},
		{ type: "divider" },
	];
}

function formatCheckLine(check: SeoCheckResult, lang: UiLang): string {
	const badge =
		check.severity === "pass"
			? "[OK]"
			: check.severity === "error"
				? "[NG]"
				: check.severity === "warning"
					? "[注意]"
					: "[情報]";
	const scorePart = check.weight > 0 ? `(${check.earned}/${check.weight}点)` : "";
	const detail = lang === "ja" && check.detailJa ? check.detailJa : check.detail;
	const rec = lang === "ja" && check.recommendationJa ? check.recommendationJa : check.recommendation;
	return `${badge}${scorePart} ${detail}${rec ? `\n  → ${rec}` : ""}`;
}

function formatIssueSummary(rec: StoredAuditRecord, lang: UiLang): string {
	const tags = lang === "ja" ? [...(rec.issueTagsJa ?? [])] : [...(rec.issueTagsEn ?? [])];
	if (rec.duplicateTitle) {
		tags.push(lang === "ja" ? "タイトル重複" : "Duplicate title");
	}
	if (tags.length > 0) {
		return tags.slice(0, 4).join(" / ");
	}

	const fallback: string[] = [];
	if (rec.missingDescription) fallback.push(lang === "ja" ? "メタ説明なし" : "No meta desc");
	if (rec.missingAltCount > 0) {
		fallback.push(
			lang === "ja" ? `画像alt漏れ(${rec.missingAltCount})` : `Missing alt(${rec.missingAltCount})`,
		);
	}
	if (fallback.length > 0) return fallback.join(" / ");
	if (rec.errorCount > 0 || rec.warningCount > 0) {
		return `${rec.errorCount}E / ${rec.warningCount}W`;
	}
	return lang === "ja" ? "問題なし" : "Clean";
}

export async function renderAuditPage(
	ctx: PluginContext,
	locale: string | null | undefined,
	filter: "all" | "needs-work" | "poor" = "all",
	toast?: BlockResponse["toast"],
	inspectTarget?: { collection: string; entryId: string } | null,
): Promise<BlockResponse> {
	const lang = detectUiLang(locale);
	const summary = await getCachedSummary(ctx);

	const blocks: Block[] = [
		...buildTopNav(lang, "audit"),
		{ type: "header", text: t(lang, "auditTitle") },
		{
			type: "section",
			text: t(lang, "auditSubtitle"),
			accessory: {
				type: "button",
				label: t(lang, "runAudit"),
				action_id: "run_site_audit",
				style: "primary",
			},
		},
	];

	// Inline entry inspection card when user clicked "Details" on a row
	if (inspectTarget && ctx.content) {
		try {
			const entry = await ctx.content.get(inspectTarget.collection, inspectTarget.entryId);
			if (entry) {
				const settings = await getSeoSettings(ctx);
				const schema = ctx.schema ? await ctx.schema.getCollection(inspectTarget.collection) : null;
				const meta = await getEntrySeoMeta(ctx, inspectTarget.collection, inspectTarget.entryId);
				const analyzable = {
					id: entry.id,
					collection: inspectTarget.collection,
					slug: entry.slug,
					status: entry.status,
					locale: entry.locale,
					data: entry.data,
					seo: entry.seo,
					titleField: schema?.titleField ?? null,
					focusKeyword: meta?.focusKeyword ?? "",
					siteName: ctx.site.name,
				};
				const analysis = analyzeEntrySeo(analyzable, settings);
				const suggestion = suggestSeoMetadata(analyzable, settings);

				blocks.push({
					type: "banner",
					variant: analysis.grade === "poor" ? "error" : analysis.grade === "needs-work" ? "alert" : "default",
					title:
						lang === "ja"
							? `詳細診断: ${analysis.effectiveTitle || entry.id}（スコア ${analysis.score} / 100・${gradeLabel(lang, analysis.grade)}）`
							: `Detailed Check: ${analysis.effectiveTitle || entry.id} (Score ${analysis.score} / 100)`,
					description:
						lang === "ja"
							? `コレクション: ${inspectTarget.collection} / エラー ${analysis.errorCount}件 / 注意 ${analysis.warningCount}件`
							: `Collection: ${inspectTarget.collection} / ${analysis.errorCount} errors / ${analysis.warningCount} warnings`,
				});
				blocks.push({
					type: "code",
					language: "bash",
					code: analysis.checks.map((c) => formatCheckLine(c, lang)).join("\n"),
				});
				blocks.push({
					type: "fields",
					fields: [
						{
							label: lang === "ja" ? "おすすめ SEO タイトル案" : "Suggested SEO Title",
							value: suggestion.suggestedTitle || "-",
						},
						{
							label: lang === "ja" ? "おすすめメタ説明案" : "Suggested Meta Description",
							value: suggestion.suggestedDescription || "-",
						},
					],
				});
				blocks.push({
					type: "actions",
					elements: [
						{
							type: "link",
							label: t(lang, "editLink"),
							target: {
								kind: "content",
								collection: inspectTarget.collection,
								id: entry.id,
								...(entry.locale ? { locale: entry.locale } : {}),
							},
							appearance: "primary",
						},
						{
							type: "button",
							label: lang === "ja" ? "詳細を閉じる" : "Close Details",
							action_id: "close_inspect",
							style: "secondary",
						},
					],
				});
				blocks.push({ type: "divider" });
			}
		} catch (err) {
			ctx.log.warn("Failed to inspect entry", {
				collection: inspectTarget.collection,
				entryId: inspectTarget.entryId,
				error: err instanceof Error ? err.message : String(err),
			});
		}
	}

	if (!summary || summary.totalEntries === 0) {
		blocks.push({
			type: "empty",
			title: t(lang, "emptyAuditTitle"),
			description: t(lang, "emptyAuditDesc"),
			actions: [
				{
					type: "button",
					label: t(lang, "runAudit"),
					action_id: "run_site_audit",
					style: "primary",
				},
			],
		});
		return toast ? { blocks, toast } : { blocks };
	}

	blocks.push({
		type: "stats",
		items: [
			{
				label: t(lang, "avgScore"),
				value: `${summary.averageScore} / 100`,
				trend: summary.averageScore >= 80 ? "up" : summary.averageScore >= 50 ? "neutral" : "down",
			},
			{
				label: t(lang, "totalEntries"),
				value: String(summary.totalEntries),
				description: `${gradeLabel(lang, "good")}: ${summary.goodCount} / ${gradeLabel(lang, "needs-work")}: ${summary.needsWorkCount} / ${gradeLabel(lang, "poor")}: ${summary.poorCount}`,
			},
			{
				label: t(lang, "missingDesc"),
				value: String(summary.missingDescriptionCount),
			},
			{
				label: t(lang, "duplicateTitles"),
				value: String(summary.duplicateTitleCount),
			},
		],
	});

	blocks.push({
		type: "meter",
		label: t(lang, "healthMeter"),
		value: summary.averageScore,
		custom_value: `${summary.averageScore}%`,
	});

	blocks.push({
		type: "actions",
		elements: [
			{
				type: "button",
				label: t(lang, "filterAll"),
				action_id: "filter_all",
				style: filter === "all" ? "primary" : "secondary",
			},
			{
				type: "button",
				label: t(lang, "filterNeedsWork"),
				action_id: "filter_needs_work",
				style: filter === "needs-work" ? "primary" : "secondary",
			},
			{
				type: "button",
				label: t(lang, "filterPoor"),
				action_id: "filter_poor",
				style: filter === "poor" ? "primary" : "secondary",
			},
		],
	});

	let records: StoredAuditRecord[] = [];
	if (ctx.storage.audits) {
		const where =
			filter === "poor"
				? { grade: "poor" }
				: filter === "needs-work"
					? { grade: { in: ["needs-work", "poor"] } }
					: undefined;
		const res = await ctx.storage.audits.query({
			where,
			orderBy: { score: "asc" },
			limit: 50,
		});
		records = res.items.map((item) => item.data as StoredAuditRecord);
	}

	blocks.push({
		type: "table",
		columns: [
			{ key: "title", label: t(lang, "colTitle") },
			{ key: "collection", label: t(lang, "colCollection"), format: "badge" },
			{ key: "score", label: t(lang, "colScore"), format: "number" },
			{ key: "grade", label: t(lang, "colGrade"), format: "badge" },
			{ key: "issues", label: t(lang, "colIssues") },
			{ key: "inspect", label: t(lang, "colAction"), format: "element" },
		],
		rows: records.map((rec) => ({
			title: rec.title,
			collection: rec.collection,
			score: rec.score,
			grade: gradeLabel(lang, rec.grade),
			issues: formatIssueSummary(rec, lang),
			inspect: {
				type: "button",
				label: t(lang, "inspectBtn"),
				action_id: "inspect_entry",
				value: `${rec.collection}:${rec.entryId}`,
				style: "secondary",
			},
		})),
		page_action_id: "audit_table_page",
		empty_text: lang === "ja" ? "該当するページはありません。" : "No matching entries.",
	});

	return toast ? { blocks, toast } : { blocks };
}

export async function renderSchemaPage(
	ctx: PluginContext,
	locale: string | null | undefined,
	toast?: BlockResponse["toast"],
): Promise<BlockResponse> {
	const lang = detectUiLang(locale);
	const settings = await getSchemaSettings(ctx);

	const blocks: Block[] = [
		...buildTopNav(lang, "schema"),
		{ type: "header", text: t(lang, "schemaTitle") },
		{ type: "context", text: t(lang, "schemaSubtitle") },
		{
			type: "banner",
			variant: "default",
			title: lang === "ja" ? "ブラウザタブのタイトル（<title>）について" : "About the browser page title (<title>)",
			description:
				lang === "ja"
					? "ここでは検索エンジン向けの構造化データ（JSON-LD）と SNS シェア時の表示を設定します。ブラウザタブや検索結果に表示されるページタイトル自体は、EmDash 本体の「設定」や各記事の「SEO」欄で管理されます。"
					: "These settings control structured data (JSON-LD) for search engines and social media cards. The page <title> itself is managed in EmDash Site Settings and each entry's SEO panel.",
		},
		{
			type: "form",
			block_id: "schema_settings_form",
			fields: [
				{
					type: "toggle",
					action_id: "enableOrganizationSchema",
					label: lang === "ja" ? "Organization / Person JSON-LD を出力" : "Emit Organization / Person JSON-LD",
					initial_value: settings.enableOrganizationSchema,
				},
				{
					type: "select",
					action_id: "entityType",
					label: lang === "ja" ? "サイト運営主体タイプ" : "Publisher Entity Type",
					initial_value: settings.entityType,
					options: [
						{ label: "Organization", value: "Organization" },
						{ label: "Person", value: "Person" },
					],
				},
				{
					type: "text_input",
					action_id: "entityName",
					label:
						lang === "ja"
							? "組織名 / 個人名（JSON-LD 用・空欄時は EmDash サイト名を使用）"
							: "Organization / Person Name (JSON-LD only; defaults to site name)",
					initial_value: settings.entityName,
				},
				{
					type: "text_input",
					action_id: "entityUrl",
					label: lang === "ja" ? "サイト URL（例: https://example.com）" : "Canonical Site URL (e.g. https://example.com)",
					initial_value: settings.entityUrl,
				},
				{
					type: "text_input",
					action_id: "logoUrl",
					label: lang === "ja" ? "ロゴ画像 URL（相対パスまたは HTTPS URL）" : "Logo Image URL (root-relative or HTTPS URL)",
					initial_value: settings.logoUrl,
				},
				{
					type: "text_input",
					action_id: "sameAs",
					label: lang === "ja" ? "公式 SNS プロフィール URL（カンマ区切り）" : "Social Profile URLs (comma-separated sameAs)",
					initial_value: settings.sameAs.join(", "),
				},
				{
					type: "toggle",
					action_id: "enableWebSiteSchema",
					label: lang === "ja" ? "WebSite JSON-LD を統合グラフに含める" : "Include WebSite node in unified JSON-LD @graph",
					initial_value: settings.enableWebSiteSchema,
				},
				{
					type: "text_input",
					action_id: "searchUrlTemplate",
					label: lang === "ja" ? "サイト内検索 URL テンプレート（任意: https://example.com/search?q={search_term_string}）" : "SearchAction URL Template (optional)",
					initial_value: settings.searchUrlTemplate,
				},
				{
					type: "toggle",
					action_id: "enableBreadcrumbs",
					label: lang === "ja" ? "BreadcrumbList（パンくずリスト）JSON-LD を出力" : "Emit BreadcrumbList JSON-LD",
					initial_value: settings.enableBreadcrumbs,
				},
				{
					type: "text_input",
					action_id: "homeBreadcrumbLabel",
					label: lang === "ja" ? "パンくず先頭ラベル" : "Home Breadcrumb Label",
					initial_value: settings.homeBreadcrumbLabel,
				},
				{
					type: "toggle",
					action_id: "enableFaqSchema",
					label: lang === "ja" ? "Q&A 見出しから FAQPage JSON-LD を自動出力" : "Auto-emit FAQPage JSON-LD from Q&A Headings",
					initial_value: settings.enableFaqSchema,
				},
				{
					type: "select",
					action_id: "twitterCard",
					label: lang === "ja" ? "Twitter / X カード種別" : "Twitter / X Card Type",
					initial_value: settings.twitterCard,
					options: [
						{ label: "summary_large_image", value: "summary_large_image" },
						{ label: "summary", value: "summary" },
						{ label: lang === "ja" ? "出力しない" : "Disabled", value: "none" },
					],
				},
				{
					type: "text_input",
					action_id: "twitterSite",
					label: lang === "ja" ? "Twitter / X アカウント（例: @example）" : "Twitter / X Handle (e.g. @example)",
					initial_value: settings.twitterSite,
				},
				{
					type: "text_input",
					action_id: "defaultRobots",
					label: lang === "ja" ? "デフォルト robots ディレクティブ（任意: index, follow）" : "Default Robots Directive (optional, e.g. index, follow)",
					initial_value: settings.defaultRobots,
				},
			],
			submit: {
				action_id: "save_schema_settings",
				label: t(lang, "save"),
			},
		},
	];

	return toast ? { blocks, toast } : { blocks };
}

export async function renderSettingsPage(
	ctx: PluginContext,
	locale: string | null | undefined,
	toast?: BlockResponse["toast"],
): Promise<BlockResponse> {
	const lang = detectUiLang(locale);
	const settings = await getSeoSettings(ctx);
	const schemaSettings = await getSchemaSettings(ctx);

	const siteNameForPreview = schemaSettings.entityName || ctx.site.name || (lang === "ja" ? "サンプルサイト" : "My Site");
	const sampleTitle = lang === "ja" ? "EmDashの導入ガイド" : "Getting Started with EmDash";
	const sampleDesc =
		lang === "ja" ? "EmDashの基本設定と運用ポイントを解説します" : "Learn how to set up and run EmDash";
	const activeTemplate =
		settings.titlePreset !== "custom"
			? TITLE_PRESET_TEMPLATES[settings.titlePreset]
			: settings.titleTemplate;
	const previewOutput = applyTitleTemplate(activeTemplate, {
		title: sampleTitle,
		siteName: siteNameForPreview,
		description: sampleDesc,
	});

	const availableCollections = ctx.schema
		? (await ctx.schema.listCollections()).filter((c) => !c.hidden)
		: [];
	const defaultSelectedCollections =
		settings.targetCollections.length > 0
			? settings.targetCollections
			: availableCollections.filter((c) => c.hasSeo).map((c) => c.slug);

	const presetOptions: Array<{ label: string; value: TitlePreset }> =
		lang === "ja"
			? [
					{ label: "ページタイトル | サイト名（おすすめ）", value: "title_site" },
					{ label: "ページタイトル - サイト名", value: "title_dash_site" },
					{ label: "ページタイトル | 説明文", value: "title_desc" },
					{ label: "ページタイトル | サイト名 | 説明文", value: "title_site_desc" },
					{ label: "ページタイトルのみ", value: "title_only" },
					{ label: "カスタム（自由入力）", value: "custom" },
				]
			: [
					{ label: "Page Title | Site Name (Recommended)", value: "title_site" },
					{ label: "Page Title - Site Name", value: "title_dash_site" },
					{ label: "Page Title | Description", value: "title_desc" },
					{ label: "Page Title | Site Name | Description", value: "title_site_desc" },
					{ label: "Page Title only", value: "title_only" },
					{ label: "Custom (free text)", value: "custom" },
				];

	const previewFor = (template: string) =>
		applyTitleTemplate(template, {
			title: sampleTitle,
			siteName: siteNameForPreview,
			description: sampleDesc,
		}) || sampleTitle;

	const titleFormFields: Array<Record<string, unknown>> = [
		{
			type: "select",
			action_id: "titlePreset",
			label:
				lang === "ja"
					? "SNS タイトルの表示形式（og:title / twitter:title・おすすめタイトル提案に反映）"
					: "Social Title Format (applied to og:title, twitter:title & suggestions)",
			initial_value: settings.titlePreset,
			options: presetOptions,
		},
		...(
			[
				"title_site",
				"title_dash_site",
				"title_desc",
				"title_site_desc",
				"title_only",
			] as const
		).map((presetKey) => ({
			type: "text_input",
			action_id: `_preview_${presetKey}`,
			label: lang === "ja" ? "出力イメージ（リアルタイムプレビュー）" : "Output Preview (Live)",
			initial_value: previewFor(TITLE_PRESET_TEMPLATES[presetKey]),
			condition: { field: "titlePreset", eq: presetKey },
		})),
		{
			type: "text_input",
			action_id: "_copyHelper",
			label:
				lang === "ja"
					? "コピペ用変数（必要な変数をコピーして下の入力欄に貼り付けてください）"
					: "Copyable Placeholders (copy and paste into the field below)",
			initial_value: "{{title}}   {{siteName}}   {{description}}",
			condition: { field: "titlePreset", eq: "custom" },
		},
		{
			type: "text_input",
			action_id: "titleTemplate",
			label:
				lang === "ja"
					? "カスタム形式（自由入力・保存すると上の出力イメージに反映されます）"
					: "Custom Template (free text — click Save to update the preview above)",
			initial_value: settings.titleTemplate,
			condition: { field: "titlePreset", eq: "custom" },
		},
	];

	const formFields: Array<Record<string, unknown>> = [];

	if (availableCollections.length > 0) {
		formFields.push({
			type: "checkbox",
			action_id: "targetCollections",
			label:
				lang === "ja"
					? "SEO 診断の対象にするコンテンツ種別（チェックしたものが一括診断されます）"
					: "Content Types to Include in Site-wide SEO Check",
			options: availableCollections.map((c) => ({
				value: c.slug,
				label:
					lang === "ja"
						? `${c.label} (${c.slug})${c.hasSeo ? " — SEO有効" : " — SEO無効"}`
						: `${c.label} (${c.slug})${c.hasSeo ? " — SEO enabled" : " — SEO disabled"}`,
			})),
			initial_value: defaultSelectedCollections,
		});
	}

	formFields.push(
		{
			type: "toggle",
			action_id: "autoAuditOnSave",
			label: lang === "ja" ? "記事保存・公開時に自動で SEO スコアを更新" : "Auto-check entry on save and publish",
			initial_value: settings.autoAuditOnSave,
		},
		{
			type: "toggle",
			action_id: "weeklyAuditCron",
			label: lang === "ja" ? "毎週月曜 03:00 にサイト全体の定期診断を実行" : "Run weekly site-wide SEO check (Mon 03:00 UTC)",
			initial_value: settings.weeklyAuditCron,
		},
		{
			type: "toggle",
			action_id: "enforcePublishGate",
			label: lang === "ja" ? "公開前 SEO 品質ゲートを有効にする（基準未満の公開をブロック）" : "Enable Pre-Publish SEO Quality Gate",
			initial_value: settings.enforcePublishGate,
		},
		{
			type: "number_input",
			action_id: "publishMinScore",
			label: lang === "ja" ? "公開に必要な最低 SEO スコア (0-100)" : "Minimum SEO Score to Publish (0-100)",
			min: 0,
			max: 100,
			initial_value: settings.publishMinScore,
			condition: { field: "enforcePublishGate", eq: true },
		},
		{
			type: "toggle",
			action_id: "requireMetaDescriptionOnPublish",
			label: lang === "ja" ? "公開時にメタディスクリプションを必須にする" : "Require Meta Description before publishing",
			initial_value: settings.requireMetaDescriptionOnPublish,
			condition: { field: "enforcePublishGate", eq: true },
		},
		{
			type: "number_input",
			action_id: "titleMinLength",
			label: lang === "ja" ? "【診断基準】タイトル推奨最小文字数" : "[Scoring] Recommended Min Title Length",
			min: 5,
			max: 100,
			initial_value: settings.titleMinLength,
		},
		{
			type: "number_input",
			action_id: "titleMaxLength",
			label: lang === "ja" ? "【診断基準】タイトル推奨最大文字数" : "[Scoring] Recommended Max Title Length",
			min: 20,
			max: 120,
			initial_value: settings.titleMaxLength,
		},
		{
			type: "number_input",
			action_id: "descriptionMinLength",
			label: lang === "ja" ? "【診断基準】メタディスクリプション推奨最小文字数" : "[Scoring] Recommended Min Meta Description Length",
			min: 20,
			max: 200,
			initial_value: settings.descriptionMinLength,
		},
		{
			type: "number_input",
			action_id: "descriptionMaxLength",
			label: lang === "ja" ? "【診断基準】メタディスクリプション推奨最大文字数" : "[Scoring] Recommended Max Meta Description Length",
			min: 60,
			max: 320,
			initial_value: settings.descriptionMaxLength,
		},
		{
			type: "number_input",
			action_id: "minCjkCharCount",
			label: lang === "ja" ? "【診断基準】日本語記事の推奨最小文字数" : "[Scoring] Recommended Min Character Count (CJK)",
			min: 100,
			max: 10000,
			initial_value: settings.minCjkCharCount,
		},
		{
			type: "number_input",
			action_id: "minWordCount",
			label: lang === "ja" ? "【診断基準】英語記事の推奨最小ワード数" : "[Scoring] Recommended Min Word Count (Latin)",
			min: 50,
			max: 5000,
			initial_value: settings.minWordCount,
		},
	);

	const blocks: Block[] = [
		...buildTopNav(lang, "settings"),
		{ type: "header", text: t(lang, "settingsTitle") },
		{ type: "context", text: t(lang, "settingsSubtitle") },
		{
			type: "banner",
			variant: "default",
			title: lang === "ja" ? "現在の SNS タイトル出力イメージ" : "Current Social Title Preview",
			description: previewOutput || sampleTitle,
		},
		{
			type: "table",
			columns: [
				{ key: "token", label: lang === "ja" ? "変数" : "Placeholder", format: "code" },
				{ key: "name", label: lang === "ja" ? "項目名" : "Name", format: "badge" },
				{ key: "source", label: lang === "ja" ? "反映される情報" : "Source" },
			],
			rows:
				lang === "ja"
					? [
							{
								token: "{{title}}",
								name: "ページタイトル",
								source: "記事の SEO タイトル（未設定時は記事タイトル）",
							},
							{
								token: "{{siteName}}",
								name: "サイト名",
								source: "EmDash のサイト名（構造化データに組織名がある場合は組織名）",
							},
							{
								token: "{{description}}",
								name: "説明文",
								source: "記事のメタディスクリプション",
							},
						]
					: [
							{
								token: "{{title}}",
								name: "Page Title",
								source: "Entry SEO title (falls back to entry title)",
							},
							{
								token: "{{siteName}}",
								name: "Site Name",
								source: "EmDash site name (or Organization name in Structured Data)",
							},
							{
								token: "{{description}}",
								name: "Description",
								source: "Entry meta description",
							},
						],
			page_action_id: "title_vars_table",
		},
		{
			type: "form",
			block_id: "seo_title_form",
			fields: titleFormFields as unknown as Extract<Block, { type: "form" }>["fields"],
			submit: {
				action_id: "save_title_settings",
				label: lang === "ja" ? "タイトル形式を保存" : "Save Title Format",
			},
		},
		{ type: "divider" },
		{
			type: "header",
			text: lang === "ja" ? "SEO 診断の対象・ルール設定" : "SEO Check Targets & Scoring Rules",
		},
		{
			type: "form",
			block_id: "seo_settings_form",
			fields: formFields as unknown as Extract<Block, { type: "form" }>["fields"],
			submit: {
				action_id: "save_seo_settings",
				label: t(lang, "save"),
			},
		},
	];

	return toast ? { blocks, toast } : { blocks };
}

export async function renderGuidePage(
	_ctx: PluginContext,
	locale: string | null | undefined,
): Promise<BlockResponse> {
	const lang = detectUiLang(locale);
	const isJa = lang === "ja";

	const blocks: Block[] = [
		...buildTopNav(lang, "guide"),
		{ type: "header", text: isJa ? "SEO Toolkit 使い方ガイド" : "SEO Toolkit Guide" },
		{
			type: "banner",
			variant: "default",
			title: isJa ? "はじめての 3 ステップ" : "Quick Start in 3 Steps",
			description: isJa
				? "①「SEO 診断」タブで『SEO 診断を実行』を押す → ② 減点理由と『詳細を見る』から改善点を確認して記事を修正 → ③「構造化データ」タブで組織名や SNS アカウントを設定すれば完了です。"
				: "1. Open SEO Check and click Run SEO Check. 2. Click Details on any page to inspect deductions and improve your content. 3. Configure your publisher info and Twitter/X card under Structured Data.",
		},
		{ type: "header", text: isJa ? "どこで何を設定すればいい？" : "Where to Configure Each Setting" },
		{
			type: "table",
			columns: [
				{ key: "item", label: isJa ? "設定したい内容" : "What you want to set" },
				{ key: "where", label: isJa ? "設定する場所" : "Where to set it", format: "badge" },
				{ key: "note", label: isJa ? "補足" : "Notes" },
			],
			rows: isJa
				? [
						{
							item: "HTML の <title>（ブラウザタブ・検索結果タイトル）",
							where: "EmDash 本体",
							note: "トップは「設定 > 一般」、各記事は編集画面の「SEO」パネルで設定",
						},
						{
							item: "各記事のメタ説明・OG 画像・canonical・noindex",
							where: "EmDash 本体",
							note: "記事・固定ページの編集画面にある「SEO」パネルで設定",
						},
						{
							item: "サイトマップ (/sitemap.xml)・robots.txt・リダイレクト",
							where: "EmDash 本体",
							note: "EmDash に標準搭載（管理画面「リダイレクト」等）",
						},
						{
							item: "全ページ一括 SEO 診断・減点理由・重複タイトル検出",
							where: "SEO Toolkit",
							note: "上部「SEO 診断」タブから実行・詳細確認",
						},
						{
							item: "検索エンジン向け構造化データ（組織・パンくず・記事・FAQ）・SNS カード",
							where: "SEO Toolkit",
							note: "上部「構造化データ」タブで設定（デザイン変更不要で自動出力）",
						},
						{
							item: "記事ごとのフォーカスキーワード・Schema タイプ・リアルタイム点数",
							where: "SEO Toolkit",
							note: "各記事の編集画面右サイドバー「SEO Analyzer」パネルで設定",
						},
						{
							item: "SNS タイトル形式（og:title / twitter:title）・診断対象・公開前ゲート",
							where: "SEO Toolkit",
							note: "上部「設定」タブでチェックボックスやプリセットから選択",
						},
					]
				: [
						{
							item: "HTML <title> tag",
							where: "EmDash Core",
							note: "Site Settings (homepage) and each entry's core SEO panel",
						},
						{
							item: "Meta description, OG image, canonical, noindex",
							where: "EmDash Core",
							note: "Each entry's core SEO panel in the editor",
						},
						{
							item: "XML Sitemap, robots.txt, Redirects & 404 log",
							where: "EmDash Core",
							note: "Built into EmDash core",
						},
						{
							item: "Site-wide SEO check, deduction reasons & duplicate titles",
							where: "SEO Toolkit",
							note: "Run from the SEO Check tab",
						},
						{
							item: "Unified JSON-LD @graph & Twitter/X cards",
							where: "SEO Toolkit",
							note: "Configured in Structured Data tab (auto-injected via EmDashHead)",
						},
						{
							item: "Per-entry focus keyword, Schema.org type & live score",
							where: "SEO Toolkit",
							note: "SEO Analyzer sidebar panel inside each entry editor",
						},
						{
							item: "Social title format, target collections & publish gate",
							where: "SEO Toolkit",
							note: "Configured in the Settings tab",
						},
					],
			page_action_id: "guide_where_table",
		},
		{ type: "header", text: isJa ? "SEO スコア（100点満点）の配点基準" : "SEO Score Breakdown (100 Points)" },
		{
			type: "table",
			columns: [
				{ key: "metric", label: isJa ? "チェック項目" : "Check" },
				{ key: "points", label: isJa ? "配点" : "Weight", format: "badge" },
				{ key: "rule", label: isJa ? "高評価の目安" : "Target" },
			],
			rows: isJa
				? [
						{ metric: "タイトル長", points: "20点", rule: "25〜60 文字（設定で変更可）" },
						{ metric: "メタディスクリプション", points: "20点", rule: "70〜160 文字で設定済み" },
						{ metric: "本文ボリューム", points: "18点", rule: "日本語 600 文字以上 / 英語 300 語以上" },
						{ metric: "見出し構造", points: "12点", rule: "H2 / H3 を使用し、本文内に H1 を重複させない" },
						{ metric: "画像の alt 属性", points: "10点", rule: "本文内のすべての画像に alt を設定" },
						{ metric: "内部・外部リンク", points: "10点", rule: "関連ページへの内部リンクを含める" },
						{ metric: "URL スラッグ", points: "10点", rule: "75 文字以内の簡潔なスラッグ" },
						{ metric: "フォーカスキーワード（任意）", points: "+28点枠", rule: "設定時はタイトル・説明文・本文冒頭への含有を評価" },
					]
				: [
						{ metric: "Title length", points: "20 pts", rule: "25–60 characters (configurable)" },
						{ metric: "Meta description", points: "20 pts", rule: "70–160 characters" },
						{ metric: "Content depth", points: "18 pts", rule: "300+ Latin words or 600+ CJK chars" },
						{ metric: "Heading structure", points: "12 pts", rule: "Use H2/H3; avoid duplicate H1 in body" },
						{ metric: "Image alt text", points: "10 pts", rule: "All inline images have alt attributes" },
						{ metric: "Links", points: "10 pts", rule: "Include internal and external links" },
						{ metric: "Slug hygiene", points: "10 pts", rule: "Clean slug under 75 characters" },
						{ metric: "Focus keyword (optional)", points: "+28 pts", rule: "Present in title, description, and intro" },
					],
			page_action_id: "guide_score_table",
		},
		{ type: "header", text: isJa ? "よくある質問 (FAQ)" : "Frequently Asked Questions" },
		{
			type: "accordion",
			label: isJa ? "Q. 固定ページ (Pages) の編集画面に SEO 入力欄が出ないのはなぜ？" : "Q. Why is the SEO panel missing on Pages?",
			default_open: false,
			blocks: [
				{
					type: "context",
					text: isJa
						? "EmDash ではコンテンツの種類（Posts や Pages など）ごとに SEO 入力欄の有効／無効を切り替えられます。Pages の SEO 設定を有効にすると、Posts と同様にメタ説明や SEO タイトルを入力でき、SEO 診断の対象にも自動で含まれます。"
						: "In EmDash, SEO fields can be turned on or off for each content type (such as Posts or Pages). Enabling SEO for Pages adds the SEO panel to the editor and includes Pages in automatic SEO checks.",
				},
			],
		},
		{
			type: "accordion",
			label: isJa ? "Q. 設定の『SNS タイトル形式』を変えてもブラウザタブのタイトルが変わりません" : "Q. Why doesn't the Social Title Format change the browser tab title?",
			default_open: false,
			blocks: [
				{
					type: "context",
					text: isJa
						? "ブラウザのタブや検索結果に表示されるページタイトルは、EmDash 本体の「設定」や各記事の「SEO」欄で管理されます。SEO Toolkit の『SNS タイトル形式』は、X（Twitter）や Facebook などでシェアされたときのタイトル表示と、おすすめタイトル提案に反映されます。"
						: "Browser tab and search result titles are managed in EmDash Site Settings and each entry's SEO panel. SEO Toolkit's Social Title Format controls titles shown when sharing on X/Facebook and powers title suggestions.",
				},
			],
		},
		{
			type: "accordion",
			label: isJa ? "Q. 構造化データ（JSON-LD）が正しく出力されているか確認する方法は？" : "Q. How can I verify the generated structured data (JSON-LD)?",
			default_open: false,
			blocks: [
				{
					type: "context",
					text: isJa
						? "公開ページのソース（HTML）で application/ld+json を検索するか、Google のリッチリザルトテストに URL を入力して確認できます。EmDash 本体の標準出力と重複しないよう、1 つにまとめて出力されます。"
						: "Check your page source for application/ld+json or test your URL with Google's Rich Results Test. All structured data is combined into a single block without duplicating EmDash defaults.",
				},
			],
		},
		{ type: "divider" },
		{
			type: "section",
			text: isJa
				? "詳しい機能紹介や不具合報告・ご要望は、公式サイトおよび GitHub Issues をご覧ください。"
				: "Visit the official page for documentation, or open a GitHub issue for bugs and feature requests.",
		},
		{
			type: "actions",
			elements: [
				{
					type: "link",
					label: isJa ? "公式サイト (LP) を開く" : "Official Website",
					target: {
						kind: "external",
						url: "https://www.diverstage.biz/seo-toolkit/",
					},
					appearance: "primary",
				},
				{
					type: "link",
					label: isJa ? "フィードバックを送る (GitHub)" : "Send Feedback (GitHub)",
					target: {
						kind: "external",
						url: "https://github.com/diverstage/emdash-plugin-seo-toolkit/issues",
					},
				},
			],
		},
	];

	return { blocks };
}

export async function renderDashboardWidget(
	ctx: PluginContext,
	locale: string | null | undefined,
): Promise<BlockResponse> {
	const lang = detectUiLang(locale);
	const summary = await getCachedSummary(ctx);

	if (!summary || summary.totalEntries === 0) {
		return {
			blocks: [
				{ type: "context", text: t(lang, "widgetNoData") },
				{
					type: "actions",
					elements: [
						{
							type: "link",
							label: t(lang, "widgetOpenAudit"),
							target: { kind: "plugin-page", path: "/dashboard" },
							appearance: "primary",
						},
					],
				},
			],
		};
	}

	return {
		blocks: [
			{
				type: "meter",
				label: t(lang, "avgScore"),
				value: summary.averageScore,
				custom_value: `${summary.averageScore} / 100`,
			},
			{
				type: "fields",
				fields: [
					{ label: t(lang, "totalEntries"), value: String(summary.totalEntries) },
					{ label: t(lang, "missingDesc"), value: String(summary.missingDescriptionCount) },
					{ label: gradeLabel(lang, "good"), value: String(summary.goodCount) },
					{ label: gradeLabel(lang, "poor"), value: String(summary.poorCount) },
				],
			},
			{
				type: "actions",
				elements: [
					{
						type: "link",
						label: t(lang, "widgetOpenAudit"),
						target: { kind: "plugin-page", path: "/dashboard" },
					},
				],
			},
		],
	};
}

export async function renderEditorSeoPanel(
	ctx: PluginContext,
	collection: string,
	entryId: string,
	locale: string | null | undefined,
	toast?: BlockResponse["toast"],
): Promise<BlockResponse> {
	const lang = detectUiLang(locale);
	if (!ctx.content) {
		return {
			blocks: [
				{
					type: "banner",
					variant: "error",
					title: "Missing content:read capability",
					description: "Enable content:read for SEO Toolkit to inspect this entry.",
				},
			],
		};
	}

	const entry = await ctx.content.get(collection, entryId);
	if (!entry) {
		return {
			blocks: [
				{
					type: "banner",
					variant: "alert",
					title: lang === "ja" ? "記事が見つかりません" : "Entry not found",
					description: lang === "ja" ? "保存後に再度お試しください。" : "Save the entry first to run SEO analysis.",
				},
			],
		};
	}

	const settings = await getSeoSettings(ctx);
	const schema = ctx.schema ? await ctx.schema.getCollection(collection) : null;
	const meta = await getEntrySeoMeta(ctx, collection, entryId);

	const analyzable = {
		id: entry.id,
		collection,
		slug: entry.slug,
		status: entry.status,
		locale: entry.locale,
		data: entry.data,
		seo: entry.seo,
		titleField: schema?.titleField ?? null,
		focusKeyword: meta?.focusKeyword ?? "",
		siteName: ctx.site.name,
	};

	const analysis = analyzeEntrySeo(analyzable, settings);
	const suggestion = suggestSeoMetadata(analyzable, settings);

	const schemaOptions: Array<{ label: string; value: ContentSchemaType }> = [
		{ label: "Auto", value: "auto" },
		{ label: "BlogPosting", value: "BlogPosting" },
		{ label: "Article", value: "Article" },
		{ label: "NewsArticle", value: "NewsArticle" },
		{ label: "TechArticle", value: "TechArticle" },
		{ label: "WebPage", value: "WebPage" },
	];

	const checkSummaryLines = analysis.checks.map((c) => formatCheckLine(c, lang));

	const blocks: Block[] = [
		{
			type: "meter",
			label: `${t(lang, "panelScore")} (${gradeLabel(lang, analysis.grade)})`,
			value: analysis.score,
			custom_value: `${analysis.score} / 100`,
		},
		{
			type: "fields",
			fields: [
				{
					label: lang === "ja" ? "エラー / 注意" : "Errors / Warnings",
					value: `${analysis.errorCount} / ${analysis.warningCount}`,
				},
				{
					label: lang === "ja" ? "読了目安" : "Reading Time",
					value: lang === "ja" ? `約 ${analysis.metrics.readingTimeMinutes} 分` : `${analysis.metrics.readingTimeMinutes} min`,
				},
			],
		},
		{ type: "divider" },
		{
			type: "form",
			block_id: "entry_seo_meta",
			fields: [
				{
					type: "text_input",
					action_id: "focusKeyword",
					label: t(lang, "panelKeywordLabel"),
					initial_value: meta?.focusKeyword ?? "",
				},
				{
					type: "select",
					action_id: "schemaType",
					label: t(lang, "panelSchemaLabel"),
					initial_value: meta?.schemaType ?? "auto",
					options: schemaOptions,
				},
				{
					type: "toggle",
					action_id: "enableFaq",
					label: t(lang, "panelFaqToggle"),
					initial_value: meta?.enableFaq ?? true,
				},
			],
			submit: {
				action_id: "save_entry_seo_meta",
				label: t(lang, "panelSaveMeta"),
			},
		},
		{ type: "divider" },
		{
			type: "accordion",
			label: `${t(lang, "panelChecksHeader")} (${analysis.passCount}/${analysis.checks.length})`,
			default_open: true,
			blocks: [
				{
					type: "code",
					language: "bash",
					code: checkSummaryLines.join("\n"),
				},
			],
		},
		{
			type: "accordion",
			label: t(lang, "panelSuggestionsHeader"),
			default_open: analysis.effectiveDescription.length === 0,
			blocks: [
				{
					type: "fields",
					fields: [
						{
							label: lang === "ja" ? "おすすめ SEO タイトル" : "Suggested SEO Title",
							value: suggestion.suggestedTitle || "-",
						},
						{
							label: lang === "ja" ? "おすすめメタ説明" : "Suggested Description",
							value: suggestion.suggestedDescription || "-",
						},
					],
				},
			],
		},
	];

	return toast ? { blocks, toast } : { blocks };
}
