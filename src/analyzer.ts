import type {
	ContentMetrics,
	ContentSchemaType,
	ExtractedFaqItem,
	SeoAnalysisResult,
	SeoCheckResult,
	SeoGrade,
	SeoSettings,
	SeoSuggestion,
} from "./types.js";
import { DEFAULT_SEO_SETTINGS } from "./types.js";

export interface AnalyzableEntry {
	id?: string;
	collection: string;
	slug: string | null;
	status?: string;
	locale?: string | null;
	data: Record<string, unknown>;
	seo?: {
		title: string | null;
		description: string | null;
		image: string | null;
		canonical: string | null;
		noIndex: boolean;
	};
	titleField?: string | null;
	focusKeyword?: string;
	aboutTopic?: string;
	publishedAt?: string | null;
	updatedAt?: string | null;
	authorName?: string | null;
	schemaType?: ContentSchemaType;
	siteName?: string;
	siteTagline?: string;
}

export interface ExtractedBody {
	plainText: string;
	firstParagraph: string;
	bodyParagraphs: string[];
	headingCounts: { h1: number; h2: number; h3: number; h4: number };
	headings: Array<{ level: number; text: string }>;
	imageCount: number;
	imagesMissingAlt: number;
	internalLinkCount: number;
	externalLinkCount: number;
	listCount: number;
	tableCount: number;
	codeBlockCount: number;
	blockquoteCount: number;
	faqItems: ExtractedFaqItem[];
}

const JA_QA_HEADING_REGEX =
	/(?:とは|の方法|の違い|とは何か|のやり方|の仕組み|のメリット|のデメリット)[。！]?$/;
const EN_QA_HEADING_REGEX =
	/^(?:what\s+(?:is|are)|how\s+(?:to|do|does)|why\s+(?:is|are|do|does)|when\s+to|which\s+is)\b/i;

function isQuestionHeading(text: string): boolean {
	return (
		/[?？]$/.test(text) ||
		/^Q[:.：\s]/i.test(text) ||
		JA_QA_HEADING_REGEX.test(text) ||
		EN_QA_HEADING_REGEX.test(text)
	);
}

const CJK_REGEX = /[\u3040-\u30ff\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff\uac00-\ud7af]/g;

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

function asNonEmptyString(value: unknown): string | null {
	if (typeof value !== "string") return null;
	const trimmed = value.trim();
	return trimmed.length > 0 ? trimmed : null;
}

function looksLikePortableText(value: unknown): value is Array<Record<string, unknown>> {
	if (!Array.isArray(value) || value.length === 0) return false;
	return value.some((item) => isRecord(item) && typeof item._type === "string");
}

function classifyUrl(href: string): "internal" | "external" | "other" {
	const trimmed = href.trim();
	if (!trimmed || trimmed.startsWith("#") || trimmed.startsWith("mailto:") || trimmed.startsWith("tel:")) {
		return "other";
	}
	if (trimmed.startsWith("/") && !trimmed.startsWith("//")) {
		return "internal";
	}
	if (/^https?:\/\//i.test(trimmed)) {
		return "external";
	}
	return "internal";
}

function extractTextFromPortableBlock(block: Record<string, unknown>): string {
	if (!Array.isArray(block.children)) return "";
	return block.children
		.map((child) => (isRecord(child) && typeof child.text === "string" ? child.text : ""))
		.join("");
}

