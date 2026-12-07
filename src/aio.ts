import type { AnalyzableEntry } from "./analyzer.js";
import {
	extractBodyFromEntry,
	gradeFromScore,
	resolveEntryExcerpt,
	resolveEntryTitle,
} from "./analyzer.js";
import type {
	AioAnalysisResult,
	AioSettings,
	SchemaSettings,
	SeoCheckResult,
	SeoSettings,
} from "./types.js";
import {
	DEFAULT_AIO_SETTINGS,
	DEFAULT_SCHEMA_SETTINGS,
	DEFAULT_SEO_SETTINGS,
} from "./types.js";

const CJK_REGEX = /[\u3040-\u30ff\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff\uac00-\ud7af]/g;

const JA_INTRO_SIGNAL_REGEX = /(?:とは|結論|要約|ポイント|まとめると|概要|つまり|本記事では|解説します)/;
const EN_INTRO_SIGNAL_REGEX =
	/\b(?:is a|is an|refers to|defined as|in short|tl;dr|summary|key takeaway|bottom line|means that|this guide)\b/i;

const QUANTITATIVE_DATA_REGEX =
	/\d+(?:\.\d+)?\s*(?:%|％|倍|件|人|社|円|万円|億円|ドル|ms|kb|mb|gb|秒|分|時間|日|週間|ヶ月|か月|年|px|pt|x\b|k\b|m\b|b\b)|(?:19|20)\d{2}年|(?:19|20)\d{2}\b|\$\d[\d,.]*/gi;

const VAGUE_HEADINGS = new Set([
	"まとめ",
	"はじめに",
	"おわりに",
	"概要",
	"導入",
	"最後に",
	"さいごに",
	"総括",
	"introduction",
	"overview",
	"conclusion",
	"summary",
	"intro",
	"wrap up",
	"wrapping up",
	"final thoughts",
]);

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

function asString(value: unknown): string {
	return typeof value === "string" ? value.trim() : "";
}

function countUnits(text: string): { cjk: number; words: number; isCjk: boolean } {
	const cjk = (text.match(CJK_REGEX) ?? []).length;
	const nonCjk = text.replace(CJK_REGEX, " ").trim();
	const words = nonCjk.length > 0 ? nonCjk.split(/\s+/).filter(Boolean).length : 0;
	const total = cjk + words;
	return { cjk, words, isCjk: total > 0 && cjk / total >= 0.35 };
}

function resolveDateString(entry: AnalyzableEntry, kind: "published" | "updated"): string {
	const direct = kind === "published" ? entry.publishedAt : entry.updatedAt;
	if (direct && direct.trim()) return direct.trim();
	const keys =
		kind === "published"
			? ["publishedAt", "published_at", "datePublished", "date", "createdAt"]
			: ["updatedAt", "updated_at", "dateModified", "modifiedAt", "lastUpdated"];
	for (const key of keys) {
		const val = asString(entry.data[key]);
		if (val) return val;
	}
	return "";
}

function resolveAuthorName(entry: AnalyzableEntry, aioSettings: AioSettings): string {
	if (entry.authorName && entry.authorName.trim()) return entry.authorName.trim();
	const dataAuthor = entry.data.author;
	if (typeof dataAuthor === "string" && dataAuthor.trim()) return dataAuthor.trim();
	if (isRecord(dataAuthor) && typeof dataAuthor.name === "string" && dataAuthor.name.trim()) {
		return dataAuthor.name.trim();
	}
	return aioSettings.authorName.trim();
}

