import type { PluginContext } from "emdash/plugin";
import { analyzeEntryAio, extractAioIssueTags } from "./aio.js";
import { analyzeEntrySeo, extractIssueTags, resolveEntryTitle } from "./analyzer.js";
import type {
	AioSettings,
	EntrySeoMetaRecord,
	SchemaSettings,
	SeoSettings,
	SiteAuditSummary,
	StoredAuditRecord,
} from "./types.js";
import {
	DEFAULT_AIO_SETTINGS,
	DEFAULT_SCHEMA_SETTINGS,
	DEFAULT_SEO_SETTINGS,
} from "./types.js";

const SETTINGS_KEY = "seo_settings";
const SCHEMA_SETTINGS_KEY = "schema_settings";
const AIO_SETTINGS_KEY = "aio_settings";
const SUMMARY_KV_KEY = "cache:site_audit_summary";

export function auditRecordId(collection: string, entryId: string): string {
	return `${collection}:${entryId}`;
}

export async function getSeoSettings(ctx: PluginContext): Promise<SeoSettings> {
	const stored = await ctx.settings.get<Partial<SeoSettings>>(SETTINGS_KEY);
	return {
		...DEFAULT_SEO_SETTINGS,
		...(stored ?? {}),
		targetCollections: Array.isArray(stored?.targetCollections) ? stored.targetCollections : [],
	};
}

export async function saveSeoSettings(
	ctx: PluginContext,
	next: Partial<SeoSettings>,
): Promise<SeoSettings> {
	const current = await getSeoSettings(ctx);
	const merged: SeoSettings = { ...current, ...next };
	await ctx.settings.set(SETTINGS_KEY, merged);
	return merged;
}

export async function getSchemaSettings(ctx: PluginContext): Promise<SchemaSettings> {
	const stored = await ctx.settings.get<Partial<SchemaSettings>>(SCHEMA_SETTINGS_KEY);
	return {
		...DEFAULT_SCHEMA_SETTINGS,
		...(stored ?? {}),
	};
}

export async function saveSchemaSettings(
	ctx: PluginContext,
	next: Partial<SchemaSettings>,
): Promise<SchemaSettings> {
	const current = await getSchemaSettings(ctx);
	const merged: SchemaSettings = { ...current, ...next };
	await ctx.settings.set(SCHEMA_SETTINGS_KEY, merged);
	return merged;
}

export async function getAioSettings(ctx: PluginContext): Promise<AioSettings> {
	const stored = await ctx.settings.get<Partial<AioSettings>>(AIO_SETTINGS_KEY);
	return {
		...DEFAULT_AIO_SETTINGS,
		...(stored ?? {}),
		authorSameAs: Array.isArray(stored?.authorSameAs) ? stored.authorSameAs : [],
	};
}

export async function saveAioSettings(
	ctx: PluginContext,
	next: Partial<AioSettings>,
): Promise<AioSettings> {
	const current = await getAioSettings(ctx);
	const merged: AioSettings = { ...current, ...next };
	await ctx.settings.set(AIO_SETTINGS_KEY, merged);
	return merged;
}

export async function getEntrySeoMeta(
	ctx: PluginContext,
	collection: string,
	entryId: string,
): Promise<EntrySeoMetaRecord | null> {
	const col = ctx.storage.keywords;
	if (!col) return null;
	const item = await col.get(auditRecordId(collection, entryId));
	return (item as EntrySeoMetaRecord | null) ?? null;
}

export async function saveEntrySeoMeta(
	ctx: PluginContext,
	record: Omit<EntrySeoMetaRecord, "updatedAt">,
): Promise<EntrySeoMetaRecord> {
	const col = ctx.storage.keywords;
	const full: EntrySeoMetaRecord = {
		...record,
		focusKeyword: record.focusKeyword.trim(),
		aboutTopic: record.aboutTopic !== undefined ? record.aboutTopic.trim() : undefined,
		updatedAt: new Date().toISOString(),
	};
	if (col) {
		await col.put(auditRecordId(record.collection, record.entryId), full);
	}
	return full;
}

export async function getCachedSummary(ctx: PluginContext): Promise<SiteAuditSummary | null> {
	return await ctx.kv.get<SiteAuditSummary>(SUMMARY_KV_KEY);
}

