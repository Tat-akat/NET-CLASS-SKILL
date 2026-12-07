'use strict';
/**
 * OCS 答案匹配引擎（Node 移植版）
 *
 * 逐函数移植自 ocsjs/packages/core/src/core/（utils/string.ts、worker/utils.ts、
 * worker/resolvers/*.ts），去掉浏览器依赖，供 skill 在 Node 环境复用官方判定口径。
 *
 * 原始项目：https://github.com/ocsjs/ocsjs  (MIT)
 */

const { findBestMatch } = require('./similarity');

/* =========================================================================
 * 1. 字符串归一化
 * ========================================================================= */

/** 删除特殊字符，转小写，只保留英文/数字/中文（exclude 为正则字符类片段） */
function clearString(str, ...exclude) {
	exclude.push(...['①②③④⑤⑥⑦⑧⑨']);
	return String(str)
		.trim()
		.toLocaleLowerCase()
		.replace(RegExp(`[^\\u2E80-\\u9FFFA-Za-z0-9${exclude.join('')}]*`, 'g'), '');
}

/** 纯符号内容回退形式：折叠空白、小写、全角转半角，保留全部符号 */
function symbolFallback(str) {
	return String(str)
		.trim()
		.toLocaleLowerCase()
		.replace(/\s/g, '')
		.replace(/[ａ-ｚＡ-Ｚ０-９]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0xfee0));
}

/** 归一化：去标点/空格、全角转半角，纯符号内容回退 symbolFallback */
function normalizeString(str) {
	return (
		clearString(
			String(str)
				.replace(/[，。！？；：""''、（）【】《》\s]/g, '')
				.replace(/[,.\-!?;:'"()[\]<>]/g, '')
				.replace(/[ａ-ｚＡ-Ｚ０-９]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0xfee0))
				.replace(/％/g, '%')
		) || symbolFallback(str)
	);
}

/** 保留正负号的 clearString */
function clearStringKeepSign(str) {
	return clearString(str, '\\-', '\\+', '−');
}

/** 保留符号的归一化（各类横线统一为 ASCII 负号） */
function normalizeStringKeepSign(str) {
	return clearStringKeepSign(
		String(str)
			.replace(/[−–—]/g, '-')
			.replace(/[，。！？；：""''、（）【】《》\s]/g, '')
			.replace(/[,.\-!?;:'"()[\]<>]/g, (m) => (m === '-' ? m : ''))
			.replace(/[ａ-ｚＡ-Ｚ０-９]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0xfee0))
			.replace(/％/g, '%')
	);
}

/** 轻量 LaTeX 线性化：把公式转为纯文本，供归一化后比对 */
function linearizeLatex(str) {
	if (!String(str).includes('\\')) return String(str);
	let s = String(str);
	let prev = '';
	while (prev !== s) {
		prev = s;
		s = s.replace(/\\[dt]?frac\s*\{([^{}]*)\}\s*\{([^{}]*)\}/g, '($1)/($2)');
	}
	return s
		.replace(/\\sqrt\s*\[([^\]]*)\]\s*\{([^{}]*)\}/g, '√[$1]($2)')
		.replace(/\\sqrt\s*\{([^{}]*)\}/g, '√($1)')
		.replace(/\\times|\\cdot/g, '*')
		.replace(/\\div/g, '/')
		.replace(/\\(left|right|displaystyle|limits)\b ?/g, '')
		.replace(/\\[,;!\s]/g, '')
		.replace(/\\(?:mathrm|mathbf|mathit|mathbb|mathcal|boldsymbol|text|operatorname)\s*\{([^{}]*)\}/g, '$1')
		.replace(/\\([A-Za-z]+)/g, '$1')
		.replace(/[{}]/g, '');
}

/** 删除选项开头的冗余标签（A. / A、/ A选项 等） */
function removeRedundant(str) {
	return (
		linearizeLatex((str == null ? '' : String(str)).trim())
			.replace(/^[A-Z]{1}[^A-Za-z0-9⺀-鿿]+([A-Za-z0-9⺀-鿿]+)/, '$1')
			.replace(/^[A-Z]{1}[.、)）:：\s]+(?=[^A-Za-z0-9⺀-鿿])/, '')
			.replace(/^[A-Z]{1}([⺀-鿿][A-Za-z0-9⺀-鿿]*)/, '$1') || ''
	);
}

