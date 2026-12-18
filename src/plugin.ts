import { pluginResponse, type SandboxedPlugin } from "emdash/plugin";
import { z } from "zod";
import { analyzeEntryAio, entryToCleanMarkdown, extractAioIssueTags } from "./aio.js";
import { analyzeEntrySeo, extractBodyFromEntry, suggestSeoMetadata } from "./analyzer.js";
import { detectUiLang, t } from "./i18n.js";
import {
	auditSingleEntry,
	deleteAuditRecord,
	getAioSettings,
	getCachedSummary,
	getEntrySeoMeta,
	getSchemaSettings,
	getSeoSettings,
	runFullSiteAudit,
	saveAioSettings,
	saveEntrySeoMeta,
	saveSchemaSettings,
	saveSeoSettings,
} from "./storage.js";
import { buildPageMetadataContributions } from "./structured-data.js";
import type {
	ContentSchemaType,
	SchemaEntityType,
	StoredAuditRecord,
	TitlePreset,
	TwitterCardType,
} from "./types.js";
import {
	DEFAULT_AIO_SETTINGS,
	DEFAULT_SCHEMA_SETTINGS,
	DEFAULT_SEO_SETTINGS,
	TITLE_PRESET_TEMPLATES,
} from "./types.js";
import {
	buildSiteLlmsTxt,
	renderAioPage,
	renderAuditPage,
	renderDashboardWidget,
	renderEditorSeoPanel,
	renderGuidePage,
	renderSchemaPage,
	renderSettingsPage,
} from "./ui.js";

const WEEKLY_CRON_NAME = "weekly-seo-audit";
const WEEKLY_CRON_SCHEDULE = "0 3 * * 1";

type AdminInteraction =
	| { type: "page_load"; page: string }
	| { type: "widget_load"; widget?: string }
	| { type: "block_action"; action_id: string; block_id?: string; value?: unknown; page?: string }
	| {
			type: "form_submit";
			action_id: string;
			block_id?: string;
			values: Record<string, unknown>;
			page?: string;
	  };

type EditorPanelInteraction =
	| { type: "panel_load" }
	| { type: "block_action"; action_id: string; block_id?: string; value?: unknown }
	| { type: "form_submit"; action_id: string; block_id?: string; values: Record<string, unknown> };

function isObj(v: unknown): v is Record<string, unknown> {
	return typeof v === "object" && v !== null && !Array.isArray(v);
}

function parseAdminInteraction(input: unknown): AdminInteraction | null {
	if (!isObj(input) || typeof input.type !== "string") return null;
	if (input.type === "page_load" && typeof input.page === "string") {
		return { type: "page_load", page: input.page };
	}
	if (input.type === "widget_load") {
		return {
			type: "widget_load",
			widget: typeof input.widget === "string" ? input.widget : undefined,
		};
	}
	if (input.type === "block_action" && typeof input.action_id === "string") {
		return {
			type: "block_action",
			action_id: input.action_id,
			block_id: typeof input.block_id === "string" ? input.block_id : undefined,
			value: input.value,
			page: typeof input.page === "string" ? input.page : undefined,
		};
	}
	if (input.type === "form_submit" && typeof input.action_id === "string" && isObj(input.values)) {
		return {
			type: "form_submit",
			action_id: input.action_id,
			block_id: typeof input.block_id === "string" ? input.block_id : undefined,
			values: input.values,
			page: typeof input.page === "string" ? input.page : undefined,
		};
	}
	return null;
}

function parseEditorPanelInteraction(input: unknown): EditorPanelInteraction | null {
	if (!isObj(input) || typeof input.type !== "string") return null;
	if (input.type === "panel_load") return { type: "panel_load" };
	if (input.type === "block_action" && typeof input.action_id === "string") {
		return {
			type: "block_action",
			action_id: input.action_id,
			block_id: typeof input.block_id === "string" ? input.block_id : undefined,
			value: input.value,
		};
	}
	if (input.type === "form_submit" && typeof input.action_id === "string" && isObj(input.values)) {
		return {
			type: "form_submit",
			action_id: input.action_id,
			block_id: typeof input.block_id === "string" ? input.block_id : undefined,
			values: input.values,
		};
	}
	return null;
}

const analyzeContentInput = z.object({
	collection: z.string(),
	id: z.string(),
	focusKeyword: z.string().optional(),
});

const runAuditInput = z.object({
	collections: z.array(z.string()).optional(),
});

const getReportInput = z.object({
	grade: z.enum(["all", "good", "needs-work", "poor"]).optional(),
	collection: z.string().optional(),
	limit: z.number().optional(),
});

const suggestInput = z.object({
	collection: z.string(),
	id: z.string(),
});

const analyzeAioInput = z.object({
	collection: z.string(),
	id: z.string(),
	aboutTopic: z.string().optional(),
});

const llmsPreviewInput = z.object({
	maxEntries: z.number().optional(),
	collection: z.string().optional(),
	id: z.string().optional(),
});

