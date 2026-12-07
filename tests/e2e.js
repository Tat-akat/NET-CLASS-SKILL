'use strict';
/**
 * 端到端自检：真实拉起服务 → 模拟 OCS 请求 → agent 侧作答
 *   node tests/e2e.js
 */

const { spawn } = require('child_process');
const http = require('http');
const fs = require('fs');
const os = require('os');
const path = require('path');
const assert = require('assert');

const PORT = 8799;
const BASE = `http://127.0.0.1:${PORT}`;
const DATA_DIR = path.join(os.tmpdir(), 'ocs-agent-tiku-e2e-' + Date.now());

function req(method, p, body) {
	return new Promise((resolve, reject) => {
		const url = new URL(p, BASE);
		const payload = body == null ? null : Buffer.from(JSON.stringify(body));
		const r = http.request(
			url,
			{
				method,
				headers: { 'Content-Type': 'application/json', 'Content-Length': payload ? payload.length : 0 },
				timeout: 30000
			},
			(res) => {
				let raw = '';
				res.setEncoding('utf8');
				res.on('data', (d) => (raw += d));
				res.on('end', () => {
					let json = null;
					try {
						json = JSON.parse(raw);
					} catch {}
					resolve({ status: res.statusCode, json, raw });
				});
			}
		);
		r.on('error', reject);
		if (payload) r.write(payload);
		r.end();
	});
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function waitHealth(tries = 40) {
	for (let i = 0; i < tries; i++) {
		try {
			const r = await req('GET', '/health');
			if (r.status === 200 && r.json && r.json.data && r.json.data.ok) return r.json.data;
		} catch {}
		await sleep(150);
	}
	throw new Error('服务未能启动');
}

/** 模拟 agent：轮询 pending → 作答 */
async function agentLoop({ pick = (q) => '操作系统', until = () => false, maxMs = 8000 }) {
	const start = Date.now();
	while (Date.now() - start < maxMs) {
		const r = await req('GET', '/pending');
		const list = (r.json && r.json.data) || [];
		if (list.length) {
			const q = list[0];
			await req('POST', '/answer', { id: q.id, answer: pick(q), confidence: 0.95 });
			if (until(q)) return q;
		}
		await sleep(100);
	}
	return null;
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
	console.log(`\n[e2e] 数据目录 ${DATA_DIR}\n`);
	const child = spawn(
		process.execPath,
		[
			path.join(__dirname, '..', 'bin', 'tiku-server.js'),
			'--port',
			String(PORT),
			'--data-dir',
			DATA_DIR,
			'--wait',
			'10'
		],
		{ stdio: ['ignore', 'pipe', 'pipe'] }
	);

	let boot = '';
	child.stdout.on('data', (d) => (boot += d));
	child.stderr.on('data', (d) => (boot += d));

	try {
		await waitHealth();
		console.log('  ✓ 服务启动');

		/* ---- 1. 正常答题：OCS 请求与 agent 作答并发 ---- */
		const searchPromise = req('POST', '/search', {
			title: '下列哪个属于操作系统？',
			options: 'A. Windows\nB. Word\nC. Excel\nD. Chrome',
			type: 'single'
		});

		// 等题目入队
		let q = null;
		for (let i = 0; i < 50 && !q; i++) {
			const r = await req('GET', '/pending');
			if (r.json.data.length) q = r.json.data[0];
			else await sleep(100);
		}
		check('题目入队', () => {
			assert.ok(q, '未取到题目');
			assert.strictEqual(q.status, 'pending');
			assert.strictEqual(q.type, 'single');
			assert.deepStrictEqual(q.options, ['A. Windows', 'B. Word', 'C. Excel', 'D. Chrome']);
			assert.ok(q.imagePaths && Array.isArray(q.imagePaths));
		});

		await req('POST', '/answer', { id: q.id, answer: 'Windows', confidence: 0.99 });

		const sres = await searchPromise;
		check('OCS 拿到答案', () => {
			assert.strictEqual(sres.status, 200);
			assert.strictEqual(sres.json.code, 0);
			assert.strictEqual(sres.json.data.status, 'answered');
			assert.strictEqual(sres.json.data.answer, 'Windows');
			assert.strictEqual(sres.json.data.question, '下列哪个属于操作系统？');
		});

		/* ---- 2. 缓存命中：同题第二次请求秒回 ---- */
		const t0 = Date.now();
		const cached = await req('POST', '/search', {
			title: '下列哪个属于操作系统？',
			options: 'A. Windows\nB. Word\nC. Excel\nD. Chrome',
			type: 'single'
		});
		const cost = Date.now() - t0;
		check('同题缓存命中', () => {
			assert.strictEqual(cached.json.data.status, 'answered');
			assert.strictEqual(cached.json.data.cached, true);
			assert.ok(cost < 1000, `耗时 ${cost}ms`);
		});

		/* ---- 3. 超时：无人作答 ---- */
		const t1 = Date.now();
		const timeoutRes = await req('POST', '/search', {
			title: '无人回答的题目',
			options: 'A. 甲\nB. 乙\nC. 丙',
			type: 'single'
		});
		const waited = Date.now() - t1;
		check('无人作答时超时返回', () => {
			assert.strictEqual(timeoutRes.json.code, 1);
			assert.strictEqual(timeoutRes.json.data.status, 'timeout');
			assert.ok(waited >= 9000, `等待 ${waited}ms`);
		});

		/* ---- 4. 多选 answers 数组 ---- */
		const p2 = req('POST', '/search', {
			title: '数据库基本操作包括？',
			options: 'A. 增\nB. 删\nC. 改\nD. 查',
			type: 'multiple'
		});
		let q2 = null;
		for (let i = 0; i < 50 && !q2; i++) {
			const r = await req('GET', '/pending');
			if (r.json.data.length) q2 = r.json.data[0];
			else await sleep(100);
		}
		await req('POST', '/answer', { id: q2.id, answers: ['增', '删', '改', '查'] });
		const s2 = await p2;
		check('多选 answers 数组回传', () => {
			assert.deepStrictEqual(s2.json.data.answers, ['增', '删', '改', '查']);
			assert.strictEqual(s2.json.data.answer, JSON.stringify(['增', '删', '改', '查']));
		});

		/* ---- 5. 图片题落盘 ---- */
		const pngBase64 =
			'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
		const p3 = req('POST', '/search', {
			title: '看图选择 [图片1]',
			options: 'A. 甲\nB. 乙',
			type: 'single',
			images: [`data:image/png;base64,${pngBase64}`],
			suggestion_title: '看图选择 [图片1]'
		});
		let q3 = null;
		for (let i = 0; i < 50 && !q3; i++) {
			const r = await req('GET', '/pending?inline=1');
			if (r.json.data.length) q3 = r.json.data[0];
			else await sleep(100);
		}
		check('图片题落盘并可内联取回', () => {
			assert.ok(q3.images[0].startsWith('data:image/png;base64,'));
			assert.ok(fs.existsSync(q3.imagePaths[0]), `文件不存在: ${q3.imagePaths[0]}`);
			assert.ok(fs.statSync(q3.imagePaths[0]).size > 50);
		});
		await req('POST', '/skip', { id: q3.id, reason: 'e2e' });
		await p3;

		/* ---- 6. 统计 ---- */
		const stats = await req('GET', '/stats');
		check('统计接口', () => {
			assert.ok(stats.json.data.answered >= 3);
			assert.ok(stats.json.data.byStatus.answered >= 2);
		});

		/* ---- 7. 鉴权（重启后单独验证略，这里验证 404 路由） ---- */
		const nf = await req('GET', '/nope');
		check('未知路由 404', () => assert.strictEqual(nf.status, 404));
	} finally {
		child.kill();
		await sleep(300);
	}

	console.log(`\n结果: ${pass} 通过, ${fail} 失败\n`);
	if (fail) {
		console.log('--- 服务输出 ---\n' + boot);
		process.exit(1);
	}
}

main().catch((e) => {
	console.error(e);
	process.exit(1);
});
