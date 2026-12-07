import type { PageMetadataEvent } from "emdash/plugin";
import { applyTitleTemplate } from "./analyzer.js";
import type {
	AioSettings,
	ContentSchemaType,
	ExtractedFaqItem,
	SchemaSettings,
} from "./types.js";

export interface StructuredDataInput {
	page: PageMetadataEvent["page"];
	schemaSettings: SchemaSettings;
	siteName: string;
	siteUrl: string;
	titleTemplate?: string;
	entrySchemaType?: ContentSchemaType;
	faqItems?: ExtractedFaqItem[];
	wordCount?: number;
	aioSettings?: AioSettings;
	entryAboutTopic?: string;
	focusKeyword?: string;
	inLanguage?: string;
}

export type MetadataContribution =
	| { kind: "meta"; name: string; content: string; key?: string }
	| { kind: "property"; property: string; content: string; key?: string }
	| {
			kind: "link";
			rel: "canonical" | "alternate" | "author" | "license" | "nlweb" | "site.standard.document";
			href: string;
			hreflang?: string;
			key?: string;
	  }
	| { kind: "jsonld"; id?: string; graph: Record<string, unknown> | Array<Record<string, unknown>> };

function toAbsoluteUrl(urlOrPath: string, siteUrl: string): string {
	const trimmed = urlOrPath.trim();
	if (/^https?:\/\//i.test(trimmed)) return trimmed;
	const base = siteUrl.replace(/\/+$/, "");
	const path = trimmed.startsWith("/") ? trimmed : `/${trimmed}`;
	return `${base}${path}`;
}

function humanizeSegment(segment: string): string {
	return decodeURIComponent(segment)
		.replace(/[-_]+/g, " ")
		.replace(/\b\w/g, (ch) => ch.toUpperCase());
}

function buildBreadcrumbNode(
	page: PageMetadataEvent["page"],
	siteUrl: string,
	homeLabel: string,
): Record<string, unknown> | null {
	// Respect PublicPageContext.breadcrumbs contract verbatim:
	// - [] means explicitly no breadcrumbs (e.g., homepage)
	// - non-empty array means use verbatim
	// - undefined means derive from path
	if (Array.isArray(page.breadcrumbs)) {
		if (page.breadcrumbs.length === 0) return null;
		return {
			"@type": "BreadcrumbList",
			"@id": `${toAbsoluteUrl(page.path, siteUrl)}#breadcrumb`,
			itemListElement: page.breadcrumbs.map((item, idx) => ({
				"@type": "ListItem",
				position: idx + 1,
				name: item.name,
				item: toAbsoluteUrl(item.url, siteUrl),
			})),
		};
	}

	const normalizedPath = page.path.replace(/\/+$/, "");
	if (!normalizedPath || normalizedPath === "") {
		return null;
	}

	const segments = normalizedPath.split("/").filter(Boolean);
	if (segments.length === 0) return null;

	const items: Array<{ name: string; url: string }> = [
		{ name: homeLabel || "Home", url: toAbsoluteUrl("/", siteUrl) },
	];

	let acc = "";
	for (let i = 0; i < segments.length; i += 1) {
		acc += `/${segments[i]}`;
		const isLast = i === segments.length - 1;
		const label =
			isLast && (page.pageTitle || page.title)
				? (page.pageTitle ?? page.title ?? humanizeSegment(segments[i]))
				: humanizeSegment(segments[i]);
		items.push({
			name: label,
			url: toAbsoluteUrl(acc, siteUrl),
		});
	}

	return {
		"@type": "BreadcrumbList",
		"@id": `${toAbsoluteUrl(page.path, siteUrl)}#breadcrumb`,
		itemListElement: items.map((item, idx) => ({
			"@type": "ListItem",
			position: idx + 1,
			name: item.name,
			item: item.url,
		})),
	};
}

export function buildPageMetadataContributions(
	input: StructuredDataInput,
): MetadataContribution[] {
	const {
		page,
		schemaSettings,
		siteName,
		siteUrl,
		titleTemplate,
		entrySchemaType,
		faqItems,
		wordCount,
		aioSettings,
		entryAboutTopic,
		focusKeyword,
		inLanguage,
	} = input;
	const resolvedSiteUrl = (schemaSettings.entityUrl || page.siteUrl || siteUrl || "").replace(/\/+$/, "");
	const resolvedSiteName = schemaSettings.entityName || page.siteName || siteName || "";
	const resolvedLanguage = (inLanguage || page.locale || "").trim();
	const contributions: MetadataContribution[] = [];

	// 0. Dynamic title template for og:title & twitter:title (applied on all pages including homepage)
	const basePageTitle = page.pageTitle ?? page.title;
	if (titleTemplate && titleTemplate.trim() && basePageTitle) {
		const formattedTitle = applyTitleTemplate(titleTemplate, {
			title: basePageTitle,
			siteName: resolvedSiteName,
			description: page.description ?? "",
		});
		if (formattedTitle) {
			contributions.push({
				kind: "property",
				property: "og:title",
				content: formattedTitle,
			});
			contributions.push({
				kind: "meta",
				name: "twitter:title",
				content: formattedTitle,
			});
		}
	}

	// 1. Twitter / X Card meta tags (omit custom `key` so EmDash core deduplicates by `name`)
	if (schemaSettings.twitterCard !== "none") {
		contributions.push({
			kind: "meta",
			name: "twitter:card",
			content: schemaSettings.twitterCard,
		});
		if (schemaSettings.twitterSite.trim()) {
			const handle = schemaSettings.twitterSite.trim().startsWith("@")
				? schemaSettings.twitterSite.trim()
				: `@${schemaSettings.twitterSite.trim()}`;
			contributions.push({
				kind: "meta",
				name: "twitter:site",
				content: handle,
			});
		}
	}

	// 2. Default robots fallback (only when page has no explicit robots set)
	if (!page.seo?.robots && schemaSettings.defaultRobots.trim()) {
		contributions.push({
			kind: "meta",
			name: "robots",
			content: schemaSettings.defaultRobots.trim(),
		});
	}

	// 2.5. Optional NLWeb discovery link (absolute http/https URL only)
	const nlwebUrl = aioSettings?.nlwebUrl?.trim() ?? "";
	if (/^https?:\/\//i.test(nlwebUrl)) {
		contributions.push({
			kind: "link",
			rel: "nlweb",
			href: nlwebUrl,
		});
	}

	// Collect all Schema.org entities into a single unified @graph using id: "primary"
	// so EmDash core deduplicates its default primary JSON-LD (no duplicate <script> tags).
	const graphNodes: Array<Record<string, unknown>> = [];

	// 3. Organization / Person node
	if (schemaSettings.enableOrganizationSchema && resolvedSiteName && resolvedSiteUrl) {
		const entityNode: Record<string, unknown> = {
			"@type": schemaSettings.entityType,
			"@id": `${resolvedSiteUrl}/#identity`,
			name: resolvedSiteName,
			url: resolvedSiteUrl,
		};
		if (schemaSettings.logoUrl.trim()) {
			entityNode.logo = toAbsoluteUrl(schemaSettings.logoUrl.trim(), resolvedSiteUrl);
		}
		if (schemaSettings.sameAs.length > 0) {
			entityNode.sameAs = schemaSettings.sameAs;
		}
		graphNodes.push(entityNode);
	}

	// 4. WebSite node (linked to publisher identity, with optional SearchAction)
	if (schemaSettings.enableWebSiteSchema && resolvedSiteName && resolvedSiteUrl) {
		const websiteNode: Record<string, unknown> = {
			"@type": "WebSite",
			"@id": `${resolvedSiteUrl}/#website`,
			name: resolvedSiteName,
			url: resolvedSiteUrl,
		};
		if (resolvedLanguage) {
			websiteNode.inLanguage = resolvedLanguage;
		}
		if (schemaSettings.enableOrganizationSchema) {
			websiteNode.publisher = { "@id": `${resolvedSiteUrl}/#identity` };
		}
		if (schemaSettings.searchUrlTemplate.trim()) {
			websiteNode.potentialAction = {
				"@type": "SearchAction",
				target: {
					"@type": "EntryPoint",
					urlTemplate: schemaSettings.searchUrlTemplate.trim(),
				},
				"query-input": "required name=search_term_string",
			};
		}
		graphNodes.push(websiteNode);
	}

	// 5. BreadcrumbList node
	if (schemaSettings.enableBreadcrumbs && resolvedSiteUrl) {
		const breadcrumbNode = buildBreadcrumbNode(
			page,
			resolvedSiteUrl,
			schemaSettings.homeBreadcrumbLabel,
		);
		if (breadcrumbNode) {
			graphNodes.push(breadcrumbNode);
		}
	}

	// 6. Rich Article / Custom Schema node for content pages
	if (page.kind === "content" && page.content) {
		const resolvedType: string =
			entrySchemaType && entrySchemaType !== "auto"
				? entrySchemaType
				: page.content.collection === "pages"
					? "WebPage"
					: "BlogPosting";

		const headline = page.pageTitle ?? page.title;
		if (headline) {
			const pageUrl = page.canonical || page.url;
			const articleNode: Record<string, unknown> = {
				"@type": resolvedType,
				"@id": `${pageUrl}#content`,
				headline,
				url: pageUrl,
				mainEntityOfPage: {
					"@type": "WebPage",
					"@id": pageUrl,
				},
			};
			if (resolvedLanguage) {
				articleNode.inLanguage = resolvedLanguage;
			}
			if (resolvedSiteUrl) {
				articleNode.isPartOf = { "@id": `${resolvedSiteUrl}/#website` };
			}
			if (page.description) articleNode.description = page.description;
			if (page.image && resolvedSiteUrl) {
				articleNode.image = toAbsoluteUrl(page.image, resolvedSiteUrl);
			}
			if (page.articleMeta?.publishedTime) {
				articleNode.datePublished = page.articleMeta.publishedTime;
			}
			if (page.articleMeta?.modifiedTime) {
				articleNode.dateModified = page.articleMeta.modifiedTime;
			}
			const resolvedAuthorName =
				page.articleMeta?.author?.trim() || aioSettings?.authorName?.trim() || "";
			if (resolvedAuthorName) {
				const authorNode: Record<string, unknown> = {
					"@type": "Person",
					name: resolvedAuthorName,
				};
				const authorUrl = aioSettings?.authorUrl?.trim() ?? "";
				if (authorUrl) {
					authorNode.url = resolvedSiteUrl
						? toAbsoluteUrl(authorUrl, resolvedSiteUrl)
						: authorUrl;
				}
				const authorJobTitle = aioSettings?.authorJobTitle?.trim() ?? "";
				if (authorJobTitle) {
					authorNode.jobTitle = authorJobTitle;
				}
				const authorSameAs = (aioSettings?.authorSameAs ?? [])
					.map((u) => u.trim())
					.filter(Boolean);
				if (authorSameAs.length > 0) {
					authorNode.sameAs = authorSameAs;
				}
				articleNode.author = authorNode;
			}
			const resolvedAbout = (entryAboutTopic || focusKeyword || "").trim();
			if (resolvedAbout) {
				articleNode.about = {
					"@type": "Thing",
					name: resolvedAbout,
				};
			}
			if (aioSettings?.enableSpeakable) {
				const selectors = aioSettings.speakableSelectors
					.split(",")
					.map((s) => s.trim())
					.filter(Boolean);
				if (selectors.length > 0) {
					articleNode.speakable = {
						"@type": "SpeakableSpecification",
						cssSelector: selectors,
					};
				}
			}
			if (resolvedSiteName && resolvedSiteUrl) {
				articleNode.publisher = schemaSettings.enableOrganizationSchema
					? { "@id": `${resolvedSiteUrl}/#identity` }
					: {
							"@type": schemaSettings.entityType,
							name: resolvedSiteName,
						};
			}
			if (typeof wordCount === "number" && wordCount > 0) {
				articleNode.wordCount = wordCount;
			}

			graphNodes.push(articleNode);
		}
	}

	// 7. FAQPage node (auto-detected Q&A headings in content)
	if (schemaSettings.enableFaqSchema && faqItems && faqItems.length >= 2) {
		graphNodes.push({
			"@type": "FAQPage",
			mainEntity: faqItems.map((item) => ({
				"@type": "Question",
				name: item.question,
				acceptedAnswer: {
					"@type": "Answer",
					text: item.answer,
				},
			})),
		});
	}

	if (graphNodes.length > 0) {
		contributions.push({
			kind: "jsonld",
			id: "primary",
			graph: {
				"@context": "https://schema.org",
				"@graph": graphNodes,
			},
		});
	}

	return contributions;
}
