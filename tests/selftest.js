'use strict';
/**
 * 匹配引擎自检（对照 OCS 官方算法）
 *   node tests/selftest.js
 */

const assert = require('assert');
const m = require('../lib/matcher');
const { compareTwoStrings } = require('../lib/similarity');

let pass = 0;
let fail = 0;

function test(name, fn) {
	try {
		fn();
		pass++;
		console.log(`  ✓ ${name}`);
	} catch (e) {
		fail++;
		console.log(`  ✗ ${name}\n      ${e.message}`);
	}
}

console.log('\n[similarity]');
test('相同字符串 = 1', () => assert.strictEqual(compareTwoStrings('abc', 'abc'), 1));
test('完全不同 = 0', () => assert.strictEqual(compareTwoStrings('abc', 'xyz'), 0));
test('Dice 计算', () => {
	const r = compareTwoStrings('hello world', 'hello world!');
	assert.ok(r > 0.9 && r < 1);
});

console.log('\n[normalize]');
test('removeRedundant 去 A. 前缀', () => assert.strictEqual(m.removeRedundant('A. 计算机网络'), '计算机网络'));
test('removeRedundant 去 A、', () =>
	assert.strictEqual(m.normalizeString(m.removeRedundant('B、TCP协议')), m.normalizeString('TCP协议')));
test('removeRedundant 不动 CPU', () => assert.strictEqual(m.removeRedundant('CPU'), 'CPU'));
test('normalizeString 忽略标点', () =>
	assert.strictEqual(m.normalizeString('TCP/IP协议'), m.normalizeString('TCP/IP 协议。')));
test('LaTeX 线性化', () => assert.ok(m.linearizeLatex('\\frac{6}{7}').includes('(6)/(7)')));

console.log('\n[splitAnswer]');
test('按 # 拆分', () => assert.deepStrictEqual(m.splitAnswer('a # b # c'), ['a', 'b', 'c']));
test('JSON 数组', () => assert.deepStrictEqual(m.splitAnswer('["a","b"]'), ['a', 'b']));
test('程序答案不拆 ;', () => {
	const code = 'int main(){ printf("hi"); return 0; }';
	assert.deepStrictEqual(m.splitAnswer(code), [code]);
});
test('空格兜底', () => assert.deepStrictEqual(m.splitAnswerBySpaceSafely('苹果 香蕉 梨'), ['苹果', '香蕉', '梨']));
test('英文句子不空格拆', () => assert.strictEqual(m.splitAnswerBySpaceSafely('hello world this is a sentence'), undefined));

console.log('\n[resolveSingle]');
const singleOpts = ['A. 计算机网络', 'B. 操作系统', 'C. 数据库', 'D. 编译原理'];
test('精确文本命中', () => {
	const r = m.resolveAnswer({ type: 'single', answers: ['操作系统'], options: singleOpts });
	assert.ok(r.finish);
	assert.strictEqual(r.option, 'B. 操作系统');
});
test('带标点命中', () => {
	const r = m.resolveAnswer({ type: 'single', answers: ['数据库。'], options: singleOpts });
	assert.strictEqual(r.option, 'C. 数据库');
});
test('纯字母兜底', () => {
	const r = m.resolveAnswer({ type: 'single', answers: ['D'], options: singleOpts });
	assert.strictEqual(r.option, 'D. 编译原理');
});
test('两选项判断题性质走 judgement', () => {
	const r = m.resolveAnswer({ type: 'single', answers: ['√'], options: ['A. 正确', 'B. 错误'] });
	assert.strictEqual(r.option, 'A. 正确');
});
test('相似选项符号消歧', () => {
	const r = m.resolveAnswer({ type: 'single', answers: ['-x'], options: ['x', '-x'] });
	assert.strictEqual(r.option, '-x');
});

console.log('\n[resolveMultiple]');
const multiOpts = ['A. 新增', 'B. 修改', 'C. 删除', 'D. 查询'];
test('多答案文本', () => {
	const r = m.resolveAnswer({ type: 'multiple', answers: ['新增#修改'], options: multiOpts });
	assert.ok(r.finish);
	assert.deepStrictEqual(r.options, ['A. 新增', 'B. 修改']);
});
test('多字母 ABCD', () => {
	const r = m.resolveAnswer({ type: 'multiple', answers: ['AC'], options: multiOpts });
	assert.deepStrictEqual(r.options, ['A. 新增', 'C. 删除']);
});
test('一字之差选项不误选', () => {
	const r = m.resolveAnswer({
		type: 'multiple',
		answers: ['计算机网络'],
		options: ['A. 计算机网络', 'B. 计算机网络原理']
	});
	assert.deepStrictEqual(r.options, ['A. 计算机网络']);
});

console.log('\n[resolveJudgement]');
test('对', () => {
	const r = m.resolveAnswer({ type: 'judgement', answers: ['正确'], options: ['A. 对', 'B. 错'] });
	assert.strictEqual(r.option, 'A. 对');
});
test('错（false）', () => {
	const r = m.resolveAnswer({ type: 'judgement', answers: ['false'], options: ['A. 对', 'B. 错'] });
	assert.strictEqual(r.option, 'B. 错');
});

console.log('\n[resolveCompletion]');
test('单空合并', () => {
	const r = m.resolveAnswer({ type: 'completion', answers: ['光合作用'], blankCount: 1 });
	assert.deepStrictEqual(r.answers, ['光合作用']);
});
test('双空按 # 拆分', () => {
	const r = m.resolveAnswer({ type: 'completion', answers: ['氧气#二氧化碳'], blankCount: 2 });
	assert.deepStrictEqual(r.answers, ['氧气', '二氧化碳']);
});
test('双空空格兜底', () => {
	const r = m.resolveAnswer({ type: 'completion', answers: ['苹果 香蕉'], blankCount: 2 });
	assert.deepStrictEqual(r.answers, ['苹果', '香蕉']);
});

console.log(`\n结果: ${pass} 通过, ${fail} 失败\n`);
process.exit(fail ? 1 : 0);