export function analyzeEntryAio(
	entry: AnalyzableEntry,
	seoSettings: SeoSettings = DEFAULT_SEO_SETTINGS,
	aioSettings: AioSettings = DEFAULT_AIO_SETTINGS,
	schemaSettings: SchemaSettings = DEFAULT_SCHEMA_SETTINGS,
): AioAnalysisResult {
	const body = extractBodyFromEntry(entry);
	const title = asString(entry.seo?.title) || resolveEntryTitle(entry);
	const description = asString(entry.seo?.description);
	const fullUnits = countUnits(body.plainText);
	const isCjk = fullUnits.isCjk;
	const volumeCount = isCjk ? fullUnits.cjk : fullUnits.words;
	const checks: SeoCheckResult[] = [];

	// 1. Conclusion-first / opening summary (weight: 18)
	const introText = (
		body.bodyParagraphs.slice(0, 2).join(" ") || body.firstParagraph
	).trim();
	const introUnits = countUnits(introText);
	const introLen = isCjk ? introUnits.cjk : introUnits.words;
	const hasIntroSignal = isCjk
		? JA_INTRO_SIGNAL_REGEX.test(introText)
		: EN_INTRO_SIGNAL_REGEX.test(introText);
	const introMin = isCjk ? 80 : 30;
	const introMax = isCjk ? 280 : 90;
	const introWall = isCjk ? 400 : 130;

	if (volumeCount === 0 || introLen === 0) {
		checks.push({
			id: "aio-intro-summary",
			category: "content",
			severity: "error",
			weight: 18,
			earned: 0,
			labelKey: "aio_intro_missing",
			detail: "No opening paragraph detected for AI summary extraction.",
			detailJa: "AI が要約として引用できる冒頭段落がありません。",
			recommendation: "Start with a concise 1-2 paragraph definition or key takeaway.",
			recommendationJa: "記事の冒頭 1〜2 段落で結論や定義を簡潔に述べてください。",
		});
	} else if (introLen >= introMin && introLen <= introMax && hasIntroSignal) {
		checks.push({
			id: "aio-intro-summary",
			category: "content",
			severity: "pass",
			weight: 18,
			earned: 18,
			labelKey: "aio_intro_ok",
			detail: `Strong opening summary (${introLen} ${isCjk ? "chars" : "words"}) with clear conclusion/definition signals.`,
			detailJa: `結論・定義シグナルを含む適切な長さの冒頭要約があります（${introLen}${isCjk ? "文字" : "語"}）。`,
		});
	} else if (introLen > introWall) {
		checks.push({
			id: "aio-intro-summary",
			category: "content",
			severity: "warning",
			weight: 18,
			earned: 6,
			labelKey: "aio_intro_wall",
			detail: `Opening text is too dense (${introLen} ${isCjk ? "chars" : "words"}).`,
			detailJa: `冒頭段落が長すぎます（${introLen}${isCjk ? "文字" : "語"}）。`,
			recommendation: `Split the opening into a concise summary (${introMin}-${introMax} ${isCjk ? "chars" : "words"}).`,
			recommendationJa: `冒頭は ${introMin}〜${introMax} ${isCjk ? "文字" : "語"}程度で結論を簡潔にまとめてください。`,
		});
	} else if ((introLen >= introMin && introLen <= introMax) || hasIntroSignal) {
		checks.push({
			id: "aio-intro-summary",
			category: "content",
			severity: "info",
			weight: 18,
			earned: 12,
			labelKey: "aio_intro_weak",
			detail: `Opening summary can be sharpened (${introLen} ${isCjk ? "chars" : "words"}).`,
			detailJa: `冒頭要約はさらに明確化できます（${introLen}${isCjk ? "文字" : "語"}）。`,
			recommendation: "State the core answer or definition explicitly in the first 1-2 paragraphs.",
			recommendationJa: "「〜とは」「結論として」などの明確な結論・定義表現を冒頭に入れてください。",
		});
	} else {
		checks.push({
			id: "aio-intro-summary",
			category: "content",
			severity: "warning",
			weight: 18,
			earned: 6,
			labelKey: "aio_intro_short",
			detail: `Opening paragraph is too brief (${introLen} ${isCjk ? "chars" : "words"}) for AI citation.`,
			detailJa: `冒頭段落が短く要約として不十分です（${introLen}${isCjk ? "文字" : "語"}）。`,
			recommendation: `Expand the lead to ${introMin}-${introMax} ${isCjk ? "chars" : "words"} with a clear takeaway.`,
			recommendationJa: `冒頭で ${introMin}〜${introMax} ${isCjk ? "文字" : "語"}程度の要点・定義を記述してください。`,
		});
	}

	// 2. Structured blocks for citability (weight: 16)
	const blockKinds =
		(body.listCount > 0 ? 1 : 0) +
		(body.tableCount > 0 ? 1 : 0) +
		(body.codeBlockCount > 0 ? 1 : 0);
	const totalBlocks = body.listCount + body.tableCount + body.codeBlockCount;
	const isLongEnoughForBlocks = isCjk
		? volumeCount >= Math.min(300, seoSettings.minCjkCharCount)
		: volumeCount >= Math.min(150, seoSettings.minWordCount);

	if (blockKinds >= 2 || totalBlocks >= 3) {
		checks.push({
			id: "aio-structured-blocks",
			category: "content",
			severity: "pass",
			weight: 16,
			earned: 16,
			labelKey: "aio_blocks_ok",
			detail: `Rich structured blocks (lists: ${body.listCount}, tables: ${body.tableCount}, code: ${body.codeBlockCount}).`,
			detailJa: `引用しやすい構造ブロックが充実しています（リスト: ${body.listCount} / 表: ${body.tableCount} / コード: ${body.codeBlockCount}）。`,
		});
	} else if (totalBlocks > 0) {
		checks.push({
			id: "aio-structured-blocks",
			category: "content",
			severity: "info",
			weight: 16,
			earned: 11,
			labelKey: "aio_blocks_basic",
			detail: `Basic structured blocks found (lists: ${body.listCount}, tables: ${body.tableCount}, code: ${body.codeBlockCount}).`,
			detailJa: `構造ブロックはありますが、さらに充実可能です（リスト: ${body.listCount} / 表: ${body.tableCount} / コード: ${body.codeBlockCount}）。`,
			recommendation: "Add comparison tables or bulleted checklists to improve AI extractability.",
			recommendationJa: "比較表や箇条書きリストを追加すると AI に引用されやすくなります。",
		});
	} else if (isLongEnoughForBlocks) {
		checks.push({
			id: "aio-structured-blocks",
			category: "content",
			severity: "warning",
			weight: 16,
			earned: 4,
			labelKey: "aio_blocks_none",
			detail: "No lists, tables, or code blocks detected in long-form content.",
			detailJa: "長文記事ですが、箇条書き・表・コードブロックがありません。",
			recommendation: "Break dense prose with bullet lists or summary tables.",
			recommendationJa: "要点を箇条書きリストや比較表で整理してください。",
		});
	} else {
		checks.push({
			id: "aio-structured-blocks",
			category: "content",
			severity: "info",
			weight: 16,
			earned: 8,
			labelKey: "aio_blocks_none",
			detail: "No structured blocks (lists/tables/code) detected.",
			detailJa: "箇条書き・表・コードブロックは検出されませんでした。",
			recommendation: "Consider adding a bulleted summary or table for scannability.",
			recommendationJa: "箇条書きや表を追加すると AI の情報抽出精度が高まります。",
		});
	}

	// 3. Q&A / question headings (weight: 15)
	const faqCount = body.faqItems.length;
	if (faqCount >= 2) {
		checks.push({
			id: "aio-qa-headings",
			category: "content",
			severity: "pass",
			weight: 15,
			earned: 15,
			labelKey: "aio_qa_ok",
			detail: `Detected ${faqCount} Q&A / question-answer pair(s) ready for AI & FAQPage.`,
			detailJa: `${faqCount} 件の Q&A 構造が検出されました（AI 引用・FAQPage 出力に対応）。`,
		});
	} else if (faqCount === 1) {
		checks.push({
			id: "aio-qa-headings",
			category: "content",
			severity: "info",
			weight: 15,
			earned: 10,
			labelKey: "aio_qa_partial",
			detail: "Detected 1 Q&A pair (2+ enables FAQPage JSON-LD).",
			detailJa: "Q&A 構造が 1 件検出されました（2 件以上で FAQPage 構造化データが出力されます）。",
			recommendation: "Add at least one more question heading with a direct answer.",
			recommendationJa: "疑問形の見出し（「〜とは」「〜の方法」「?」等）と簡潔な回答をもう 1 件追加してください。",
		});
	} else {
		checks.push({
			id: "aio-qa-headings",
			category: "content",
			severity: "warning",
			weight: 15,
			earned: 4,
			labelKey: "aio_qa_none",
			detail: "No Q&A or question-style headings detected.",
			detailJa: "Q&A・疑問形の見出し構造が検出されませんでした。",
			recommendation: 'Use H2/H3 headings like "What is...?", "How to...", or "〜とは" followed by a direct answer.',
			recommendationJa: "「〜とは」「〜の方法」「〜？」形式の H2/H3 見出しと直後の簡潔な回答を追加してください。",
		});
	}

	// 4. Quantitative data & citations (weight: 14)
	const dataMatches = body.plainText.match(QUANTITATIVE_DATA_REGEX) ?? [];
	const dataCount = dataMatches.length;
	if (dataCount >= 3 || (dataCount >= 1 && body.blockquoteCount >= 1)) {
		checks.push({
			id: "aio-data-citations",
			category: "content",
			severity: "pass",
			weight: 14,
			earned: 14,
			labelKey: "aio_data_ok",
			detail: `Found ${dataCount} quantitative data point(s) and ${body.blockquoteCount} quote block(s).`,
			detailJa: `定量データ ${dataCount} 件・引用ブロック ${body.blockquoteCount} 件が含まれています。`,
		});
	} else if (dataCount >= 1 || body.blockquoteCount >= 1) {
		checks.push({
			id: "aio-data-citations",
			category: "content",
			severity: "info",
			weight: 14,
			earned: 9,
			labelKey: "aio_data_partial",
			detail: `Limited evidence signals (${dataCount} data point(s), ${body.blockquoteCount} quote(s)).`,
			detailJa: `定量データ・引用が少なめです（数値表現 ${dataCount} 件 / 引用 ${body.blockquoteCount} 件）。`,
			recommendation: "Include specific statistics, benchmarks, dates, or primary-source quotes.",
			recommendationJa: "具体的な数値・割合・年号・一次情報の引用を追加すると AI の信頼評価が上がります。",
		});
	} else {
		checks.push({
			id: "aio-data-citations",
			category: "content",
			severity: "warning",
			weight: 14,
			earned: 4,
			labelKey: "aio_data_none",
			detail: "No quantitative figures, dates, or blockquotes detected.",
			detailJa: "定量データ（数値・割合・年号）や引用ブロックがありません。",
			recommendation: "Add concrete numbers, metrics, or authoritative quotations.",
			recommendationJa: "根拠となる数値データや公式情報の引用を追加してください。",
		});
	}

	// 5. External sources & internal context links (weight: 12)
	if (body.externalLinkCount >= 1 && body.internalLinkCount >= 1) {
		checks.push({
			id: "aio-sources-links",
			category: "content",
			severity: "pass",
			weight: 12,
			earned: 12,
			labelKey: "aio_links_ok",
			detail: `Balanced references (${body.externalLinkCount} external, ${body.internalLinkCount} internal).`,
			detailJa: `外部出典（${body.externalLinkCount}件）と内部リンク（${body.internalLinkCount}件）の両方があります。`,
		});
	} else if (body.externalLinkCount >= 1 || body.internalLinkCount >= 1) {
		checks.push({
			id: "aio-sources-links",
			category: "content",
			severity: "info",
			weight: 12,
			earned: 7,
			labelKey: "aio_links_partial",
			detail: `Links: ${body.externalLinkCount} external, ${body.internalLinkCount} internal.`,
			detailJa: `リンク構成が片寄っています（外部 ${body.externalLinkCount}件 / 内部 ${body.internalLinkCount}件）。`,
			recommendation:
				body.externalLinkCount === 0
					? "Cite at least one authoritative external source."
					: "Add internal links to related articles for topical context.",
			recommendationJa:
				body.externalLinkCount === 0
					? "一次情報や公式ドキュメントへの外部リンクを 1 件以上追加してください。"
					: "サイト内の関連記事への内部リンクを追加して文脈を補強してください。",
		});
	} else {
		checks.push({
			id: "aio-sources-links",
			category: "content",
			severity: "warning",
			weight: 12,
			earned: 2,
			labelKey: "aio_links_none",
			detail: "No external citations or internal links found.",
			detailJa: "外部出典リンク・内部リンクが 1 件もありません。",
			recommendation: "Link to primary external sources and related internal pages.",
			recommendationJa: "信頼できる外部出典と関連内部ページへのリンクを追加してください。",
		});
	}

	// 6. Entity clarity & heading specificity (weight: 10)
	const subheadings = body.headings.filter((h) => h.level >= 2);
	const vagueCount = subheadings.filter((h) =>
		VAGUE_HEADINGS.has(h.text.trim().toLowerCase()),
	).length;
	const entityTerm = (entry.aboutTopic || entry.focusKeyword || "").trim();
	const headingCorpus = subheadings.map((h) => h.text).join(" ").toLowerCase();
	const entityMentioned =
		entityTerm.length > 0 &&
		(introText.toLowerCase().includes(entityTerm.toLowerCase()) ||
			headingCorpus.includes(entityTerm.toLowerCase()));
	const tooManyVague = subheadings.length >= 2 && vagueCount / subheadings.length > 0.5;

	if (tooManyVague || (subheadings.length === 0 && volumeCount > 0)) {
		checks.push({
			id: "aio-entity-clarity",
			category: "keyword",
			severity: "warning",
			weight: 10,
			earned: 4,
			labelKey: "aio_headings_vague",
			detail:
				subheadings.length === 0
					? "No H2/H3 headings to anchor entities."
					: `${vagueCount} of ${subheadings.length} subheading(s) are generic (e.g. Overview/Summary).`,
			detailJa:
				subheadings.length === 0
					? "エンティティを示す H2/H3 見出しがありません。"
					: `見出し ${subheadings.length} 件中 ${vagueCount} 件が曖昧な見出し（「まとめ」「はじめに」等）です。`,
			recommendation: "Use specific, topic-anchored headings that name the subject clearly.",
			recommendationJa: "対象名・トピック語を含む具体的な H2/H3 見出しに変更してください。",
		});
	} else if (entityTerm && entityMentioned) {
		checks.push({
			id: "aio-entity-clarity",
			category: "keyword",
			severity: "pass",
			weight: 10,
			earned: 10,
			labelKey: "aio_entity_ok",
			detail: `Primary topic "${entityTerm}" is clearly anchored in intro/headings.`,
			detailJa: `主要トピック「${entityTerm}」が冒頭・見出しに明示されています。`,
		});
	} else if (!entityTerm && title.length > 0 && subheadings.length > 0) {
		checks.push({
			id: "aio-entity-clarity",
			category: "keyword",
			severity: "info",
			weight: 10,
			earned: 7,
			labelKey: "aio_entity_no_topic",
			detail: "Headings are specific, but no explicit about topic or focus keyword is set.",
			detailJa: "見出しは具体的ですが、主要トピック（about）またはフォーカス KW が未設定です。",
			recommendation: "Set an About Topic or Focus Keyword to reinforce JSON-LD entity clarity.",
			recommendationJa: "記事の主要トピック（about）またはフォーカス KW を設定すると構造化データの明確性が高まります。",
		});
	} else {
		checks.push({
			id: "aio-entity-clarity",
			category: "keyword",
			severity: "warning",
			weight: 10,
			earned: 5,
			labelKey: "aio_entity_missing",
			detail: entityTerm
				? `Topic "${entityTerm}" is not mentioned in intro or subheadings.`
				: "Primary entity is not clearly anchored in intro or headings.",
			detailJa: entityTerm
				? `主要トピック「${entityTerm}」が冒頭または見出しに含まれていません。`
				: "主要トピックが冒頭や見出しに十分明示されていません。",
			recommendation: "Mention the main subject explicitly in the opening paragraph and H2/H3 headings.",
			recommendationJa: "主要トピック名を冒頭段落や H2/H3 見出しに明示してください。",
		});
	}

	// 7. Freshness, author & publisher E-E-A-T (weight: 8)
	const authorName = resolveAuthorName(entry, aioSettings);
	const hasPublisher = Boolean(schemaSettings.entityName.trim() || entry.siteName?.trim());
	const hasSameAs = schemaSettings.sameAs.length > 0 || aioSettings.authorSameAs.length > 0;
	const modifiedStr = resolveDateString(entry, "updated") || resolveDateString(entry, "published");
	let isStale = false;
	if (modifiedStr) {
		const ts = Date.parse(modifiedStr);
		if (!Number.isNaN(ts)) {
			const ageDays = (Date.now() - ts) / (1000 * 60 * 60 * 24);
			if (ageDays > 548) isStale = true;
		}
	}

	if (isStale) {
		checks.push({
			id: "aio-eeat-freshness",
			category: "technical",
			severity: "warning",
			weight: 8,
			earned: 4,
			labelKey: "aio_eeat_stale",
			detail: `Content has not been updated for over 18 months (last: ${modifiedStr.slice(0, 10)}).`,
			detailJa: `最終更新から 18 ヶ月以上経過しています（最終更新: ${modifiedStr.slice(0, 10)}）。`,
			recommendation: "Review and refresh facts, dates, and links to maintain AI freshness signals.",
			recommendationJa: "最新の情報・数値・リンクに見直して更新鮮度を保ってください。",
		});
	} else if (authorName && hasPublisher && (hasSameAs || modifiedStr)) {
		checks.push({
			id: "aio-eeat-freshness",
			category: "technical",
			severity: "pass",
			weight: 8,
			earned: 8,
			labelKey: "aio_eeat_ok",
			detail: `E-E-A-T signals present (author: ${authorName}${hasSameAs ? ", sameAs configured" : ""}).`,
			detailJa: `著者・運営主体・鮮度シグナルが良好です（著者: ${authorName}）。`,
		});
	} else if (authorName || hasPublisher) {
		checks.push({
			id: "aio-eeat-freshness",
			category: "technical",
			severity: "info",
			weight: 8,
			earned: 5,
			labelKey: "aio_eeat_partial",
			detail: `Partial E-E-A-T setup (author: ${authorName ? "set" : "missing"}, publisher: ${hasPublisher ? "set" : "missing"}).`,
			detailJa: `著者・運営主体の一部が未設定です（著者: ${authorName ? "あり" : "未設定"} / 運営主体: ${hasPublisher ? "あり" : "未設定"}）。`,
			recommendation: "Configure author profile and publisher sameAs URLs in AIO / Schema settings.",
			recommendationJa: "AIO / Schema 設定で著者プロフィールや運営主体の sameAs URL を設定してください。",
		});
	} else {
		checks.push({
			id: "aio-eeat-freshness",
			category: "technical",
			severity: "warning",
			weight: 8,
			earned: 2,
			labelKey: "aio_eeat_missing",
			detail: "Neither author nor publisher identity is configured.",
			detailJa: "著者情報および運営主体（Organization/Person）が未設定です。",
			recommendation: "Set author and organization details to strengthen E-E-A-T trust signals.",
			recommendationJa: "信頼性（E-E-A-T）向上のため、著者情報と運営主体を設定してください。",
		});
	}

	// 8. Structured data & multimodal readiness (weight: 7)
	const hasMetaDesc = description.length > 0;
	const altOk = body.imagesMissingAlt === 0;
	const schemaReady = schemaSettings.enableOrganizationSchema || schemaSettings.enableFaqSchema;

	if (hasMetaDesc && altOk && schemaReady) {
		checks.push({
			id: "aio-schema-multimodal",
			category: "technical",
			severity: "pass",
			weight: 7,
			earned: 7,
			labelKey: "aio_schema_ok",
			detail: "Meta description, image alt text, and structured data settings are ready.",
			detailJa: "メタ説明・画像 alt・構造化データの準備が整っています。",
		});
	} else {
		const missingEn: string[] = [];
		const missingJa: string[] = [];
		if (!hasMetaDesc) {
			missingEn.push("meta description");
			missingJa.push("メタ説明");
		}
		if (!altOk) {
			missingEn.push(`${body.imagesMissingAlt} missing image alt`);
			missingJa.push(`画像alt漏れ(${body.imagesMissingAlt}件)`);
		}
		if (!schemaReady) {
			missingEn.push("JSON-LD schema");
			missingJa.push("JSON-LD設定");
		}
		checks.push({
			id: "aio-schema-multimodal",
			category: "technical",
			severity: "warning",
			weight: 7,
			earned: 3,
			labelKey: "aio_schema_partial",
			detail: `Missing structured/multimodal signals: ${missingEn.join(", ")}.`,
			detailJa: `構造化・マルチモーダル要素が不足しています（${missingJa.join("・")}）。`,
			recommendation: "Fill in meta description and image alt attributes for multimodal AI parsing.",
			recommendationJa: "メタディスクリプションと全画像の alt 属性を設定してください。",
		});
	}

	const totalWeight = checks.reduce((sum, c) => sum + c.weight, 0);
	const totalEarned = checks.reduce((sum, c) => sum + c.earned, 0);
	const score = totalWeight > 0 ? Math.round((totalEarned / totalWeight) * 100) : 0;

	return {
		score,
		grade: gradeFromScore(score),
		checks,
		errorCount: checks.filter((c) => c.severity === "error").length,
		warningCount: checks.filter((c) => c.severity === "warning").length,
		passCount: checks.filter((c) => c.severity === "pass").length,
	};
}