function extractFromPortableText(blocks: Array<Record<string, unknown>>): ExtractedBody {
	const paragraphs: string[] = [];
	const bodyParagraphs: string[] = [];
	const headingCounts = { h1: 0, h2: 0, h3: 0, h4: 0 };
	const headings: Array<{ level: number; text: string }> = [];
	let imageCount = 0;
	let imagesMissingAlt = 0;
	let internalLinkCount = 0;
	let externalLinkCount = 0;
	let listCount = 0;
	let tableCount = 0;
	let codeBlockCount = 0;
	let blockquoteCount = 0;
	const faqItems: ExtractedFaqItem[] = [];

	let pendingQuestion: string | null = null;

	for (const block of blocks) {
		const blockType = typeof block._type === "string" ? block._type : "";

		if (blockType === "image") {
			imageCount += 1;
			const alt = asNonEmptyString(block.alt) ?? asNonEmptyString(block.caption);
			if (!alt) imagesMissingAlt += 1;
			pendingQuestion = null;
			continue;
		}

		if (blockType === "table" || blockType.toLowerCase().includes("table")) {
			tableCount += 1;
			pendingQuestion = null;
			continue;
		}

		if (blockType === "code" || blockType === "codeBlock") {
			codeBlockCount += 1;
			pendingQuestion = null;
			continue;
		}

		if (blockType === "block") {
			const text = extractTextFromPortableBlock(block).trim();
			const style = typeof block.style === "string" ? block.style : "normal";

			if (style === "h1") {
				headingCounts.h1 += 1;
				if (text) headings.push({ level: 1, text });
			} else if (style === "h2") {
				headingCounts.h2 += 1;
				if (text) headings.push({ level: 2, text });
			} else if (style === "h3") {
				headingCounts.h3 += 1;
				if (text) headings.push({ level: 3, text });
			} else if (style === "h4") {
				headingCounts.h4 += 1;
				if (text) headings.push({ level: 4, text });
			} else if (style === "blockquote") {
				blockquoteCount += 1;
			}

			if (typeof block.listItem === "string" && block.listItem.trim().length > 0) {
				listCount += 1;
			}

			if (text) {
				paragraphs.push(text);
				if (style === "normal") {
					bodyParagraphs.push(text);
				}

				if (style === "h2" || style === "h3" || style === "h4") {
					if (isQuestionHeading(text)) {
						pendingQuestion = text.replace(/^Q[:.：\s]+/i, "").trim();
					} else {
						pendingQuestion = null;
					}
				} else if (pendingQuestion && style === "normal") {
					const answer = text.replace(/^A[:.：\s]+/i, "").trim();
					if (answer.length >= 10 && faqItems.length < 20) {
						faqItems.push({ question: pendingQuestion, answer });
					}
					pendingQuestion = null;
				}
			}

			if (Array.isArray(block.markDefs)) {
				for (const def of block.markDefs) {
					if (!isRecord(def)) continue;
					const href = asNonEmptyString(def.href) ?? asNonEmptyString(def.url);
					if (!href) continue;
					const kind = classifyUrl(href);
					if (kind === "internal") internalLinkCount += 1;
					else if (kind === "external") externalLinkCount += 1;
				}
			}
			continue;
		}

		if (isRecord(block)) {
			if ("image" in block || "media" in block) {
				const alt = asNonEmptyString(block.alt);
				if (blockType.toLowerCase().includes("image")) {
					imageCount += 1;
					if (!alt) imagesMissingAlt += 1;
				}
			}
			pendingQuestion = null;
		}
	}

	const firstParagraph =
		bodyParagraphs.find((p) => p.length >= 20) ??
		bodyParagraphs[0] ??
		paragraphs.find((p) => p.length >= 20) ??
		paragraphs[0] ??
		"";
	return {
		plainText: paragraphs.join("\n\n"),
		firstParagraph,
		bodyParagraphs,
		headingCounts,
		headings,
		imageCount,
		imagesMissingAlt,
		internalLinkCount,
		externalLinkCount,
		listCount,
		tableCount,
		codeBlockCount,
		blockquoteCount,
		faqItems,
	};
}

function extractFromMarkdownOrText(raw: string): ExtractedBody {
	const headingCounts = { h1: 0, h2: 0, h3: 0, h4: 0 };
	const headings: Array<{ level: number; text: string }> = [];
	let imageCount = 0;
	let imagesMissingAlt = 0;
	let internalLinkCount = 0;
	let externalLinkCount = 0;
	let listCount = 0;
	let tableCount = 0;
	let codeBlockCount = 0;
	let blockquoteCount = 0;
	const faqItems: ExtractedFaqItem[] = [];

	const mdImageRegex = /!\[([^\]]*)\]\(([^)]+)\)/g;
	for (const match of raw.matchAll(mdImageRegex)) {
		imageCount += 1;
		if (!match[1] || match[1].trim().length === 0) {
			imagesMissingAlt += 1;
		}
	}

	const htmlImgRegex = /<img\b[^>]*>/gi;
	for (const match of raw.matchAll(htmlImgRegex)) {
		imageCount += 1;
		const altMatch = match[0].match(/\balt\s*=\s*["']([^"']*)["']/i);
		if (!altMatch || altMatch[1].trim().length === 0) {
			imagesMissingAlt += 1;
		}
	}

	const mdLinkRegex = /(?<!!)\[([^\]]+)\]\(([^)]+)\)/g;
	for (const match of raw.matchAll(mdLinkRegex)) {
		const kind = classifyUrl(match[2] ?? "");
		if (kind === "internal") internalLinkCount += 1;
		else if (kind === "external") externalLinkCount += 1;
	}

	const htmlLinkRegex = /<a\b[^>]*href\s*=\s*["']([^"']+)["'][^>]*>/gi;
	for (const match of raw.matchAll(htmlLinkRegex)) {
		const kind = classifyUrl(match[1] ?? "");
		if (kind === "internal") internalLinkCount += 1;
		else if (kind === "external") externalLinkCount += 1;
	}

	const lines = raw.split(/\r?\n/);
	const paragraphs: string[] = [];
	const bodyParagraphs: string[] = [];
	let pendingQuestion: string | null = null;
	let inCodeBlock = false;
	let inBlockquote = false;

	for (const line of lines) {
		const trimmed = line.trim();
		if (!trimmed) {
			inBlockquote = false;
			continue;
		}

		if (/^(?:```|~~~)/.test(trimmed)) {
			if (!inCodeBlock) {
				codeBlockCount += 1;
				inCodeBlock = true;
			} else {
				inCodeBlock = false;
			}
			inBlockquote = false;
			pendingQuestion = null;
			continue;
		}

		if (inCodeBlock) {
			continue;
		}

		if (/^>\s?/.test(trimmed)) {
			if (!inBlockquote) {
				blockquoteCount += 1;
				inBlockquote = true;
			}
		} else {
			inBlockquote = false;
		}

		if (/^\|?(?:\s*:?-{3,}:?\s*\|)+\s*:?-{3,}:?\s*\|?$/.test(trimmed)) {
			tableCount += 1;
			continue;
		}

		if (/^(?:[-*+]|\d+[.)])\s+/.test(trimmed)) {
			listCount += 1;
		}

		const hMatch = trimmed.match(/^(#{1,4})\s+(.+)$/);
		if (hMatch) {
			const level = hMatch[1].length;
			const headingText = hMatch[2].trim();
			if (level === 1) headingCounts.h1 += 1;
			else if (level === 2) headingCounts.h2 += 1;
			else if (level === 3) headingCounts.h3 += 1;
			else if (level === 4) headingCounts.h4 += 1;
			headings.push({ level, text: headingText });

			if (level >= 2 && isQuestionHeading(headingText)) {
				pendingQuestion = headingText.replace(/^Q[:.：\s]+/i, "").trim();
			} else {
				pendingQuestion = null;
			}
			paragraphs.push(headingText);
			continue;
		}

		const cleaned = trimmed
			.replace(/!\[([^\]]*)\]\([^)]+\)/g, "")
			.replace(/\[([^\]]+)\]\([^)]+\)/g, "$1")
			.replace(/<[^>]+>/g, " ")
			.replace(/[`*_~>]/g, "")
			.replace(/\s+/g, " ")
			.trim();

		if (cleaned) {
			paragraphs.push(cleaned);
			bodyParagraphs.push(cleaned);
			if (pendingQuestion && cleaned.length >= 10 && faqItems.length < 20) {
				faqItems.push({
					question: pendingQuestion,
					answer: cleaned.replace(/^A[:.：\s]+/i, "").trim(),
				});
				pendingQuestion = null;
			}
		}
	}

	const firstParagraph =
		bodyParagraphs.find((p) => p.length >= 20) ??
		bodyParagraphs[0] ??
		paragraphs.find((p) => p.length >= 20) ??
		paragraphs[0] ??
		"";
	return {
		plainText: paragraphs.join("\n\n"),
		firstParagraph,
		bodyParagraphs,
		headingCounts,
		headings,
		imageCount,
		imagesMissingAlt,
		internalLinkCount,
		externalLinkCount,
		listCount,
		tableCount,
		codeBlockCount,
		blockquoteCount,
		faqItems,
	};
}

