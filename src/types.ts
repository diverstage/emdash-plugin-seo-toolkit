export type SeoGrade = "good" | "needs-work" | "poor";

export type CheckSeverity = "pass" | "warning" | "error" | "info";

export type SchemaEntityType = "Organization" | "Person";

export type ContentSchemaType =
	| "auto"
	| "Article"
	| "BlogPosting"
	| "NewsArticle"
	| "TechArticle"
	| "WebPage";

export type TwitterCardType = "summary_large_image" | "summary" | "none";

export type TitlePreset =
	| "title_site"
	| "title_dash_site"
	| "title_desc"
	| "title_site_desc"
	| "title_only"
	| "custom";

export type TitlePart = "none" | "title" | "siteName" | "description";

export const TITLE_PRESET_TEMPLATES: Record<Exclude<TitlePreset, "custom">, string> = {
	title_site: "{{title}} | {{siteName}}",
	title_dash_site: "{{title}} - {{siteName}}",
	title_desc: "{{title}} | {{description}}",
	title_site_desc: "{{title}} | {{siteName}} | {{description}}",
	title_only: "{{title}}",
};

export function buildCustomTitleTemplate(
	separator: string,
	part1: TitlePart,
	part2: TitlePart,
	part3: TitlePart,
): string {
	const tokenMap: Record<Exclude<TitlePart, "none">, string> = {
		title: "{{title}}",
		siteName: "{{siteName}}",
		description: "{{description}}",
	};
	const parts = [part1, part2, part3]
		.filter((p): p is Exclude<TitlePart, "none"> => p !== "none")
		.map((p) => tokenMap[p]);
	if (parts.length === 0) return "{{title}}";
	return parts.join(separator);
}

export interface SeoSettings {
	titleMinLength: number;
	titleMaxLength: number;
	descriptionMinLength: number;
	descriptionMaxLength: number;
	minWordCount: number;
	minCjkCharCount: number;
	titlePreset: TitlePreset;
	titleTemplate: string;
	customSeparator: string;
	customPart1: TitlePart;
	customPart2: TitlePart;
	customPart3: TitlePart;
	titleSuffix: string;
	targetCollections: string[];
	autoAuditOnSave: boolean;
	weeklyAuditCron: boolean;
	enforcePublishGate: boolean;
	publishMinScore: number;
	requireMetaDescriptionOnPublish: boolean;
}

export interface SchemaSettings {
	enableOrganizationSchema: boolean;
	entityType: SchemaEntityType;
	entityName: string;
	entityUrl: string;
	logoUrl: string;
	sameAs: string[];
	enableWebSiteSchema: boolean;
	searchUrlTemplate: string;
	enableBreadcrumbs: boolean;
	homeBreadcrumbLabel: string;
	enableFaqSchema: boolean;
	twitterCard: TwitterCardType;
	twitterSite: string;
	defaultRobots: string;
}

export interface AioSettings {
	enableLlmsTxt: boolean;
	enableMarkdownEndpoint: boolean;
	llmsSiteSummary: string;
	llmsMaxEntries: number;
	enableSpeakable: boolean;
	speakableSelectors: string;
	nlwebUrl: string;
	authorName: string;
	authorUrl: string;
	authorJobTitle: string;
	authorSameAs: string[];
}

export interface EntrySeoMetaRecord {
	collection: string;
	entryId: string;
	focusKeyword: string;
	aboutTopic?: string;
	schemaType: ContentSchemaType;
	enableFaq: boolean;
	updatedAt: string;
}

export interface SeoCheckResult {
	id: string;
	category: "meta" | "content" | "keyword" | "technical";
	severity: CheckSeverity;
	weight: number;
	earned: number;
	labelKey: string;
	detail: string;
	detailJa?: string;
	recommendation?: string;
	recommendationJa?: string;
}

export interface ExtractedFaqItem {
	question: string;
	answer: string;
}

export interface ContentMetrics {
	wordCount: number;
	cjkCharCount: number;
	isCjkDominant: boolean;
	readingTimeMinutes: number;
	headingCounts: {
		h1: number;
		h2: number;
		h3: number;
		h4: number;
	};
	imageCount: number;
	imagesMissingAlt: number;
	internalLinkCount: number;
	externalLinkCount: number;
	faqItems: ExtractedFaqItem[];
}

export interface SeoAnalysisResult {
	score: number;
	grade: SeoGrade;
	effectiveTitle: string;
	effectiveDescription: string;
	focusKeyword: string;
	metrics: ContentMetrics;
	checks: SeoCheckResult[];
	errorCount: number;
	warningCount: number;
	passCount: number;
}

export interface AioAnalysisResult {
	score: number;
	grade: SeoGrade;
	checks: SeoCheckResult[];
	errorCount: number;
	warningCount: number;
	passCount: number;
}

export interface SeoSuggestion {
	suggestedTitle: string;
	suggestedDescription: string;
	extractedKeywords: string[];
}

export interface StoredAuditRecord {
	collection: string;
	entryId: string;
	title: string;
	slug: string | null;
	locale: string | null;
	status: string;
	score: number;
	grade: SeoGrade;
	errorCount: number;
	warningCount: number;
	missingDescription: boolean;
	missingAltCount: number;
	duplicateTitle: boolean;
	issueTagsEn?: string[];
	issueTagsJa?: string[];
	aioScore?: number;
	aioGrade?: SeoGrade;
	aioIssueTagsEn?: string[];
	aioIssueTagsJa?: string[];
	focusKeyword: string;
	updatedAt: string;
}

export interface SiteAuditSummary {
	totalEntries: number;
	auditedAt: string;
	averageScore: number;
	averageAioScore?: number;
	goodCount: number;
	needsWorkCount: number;
	poorCount: number;
	missingDescriptionCount: number;
	duplicateTitleCount: number;
	missingAltEntriesCount: number;
}

export const DEFAULT_SEO_SETTINGS: SeoSettings = {
	titleMinLength: 25,
	titleMaxLength: 60,
	descriptionMinLength: 70,
	descriptionMaxLength: 160,
	minWordCount: 300,
	minCjkCharCount: 600,
	titlePreset: "title_site",
	titleTemplate: "{{title}} | {{siteName}}",
	customSeparator: " | ",
	customPart1: "title",
	customPart2: "siteName",
	customPart3: "none",
	titleSuffix: "",
	targetCollections: [],
	autoAuditOnSave: true,
	weeklyAuditCron: false,
	enforcePublishGate: false,
	publishMinScore: 60,
	requireMetaDescriptionOnPublish: false,
};

export const DEFAULT_SCHEMA_SETTINGS: SchemaSettings = {
	enableOrganizationSchema: true,
	entityType: "Organization",
	entityName: "",
	entityUrl: "",
	logoUrl: "",
	sameAs: [],
	enableWebSiteSchema: true,
	searchUrlTemplate: "",
	enableBreadcrumbs: true,
	homeBreadcrumbLabel: "Home",
	enableFaqSchema: true,
	twitterCard: "summary_large_image",
	twitterSite: "",
	defaultRobots: "",
};

export const DEFAULT_AIO_SETTINGS: AioSettings = {
	enableLlmsTxt: false,
	enableMarkdownEndpoint: false,
	llmsSiteSummary: "",
	llmsMaxEntries: 50,
	enableSpeakable: false,
	speakableSelectors: "h1, article p:first-of-type",
	nlwebUrl: "",
	authorName: "",
	authorUrl: "",
	authorJobTitle: "",
	authorSameAs: [],
};
