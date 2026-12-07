'use strict';
/**
 * Dice 系数相似度（Sørensen–Dice on bigrams）
 *
 * 等价替代 npm 包 `string-similarity` 的 compareTwoStrings / findBestMatch，
 * 保证与 OCS 官方匹配引擎的评分口径一致，同时做到零依赖。
 */

/**
 * 计算两个字符串的相似度（0~1），忽略所有空白字符。
 * @param {string} first
 * @param {string} second
 * @returns {number}
 */
function compareTwoStrings(first, second) {
	first = String(first).replace(/\s+/g, '');
	second = String(second).replace(/\s+/g, '');

	if (first === second) return 1;
	if (first.length < 2 || second.length < 2) return 0;

	const firstBigrams = new Map();
	for (let i = 0; i < first.length - 1; i++) {
		const bigram = first.substring(i, i + 2);
		firstBigrams.set(bigram, (firstBigrams.get(bigram) || 0) + 1);
	}

	let intersectionSize = 0;
	for (let i = 0; i < second.length - 1; i++) {
		const bigram = second.substring(i, i + 2);
		const count = firstBigrams.get(bigram) || 0;
		if (count > 0) {
			firstBigrams.set(bigram, count - 1);
			intersectionSize++;
		}
	}

	return (2.0 * intersectionSize) / (first.length + second.length - 2);
}

/**
 * 在候选列表中找出与主串最相似的一项。
 * @param {string} mainString
 * @param {string[]} targetStrings
 * @returns {{ratings: {target:string, rating:number}[], bestMatch: {target:string, rating:number}, bestMatchIndex: number}}
 */
function findBestMatch(mainString, targetStrings) {
	if (!Array.isArray(targetStrings)) {
		throw new TypeError('Bad arguments: targetStrings should be an array of strings');
	}

	const ratings = targetStrings.map((target) => ({
		target,
		rating: compareTwoStrings(mainString, target)
	}));

	let bestMatchIndex = 0;
	for (let i = 1; i < ratings.length; i++) {
		if (ratings[i].rating > ratings[bestMatchIndex].rating) bestMatchIndex = i;
	}

	return {
		ratings,
		bestMatch: ratings[bestMatchIndex] || { target: '', rating: 0 },
		bestMatchIndex: ratings.length ? bestMatchIndex : -1
	};
}

module.exports = { compareTwoStrings, findBestMatch };