export function resolveEntryTitle(entry: AnalyzableEntry): string {
	const data = entry.data;
	if (entry.titleField) {
		const explicit = asNonEmptyString(data[entry.titleField]);
		if (explicit) return explicit;
	}
	for (const key of ["title", "name", "headline", "heading", "label"]) {
		const candidate = asNonEmptyString(data[key]);
		if (candidate) return candidate;
	}
	return entry.slug ?? "";
}

export function resolveEntryExcerpt(entry: AnalyzableEntry): string {
	const data = entry.data;
	for (const key of ["excerpt", "summary", "description", "subtitle", "lead", "intro"]) {
		const candidate = asNonEmptyString(data[key]);
		if (candidate) return candidate;
	}
	return "";
}

export function extractBodyFromEntry(entry: AnalyzableEntry): ExtractedBody {
	const data = entry.data;
	const preferredKeys = ["content", "body", "article", "markdown", "text", "richText"];

	for (const key of preferredKeys) {
		const value = data[key];
		if (looksLikePortableText(value)) {
			return extractFromPortableText(value);
		}
		if (typeof value === "string" && value.trim().length > 0) {
			return extractFromMarkdownOrText(value);
		}
	}

	for (const value of Object.values(data)) {
		if (looksLikePortableText(value)) {
			return extractFromPortableText(value);
		}
	}

	const fallbackTexts = Object.entries(data)
		.filter(([k, v]) => typeof v === "string" && v.trim().length > 40 && k !== "title" && k !== "slug")
		.map(([, v]) => String(v));

	if (fallbackTexts.length > 0) {
		return extractFromMarkdownOrText(fallbackTexts.join("\n\n"));
	}

	return {
		plainText: "",
		firstParagraph: "",
		bodyParagraphs: [],
		headingCounts: { h1: 0, h2: 0, h3: 0, h4: 0 },
		headings: [],
		imageCount: 0,
		imagesMissingAlt: 0,
		internalLinkCount: 0,
		externalLinkCount: 0,
		listCount: 0,
		tableCount: 0,
		codeBlockCount: 0,
		blockquoteCount: 0,
		faqItems: [],
	};
}

function countMetrics(body: ExtractedBody): ContentMetrics {
	const text = body.plainText.trim();
	const cjkMatches = text.match(CJK_REGEX);
	const cjkCharCount = cjkMatches ? cjkMatches.length : 0;

	const nonCjkText = text.replace(CJK_REGEX, " ").trim();
	const latinWords = nonCjkText.length > 0 ? nonCjkText.split(/\s+/).filter(Boolean).length : 0;

	const totalMeaningfulUnits = cjkCharCount + latinWords;
	const isCjkDominant = totalMeaningfulUnits > 0 && cjkCharCount / totalMeaningfulUnits >= 0.35;

	const minutes = isCjkDominant
		? Math.max(1, Math.ceil((cjkCharCount + latinWords * 2) / 500))
		: Math.max(1, Math.ceil((latinWords + cjkCharCount / 2) / 220));

	return {
		wordCount: latinWords,
		cjkCharCount,
		isCjkDominant,
		readingTimeMinutes: text.length === 0 ? 0 : minutes,
		headingCounts: body.headingCounts,
		imageCount: body.imageCount,
		imagesMissingAlt: body.imagesMissingAlt,
		internalLinkCount: body.internalLinkCount,
		externalLinkCount: body.externalLinkCount,
		faqItems: body.faqItems,
	};
}