export function extractAioIssueTags(analysis: AioAnalysisResult): { en: string[]; ja: string[] } {
	const en: string[] = [];
	const ja: string[] = [];

	for (const check of analysis.checks) {
		if (check.severity !== "error" && check.severity !== "warning") continue;
		switch (check.labelKey) {
			case "aio_intro_missing":
				en.push("No intro summary");
				ja.push("冒頭要約なし");
				break;
			case "aio_intro_wall":
				en.push("Dense intro");
				ja.push("冒頭が長すぎ");
				break;
			case "aio_intro_short":
				en.push("Short intro");
				ja.push("冒頭要約が短い");
				break;
			case "aio_blocks_none":
				en.push("No lists/tables");
				ja.push("リスト・表なし");
				break;
			case "aio_qa_none":
				en.push("No Q&A headings");
				ja.push("Q&A見出しなし");
				break;
			case "aio_data_none":
				en.push("No data/quotes");
				ja.push("定量データなし");
				break;
			case "aio_links_none":
				en.push("No source links");
				ja.push("出典リンクなし");
				break;
			case "aio_headings_vague":
				en.push("Vague headings");
				ja.push("見出しが曖昧");
				break;
			case "aio_entity_missing":
				en.push("Weak entity anchor");
				ja.push("トピック明示不足");
				break;
			case "aio_eeat_stale":
				en.push("Stale content");
				ja.push("更新鮮度低下");
				break;
			case "aio_eeat_missing":
				en.push("No author/publisher");
				ja.push("著者・運営元未設定");
				break;
			case "aio_schema_partial":
				en.push("Schema/alt incomplete");
				ja.push("構造化・alt不足");
				break;
			default:
				break;
		}
	}

	return { en, ja };
}