export async function auditSingleEntry(
	ctx: PluginContext,
	collection: string,
	entryId: string,
): Promise<StoredAuditRecord | null> {
	if (!ctx.content) return null;
	const entry = await ctx.content.get(collection, entryId);
	if (!entry) return null;

	const settings = await getSeoSettings(ctx);
	const aioSettings = await getAioSettings(ctx);
	const schemaSettings = await getSchemaSettings(ctx);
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
		aboutTopic: meta?.aboutTopic ?? "",
		publishedAt: entry.publishedAt ?? null,
		updatedAt: entry.updatedAt ?? null,
		siteName: ctx.site.name,
	};
	const analysis = analyzeEntrySeo(analyzable, settings);
	const tags = extractIssueTags(analysis);
	const aioAnalysis = analyzeEntryAio(analyzable, settings, aioSettings, schemaSettings);
	const aioTags = extractAioIssueTags(aioAnalysis);

	const record: StoredAuditRecord = {
		collection,
		entryId: entry.id,
		title: analysis.effectiveTitle || resolveEntryTitle({ collection, slug: entry.slug, data: entry.data }) || entry.id,
		slug: entry.slug,
		locale: entry.locale,
		status: entry.status,
		score: analysis.score,
		grade: analysis.grade,
		errorCount: analysis.errorCount,
		warningCount: analysis.warningCount,
		missingDescription: analysis.effectiveDescription.length === 0,
		missingAltCount: analysis.metrics.imagesMissingAlt,
		duplicateTitle: false,
		issueTagsEn: tags.en,
		issueTagsJa: tags.ja,
		aioScore: aioAnalysis.score,
		aioGrade: aioAnalysis.grade,
		aioIssueTagsEn: aioTags.en,
		aioIssueTagsJa: aioTags.ja,
		focusKeyword: analysis.focusKeyword,
		updatedAt: new Date().toISOString(),
	};

	if (ctx.storage.audits) {
		await ctx.storage.audits.put(auditRecordId(collection, entry.id), record);
	}

	return record;
}

export async function deleteAuditRecord(
	ctx: PluginContext,
	collection: string,
	entryId: string,
): Promise<void> {
	const id = auditRecordId(collection, entryId);
	if (ctx.storage.audits) {
		await ctx.storage.audits.delete(id);
	}
	if (ctx.storage.keywords) {
		await ctx.storage.keywords.delete(id);
	}
}