function countOccurrences(haystack: string, needle: string): number {
	const lowerHay = haystack.toLowerCase();
	const lowerNeedle = needle.toLowerCase().trim();
	if (!lowerNeedle) return 0;
	let count = 0;
	let idx = 0;
	while (true) {
		const found = lowerHay.indexOf(lowerNeedle, idx);
		if (found === -1) break;
		count += 1;
		idx = found + lowerNeedle.length;
	}
	return count;
}

export function gradeFromScore(score: number): SeoGrade {
	if (score >= 80) return "good";
	if (score >= 50) return "needs-work";
	return "poor";
}

export function applyTitleTemplate(
	template: string,
	vars: { title: string; siteName?: string; tagline?: string; description?: string },
): string {
	const raw = template.trim();
	if (!raw) return vars.title;

	const replaced = raw
		.replace(/\{\{\s*title\s*\}\}/gi, vars.title.trim())
		.replace(/\{\{\s*siteName\s*\}\}/gi, (vars.siteName ?? "").trim())
		.replace(/\{\{\s*tagline\s*\}\}/gi, (vars.tagline ?? "").trim())
		.replace(/\{\{\s*description\s*\}\}/gi, (vars.description ?? "").trim());

	// Clean dangling separators when optional variables are empty
	return replaced
		.replace(/\s*[|\-–—»·]\s*$/g, "")
		.replace(/^\s*[|\-–—»·]\s*/g, "")
		.replace(/\s{2,}/g, " ")
		.trim();
}

export function extractIssueTags(analysis: SeoAnalysisResult): { en: string[]; ja: string[] } {
	const en: string[] = [];
	const ja: string[] = [];

	for (const check of analysis.checks) {
		if (check.severity !== "error" && check.severity !== "warning") continue;

		switch (check.labelKey) {
			case "check_title_missing":
				en.push("No title");
				ja.push("タイトル未設定");
				break;
			case "check_title_short":
				en.push(`Short title (${analysis.effectiveTitle.length})`);
				ja.push(`タイトル短すぎ(${analysis.effectiveTitle.length}字)`);
				break;
			case "check_title_long":
				en.push(`Long title (${analysis.effectiveTitle.length})`);
				ja.push(`タイトル長すぎ(${analysis.effectiveTitle.length}字)`);
				break;
			case "check_desc_missing":
				en.push("No meta desc");
				ja.push("メタ説明なし");
				break;
			case "check_desc_short":
				en.push(`Short desc (${analysis.effectiveDescription.length})`);
				ja.push(`メタ説明短すぎ(${analysis.effectiveDescription.length}字)`);
				break;
			case "check_desc_long":
				en.push(`Long desc (${analysis.effectiveDescription.length})`);
				ja.push(`メタ説明長すぎ(${analysis.effectiveDescription.length}字)`);
				break;
			case "check_content_empty":
				en.push("Empty body");
				ja.push("本文なし");
				break;
			case "check_content_thin": {
				const count = analysis.metrics.isCjkDominant
					? `${analysis.metrics.cjkCharCount}字`
					: `${analysis.metrics.wordCount}w`;
				en.push(`Thin content (${count})`);
				ja.push(`本文少なすぎ(${count})`);
				break;
			}
			case "check_content_short": {
				const count = analysis.metrics.isCjkDominant
					? `${analysis.metrics.cjkCharCount}字`
					: `${analysis.metrics.wordCount}w`;
				en.push(`Short content (${count})`);
				ja.push(`本文やや少なめ(${count})`);
				break;
			}
			case "check_heading_h1":
				en.push("H1 in body");
				ja.push("本文内にH1あり");
				break;
			case "check_heading_missing":
				en.push("No H2/H3");
				ja.push("見出し(H2/H3)なし");
				break;
			case "check_image_alt_missing":
				en.push(`Missing alt (${analysis.metrics.imagesMissingAlt})`);
				ja.push(`画像alt漏れ(${analysis.metrics.imagesMissingAlt}件)`);
				break;
			case "check_links_none":
				en.push("No links");
				ja.push("リンクなし");
				break;
			case "check_slug_missing":
				en.push("No slug");
				ja.push("スラッグなし");
				break;
			case "check_slug_long":
				en.push("Long slug");
				ja.push("スラッグ長すぎ");
				break;
			case "check_kw_title_missing":
				en.push("Keyword not in title");
				ja.push("KWがタイトルにない");
				break;
			case "check_kw_desc_missing":
				en.push("Keyword not in desc");
				ja.push("KWが説明文にない");
				break;
			case "check_kw_body_intro":
				en.push("Keyword not in body");
				ja.push("KWが本文にない");
				break;
			default:
				break;
		}
	}

	return { en, ja };
}