/* =========================================================================
 * 2. 匹配原语
 * ========================================================================= */

/** 归一化精确匹配（答案 ⊇ 选项 或相等），返回命中的原始选项 */
function answerNormalizedMatch(answers, options) {
	const _answers = answers.map(removeRedundant).map(normalizeString);
	const _options = options.map(removeRedundant).map(normalizeString);

	if (_answers.length === 0) return [];

	return _options
		.map((opt, i) => {
			let level = 0;
			if (opt) {
				for (const ans of _answers) {
					if (ans === opt) {
						level = 2;
						break;
					} else if (ans.includes(opt)) {
						level = 1;
					}
				}
			}
			return { opt, original: options[i], level };
		})
		.filter(({ level }) => level > 0)
		.sort((a, b) => b.level - a.level)
		.map(({ original }) => original);
}

/** 相似度匹配，返回每个选项的 {rating, target} */
function answerSimilar(answers, options) {
	const _answers = answers.map(removeRedundant).map((a) => clearString(a) || symbolFallback(a));
	const _options = options.map(removeRedundant).map((o) => clearString(o) || symbolFallback(o));

	if (_answers.length === 0) return _options.map(() => ({ rating: 0, target: '' }));

	return _options.map((option) => {
		if (option.trim() === '') return { rating: 0, target: '' };
		return findBestMatch(option, _answers).bestMatch;
	});
}

/** 符号敏感并列消歧（仅差正负号的选项） */
function disambiguateBySign(answers, options) {
	if (options.length <= 1) return options;
	const _answers = answers.map((a) => normalizeStringKeepSign(removeRedundant(a)));
	const strict = options.filter((opt) => {
		const no = normalizeStringKeepSign(removeRedundant(opt));
		return _answers.some((na) => na === no);
	});
	return strict.length > 0 && strict.length < options.length ? strict : [];
}

/** 标点敏感并列消歧（仅差标点的选项） */
function disambiguateByPunctuation(answers, options) {
	if (options.length <= 1) return options;
	const _answers = answers.map((a) => symbolFallback(removeRedundant(a)));
	const strict = options.filter((opt) => {
		const no = symbolFallback(removeRedundant(opt));
		return _answers.some((na) => na === no);
	});
	return strict.length > 0 && strict.length < options.length ? strict : [];
}

/** 带领先度的相似度评分 */
function answerSimilarWithGap(answers, options) {
	const _answers = answers.map(removeRedundant).map((a) => clearString(a) || symbolFallback(a));
	const _options = options.map(removeRedundant).map((o) => clearString(o) || symbolFallback(o));

	if (_answers.length === 0) return _options.map(() => ({ rating: 0, target: '', gap: 0 }));

	const ratings = _options.map((option) => {
		if (option.trim() === '') return { rating: 0, target: '' };
		return findBestMatch(option, _answers).bestMatch;
	});

	const sorted = [...ratings].sort((a, b) => b.rating - a.rating);
	const maxRating = sorted[0] ? sorted[0].rating : 0;
	let secondRating = 0;
	for (let i = 1; i < sorted.length; i++) {
		if (sorted[i].rating < maxRating) {
			secondRating = sorted[i].rating;
			break;
		}
	}

	return ratings.map((r) => ({ ...r, gap: r.rating === maxRating ? maxRating - secondRating : 0 }));
}

/* =========================================================================
 * 3. 答案分割
 * ========================================================================= */