export async function runFullSiteAudit(
	ctx: PluginContext,
	targetCollections?: string[],
): Promise<{ summary: SiteAuditSummary; records: StoredAuditRecord[] }> {
	if (!ctx.content || !ctx.schema) {
		const emptySummary: SiteAuditSummary = {
			totalEntries: 0,
			auditedAt: new Date().toISOString(),
			averageScore: 0,
			averageAioScore: 0,
			goodCount: 0,
			needsWorkCount: 0,
			poorCount: 0,
			missingDescriptionCount: 0,
			duplicateTitleCount: 0,
			missingAltEntriesCount: 0,
		};
		return { summary: emptySummary, records: [] };
	}

	const settings = await getSeoSettings(ctx);
	const aioSettings = await getAioSettings(ctx);
	const schemaSettings = await getSchemaSettings(ctx);
	const allCollections = await ctx.schema.listCollections();
	const explicitTargets =
		targetCollections && targetCollections.length > 0
			? targetCollections
			: settings.targetCollections;

	// By default, scan only SEO-enabled collections so form submissions / internal collections are excluded.
	const collections = allCollections.filter((c) => {
		if (c.hidden) return false;
		if (explicitTargets && explicitTargets.length > 0) {
			return explicitTargets.includes(c.slug);
		}
		return c.hasSeo;
	});

	// Clear stale audit records from previously scanned collections
	if (ctx.storage.audits) {
		let clearCursor: string | undefined;
		for (let i = 0; i < 20; i += 1) {
			const existing = await ctx.storage.audits.query({ limit: 100, cursor: clearCursor });
			if (existing.items.length > 0) {
				await ctx.storage.audits.deleteMany(existing.items.map((row) => row.id));
			}
			if (!existing.hasMore || !existing.cursor) break;
			clearCursor = existing.cursor;
		}
	}

	const titleCounts = new Map<string, number>();
	const draftRecords: StoredAuditRecord[] = [];

	for (const col of collections) {
		let cursor: string | undefined;
		let pages = 0;

		while (pages < 20) {
			pages += 1;
			const page = await ctx.content.list(col.slug, { limit: 100, cursor });
			for (const entry of page.items) {
				const meta = await getEntrySeoMeta(ctx, col.slug, entry.id);
				const analyzable = {
					id: entry.id,
					collection: col.slug,
					slug: entry.slug,
					status: entry.status,
					locale: entry.locale,
					data: entry.data,
					seo: entry.seo,
					titleField: col.titleField,
					focusKeyword: meta?.focusKeyword ?? "",
					aboutTopic: meta?.aboutTopic ?? "",
					publishedAt: entry.publishedAt ?? null,
					updatedAt: entry.updatedAt ?? null,
					siteName: ctx.site.name,
				};
				const analysis = analyzeEntrySeo(analyzable, settings);
				const tags = extractIssueTags(analysis);
				const aioAnalysis = analyzeEntryAio(analyzable, settings, aioSettings, schemaSettings);
				const aioTags = extractAioIssueTags(aioAnalysis);

				const title =
					analysis.effectiveTitle ||
					resolveEntryTitle({
						collection: col.slug,
						slug: entry.slug,
						data: entry.data,
						titleField: col.titleField,
					}) ||
					entry.id;

				const normalizedTitle = title.trim().toLowerCase();
				if (normalizedTitle) {
					titleCounts.set(normalizedTitle, (titleCounts.get(normalizedTitle) ?? 0) + 1);
				}

				draftRecords.push({
					collection: col.slug,
					entryId: entry.id,
					title,
					slug: entry.slug,
					locale: entry.locale,
					status: entry.status,
					score: analysis.score,
					grade: analysis.grade,
					errorCount: analysis.errorCount,
					warningCount: analysis.warningCount,
					missingDescription: analysis.effectiveDescription.length === 0,
					missingAltCount: analysis.metrics.imagesMissingAlt,
					duplicateTitle: false,
					issueTagsEn: tags.en,
					issueTagsJa: tags.ja,
					aioScore: aioAnalysis.score,
					aioGrade: aioAnalysis.grade,
					aioIssueTagsEn: aioTags.en,
					aioIssueTagsJa: aioTags.ja,
					focusKeyword: analysis.focusKeyword,
					updatedAt: new Date().toISOString(),
				});
			}

			if (!page.hasMore || !page.cursor) break;
			cursor = page.cursor;
		}
	}

	let scoreSum = 0;
	let aioScoreSum = 0;
	let goodCount = 0;
	let needsWorkCount = 0;
	let poorCount = 0;
	let missingDescriptionCount = 0;
	let duplicateTitleCount = 0;
	let missingAltEntriesCount = 0;

	const batch: Array<{ id: string; data: StoredAuditRecord }> = [];

	for (const rec of draftRecords) {
		const isDuplicate = (titleCounts.get(rec.title.trim().toLowerCase()) ?? 0) > 1;
		rec.duplicateTitle = isDuplicate;
		if (isDuplicate) duplicateTitleCount += 1;
		if (rec.missingDescription) missingDescriptionCount += 1;
		if (rec.missingAltCount > 0) missingAltEntriesCount += 1;

		scoreSum += rec.score;
		aioScoreSum += rec.aioScore ?? 0;
		if (rec.grade === "good") goodCount += 1;
		else if (rec.grade === "needs-work") needsWorkCount += 1;
		else poorCount += 1;

		batch.push({
			id: auditRecordId(rec.collection, rec.entryId),
			data: rec,
		});
	}

	if (ctx.storage.audits && batch.length > 0) {
		await ctx.storage.audits.putMany(batch);
	}

	const summary: SiteAuditSummary = {
		totalEntries: draftRecords.length,
		auditedAt: new Date().toISOString(),
		averageScore: draftRecords.length > 0 ? Math.round(scoreSum / draftRecords.length) : 0,
		averageAioScore: draftRecords.length > 0 ? Math.round(aioScoreSum / draftRecords.length) : 0,
		goodCount,
		needsWorkCount,
		poorCount,
		missingDescriptionCount,
		duplicateTitleCount,
		missingAltEntriesCount,
	};

	await ctx.kv.set(SUMMARY_KV_KEY, summary);
	return { summary, records: draftRecords };
}