export function analyzeEntrySeo(
	entry: AnalyzableEntry,
	settings: SeoSettings = DEFAULT_SEO_SETTINGS,
): SeoAnalysisResult {
	const contentTitle = resolveEntryTitle(entry);
	const effectiveTitle = asNonEmptyString(entry.seo?.title) ?? contentTitle;
	const effectiveDescription = asNonEmptyString(entry.seo?.description) ?? "";
	const focusKeyword = (entry.focusKeyword ?? "").trim();

	const body = extractBodyFromEntry(entry);
	const metrics = countMetrics(body);
	const checks: SeoCheckResult[] = [];

	// 1. Title check (weight: 20)
	const titleLen = effectiveTitle.length;
	if (titleLen === 0) {
		checks.push({
			id: "title-length",
			category: "meta",
			severity: "error",
			weight: 20,
			earned: 0,
			labelKey: "check_title_missing",
			detail: "Title is empty.",
			detailJa: "タイトルが未設定です。",
			recommendation: `Add a clear title between ${settings.titleMinLength} and ${settings.titleMaxLength} characters.`,
			recommendationJa: `${settings.titleMinLength}〜${settings.titleMaxLength}文字程度で分かりやすいタイトルを設定してください。`,
		});
	} else if (titleLen < settings.titleMinLength) {
		checks.push({
			id: "title-length",
			category: "meta",
			severity: "warning",
			weight: 20,
			earned: 11,
			labelKey: "check_title_short",
			detail: `Title is ${titleLen} chars (recommended: ${settings.titleMinLength}-${settings.titleMaxLength}).`,
			detailJa: `タイトルが ${titleLen} 文字と短めです（推奨: ${settings.titleMinLength}〜${settings.titleMaxLength}文字）。`,
			recommendation: "Expand the title to better describe the page topic for search results.",
			recommendationJa: "検索結果で内容が伝わるよう、キーワードを含めてもう少し具体的にしてください。",
		});
	} else if (titleLen > settings.titleMaxLength) {
		checks.push({
			id: "title-length",
			category: "meta",
			severity: "warning",
			weight: 20,
			earned: 13,
			labelKey: "check_title_long",
			detail: `Title is ${titleLen} chars (recommended max: ${settings.titleMaxLength}).`,
			detailJa: `タイトルが ${titleLen} 文字と長めです（推奨上限: ${settings.titleMaxLength}文字）。`,
			recommendation: "Shorten the SEO title so it is not truncated in search results.",
			recommendationJa: "検索結果で途中省略されないよう、SEO タイトルを簡潔に調整してください。",
		});
	} else {
		checks.push({
			id: "title-length",
			category: "meta",
			severity: "pass",
			weight: 20,
			earned: 20,
			labelKey: "check_title_ok",
			detail: `Title length is optimal (${titleLen} chars).`,
			detailJa: `タイトル文字数は適切です（${titleLen}文字）。`,
		});
	}

	// 2. Meta description check (weight: 20)
	const descLen = effectiveDescription.length;
	if (descLen === 0) {
		checks.push({
			id: "meta-description",
			category: "meta",
			severity: "error",
			weight: 20,
			earned: 0,
			labelKey: "check_desc_missing",
			detail: "Meta description is not set.",
			detailJa: "メタディスクリプションが未設定です。",
			recommendation: `Write a compelling meta description (${settings.descriptionMinLength}-${settings.descriptionMaxLength} chars).`,
			recommendationJa: `記事編集画面の SEO パネルから ${settings.descriptionMinLength}〜${settings.descriptionMaxLength} 文字で要約を設定してください。`,
		});
	} else if (descLen < settings.descriptionMinLength) {
		checks.push({
			id: "meta-description",
			category: "meta",
			severity: "warning",
			weight: 20,
			earned: 11,
			labelKey: "check_desc_short",
			detail: `Meta description is ${descLen} chars (recommended: ${settings.descriptionMinLength}-${settings.descriptionMaxLength}).`,
			detailJa: `メタディスクリプションが ${descLen} 文字と短めです（推奨: ${settings.descriptionMinLength}〜${settings.descriptionMaxLength}文字）。`,
			recommendation: "Add more detail to improve click-through rate from search results.",
			recommendationJa: "検索結果のクリック率を高めるため、もう少し詳しく内容を説明してください。",
		});
	} else if (descLen > settings.descriptionMaxLength) {
		checks.push({
			id: "meta-description",
			category: "meta",
			severity: "warning",
			weight: 20,
			earned: 13,
			labelKey: "check_desc_long",
			detail: `Meta description is ${descLen} chars (recommended max: ${settings.descriptionMaxLength}).`,
			detailJa: `メタディスクリプションが ${descLen} 文字と長めです（推奨上限: ${settings.descriptionMaxLength}文字）。`,
			recommendation: "Trim the meta description so key information is not cut off.",
			recommendationJa: "重要な情報が途切れないよう、簡潔にまとめてください。",
		});
	} else {
		checks.push({
			id: "meta-description",
			category: "meta",
			severity: "pass",
			weight: 20,
			earned: 20,
			labelKey: "check_desc_ok",
			detail: `Meta description length is optimal (${descLen} chars).`,
			detailJa: `メタディスクリプションの長さは適切です（${descLen}文字）。`,
		});
	}

	// 3. Content length / depth check (weight: 18)
	const volumeCount = metrics.isCjkDominant ? metrics.cjkCharCount : metrics.wordCount;
	const volumeTarget = metrics.isCjkDominant ? settings.minCjkCharCount : settings.minWordCount;
	const volumeUnit = metrics.isCjkDominant ? "chars" : "words";
	const volumeUnitJa = metrics.isCjkDominant ? "文字" : "語";

	if (volumeCount === 0) {
		checks.push({
			id: "content-length",
			category: "content",
			severity: "error",
			weight: 18,
			earned: 0,
			labelKey: "check_content_empty",
			detail: "No body content detected.",
			detailJa: "本文が検出されませんでした。",
			recommendation: `Add substantive content (at least ${volumeTarget} ${volumeUnit}).`,
			recommendationJa: `検索エンジンに評価されるよう、最低 ${volumeTarget}${volumeUnitJa} 以上の本文を記載してください。`,
		});
	} else if (volumeCount < Math.floor(volumeTarget * 0.5)) {
		checks.push({
			id: "content-length",
			category: "content",
			severity: "error",
			weight: 18,
			earned: 5,
			labelKey: "check_content_thin",
			detail: `Thin content: ${volumeCount} ${volumeUnit} (recommended: ${volumeTarget}+ ${volumeUnit}).`,
			detailJa: `本文が ${volumeCount}${volumeUnitJa} と少なすぎます（推奨: ${volumeTarget}${volumeUnitJa}以上）。`,
			recommendation: "Expand the article with deeper explanations, examples, or FAQs.",
			recommendationJa: "具体的な解説・事例・FAQ などを追記して情報量を充実させてください。",
		});
	} else if (volumeCount < volumeTarget) {
		checks.push({
			id: "content-length",
			category: "content",
			severity: "warning",
			weight: 18,
			earned: 12,
			labelKey: "check_content_short",
			detail: `Content has ${volumeCount} ${volumeUnit} (recommended: ${volumeTarget}+ ${volumeUnit}).`,
			detailJa: `本文は ${volumeCount}${volumeUnitJa} です（推奨: ${volumeTarget}${volumeUnitJa}以上）。`,
			recommendation: "Consider adding more detail to cover the topic thoroughly.",
			recommendationJa: "トピックを網羅できるよう、補足説明の追加を検討してください。",
		});
	} else {
		checks.push({
			id: "content-length",
			category: "content",
			severity: "pass",
			weight: 18,
			earned: 18,
			labelKey: "check_content_ok",
			detail: `Good content depth (${volumeCount} ${volumeUnit}, ~${metrics.readingTimeMinutes} min read).`,
			detailJa: `十分な本文ボリュームがあります（${volumeCount}${volumeUnitJa}・読了目安 約${metrics.readingTimeMinutes}分）。`,
		});
	}

	// 4. Heading structure check (weight: 12)
	const subheadings = metrics.headingCounts.h2 + metrics.headingCounts.h3;
	if (metrics.headingCounts.h1 > 0) {
		checks.push({
			id: "heading-structure",
			category: "content",
			severity: "warning",
			weight: 12,
			earned: 6,
			labelKey: "check_heading_h1",
			detail: `Found ${metrics.headingCounts.h1} H1 heading(s) inside body content.`,
			detailJa: `本文内に H1 見出しが ${metrics.headingCounts.h1} 件含まれています。`,
			recommendation: "Use H2/H3 in the body and reserve H1 for the main page title.",
			recommendationJa: "H1 はページタイトル専用にし、本文内の見出しは H2 / H3 を使用してください。",
		});
	} else if (subheadings === 0 && volumeCount >= Math.floor(volumeTarget * 0.5)) {
		checks.push({
			id: "heading-structure",
			category: "content",
			severity: "warning",
			weight: 12,
			earned: 5,
			labelKey: "check_heading_missing",
			detail: "No H2 or H3 subheadings found.",
			detailJa: "本文内に H2 / H3 見出しがありません。",
			recommendation: "Break up long content with descriptive H2/H3 subheadings.",
			recommendationJa: "読みやすさと SEO のため、H2 / H3 見出しで文章を構造化してください。",
		});
	} else {
		checks.push({
			id: "heading-structure",
			category: "content",
			severity: "pass",
			weight: 12,
			earned: 12,
			labelKey: "check_heading_ok",
			detail: `Well-structured headings (H2: ${metrics.headingCounts.h2}, H3: ${metrics.headingCounts.h3}).`,
			detailJa: `見出し構造は良好です（H2: ${metrics.headingCounts.h2}件 / H3: ${metrics.headingCounts.h3}件）。`,
		});
	}

	// 5. Image alt text check (weight: 10)
	if (metrics.imageCount > 0 && metrics.imagesMissingAlt > 0) {
		checks.push({
			id: "image-alt",
			category: "content",
			severity: "warning",
			weight: 10,
			earned: 4,
			labelKey: "check_image_alt_missing",
			detail: `${metrics.imagesMissingAlt} of ${metrics.imageCount} image(s) missing alt text.`,
			detailJa: `${metrics.imageCount} 枚中 ${metrics.imagesMissingAlt} 枚の画像に alt 属性が未設定です。`,
			recommendation: "Add descriptive alt text to all images for accessibility and image SEO.",
			recommendationJa: "アクセシビリティと画像検索のため、すべての画像に代替テキスト（alt）を設定してください。",
		});
	} else if (metrics.imageCount > 0) {
		checks.push({
			id: "image-alt",
			category: "content",
			severity: "pass",
			weight: 10,
			earned: 10,
			labelKey: "check_image_alt_ok",
			detail: `All ${metrics.imageCount} image(s) have alt text.`,
			detailJa: `全 ${metrics.imageCount} 枚の画像に alt 属性が設定されています。`,
		});
	} else {
		checks.push({
			id: "image-alt",
			category: "content",
			severity: "info",
			weight: 10,
			earned: 8,
			labelKey: "check_image_none",
			detail: "No inline images detected in body.",
			detailJa: "本文内に画像がありません。",
			recommendation: "Adding relevant visuals with alt text can improve engagement.",
			recommendationJa: "関連画像（alt 付き）を追加すると読者の理解度と滞在時間が向上します。",
		});
	}

	// 6. Internal & external links check (weight: 10)
	const totalLinks = metrics.internalLinkCount + metrics.externalLinkCount;
	if (totalLinks === 0 && volumeCount >= 100) {
		checks.push({
			id: "links",
			category: "content",
			severity: "warning",
			weight: 10,
			earned: 4,
			labelKey: "check_links_none",
			detail: "No internal or external links found.",
			detailJa: "本文内に内部リンク・外部リンクが 1 件もありません。",
			recommendation: "Add internal links to related pages and authoritative external references.",
			recommendationJa: "関連ページへの内部リンクや信頼できる参考元へのリンクを追加してください。",
		});
	} else if (metrics.internalLinkCount === 0 && metrics.externalLinkCount > 0) {
		checks.push({
			id: "links",
			category: "content",
			severity: "info",
			weight: 10,
			earned: 7,
			labelKey: "check_links_no_internal",
			detail: `Found ${metrics.externalLinkCount} external link(s), 0 internal links.`,
			detailJa: `外部リンク ${metrics.externalLinkCount} 件・内部リンク 0 件です。`,
			recommendation: "Consider linking to related content on your own site.",
			recommendationJa: "サイト内の関連記事への内部リンクを追加すると回遊性が上がります。",
		});
	} else {
		checks.push({
			id: "links",
			category: "content",
			severity: "pass",
			weight: 10,
			earned: 10,
			labelKey: "check_links_ok",
			detail: `Links: ${metrics.internalLinkCount} internal, ${metrics.externalLinkCount} external.`,
			detailJa: `リンク構成は良好です（内部 ${metrics.internalLinkCount}件 / 外部 ${metrics.externalLinkCount}件）。`,
		});
	}

	// 7. Slug hygiene check (weight: 10)
	const slug = (entry.slug ?? "").trim();
	if (!slug) {
		checks.push({
			id: "slug",
			category: "technical",
			severity: "warning",
			weight: 10,
			earned: 5,
			labelKey: "check_slug_missing",
			detail: "Entry has no slug.",
			detailJa: "URL スラッグが未設定です。",
			recommendation: "Set a short, readable, hyphen-separated slug.",
			recommendationJa: "簡潔で分かりやすい英数字ハイフン区切りのスラッグを設定してください。",
		});
	} else if (slug.length > 75) {
		checks.push({
			id: "slug",
			category: "technical",
			severity: "warning",
			weight: 10,
			earned: 6,
			labelKey: "check_slug_long",
			detail: `Slug is ${slug.length} chars (recommended max: 75).`,
			detailJa: `URL スラッグが ${slug.length} 文字と長すぎます（推奨上限: 75文字）。`,
			recommendation: "Shorten the URL slug to keep URLs clean and shareable.",
			recommendationJa: "URL を短く分かりやすく整理してください。",
		});
	} else {
		checks.push({
			id: "slug",
			category: "technical",
			severity: "pass",
			weight: 10,
			earned: 10,
			labelKey: "check_slug_ok",
			detail: `Clean slug (${slug.length} chars).`,
			detailJa: `URL スラッグの長さは適切です（${slug.length}文字）。`,
		});
	}

	// 8. Focus keyword checks (optional)
	if (focusKeyword.length > 0) {
		const kwInTitle = countOccurrences(effectiveTitle, focusKeyword) > 0;
		checks.push({
			id: "keyword-title",
			category: "keyword",
			severity: kwInTitle ? "pass" : "warning",
			weight: 10,
			earned: kwInTitle ? 10 : 0,
			labelKey: kwInTitle ? "check_kw_title_ok" : "check_kw_title_missing",
			detail: kwInTitle
				? `Focus keyword "${focusKeyword}" appears in the title.`
				: `Focus keyword "${focusKeyword}" is missing from the title.`,
			detailJa: kwInTitle
				? `フォーカスキーワード「${focusKeyword}」がタイトルに含まれています。`
				: `フォーカスキーワード「${focusKeyword}」がタイトルに含まれていません。`,
			recommendation: kwInTitle ? undefined : "Include the focus keyword naturally in the title.",
			recommendationJa: kwInTitle ? undefined : "タイトル内にキーワードを自然に含めてください。",
		});

		const kwInDesc = countOccurrences(effectiveDescription, focusKeyword) > 0;
		checks.push({
			id: "keyword-description",
			category: "keyword",
			severity: kwInDesc ? "pass" : "warning",
			weight: 8,
			earned: kwInDesc ? 8 : 0,
			labelKey: kwInDesc ? "check_kw_desc_ok" : "check_kw_desc_missing",
			detail: kwInDesc
				? `Focus keyword "${focusKeyword}" appears in the meta description.`
				: `Focus keyword "${focusKeyword}" is missing from the meta description.`,
			detailJa: kwInDesc
				? `フォーカスキーワード「${focusKeyword}」がメタディスクリプションに含まれています。`
				: `フォーカスキーワード「${focusKeyword}」がメタディスクリプションに含まれていません。`,
			recommendation: kwInDesc
				? undefined
				: "Include the focus keyword in the meta description for search highlighting.",
			recommendationJa: kwInDesc
				? undefined
				: "検索結果で太字強調されるよう、メタディスクリプションにも含めてください。",
		});

		const kwInIntro = countOccurrences(body.firstParagraph, focusKeyword) > 0;
		const kwTotalCount = countOccurrences(body.plainText, focusKeyword);
		checks.push({
			id: "keyword-body",
			category: "keyword",
			severity: kwInIntro ? "pass" : kwTotalCount > 0 ? "info" : "warning",
			weight: 10,
			earned: kwInIntro ? 10 : kwTotalCount > 0 ? 6 : 0,
			labelKey: kwInIntro ? "check_kw_body_ok" : "check_kw_body_intro",
			detail:
				kwTotalCount > 0
					? `Focus keyword appears ${kwTotalCount} time(s) in body${kwInIntro ? " (including intro)" : ""}.`
					: `Focus keyword "${focusKeyword}" does not appear in body content.`,
			detailJa:
				kwTotalCount > 0
					? `キーワードは本文内に ${kwTotalCount} 回出現しています${kwInIntro ? "（冒頭段落含む）" : ""}。`
					: `フォーカスキーワード「${focusKeyword}」が本文内に出現していません。`,
			recommendation: kwInIntro
				? undefined
				: "Mention the focus keyword within the opening paragraph.",
			recommendationJa: kwInIntro
				? undefined
				: "本文の冒頭段落にフォーカスキーワードを自然に含めてください。",
		});
	}

	if (entry.seo?.noIndex) {
		checks.push({
			id: "noindex",
			category: "technical",
			severity: "info",
			weight: 0,
			earned: 0,
			labelKey: "check_noindex",
			detail: "This entry is marked noindex and will be excluded from search engines.",
			detailJa: "この記事は noindex 設定のため、検索エンジンにインデックスされません。",
		});
	}

	const totalWeight = checks.reduce((sum, c) => sum + c.weight, 0);
	const totalEarned = checks.reduce((sum, c) => sum + c.earned, 0);
	const score = totalWeight > 0 ? Math.round((totalEarned / totalWeight) * 100) : 0;

	return {
		score,
		grade: gradeFromScore(score),
		effectiveTitle,
		effectiveDescription,
		focusKeyword,
		metrics,
		checks,
		errorCount: checks.filter((c) => c.severity === "error").length,
		warningCount: checks.filter((c) => c.severity === "warning").length,
		passCount: checks.filter((c) => c.severity === "pass").length,
	};
}