function escapeYaml(value: string): string {
	return `"${value.replace(/\\/g, "\\\\").replace(/"/g, '\\"').replace(/\r?\n/g, " ").trim()}"`;
}

function renderPortableChildren(block: Record<string, unknown>): string {
	if (!Array.isArray(block.children)) return "";
	const markDefs = new Map<string, string>();
	if (Array.isArray(block.markDefs)) {
		for (const def of block.markDefs) {
			if (!isRecord(def) || typeof def._key !== "string") continue;
			const href = asString(def.href) || asString(def.url);
			if (href) markDefs.set(def._key, href);
		}
	}

	return block.children
		.map((child) => {
			if (!isRecord(child) || typeof child.text !== "string") return "";
			let text = child.text;
			if (!text) return "";
			const marks = Array.isArray(child.marks)
				? child.marks.filter((m): m is string => typeof m === "string")
				: [];
			if (marks.includes("code")) text = `\`${text}\``;
			if (marks.includes("strong")) text = `**${text}**`;
			if (marks.includes("em")) text = `*${text}*`;
			for (const mark of marks) {
				const href = markDefs.get(mark);
				if (href) {
					text = `[${text}](${href})`;
					break;
				}
			}
			return text;
		})
		.join("");
}

function portableTextToCleanMarkdown(blocks: Array<Record<string, unknown>>): string {
	const out: string[] = [];

	for (const block of blocks) {
		const blockType = typeof block._type === "string" ? block._type : "";

		if (blockType === "block") {
			const text = renderPortableChildren(block).trim();
			if (!text) continue;
			const style = typeof block.style === "string" ? block.style : "normal";
			const listItem = typeof block.listItem === "string" ? block.listItem : "";

			if (listItem === "bullet") {
				out.push(`- ${text}`);
			} else if (listItem === "number") {
				out.push(`1. ${text}`);
			} else if (style === "h1") {
				out.push(`# ${text}`);
			} else if (style === "h2") {
				out.push(`## ${text}`);
			} else if (style === "h3") {
				out.push(`### ${text}`);
			} else if (style === "h4") {
				out.push(`#### ${text}`);
			} else if (style === "blockquote") {
				out.push(`> ${text}`);
			} else {
				out.push(text);
			}
			continue;
		}

		if (blockType === "code" || blockType === "codeBlock") {
			const code = typeof block.code === "string" ? block.code : asString(block.text);
			const lang = asString(block.language);
			if (code) {
				out.push(`\`\`\`${lang}\n${code}\n\`\`\``);
			}
			continue;
		}

		if (blockType === "image") {
			const alt = asString(block.alt) || asString(block.caption);
			const url =
				asString(block.url) ||
				(isRecord(block.asset) ? asString(block.asset.url) : "");
			if (url) {
				out.push(`![${alt}](${url})`);
			} else if (alt) {
				out.push(`![${alt}]()`);
			}
			continue;
		}

		if (blockType === "table" && Array.isArray(block.rows)) {
			const rows: string[][] = [];
			for (const row of block.rows) {
				if (isRecord(row) && Array.isArray(row.cells)) {
					rows.push(row.cells.map((c) => String(c ?? "").replace(/\|/g, "\\|").trim()));
				} else if (Array.isArray(row)) {
					rows.push(row.map((c) => String(c ?? "").replace(/\|/g, "\\|").trim()));
				}
			}
			if (rows.length > 0) {
				const header = rows[0];
				const lines = [
					`| ${header.join(" | ")} |`,
					`| ${header.map(() => "---").join(" | ")} |`,
					...rows.slice(1).map((r) => `| ${r.join(" | ")} |`),
				];
				out.push(lines.join("\n"));
			}
		}
	}

	return out.join("\n\n").replace(/\n{3,}/g, "\n\n").trim();
}

