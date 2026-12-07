'use strict';
/**
 * OCS answererWrapper 协议兼容性测试
 *
 * 直接复用 OCS 官方的调用方式：
 *   1. buildWrapper() 生成配置
 *   2. 按 OCS 的 resolvePlaceHolder 语义替换 ${title}/${options}/${type}
 *   3. 发请求
 *   4. Function(config.handler)() 解析响应
 * 验证返回的 [question, answer] 结构能被 resolveSingle/resolveMultiple 正确消费。
 */

const { spawn } = require('child_process');
const http = require('http');
const path = require('path');
const os = require('os');
const assert = require('assert');
const { buildWrapper } = require('../bin/tiku-server');
const { resolveAnswer } = require('../lib/matcher');

const PORT = 8801;
const DATA_DIR = path.join(os.tmpdir(), 'ocs-agent-tiku-compat-' + Date.now());
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function post(urlPath, body) {
	return new Promise((resolve, reject) => {
		const url = new URL(urlPath, `http://127.0.0.1:${PORT}`);
		const payload = Buffer.from(JSON.stringify(body));
		const r = http.request(
			url,
			{ method: 'POST', headers: { 'Content-Type': 'application/json', 'Content-Length': payload.length } },
			(res) => {
				let raw = '';
				res.on('data', (d) => (raw += d));
				res.on('end', () => resolve(JSON.parse(raw)));
			}
		);
		r.on('error', reject);
		r.write(payload);
		r.end();
	});
}

function get(p) {
	return new Promise((resolve, reject) => {
		http
			.get(new URL(p, `http://127.0.0.1:${PORT}`), (res) => {
				let raw = '';
				res.on('data', (d) => (raw += d));
				res.on('end', () => resolve(JSON.parse(raw)));
			})
			.on('error', reject);
	});
}

/** 复刻 OCS answer.wrapper.handler.ts 的占位符替换 */
function resolvePlaceHolder(template, env) {
	return String(template).replace(/\${(.*?)}/g, (_, key) => {
		const v = env[key];
		return v === undefined || v === null ? '' : String(v);
	});
}

let pass = 0;
let fail = 0;
function check(name, fn) {
	try {
		fn();
		pass++;
		console.log(`  ✓ ${name}`);
	} catch (e) {
		fail++;
		console.log(`  ✗ ${name}\n      ${e.message}`);
	}
}

async function main() {
	const child = spawn(
		process.execPath,
		[path.join(__dirname, '..', 'bin', 'tiku-server.js'), '--port', String(PORT), '--data-dir', DATA_DIR, '--wait', '5'],
		{ stdio: 'ignore' }
	);

	try {
		for (let i = 0; i < 40; i++) {
			try {
				if ((await get('/health')).data.ok) break;
			} catch {}
			await sleep(150);
		}

		const wrapper = buildWrapper(`http://127.0.0.1:${PORT}`, '');

		/* ---- 1. 单选 ---- */
		const env = { title: '1+2 等于几？', options: 'A. 1\nB. 2\nC. 3\nD. 4', type: 'single' };
		const body = {};
		for (const [k, v] of Object.entries(wrapper.data)) body[k] = resolvePlaceHolder(v, env);

		const pending = post('/search', body);
		let q = null;
		for (let i = 0; i < 50 && !q; i++) {
			const r = await get('/pending');
			if (r.data.length) q = r.data[0];
			else await sleep(80);
		}
		await post('/answer', { id: q.id, answer: '3' });
		const res = await pending;

		// 复刻 OCS：Function(handler)() 解析响应
		const handler = Function(wrapper.handler)();
		const parsed = handler(res);

		check('handler 可被 Function() 解析', () => assert.strictEqual(typeof handler, 'function'));
		check('返回 [题目, 答案] 结构', () => {
			assert.ok(Array.isArray(parsed), 'parsed 应为数组');
			assert.strictEqual(parsed[0], '1+2 等于几？');
			assert.strictEqual(parsed[1], '3');
		});

		/* ---- 2. 交给官方匹配引擎消费 ---- */
		const flat = [parsed[1]];
		const resolved = resolveAnswer({
			type: 'single',
			answers: flat,
			options: body.options.split('\n')
		});
		check('官方匹配引擎选中 C. 3', () => assert.strictEqual(resolved.option, 'C. 3'));

		/* ---- 3. 超时返回 undefined ---- */
		const env2 = { title: '无人作答', options: 'A. 甲\nB. 乙\nC. 丙', type: 'single' };
		const body2 = {};
		for (const [k, v] of Object.entries(wrapper.data)) body2[k] = resolvePlaceHolder(v, env2);
		const res2 = await post('/search', body2);
		const parsed2 = handler(res2);
		check('超时返回 undefined（OCS 视为未搜到）', () => assert.strictEqual(parsed2, undefined));

		/* ---- 4. 多选数组展开 ---- */
		const env3 = { title: '多选', options: 'A. 甲\nB. 乙\nC. 丙', type: 'multiple' };
		const body3 = {};
		for (const [k, v] of Object.entries(wrapper.data)) body3[k] = resolvePlaceHolder(v, env3);
		const p3 = post('/search', body3);
		let q3 = null;
		for (let i = 0; i < 50 && !q3; i++) {
			const r = await get('/pending');
			if (r.data.length) q3 = r.data[0];
			else await sleep(80);
		}
		await post('/answer', { id: q3.id, answers: ['甲', '丙'] });
		const res3 = await p3;
		const parsed3 = handler(res3);
		check('多选合并为单条答案串（=== 分隔）', () => {
			assert.strictEqual(parsed3[0], '多选');
			assert.strictEqual(parsed3[1], '甲===丙');
		});
		const resolved3 = resolveAnswer({
			type: 'multiple',
			answers: [parsed3[1]],
			options: body3.options.split('\n')
		});
		check('多选匹配引擎选中 A/C', () => assert.deepStrictEqual(resolved3.options, ['A. 甲', 'C. 丙']));

		/* ---- 5. 必填字段 ---- */
		check('配置使用 GM_xmlhttpRequest（绕混合内容）', () =>
			assert.strictEqual(wrapper.type, 'GM_xmlhttpRequest'));
		check('配置声明图片占位符', () => {
			assert.ok(wrapper.data.images.includes('${images}'));
			assert.ok(wrapper.data.suggestion_title.includes('${suggestion_title}'));
		});
	} finally {
		child.kill();
		await sleep(200);
	}

	console.log(`\n结果: ${pass} 通过, ${fail} 失败\n`);
	process.exit(fail ? 1 : 0);
}

main().catch((e) => {
	console.error(e);
	process.exit(1);
});