function readQueryParam(
	input: unknown,
	requestUrl: string,
	key: string,
): string {
	if (isObj(input)) {
		const val = input[key];
		if (typeof val === "string") return val.trim();
		if (Array.isArray(val) && typeof val[0] === "string") return val[0].trim();
	}
	try {
		const url = new URL(requestUrl, "http://localhost");
		return (url.searchParams.get(key) ?? "").trim();
	} catch {
		return "";
	}
}

function toNumber(val: unknown, fallback: number, min: number, max: number): number {
	const num = typeof val === "number" ? val : Number(val);
	if (!Number.isFinite(num)) return fallback;
	return Math.min(max, Math.max(min, Math.round(num)));
}

function toStringVal(val: unknown, fallback = ""): string {
	return typeof val === "string" ? val.trim() : fallback;
}

const plugin: SandboxedPlugin = {
	hooks: {
		"plugin:install": async (_event, ctx) => {
			if ((await ctx.settings.get("seo_settings")) === null) {
				await ctx.settings.set("seo_settings", DEFAULT_SEO_SETTINGS);
			}
			if ((await ctx.settings.get("schema_settings")) === null) {
				await ctx.settings.set("schema_settings", DEFAULT_SCHEMA_SETTINGS);
			}
			if ((await ctx.settings.get("aio_settings")) === null) {
				await ctx.settings.set("aio_settings", DEFAULT_AIO_SETTINGS);
			}
		},

		"plugin:activate": async (_event, ctx) => {
			const settings = await getSeoSettings(ctx);
			if (settings.weeklyAuditCron && ctx.cron) {
				await ctx.cron.schedule(WEEKLY_CRON_NAME, { schedule: WEEKLY_CRON_SCHEDULE });
			}
		},

		"plugin:uninstall": async (event, ctx) => {
			if (ctx.cron) {
				await ctx.cron.cancel(WEEKLY_CRON_NAME);
			}
			if (!event.deleteData) return;

			if (ctx.storage.audits) {
				const audits = await ctx.storage.audits.query({ limit: 100 });
				if (audits.items.length > 0) {
					await ctx.storage.audits.deleteMany(audits.items.map((i) => i.id));
				}
			}
			if (ctx.storage.keywords) {
				const keywords = await ctx.storage.keywords.query({ limit: 100 });
				if (keywords.items.length > 0) {
					await ctx.storage.keywords.deleteMany(keywords.items.map((i) => i.id));
				}
			}
		},

		"content:beforePublish": async (event, ctx) => {
			const settings = await getSeoSettings(ctx);
			if (!settings.enforcePublishGate) return;

			const data =
				typeof event.content.data === "object" && event.content.data !== null
					? (event.content.data as Record<string, unknown>)
					: {};
			const entryId = typeof event.content.id === "string" ? event.content.id : undefined;
			const slug = typeof event.content.slug === "string" ? event.content.slug : null;

			let savedEntry = null;
			if (entryId && ctx.content) {
				try {
					savedEntry = await ctx.content.get(event.collection, entryId);
				} catch {
					savedEntry = null;
				}
			}
			const meta = entryId ? await getEntrySeoMeta(ctx, event.collection, entryId) : null;

			const analysis = analyzeEntrySeo(
				{
					id: entryId,
					collection: event.collection,
					slug,
					data,
					seo: savedEntry?.seo,
					focusKeyword: meta?.focusKeyword ?? "",
					siteName: ctx.site.name,
				},
				settings,
			);

			if (settings.requireMetaDescriptionOnPublish && analysis.effectiveDescription.length === 0) {
				return {
					cancel: true,
					reason: "SEO Toolkit: Add a meta description before publishing.",
				};
			}

			if (analysis.score < settings.publishMinScore) {
				return {
					cancel: true,
					reason: `SEO Toolkit: SEO score (${analysis.score}/100) is below the required minimum (${settings.publishMinScore}/100).`,
				};
			}
		},

		"content:afterSave": async (event, ctx) => {
			const settings = await getSeoSettings(ctx);
			if (!settings.autoAuditOnSave) return;
			const id = typeof event.content.id === "string" ? event.content.id : null;
			if (!id) return;
			await auditSingleEntry(ctx, event.collection, id);
		},

		"content:afterPublish": async (event, ctx) => {
			const settings = await getSeoSettings(ctx);
			if (!settings.autoAuditOnSave) return;
			const id = typeof event.content.id === "string" ? event.content.id : null;
			if (!id) return;
			await auditSingleEntry(ctx, event.collection, id);
		},

		"content:afterDelete": async (event, ctx) => {
			await deleteAuditRecord(ctx, event.collection, event.id);
		},

		cron: async (event, ctx) => {
			if (event.name === WEEKLY_CRON_NAME) {
				const { summary } = await runFullSiteAudit(ctx);
				ctx.log.info("Weekly SEO audit completed", {
					totalEntries: summary.totalEntries,
					averageScore: summary.averageScore,
				});
			}
		},

		"page:metadata": async (event, ctx) => {
			const [schemaSettings, seoSettings, aioSettings] = await Promise.all([
				getSchemaSettings(ctx),
				getSeoSettings(ctx),
				getAioSettings(ctx),
			]);
			let entrySchemaType: ContentSchemaType | undefined;
			let entryAboutTopic: string | undefined;
			let focusKeyword: string | undefined;
			let faqItems: Array<{ question: string; answer: string }> | undefined;
			let wordCount: number | undefined;

			if (event.page.kind === "content" && event.page.content) {
				const { collection, id } = event.page.content;
				const meta = await getEntrySeoMeta(ctx, collection, id);
				entrySchemaType = meta?.schemaType;
				entryAboutTopic = meta?.aboutTopic;
				focusKeyword = meta?.focusKeyword;

				if (ctx.content) {
					try {
						const entry = await ctx.content.get(collection, id);
						if (entry) {
							const body = extractBodyFromEntry({
								id: entry.id,
								collection,
								slug: entry.slug,
								data: entry.data,
								seo: entry.seo,
							});
							wordCount =
								body.plainText.trim().length > 0
									? body.plainText.trim().split(/\s+/).length
									: 0;
							if (schemaSettings.enableFaqSchema && (meta?.enableFaq ?? true)) {
								faqItems = body.faqItems;
							}
						}
					} catch (err) {
						ctx.log.warn("Could not read entry content during page:metadata", {
							collection,
							id,
							error: err instanceof Error ? err.message : String(err),
						});
					}
				}
			}

			const contributions = buildPageMetadataContributions({
				page: event.page,
				schemaSettings,
				aioSettings,
				siteName: ctx.site.name,
				siteUrl: ctx.url("/"),
				titleTemplate: seoSettings.titleTemplate,
				entrySchemaType,
				entryAboutTopic,
				focusKeyword,
				faqItems,
				wordCount,
			});

			return contributions.length > 0 ? contributions : null;
		},
	},

	routes: {
		admin: {
			permission: "plugins:manage",
			handler: async (routeCtx, ctx) => {
				const locale = routeCtx.ui?.locale;
				const lang = detectUiLang(locale);
				const surface = routeCtx.ui?.surface;

				if (surface === "dashboard-widget") {
					return await renderDashboardWidget(ctx, locale);
				}

				const interaction = parseAdminInteraction(routeCtx.input);
				const ACTIVE_TAB_KEY = "ui:active_tab";
				const saveActiveTab = async (
					tab: "audit" | "aio" | "schema" | "settings" | "guide",
				): Promise<void> => {
					try {
						await ctx.kv.set(ACTIVE_TAB_KEY, tab);
					} catch {
						// ignore KV write errors
					}
				};
				const renderByTab = async (tab: string) => {
					if (tab === "aio") return await renderAioPage(ctx, locale);
					if (tab === "schema") return await renderSchemaPage(ctx, locale);
					if (tab === "settings") return await renderSettingsPage(ctx, locale);
					if (tab === "guide") return await renderGuidePage(ctx, locale);
					return await renderAuditPage(ctx, locale);
				};

				if (!interaction) {
					const savedTab = await ctx.kv.get<string>(ACTIVE_TAB_KEY);
					return await renderByTab(savedTab ?? "audit");
				}

				if (interaction.type === "widget_load") {
					return await renderDashboardWidget(ctx, locale);
				}

				if (interaction.type === "page_load") {
					if (interaction.page === "/aio") {
						await saveActiveTab("aio");
						return await renderAioPage(ctx, locale);
					}
					if (interaction.page === "/schema") {
						await saveActiveTab("schema");
						return await renderSchemaPage(ctx, locale);
					}
					if (interaction.page === "/settings") {
						await saveActiveTab("settings");
						return await renderSettingsPage(ctx, locale);
					}
					if (interaction.page === "/guide") {
						await saveActiveTab("guide");
						return await renderGuidePage(ctx, locale);
					}
					const savedTab = await ctx.kv.get<string>(ACTIVE_TAB_KEY);
					return await renderByTab(savedTab ?? "audit");
				}

				if (interaction.type === "block_action") {
					if (interaction.action_id === "nav_audit") {
						await saveActiveTab("audit");
						return await renderAuditPage(ctx, locale, "all");
					}
					if (interaction.action_id === "nav_aio") {
						await saveActiveTab("aio");
						return await renderAioPage(ctx, locale);
					}
					if (interaction.action_id === "nav_schema") {
						await saveActiveTab("schema");
						return await renderSchemaPage(ctx, locale);
					}
					if (interaction.action_id === "nav_settings") {
						await saveActiveTab("settings");
						return await renderSettingsPage(ctx, locale);
					}
					if (interaction.action_id === "nav_guide") {
						await saveActiveTab("guide");
						return await renderGuidePage(ctx, locale);
					}
					if (
						interaction.action_id === "append_title_token" &&
						typeof interaction.value === "string"
					) {
						const current = await getSeoSettings(ctx);
						const base =
							current.titlePreset === "custom"
								? current.titleTemplate.trim()
								: TITLE_PRESET_TEMPLATES[current.titlePreset];
						const nextTemplate = base ? `${base} ${interaction.value}`.trim() : interaction.value;
						await saveSeoSettings(ctx, {
							titlePreset: "custom",
							titleTemplate: nextTemplate,
						});
						return await renderSettingsPage(ctx, locale, {
							type: "info",
							message:
								lang === "ja"
									? `「${interaction.value}」を追加しました。`
									: `Added ${interaction.value} to custom template.`,
						});
					}
					if (interaction.action_id === "clear_title_template") {
						await saveSeoSettings(ctx, {
							titlePreset: "custom",
							titleTemplate: "",
						});
						return await renderSettingsPage(ctx, locale);
					}
					if (interaction.action_id === "run_site_audit") {
						await runFullSiteAudit(ctx);
						return await renderAuditPage(ctx, locale, "all", {
							type: "success",
							message: t(lang, "auditComplete"),
						});
					}
					if (interaction.action_id === "inspect_entry" && typeof interaction.value === "string") {
						const sepIdx = interaction.value.indexOf(":");
						if (sepIdx > 0) {
							const collection = interaction.value.slice(0, sepIdx);
							const entryId = interaction.value.slice(sepIdx + 1);
							return await renderAuditPage(ctx, locale, "all", undefined, {
								collection,
								entryId,
							});
						}
					}
					if (interaction.action_id === "close_inspect") {
						return await renderAuditPage(ctx, locale, "all");
					}
					if (interaction.action_id === "filter_all") {
						return await renderAuditPage(ctx, locale, "all");
					}
					if (interaction.action_id === "filter_needs_work") {
						return await renderAuditPage(ctx, locale, "needs-work");
					}
					if (interaction.action_id === "filter_poor") {
						return await renderAuditPage(ctx, locale, "poor");
					}
					return await renderAuditPage(ctx, locale);
				}

				if (interaction.type === "form_submit") {
					const v = interaction.values;

					if (interaction.action_id === "save_aio_settings") {
						const authorSameAsRaw = toStringVal(v.authorSameAs);
						const authorSameAs = authorSameAsRaw
							? authorSameAsRaw
									.split(",")
									.map((s) => s.trim())
									.filter((s) => /^https?:\/\//i.test(s))
							: [];
						const nlwebRaw = toStringVal(v.nlwebUrl);
						const nlwebUrl = /^https?:\/\//i.test(nlwebRaw) ? nlwebRaw : "";

						await saveAioSettings(ctx, {
							enableLlmsTxt: v.enableLlmsTxt === true,
							enableMarkdownEndpoint: v.enableMarkdownEndpoint === true,
							llmsSiteSummary: toStringVal(v.llmsSiteSummary),
							llmsMaxEntries: toNumber(v.llmsMaxEntries, DEFAULT_AIO_SETTINGS.llmsMaxEntries, 5, 200),
							enableSpeakable: v.enableSpeakable === true,
							speakableSelectors: toStringVal(
								v.speakableSelectors,
								DEFAULT_AIO_SETTINGS.speakableSelectors,
							),
							nlwebUrl,
							authorName: toStringVal(v.authorName),
							authorUrl: toStringVal(v.authorUrl),
							authorJobTitle: toStringVal(v.authorJobTitle),
							authorSameAs,
						});

						return await renderAioPage(ctx, locale, {
							type: "success",
							message: t(lang, "saved"),
						});
					}

					if (interaction.action_id === "save_schema_settings") {
						const sameAsRaw = toStringVal(v.sameAs);
						const sameAs = sameAsRaw
							? sameAsRaw
									.split(",")
									.map((s) => s.trim())
									.filter((s) => /^https?:\/\//i.test(s))
							: [];
						const entityType: SchemaEntityType =
							v.entityType === "Person" ? "Person" : "Organization";
						const twitterCard: TwitterCardType =
							v.twitterCard === "summary" || v.twitterCard === "none"
								? v.twitterCard
								: "summary_large_image";

						await saveSchemaSettings(ctx, {
							enableOrganizationSchema: v.enableOrganizationSchema === true,
							entityType,
							entityName: toStringVal(v.entityName),
							entityUrl: toStringVal(v.entityUrl),
							logoUrl: toStringVal(v.logoUrl),
							sameAs,
							enableWebSiteSchema: v.enableWebSiteSchema === true,
							searchUrlTemplate: toStringVal(v.searchUrlTemplate),
							enableBreadcrumbs: v.enableBreadcrumbs === true,
							homeBreadcrumbLabel: toStringVal(v.homeBreadcrumbLabel, "Home"),
							enableFaqSchema: v.enableFaqSchema === true,
							twitterCard,
							twitterSite: toStringVal(v.twitterSite),
							defaultRobots: toStringVal(v.defaultRobots),
						});

						return await renderSchemaPage(ctx, locale, {
							type: "success",
							message: t(lang, "saved"),
						});
					}

					if (interaction.action_id === "save_title_settings") {
						const validPresets: TitlePreset[] = [
							"title_site",
							"title_dash_site",
							"title_desc",
							"title_site_desc",
							"title_only",
							"custom",
						];
						const titlePreset: TitlePreset = validPresets.includes(v.titlePreset as TitlePreset)
							? (v.titlePreset as TitlePreset)
							: DEFAULT_SEO_SETTINGS.titlePreset;
						const titleTemplate =
							titlePreset === "custom"
								? toStringVal(v.titleTemplate, DEFAULT_SEO_SETTINGS.titleTemplate)
								: TITLE_PRESET_TEMPLATES[titlePreset];

						await saveSeoSettings(ctx, { titlePreset, titleTemplate });
						return await renderSettingsPage(ctx, locale, {
							type: "success",
							message: t(lang, "saved"),
						});
					}

					if (interaction.action_id === "save_seo_settings") {
						const weeklyAuditCron = v.weeklyAuditCron === true;
						let targetCollections: string[] = [];
						if (Array.isArray(v.targetCollections)) {
							targetCollections = v.targetCollections
								.filter((item): item is string => typeof item === "string")
								.map((s) => s.trim())
								.filter(Boolean);
						} else if (typeof v.targetCollections === "string") {
							targetCollections = v.targetCollections
								.split(",")
								.map((s) => s.trim())
								.filter(Boolean);
						}

						await saveSeoSettings(ctx, {
							targetCollections,
							titleMinLength: toNumber(v.titleMinLength, DEFAULT_SEO_SETTINGS.titleMinLength, 5, 100),
							titleMaxLength: toNumber(v.titleMaxLength, DEFAULT_SEO_SETTINGS.titleMaxLength, 20, 120),
							descriptionMinLength: toNumber(v.descriptionMinLength, DEFAULT_SEO_SETTINGS.descriptionMinLength, 20, 200),
							descriptionMaxLength: toNumber(v.descriptionMaxLength, DEFAULT_SEO_SETTINGS.descriptionMaxLength, 60, 320),
							minWordCount: toNumber(v.minWordCount, DEFAULT_SEO_SETTINGS.minWordCount, 50, 5000),
							minCjkCharCount: toNumber(v.minCjkCharCount, DEFAULT_SEO_SETTINGS.minCjkCharCount, 100, 10000),
							titleSuffix: toStringVal(v.titleSuffix),
							autoAuditOnSave: v.autoAuditOnSave === true,
							weeklyAuditCron,
							enforcePublishGate: v.enforcePublishGate === true,
							publishMinScore: toNumber(v.publishMinScore, DEFAULT_SEO_SETTINGS.publishMinScore, 0, 100),
							requireMetaDescriptionOnPublish: v.requireMetaDescriptionOnPublish === true,
						});

						if (ctx.cron) {
							if (weeklyAuditCron) {
								await ctx.cron.schedule(WEEKLY_CRON_NAME, { schedule: WEEKLY_CRON_SCHEDULE });
							} else {
								await ctx.cron.cancel(WEEKLY_CRON_NAME);
							}
						}

						return await renderSettingsPage(ctx, locale, {
							type: "success",
							message: t(lang, "saved"),
						});
					}
				}

				return await renderAuditPage(ctx, locale);
			},
		},

		"editor/seo-panel": {
			permission: "content:read",
			handler: async (routeCtx, ctx) => {
				const entryRef = routeCtx.ui?.entry;
				const locale = routeCtx.ui?.locale;
				const lang = detectUiLang(locale);

				if (!entryRef) {
					return {
						blocks: [
							{
								type: "banner",
								variant: "alert",
								title: "No entry context",
								description: "Open a saved content entry to inspect its SEO score.",
							},
						],
					};
				}

				const interaction = parseEditorPanelInteraction(routeCtx.input);
				if (
					interaction &&
					interaction.type === "form_submit" &&
					interaction.action_id === "save_entry_seo_meta"
				) {
					const v = interaction.values;
					const validSchemas: ContentSchemaType[] = [
						"auto",
						"Article",
						"BlogPosting",
						"NewsArticle",
						"TechArticle",
						"WebPage",
					];
					const schemaType = validSchemas.includes(v.schemaType as ContentSchemaType)
						? (v.schemaType as ContentSchemaType)
						: "auto";

					await saveEntrySeoMeta(ctx, {
						collection: entryRef.collection,
						entryId: entryRef.id,
						focusKeyword: toStringVal(v.focusKeyword),
						aboutTopic: toStringVal(v.aboutTopic),
						schemaType,
						enableFaq: v.enableFaq === true,
					});
					await auditSingleEntry(ctx, entryRef.collection, entryRef.id);

					return await renderEditorSeoPanel(ctx, entryRef.collection, entryRef.id, locale, {
						type: "success",
						message: t(lang, "panelMetaSaved"),
					});
				}

				return await renderEditorSeoPanel(ctx, entryRef.collection, entryRef.id, locale);
			},
		},

		"api/analyze": {
			permission: "content:read",
			methods: ["POST"],
			handler: async (routeCtx, ctx) => {
				const raw = isObj(routeCtx.input) ? routeCtx.input : null;
				const collection = raw && typeof raw.collection === "string" ? raw.collection.trim() : "";
				const id = raw && typeof raw.id === "string" ? raw.id.trim() : "";
				const focusKeyword = raw && typeof raw.focusKeyword === "string" ? raw.focusKeyword : undefined;
				if (!collection || !id) {
					return { ok: false, error: "INVALID_INPUT" };
				}
				if (!ctx.content) {
					return { ok: false, error: "CONTENT_UNAVAILABLE" };
				}

				const entry = await ctx.content.get(collection, id);
				if (!entry) {
					return { ok: false, error: "NOT_FOUND" };
				}

				const [settings, aioSettings, schemaSettings] = await Promise.all([
					getSeoSettings(ctx),
					getAioSettings(ctx),
					getSchemaSettings(ctx),
				]);
				const schema = ctx.schema ? await ctx.schema.getCollection(collection) : null;
				const meta = await getEntrySeoMeta(ctx, collection, id);

				const analyzable = {
					id: entry.id,
					collection,
					slug: entry.slug,
					status: entry.status,
					locale: entry.locale,
					data: entry.data,
					seo: entry.seo,
					titleField: schema?.titleField ?? null,
					focusKeyword: focusKeyword ?? meta?.focusKeyword ?? "",
					aboutTopic: meta?.aboutTopic ?? "",
					publishedAt: entry.publishedAt ?? null,
					updatedAt: entry.updatedAt ?? null,
					siteName: ctx.site.name,
				};

				const analysis = analyzeEntrySeo(analyzable, settings);
				const aio = analyzeEntryAio(analyzable, settings, aioSettings, schemaSettings);

				return { ok: true, collection, id: entry.id, analysis, aio };
			},
		},

		"api/audit": {
			permission: "content:read",
			methods: ["POST"],
			handler: async (routeCtx, ctx) => {
				const raw = isObj(routeCtx.input) ? routeCtx.input : {};
				const collections = Array.isArray(raw.collections)
					? raw.collections.filter((c): c is string => typeof c === "string" && c.length > 0)
					: undefined;
				const { summary, records } = await runFullSiteAudit(ctx, collections);
				const topPriorities = [...records]
					.sort((a, b) => a.score - b.score)
					.slice(0, 10);
				return { ok: true, summary, topPriorities };
			},
		},

		"api/report": {
			permission: "content:read",
			methods: ["POST", "GET"],
			handler: async (routeCtx, ctx) => {
				const raw = isObj(routeCtx.input) ? routeCtx.input : {};
				const validGrades = ["all", "good", "needs-work", "poor"] as const;
				const grade = validGrades.includes(raw.grade as (typeof validGrades)[number])
					? (raw.grade as (typeof validGrades)[number])
					: "all";
				const collection =
					typeof raw.collection === "string" && raw.collection.trim().length > 0
						? raw.collection.trim()
						: undefined;
				const limit = toNumber(raw.limit, 25, 1, 100);

				const summary = await getCachedSummary(ctx);

				let items: StoredAuditRecord[] = [];
				if (ctx.storage.audits) {
					const where: Record<string, string> = {};
					if (grade !== "all") where.grade = grade;
					if (collection) where.collection = collection;
					const result = await ctx.storage.audits.query({
						where: Object.keys(where).length > 0 ? where : undefined,
						orderBy: { score: "asc" },
						limit,
					});
					items = result.items.map((row) => row.data as StoredAuditRecord);
				}

				return { ok: true, summary, items };
			},
		},

		"api/suggest": {
			permission: "content:read",
			methods: ["POST"],
			handler: async (routeCtx, ctx) => {
				const raw = isObj(routeCtx.input) ? routeCtx.input : null;
				const collection = raw && typeof raw.collection === "string" ? raw.collection.trim() : "";
				const id = raw && typeof raw.id === "string" ? raw.id.trim() : "";
				if (!collection || !id) {
					return { ok: false, error: "INVALID_INPUT" };
				}
				if (!ctx.content) {
					return { ok: false, error: "CONTENT_UNAVAILABLE" };
				}

				const entry = await ctx.content.get(collection, id);
				if (!entry) {
					return { ok: false, error: "NOT_FOUND" };
				}

				const settings = await getSeoSettings(ctx);
				const schema = ctx.schema ? await ctx.schema.getCollection(collection) : null;
				const suggestion = suggestSeoMetadata(
					{
						id: entry.id,
						collection,
						slug: entry.slug,
						data: entry.data,
						seo: entry.seo,
						titleField: schema?.titleField ?? null,
						siteName: ctx.site.name,
					},
					settings,
				);

				return { ok: true, collection, id: entry.id, suggestion };
			},
		},

		llms: {
			public: true,
			methods: ["GET", "HEAD"],
			request: { body: "none" },
			response: "raw",
			cacheControl: "public, max-age=300, stale-while-revalidate=600",
			handler: async (_routeCtx, ctx) => {
				const aioSettings = await getAioSettings(ctx);
				if (!aioSettings.enableLlmsTxt) {
					return pluginResponse({
						status: 404,
						headers: {
							"Content-Type": "text/plain; charset=utf-8",
							"X-Content-Type-Options": "nosniff",
						},
						body: { kind: "text", value: "llms.txt is disabled.\n" },
					});
				}
				const content = await buildSiteLlmsTxt(ctx);
				return pluginResponse({
					status: 200,
					headers: {
						"Content-Type": "text/plain; charset=utf-8",
						"X-Content-Type-Options": "nosniff",
					},
					body: { kind: "text", value: content },
				});
			},
		},

		markdown: {
			public: true,
			methods: ["GET", "HEAD"],
			request: { body: "none" },
			response: "raw",
			cacheControl: "public, max-age=300, stale-while-revalidate=600",
			handler: async (routeCtx, ctx) => {
				const notFound = (message = "Entry not found.\n") =>
					pluginResponse({
						status: 404,
						headers: {
							"Content-Type": "text/plain; charset=utf-8",
							"X-Content-Type-Options": "nosniff",
						},
						body: { kind: "text", value: message },
					});

				const [aioSettings, seoSettings] = await Promise.all([
					getAioSettings(ctx),
					getSeoSettings(ctx),
				]);
				if (!aioSettings.enableMarkdownEndpoint || !ctx.content || !ctx.schema) {
					return notFound("Markdown endpoint is disabled.\n");
				}

				const collection = readQueryParam(routeCtx.input, routeCtx.request.url, "collection");
				const id = readQueryParam(routeCtx.input, routeCtx.request.url, "id");
				const slug = readQueryParam(routeCtx.input, routeCtx.request.url, "slug");

				if (
					!collection ||
					collection.length > 128 ||
					!/^[a-zA-Z0-9_-]+$/.test(collection) ||
					(!id && !slug) ||
					id.length > 128 ||
					slug.length > 256
				) {
					return notFound("Specify collection and slug (or id).\n");
				}

				// Allow only non-hidden, SEO-enabled (or explicitly targeted) collections
				const allCollections = await ctx.schema.listCollections();
				const explicitTargets = seoSettings.targetCollections;
				const colSchema = allCollections.find((c) => {
					if (c.slug !== collection) return false;
					if (c.hidden) return false;
					if (explicitTargets.length > 0) return explicitTargets.includes(c.slug);
					return c.hasSeo;
				});
				if (!colSchema) {
					return notFound();
				}

				let entry = id ? await ctx.content.get(collection, id) : null;
				if (!entry && slug) {
					let cursor: string | undefined;
					for (let pageIdx = 0; pageIdx < 3; pageIdx += 1) {
						const page = await ctx.content.list(collection, { limit: 100, cursor });
						const found = page.items.find((item) => item.slug === slug);
						if (found) {
							entry = found;
							break;
						}
						if (!page.hasMore || !page.cursor) break;
						cursor = page.cursor;
					}
				}

				const isNoIndex = entry?.seo?.noIndex === true;

				if (!entry || entry.status !== "published" || isNoIndex) {
					return notFound();
				}

				const [schemaSettings, meta] = await Promise.all([
					getSchemaSettings(ctx),
					getEntrySeoMeta(ctx, collection, entry.id),
				]);
				const siteUrl = (schemaSettings.entityUrl || ctx.url("/") || "").replace(/\/+$/, "");
				const md = entryToCleanMarkdown(
					{
						id: entry.id,
						collection,
						slug: entry.slug,
						status: entry.status,
						locale: entry.locale,
						data: entry.data,
						seo: entry.seo,
						titleField: colSchema.titleField ?? null,
						focusKeyword: meta?.focusKeyword ?? "",
						aboutTopic: meta?.aboutTopic ?? "",
						publishedAt: entry.publishedAt ?? null,
						updatedAt: entry.updatedAt ?? null,
						siteName: ctx.site.name,
					},
					siteUrl,
				);

				return pluginResponse({
					status: 200,
					headers: {
						"Content-Type": "text/markdown; charset=utf-8",
						"X-Content-Type-Options": "nosniff",
					},
					body: { kind: "text", value: md },
				});
			},
		},

		"api/aio/analyze": {
			permission: "content:read",
			methods: ["POST"],
			handler: async (routeCtx, ctx) => {
				const raw = isObj(routeCtx.input) ? routeCtx.input : null;
				const collection = raw && typeof raw.collection === "string" ? raw.collection.trim() : "";
				const id = raw && typeof raw.id === "string" ? raw.id.trim() : "";
				const aboutTopic = raw && typeof raw.aboutTopic === "string" ? raw.aboutTopic.trim() : undefined;
				if (!collection || !id) {
					return { ok: false, error: "INVALID_INPUT" };
				}
				if (!ctx.content) {
					return { ok: false, error: "CONTENT_UNAVAILABLE" };
				}

				const entry = await ctx.content.get(collection, id);
				if (!entry) {
					return { ok: false, error: "NOT_FOUND" };
				}

				const [settings, aioSettings, schemaSettings, schema, meta] = await Promise.all([
					getSeoSettings(ctx),
					getAioSettings(ctx),
					getSchemaSettings(ctx),
					ctx.schema ? ctx.schema.getCollection(collection) : Promise.resolve(null),
					getEntrySeoMeta(ctx, collection, id),
				]);

				const aio = analyzeEntryAio(
					{
						id: entry.id,
						collection,
						slug: entry.slug,
						status: entry.status,
						locale: entry.locale,
						data: entry.data,
						seo: entry.seo,
						titleField: schema?.titleField ?? null,
						focusKeyword: meta?.focusKeyword ?? "",
						aboutTopic: aboutTopic ?? meta?.aboutTopic ?? "",
						publishedAt: entry.publishedAt ?? null,
						updatedAt: entry.updatedAt ?? null,
						siteName: ctx.site.name,
					},
					settings,
					aioSettings,
					schemaSettings,
				);
				const issueTags = extractAioIssueTags(aio);

				return { ok: true, collection, id: entry.id, aio, issueTags };
			},
		},

		"api/aio/llms-preview": {
			permission: "content:read",
			methods: ["POST", "GET"],
			handler: async (routeCtx, ctx) => {
				const raw = isObj(routeCtx.input) ? routeCtx.input : {};
				const maxEntries =
					typeof raw.maxEntries === "number" && Number.isFinite(raw.maxEntries)
						? Math.min(200, Math.max(1, Math.round(raw.maxEntries)))
						: undefined;
				const collection = typeof raw.collection === "string" ? raw.collection.trim() : "";
				const id = typeof raw.id === "string" ? raw.id.trim() : "";

				const [aioSettings, llmsTxt] = await Promise.all([
					getAioSettings(ctx),
					buildSiteLlmsTxt(ctx, maxEntries),
				]);

				let markdown: string | undefined;
				if (collection && id && ctx.content) {
					const entry = await ctx.content.get(collection, id);
					if (entry) {
						const [schemaSettings, schema, meta] = await Promise.all([
							getSchemaSettings(ctx),
							ctx.schema ? ctx.schema.getCollection(collection) : Promise.resolve(null),
							getEntrySeoMeta(ctx, collection, id),
						]);
						const siteUrl = (schemaSettings.entityUrl || ctx.url("/") || "").replace(/\/+$/, "");
						markdown = entryToCleanMarkdown(
							{
								id: entry.id,
								collection,
								slug: entry.slug,
								status: entry.status,
								locale: entry.locale,
								data: entry.data,
								seo: entry.seo,
								titleField: schema?.titleField ?? null,
								focusKeyword: meta?.focusKeyword ?? "",
								aboutTopic: meta?.aboutTopic ?? "",
								publishedAt: entry.publishedAt ?? null,
								updatedAt: entry.updatedAt ?? null,
								siteName: ctx.site.name,
							},
							siteUrl,
						);
					}
				}

				return {
					ok: true,
					enabled: aioSettings.enableLlmsTxt,
					markdownEnabled: aioSettings.enableMarkdownEndpoint,
					llmsTxt,
					...(markdown !== undefined ? { markdown } : {}),
				};
			},
		},
	},

	mcp: {
		tools: {
			analyzeContentSeo: {
				description:
					"Analyze a single EmDash content entry for SEO score, title/description length, headings, image alt text, links, focus keyword usage, and AIO readiness.",
				route: "api/analyze",
				input: analyzeContentInput,
				destructive: false,
			},
			runSiteSeoAudit: {
				description:
					"Run a site-wide SEO and AIO audit across all SEO-enabled or routable collections and return overall health metrics plus lowest-scoring entries.",
				route: "api/audit",
				input: runAuditInput,
				destructive: false,
			},
			getSeoAuditReport: {
				description:
					"Retrieve the latest cached site-wide SEO & AIO audit summary and filtered list of audited entries.",
				route: "api/report",
				input: getReportInput,
				destructive: false,
			},
			suggestSeoMetadata: {
				description:
					"Generate recommended SEO title, meta description, and keyword suggestions from an entry's title and body content.",
				route: "api/suggest",
				input: suggestInput,
				destructive: false,
			},
			analyzeContentAio: {
				description:
					"Analyze a single EmDash content entry for AI citation readiness (AIO score 0-100): opening summary, structured blocks, Q&A headings, quantitative data, source links, entity clarity, E-E-A-T, and schema readiness.",
				route: "api/aio/analyze",
				input: analyzeAioInput,
				destructive: false,
			},
			getLlmsTxtPreview: {
				description:
					"Preview the generated llms.txt site directory and optionally export clean Markdown with YAML frontmatter for a specific content entry.",
				route: "api/aio/llms-preview",
				input: llmsPreviewInput,
				destructive: false,
			},
		},
	},
};

export default plugin;