function findBodyMarkdown(entry: AnalyzableEntry): string {
	const data = entry.data;
	const preferredKeys = ["content", "body", "article", "markdown", "text", "richText"];

	for (const key of preferredKeys) {
		const value = data[key];
		if (
			Array.isArray(value) &&
			value.length > 0 &&
			value.some((item) => isRecord(item) && typeof item._type === "string")
		) {
			return portableTextToCleanMarkdown(value as Array<Record<string, unknown>>);
		}
		if (typeof value === "string" && value.trim().length > 0) {
			return value.replace(/\r\n/g, "\n").replace(/\n{3,}/g, "\n\n").trim();
		}
	}

	for (const value of Object.values(data)) {
		if (
			Array.isArray(value) &&
			value.length > 0 &&
			value.some((item) => isRecord(item) && typeof item._type === "string")
		) {
			return portableTextToCleanMarkdown(value as Array<Record<string, unknown>>);
		}
	}

	return extractBodyFromEntry(entry).plainText;
}

export function entryToCleanMarkdown(entry: AnalyzableEntry, siteUrl = ""): string {
	const title = asString(entry.seo?.title) || resolveEntryTitle(entry) || entry.slug || "Untitled";
	const base = siteUrl.replace(/\/+$/, "");
	const canonical = asString(entry.seo?.canonical);
	const resolvedUrl =
		canonical ||
		(base && entry.slug
			? entry.collection === "pages"
				? `${base}/${entry.slug.replace(/^\/+/, "")}`
				: `${base}/${entry.collection}/${entry.slug.replace(/^\/+/, "")}`
			: entry.slug
				? `/${entry.collection}/${entry.slug.replace(/^\/+/, "")}`
				: base || "/");

	const datePublished = resolveDateString(entry, "published");
	const dateModified = resolveDateString(entry, "updated");
	const description = asString(entry.seo?.description) || resolveEntryExcerpt(entry);
	const about = (entry.aboutTopic || entry.focusKeyword || "").trim();

	const fm: string[] = ["---", `title: ${escapeYaml(title)}`, `url: ${escapeYaml(resolvedUrl)}`];
	if (datePublished) fm.push(`datePublished: ${escapeYaml(datePublished)}`);
	if (dateModified) fm.push(`dateModified: ${escapeYaml(dateModified)}`);
	if (description) fm.push(`description: ${escapeYaml(description)}`);
	if (about) fm.push(`about: ${escapeYaml(about)}`);
	fm.push("---");

	const bodyMd = findBodyMarkdown(entry);
	const sections = [fm.join("\n"), `# ${title}`];
	if (bodyMd) sections.push(bodyMd);
	return `${sections.join("\n\n")}\n`;
}

