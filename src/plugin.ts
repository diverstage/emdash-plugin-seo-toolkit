import type { SandboxedPlugin } from "emdash/plugin";
import * as z from "zod/v4-mini";
import { analyzeEntrySeo, extractBodyFromEntry, suggestSeoMetadata } from "./analyzer.js";
import { detectUiLang, t } from "./i18n.js";
import {
	auditSingleEntry,
	deleteAuditRecord,
	getCachedSummary,
	getEntrySeoMeta,
	getSchemaSettings,
	getSeoSettings,
	runFullSiteAudit,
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
	DEFAULT_SCHEMA_SETTINGS,
	DEFAULT_SEO_SETTINGS,
	TITLE_PRESET_TEMPLATES,
} from "./types.js";
import {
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
	focusKeyword: z.optional(z.string()),
});

const runAuditInput = z.object({
	collections: z.optional(z.array(z.string())),
});

const getReportInput = z.object({
	grade: z.optional(z.enum(["all", "good", "needs-work", "poor"])),
	collection: z.optional(z.string()),
	limit: z.optional(z.number()),
});

const suggestInput = z.object({
	collection: z.string(),
	id: z.string(),
});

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
			const [schemaSettings, seoSettings] = await Promise.all([
				getSchemaSettings(ctx),
				getSeoSettings(ctx),
			]);
			let entrySchemaType: ContentSchemaType | undefined;
			let faqItems: Array<{ question: string; answer: string }> | undefined;
			let wordCount: number | undefined;

			if (event.page.kind === "content" && event.page.content) {
				const { collection, id } = event.page.content;
				const meta = await getEntrySeoMeta(ctx, collection, id);
				entrySchemaType = meta?.schemaType;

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
				siteName: ctx.site.name,
				siteUrl: ctx.url("/"),
				titleTemplate: seoSettings.titleTemplate,
				entrySchemaType,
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
				if (!interaction) {
					return await renderAuditPage(ctx, locale);
				}

				if (interaction.type === "widget_load") {
					return await renderDashboardWidget(ctx, locale);
				}

				if (interaction.type === "page_load") {
					if (interaction.page === "/schema") {
						return await renderSchemaPage(ctx, locale);
					}
					if (interaction.page === "/settings") {
						return await renderSettingsPage(ctx, locale);
					}
					return await renderAuditPage(ctx, locale);
				}

				if (interaction.type === "block_action") {
					if (interaction.action_id === "nav_audit") {
						return await renderAuditPage(ctx, locale, "all");
					}
					if (interaction.action_id === "nav_schema") {
						return await renderSchemaPage(ctx, locale);
					}
					if (interaction.action_id === "nav_settings") {
						return await renderSettingsPage(ctx, locale);
					}
					if (interaction.action_id === "nav_guide") {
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

				const settings = await getSeoSettings(ctx);
				const schema = ctx.schema ? await ctx.schema.getCollection(collection) : null;
				const meta = await getEntrySeoMeta(ctx, collection, id);

				const analysis = analyzeEntrySeo(
					{
						id: entry.id,
						collection,
						slug: entry.slug,
						status: entry.status,
						locale: entry.locale,
						data: entry.data,
						seo: entry.seo,
						titleField: schema?.titleField ?? null,
						focusKeyword: focusKeyword ?? meta?.focusKeyword ?? "",
						siteName: ctx.site.name,
					},
					settings,
				);

				return { ok: true, collection, id: entry.id, analysis };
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
	},

	mcp: {
		tools: {
			analyzeContentSeo: {
				description:
					"Analyze a single EmDash content entry for SEO score, title/description length, headings, image alt text, links, and focus keyword usage.",
				route: "api/analyze",
				input: analyzeContentInput,
				destructive: false,
			},
			runSiteSeoAudit: {
				description:
					"Run a site-wide SEO audit across all SEO-enabled or routable collections and return overall health metrics plus lowest-scoring entries.",
				route: "api/audit",
				input: runAuditInput,
				destructive: false,
			},
			getSeoAuditReport: {
				description:
					"Retrieve the latest cached site-wide SEO audit summary and filtered list of audited entries.",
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
		},
	},
};

export default plugin;