/** 判断是否为 A-Z 文本，字符严格递增且各出现一次 */
function isPlainAnswer(answer) {
	answer = String(answer).trim();
	if (answer.length > 8 || !/[A-Z]/.test(answer)) return false;
	const counter = {};
	let min = 0;
	for (let i = 0; i < answer.length; i++) {
		if (answer.charCodeAt(i) < min) return false;
		min = answer.charCodeAt(i);
		counter[min] = (counter[min] || 0) + 1;
	}
	for (const key in counter) {
		if (counter[key] !== 1) return false;
	}
	return true;
}

/** A-Z 字母 → 0-based 索引，非法返回 -1 */
function getOrderByChar(char) {
	const code = char && char.length > 0 ? char.charCodeAt(0) : -1;
	return code >= 65 && code <= 90 ? code - 65 : -1;
}

/** 纯 ABCD 答案清洗（去分隔符、转大写），非法返回 undefined */
function resolvePlainAnswer(answer) {
	const resolve = String(answer)
		.trim()
		.replace(/[,，.。．、 #]/g, '')
		.trim()
		.toUpperCase();
	if (isPlainAnswer(resolve)) return resolve;
	return undefined;
}

/** 判断答案是否为一段程序代码（`;` `|` 是语法而非分隔符） */
function isProgramAnswer(answer) {
	const code = (answer == null ? '' : String(answer)).trim();
	if (!code) return false;
	if (!/[;|；]/.test(code)) return false;

	let score = 0;

	const strong = [
		/#include\s*[<"]/,
		/#define\s+\w/,
		/#!\//,
		/\b(?:int|void|float|double|char|long|short)\s+main\s*\(/,
		/\bfunction\s+\w+\s*\(/,
		/\bdef\s+\w+\s*\(/,
		/\bpublic\s+(?:class|static|void|int|float|double|String|final)\b/,
		/\bprivate\s+(?:class|static|void|int|float|double|String|final)\b/,
		/\bprotected\s+(?:class|static|void|int|float|double|String|final)\b/,
		/\bprintf\s*\(/,
		/\bscanf\s*\(/,
		/\bcout\s*<</,
		/\bcin\s*>>/,
		/System\.out\./,
		/console\.log\s*\(/,
		/\bpackage\s+[\w.]+\s*;/,
		/\bimport\s+[\w.*]+\s*;/,
		/\bclass\s+\w+\s*\{/,
		/\bstruct\s+\w+\s*\{/
	];
	for (const re of strong) if (re.test(code)) score += 2;

	const medium = [
		/=>/,
		/->/,
		/::/,
		/\+\+/,
		/--/,
		/[+\-*/%]=/,
		/\bnew\s+\w+\s*\(/,
		/\bfor\s*\(/,
		/\bwhile\s*\(/,
		/\bif\s*\(/,
		/\bswitch\s*\(/,
		/\btypedef\s+/, 
		/\b(?:int|float|double|char|void|bool|boolean|long|short|String|auto|const|let|var)\s+\w+/,
		/\bsizeof\s*\(/,
		/\bmalloc\s*\(/,
		/\bfree\s*\(/,
		/\bcout\b/,
		/\bcin\b/
	];
	for (const re of medium) if (re.test(code)) score += 1;

	if (/\{/.test(code) && /\}/.test(code)) score += 1;
	if (/;/.test(code)) score += 1;

	return score >= 2;
}

const DEFAULT_SEPARATORS = ['===', '#', '---', '###', '|', ';', '；'];

/** 按分隔符拆分答案 */
function splitAnswer(answer, separators) {
	answer = String(answer).trim();
	if (answer.length === 0) return [];

	let seps = separators && separators.length ? separators.slice() : DEFAULT_SEPARATORS.slice();
	seps = seps.filter((el) => el.trim().length > 0);

	if (isProgramAnswer(answer)) {
		seps = seps.filter((el) => el !== ';' && el !== '|' && el !== '；');
	}

	try {
		const json = JSON.parse(answer);
		if (Array.isArray(json)) {
			return json
				.map(String)
				.map((el) => el.trim())
				.filter((el) => el.length > 0);
		}
	} catch {
		for (const sep of seps) {
			if (answer.split(sep).length > 1) {
				return answer
					.split(sep)
					.map((el) => el.trim())
					.filter((el) => el.length > 0);
			}
		}
	}

	return [answer];
}

/** 空格分隔兜底（校验语言一致、字数差别不大） */
function splitAnswerBySpaceSafely(answer, maxLengthRatio = 3) {
	const parts = String(answer)
		.trim()
		.split(/\s+/)
		.filter((p) => p.length > 0);
	if (parts.length < 2 || parts.length > 10) return undefined;

	let chineseCount = 0;
	for (const part of parts) {
		const hasChinese = /[一-龥]/.test(part);
		const hasEnglish = /[a-zA-Z]/.test(part);
		if (hasChinese && hasEnglish) return undefined;
		if (hasChinese) chineseCount++;
	}
	if (chineseCount !== 0 && chineseCount !== parts.length) return undefined;

	let min = Infinity;
	let max = 0;
	for (const part of parts) {
		min = Math.min(min, part.length);
		max = Math.max(max, part.length);
	}
	if (max > min * maxLengthRatio) return undefined;

	return parts;
}

/* =========================================================================
 * 4. 题型解析器
 * ========================================================================= */

/** 单选 */
function resolveSingle(answers, options, separators) {
	const allAnswer = answers.map((a) => splitAnswer(a, separators)).flat();
	const optionStrings = options.map(removeRedundant);

	// 阶段1：归一化精确匹配
	const normalizedResult = answerNormalizedMatch(allAnswer, optionStrings);
	if (normalizedResult.length) {
		let candidates = normalizedResult;
		if (candidates.length > 1) {
			const bySign = disambiguateBySign(allAnswer, candidates);
			if (bySign.length) candidates = bySign;
		}
		if (candidates.length > 1) {
			const byPunctuation = disambiguateByPunctuation(allAnswer, candidates);
			if (byPunctuation.length) candidates = byPunctuation;
		}
		const index = optionStrings.findIndex((opt) => opt === candidates[0]);
		if (index !== -1) return { finish: true, option: options[index], match: 'normalized' };
	}

	// 阶段2：相似匹配
	const ratings = answerSimilar(allAnswer, optionStrings);
	let bestIndex = -1;
	let bestRating = 0;
	ratings.forEach((r, i) => {
		if (r.rating > bestRating) {
			bestRating = r.rating;
			bestIndex = i;
		}
	});

	if (bestIndex !== -1 && bestRating > 0.6) {
		let bestOption = options[bestIndex];
		const tied = options.filter((_, i) => ratings[i].rating === bestRating);
		if (tied.length > 1) {
			let strict = disambiguateBySign(allAnswer, tied);
			if (!strict.length) strict = disambiguateByPunctuation(allAnswer, tied);
			if (strict.length) bestOption = strict[0];
		}
		return {
			finish: true,
			option: bestOption,
			ratings: ratings.map((r) => r.rating),
			match: 'similar'
		};
	}

	// 阶段3：纯 ABCD 兜底
	for (const answer of allAnswer) {
		const ans = resolvePlainAnswer(String(answer).trim());
		if (ans && ans.length === 1) {
			const index = getOrderByChar(ans);
			if (index !== -1 && optionStrings[index] !== undefined) {
				return { finish: true, option: options[index], match: 'plain' };
			}
		}
	}

	// 阶段4：多片段合并
	if (allAnswer.length > 1) {
		const merged = allAnswer.join('');
		const r = resolveSingle([merged], options, separators);
		if (r.finish) return r;
	}

	return { finish: false, allAnswer, options: optionStrings };
}

/** 同分并列仲裁：返回应淘汰一方的索引（0=前者，1=后者，-1=无法区分） */
function arbitrateTie(answers, optA, optB) {
	const evidences = [
		(s) => normalizeStringKeepSign(removeRedundant(s)),
		(s) => symbolFallback(removeRedundant(s))
	];
	for (const ev of evidences) {
		const hitA = answers.some((a) => ev(a) === ev(optA));
		const hitB = answers.some((a) => ev(a) === ev(optB));
		if (hitA !== hitB) return hitA ? 1 : 0;
	}
	return -1;
}

/** 领先度消歧：文本高度相似的候选只保留匹配度更高的 */
function disambiguateSimilarOptions(options, ratings, answers, threshold = 0.6) {
	if (options.length <= 1) return options;

	const normalized = options.map((o) => normalizeString(removeRedundant(o)));
	const eliminated = new Set();

	for (let i = 0; i < options.length; i++) {
		if (eliminated.has(i)) continue;
		for (let j = i + 1; j < options.length; j++) {
			if (eliminated.has(j)) continue;
			const pairwise = findBestMatch(normalized[i], [normalized[j]]).bestMatch.rating;
			if (pairwise > threshold) {
				if (ratings[i] === ratings[j]) {
					const loser = answers ? arbitrateTie(answers, options[i], options[j]) : -1;
					if (loser === -1) continue;
					if (loser === 1) {
						eliminated.add(j);
						continue;
					}
					eliminated.add(i);
					break;
				}
				if (ratings[i] > ratings[j]) eliminated.add(j);
				else {
					eliminated.add(i);
					break;
				}
			}
		}
	}

	return options.filter((_, i) => !eliminated.has(i));
}

/** 多选 */
function resolveMultiple(resultAnswers, options, separators) {
	const optionStrings = options.map(removeRedundant);

	const buildSortedGroups = (splitter) => {
		const groups = [];

		for (let i = 0; i < resultAnswers.length; i++) {
			const answers = splitter(resultAnswers[i].trim());

			const normalizedGroup = { options: [], answers: [], ratings: [], similarSum: 0, similarCount: 0 };
			const normalizedOptions = answerNormalizedMatch(answers, optionStrings);
			for (const opt of normalizedOptions) {
				const idx = optionStrings.indexOf(opt);
				if (idx === -1) continue;
				const matchedAns = answers.find((a) => {
					const na = normalizeString(removeRedundant(a));
					const no = normalizeString(removeRedundant(opt));
					return na === no || na.includes(no);
				});
				if (!matchedAns) continue;
				normalizedGroup.options.push(options[idx]);
				normalizedGroup.answers.push(matchedAns);
				const na = normalizeString(removeRedundant(matchedAns));
				const no = normalizeString(removeRedundant(opt));
				const rating = na === no ? 1 : 0.8;
				normalizedGroup.ratings.push(rating);
				normalizedGroup.similarSum += rating;
				normalizedGroup.similarCount += 1;
			}

			if (normalizedGroup.options.length > 1) {
				const strict = disambiguateBySign(answers, normalizedGroup.options);
				const narrowed = strict.length ? strict : disambiguateByPunctuation(answers, normalizedGroup.options);
				if (narrowed.length) {
					const keepIndices = narrowed.map((opt) => normalizedGroup.options.indexOf(opt));
					normalizedGroup.options = narrowed;
					normalizedGroup.answers = keepIndices.map((idx) => normalizedGroup.answers[idx]);
					normalizedGroup.ratings = keepIndices.map((idx) => normalizedGroup.ratings[idx]);
				}
			}

			const normalizedDisambiguated = disambiguateSimilarOptions(
				normalizedGroup.options,
				normalizedGroup.ratings,
				answers
			);
			const normalizedKeptIndices = normalizedDisambiguated.map((opt) => normalizedGroup.options.indexOf(opt));
			normalizedGroup.options = normalizedDisambiguated;
			normalizedGroup.answers = normalizedKeptIndices.map((idx) => normalizedGroup.answers[idx]);
			normalizedGroup.ratings = normalizedKeptIndices.map((idx) => normalizedGroup.ratings[idx]);
			normalizedGroup.similarCount = normalizedGroup.options.length;
			normalizedGroup.similarSum = normalizedGroup.ratings.reduce((a, b) => a + b, 0);

			const ratingGroup = { options: [], answers: [], ratings: [], similarSum: 0, similarCount: 0 };
			const ratings = answerSimilarWithGap(answers, optionStrings);
			for (let j = 0; j < ratings.length; j++) {
				if (ratings[j].rating > 0.6) {
					ratingGroup.options.push(options[j]);
					ratingGroup.answers.push(ratings[j].target);
					ratingGroup.ratings.push(ratings[j].rating);
					ratingGroup.similarSum += ratings[j].rating;
					ratingGroup.similarCount += 1;
				}
			}

			const disambiguated = disambiguateSimilarOptions(ratingGroup.options, ratingGroup.ratings, answers);
			const keptIndices = disambiguated.map((opt) => ratingGroup.options.indexOf(opt));
			ratingGroup.options = disambiguated;
			ratingGroup.answers = keptIndices.map((idx) => ratingGroup.answers[idx]);
			ratingGroup.ratings = keptIndices.map((idx) => ratingGroup.ratings[idx]);
			ratingGroup.similarCount = ratingGroup.options.length;
			ratingGroup.similarSum = ratingGroup.ratings.reduce((a, b) => a + b, 0);

			const best = [normalizedGroup, ratingGroup].sort(
				(a, b) => b.similarCount * 100 + b.similarSum - a.similarCount * 100 - a.similarSum
			)[0];
			groups[i] = best;
		}

		const sorted = groups
			.filter((g) => g.similarCount !== 0)
			.sort((a, b) => {
				const bsc = b.similarCount * 100;
				const asc = a.similarCount * 100;
				return bsc + b.similarSum - asc - a.similarSum;
			});

		return { sorted, groups };
	};

	const normal = buildSortedGroups((answer) => splitAnswer(answer, separators));
	if (normal.sorted[0]) {
		return { finish: true, options: normal.sorted[0].options, groups: normal.sorted, match: 'normal' };
	}

	const fallback = buildSortedGroups((answer) => {
		const normalSplit = splitAnswer(answer, separators);
		if (normalSplit.length > 1) return normalSplit;
		return splitAnswerBySpaceSafely(answer) || normalSplit;
	});
	if (fallback.sorted[0]) {
		return { finish: true, options: fallback.sorted[0].options, groups: fallback.sorted, match: 'space' };
	}

	const plainOptions = [];
	for (const answer of resultAnswers) {
		const plain = resolvePlainAnswer(String(answer).trim());
		if (plain) {
			for (const char of plain) {
				const index = getOrderByChar(char);
				if (index !== -1 && options[index] !== undefined) plainOptions.push(options[index]);
			}
		}
	}

	if (plainOptions.length) {
		return { finish: true, plainOptions: [...new Set(plainOptions)], match: 'plain' };
	}

	return { finish: false };
}

const CORRECT_WORDS = ['是', '对', '正确', '确定', '√', '对的', '是的', '正确的', 'true', 'True', 'T', 'yes', '1'];
const INCORRECT_WORDS = [
	'非', '否', '错', '错误', '×', 'X', '错的', '不对', '不正确的', '不正确',
	'不是', '不是的', 'false', 'False', 'F', 'no', '0'
];

function judgementMatches(target, words) {
	return words.some(
		(word) => clearString(removeRedundant(word), '√', '×') === clearString(removeRedundant(target), '√', '×')
	);
}

/** 判断题 */
function resolveJudgement(answerGroups, options) {
	for (const answers of answerGroups) {
		const answerShowCorrect = answers.find((a) => judgementMatches(a, CORRECT_WORDS));
		const answerShowIncorrect = answers.find((a) => judgementMatches(a, INCORRECT_WORDS));

		if (answerShowCorrect || answerShowIncorrect) {
			for (const option of options) {
				const textShowCorrect = judgementMatches(option, CORRECT_WORDS);
				const textShowIncorrect = judgementMatches(option, INCORRECT_WORDS);

				if (answerShowCorrect && textShowCorrect) return { finish: true, option };
				if (answerShowIncorrect && textShowIncorrect) return { finish: true, option };
			}
			return { finish: false };
		}
	}
	return { finish: false };
}

/** 判断题选项识别（两个选项且分别是对/错性质） */
function isJudgementOptions(options) {
	if (options.length !== 2) return false;
	const hasCorrect = options.some((opt) => judgementMatches(opt, CORRECT_WORDS));
	const hasIncorrect = options.some((opt) => judgementMatches(opt, INCORRECT_WORDS));
	return hasCorrect && hasIncorrect;
}

/** 填空 */
function resolveCompletion(answerGroups, blankCount, separators) {
	for (const answers of answerGroups) {
		let ans = answers.filter((a) => a);
		if (ans.length === 1) ans = splitAnswer(ans[0], separators);

		if (ans.length !== 0 && (ans.length === blankCount || blankCount === 1)) {
			if (ans.length === blankCount) return { finish: true, answers: ans };
			else if (blankCount === 1) return { finish: true, answers: [ans.join(' ')] };
		}
	}

	if (blankCount > 1) {
		for (const answers of answerGroups) {
			const ans = answers.filter((a) => a);
			if (ans.length === 1) {
				const spaceSplit = splitAnswerBySpaceSafely(ans[0]);
				if (spaceSplit && spaceSplit.length === blankCount) {
					return { finish: true, answers: spaceSplit };
				}
			}
		}
	}

	return { finish: false };
}

/* =========================================================================
 * 5. 高层入口
 * ========================================================================= */

/**
 * 统一判定入口：给定题型、候选答案和选项，输出最终选择。
 *
 * @param {object} input
 * @param {'single'|'multiple'|'judgement'|'completion'} input.type
 * @param {string[]} input.answers      候选答案（可来自多个来源）
 * @param {string[]} [input.options]    选项文本（completion 不需要）
 * @param {number}   [input.blankCount] 填空数量
 * @param {string[]} [input.separators] 答案分隔符
 */
function resolveAnswer(input) {
	const { type, answers = [], options = [], blankCount = 1, separators } = input;
	switch (type) {
		case 'single': {
			if (isJudgementOptions(options)) {
				const r = resolveJudgement([answers], options);
				if (r.finish) return { ...r, type: 'judgement' };
			}
			return { ...resolveSingle(answers, options, separators), type };
		}
		case 'multiple': {
			const r = resolveMultiple(answers, options, separators);
			// OCS 的 resolveMultiple 对纯字母答案返回 plainOptions，调用侧需自行提升
			return { ...r, options: r.options || r.plainOptions, type };
		}
		case 'judgement':
			return { ...resolveJudgement([answers], options), type };
		case 'completion':
			return { ...resolveCompletion([answers], blankCount, separators), type };
		default:
			return { finish: false, error: `未知题型: ${type}` };
	}
}

module.exports = {
	// 归一化
	clearString,
	symbolFallback,
	normalizeString,
	normalizeStringKeepSign,
	clearStringKeepSign,
	linearizeLatex,
	removeRedundant,
	// 匹配
	answerNormalizedMatch,
	answerSimilar,
	answerSimilarWithGap,
	disambiguateBySign,
	disambiguateByPunctuation,
	disambiguateSimilarOptions,
	// 分割
	isPlainAnswer,
	getOrderByChar,
	resolvePlainAnswer,
	isProgramAnswer,
	splitAnswer,
	splitAnswerBySpaceSafely,
	DEFAULT_SEPARATORS,
	// 题型
	resolveSingle,
	resolveMultiple,
	resolveJudgement,
	resolveCompletion,
	isJudgementOptions,
	// 入口
	resolveAnswer
};