export interface LlmsTxtEntry {
	collection: string;
	title: string;
	url: string;
	description?: string;
	noIndex?: boolean;
	status?: string;
	updatedAt?: string;
}

export interface GenerateLlmsTxtInput {
	siteName: string;
	siteUrl: string;
	summary?: string;
	entries: LlmsTxtEntry[];
	maxEntries?: number;
}

function humanizeCollection(slug: string): string {
	return slug
		.replace(/[-_]+/g, " ")
		.replace(/\b\w/g, (ch) => ch.toUpperCase());
}

export function generateLlmsTxt(input: GenerateLlmsTxtInput): string {
	const siteName = input.siteName.trim() || "Site";
	const maxEntries =
		typeof input.maxEntries === "number" && input.maxEntries > 0
			? Math.floor(input.maxEntries)
			: 50;

	const visible = input.entries
		.filter((e) => {
			if (e.noIndex) return false;
			if (e.status && e.status.toLowerCase() !== "published") return false;
			return Boolean(e.title.trim() && e.url.trim());
		})
		.slice(0, maxEntries);

	const lines: string[] = [`# ${siteName}`];
	const summary = (input.summary ?? "").trim();
	if (summary) {
		lines.push("", `> ${summary.replace(/\r?\n/g, " ")}`);
	}

	const grouped = new Map<string, LlmsTxtEntry[]>();
	for (const entry of visible) {
		const key = entry.collection || "content";
		const list = grouped.get(key) ?? [];
		list.push(entry);
		grouped.set(key, list);
	}

	for (const [collection, items] of grouped.entries()) {
		lines.push("", `## ${humanizeCollection(collection)}`);
		for (const item of items) {
			const cleanTitle = item.title.replace(/[\r\n]+/g, " ").trim();
			const cleanDesc = (item.description ?? "").replace(/[\r\n]+/g, " ").trim();
			lines.push(
				cleanDesc
					? `- [${cleanTitle}](${item.url.trim()}): ${cleanDesc}`
					: `- [${cleanTitle}](${item.url.trim()})`,
			);
		}
	}

	return `${lines.join("\n")}\n`;
}