function smartTruncate(text: string, maxLength: number): string {
	const normalized = text.replace(/\s+/g, " ").trim();
	if (normalized.length <= maxLength) return normalized;

	const slice = normalized.slice(0, maxLength - 1);
	const sentenceIdx = Math.max(
		slice.lastIndexOf("。"),
		slice.lastIndexOf(". "),
		slice.lastIndexOf("！"),
		slice.lastIndexOf("？"),
	);
	if (sentenceIdx >= Math.floor(maxLength * 0.55)) {
		return slice.slice(0, sentenceIdx + 1).trim();
	}

	const spaceIdx = slice.lastIndexOf(" ");
	if (spaceIdx >= Math.floor(maxLength * 0.6)) {
		return `${slice.slice(0, spaceIdx).trim()}…`;
	}

	return `${slice.trim()}…`;
}

export function suggestSeoMetadata(
	entry: AnalyzableEntry,
	settings: SeoSettings = DEFAULT_SEO_SETTINGS,
): SeoSuggestion {
	const rawTitle = resolveEntryTitle(entry) || entry.slug || "Untitled";
	const excerpt = resolveEntryExcerpt(entry);
	const body = extractBodyFromEntry(entry);
	const sourceText = excerpt || body.firstParagraph || body.plainText;
	const suggestedDescription = sourceText
		? smartTruncate(sourceText, settings.descriptionMaxLength)
		: "";

	let combinedTitle: string;
	if (settings.titleTemplate && settings.titleTemplate.trim()) {
		combinedTitle = applyTitleTemplate(settings.titleTemplate, {
			title: rawTitle,
			siteName: entry.siteName ?? "",
			tagline: entry.siteTagline ?? "",
			description: suggestedDescription,
		});
	} else {
		const suffix = settings.titleSuffix.trim();
		combinedTitle =
			suffix && !rawTitle.includes(suffix) ? `${rawTitle} ${suffix}`.trim() : rawTitle;
	}
	const suggestedTitle = smartTruncate(combinedTitle || rawTitle, settings.titleMaxLength);

	const stopWords = new Set([
		"this",
		"that",
		"with",
		"from",
		"your",
		"about",
		"into",
		"more",
		"have",
		"will",
		"what",
		"when",
		"where",
		"which",
		"their",
		"there",
		"these",
		"those",
	]);
	const freq = new Map<string, number>();
	const combined = `${rawTitle} ${body.firstParagraph}`;
	for (const token of combined.toLowerCase().match(/[a-z][a-z0-9-]{3,}/g) ?? []) {
		if (stopWords.has(token)) continue;
		freq.set(token, (freq.get(token) ?? 0) + 1);
	}
	const extractedKeywords = [...freq.entries()]
		.sort((a, b) => b[1] - a[1])
		.slice(0, 5)
		.map(([word]) => word);

	return {
		suggestedTitle,
		suggestedDescription,
		extractedKeywords,
	};
}
