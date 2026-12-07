#!/usr/bin/env node
'use strict';
/**
 * ocs-agent-tiku CLI —— 给 agent 用的题库操作台
 *
 * agent 的典型循环：
 *   tiku wait            → 拿到一道待答题（JSON）
 *   （模型推理）
 *   tiku answer <id> --answer "..."  → 回填
 *
 * 也支持 stdin 批量提交，避免命令行转义问题。
 */

const http = require('http');
const fs = require('fs');
const path = require('path');

const DEFAULT_SERVER = process.env.OCS_TIKU_SERVER || 'http://127.0.0.1:8787';

/* ---------------------------------------------------------------------- */
/* 参数解析                                                                */
/* ---------------------------------------------------------------------- */

function parseArgs(argv) {
	const out = { _: [] };
	for (let i = 0; i < argv.length; i++) {
		const a = argv[i];
		if (a.startsWith('--')) {
			const key = a.slice(2);
			const eq = key.indexOf('=');
			if (eq !== -1) {
				out[key.slice(0, eq)] = key.slice(eq + 1);
			} else {
				const next = argv[i + 1];
				if (next === undefined || next.startsWith('--')) {
					out[key] = true;
				} else {
					out[key] = next;
					i++;
				}
			}
		} else {
			out._.push(a);
		}
	}
	return out;
}

/* ---------------------------------------------------------------------- */
/* HTTP 客户端                                                             */
/* ---------------------------------------------------------------------- */

function request(method, pathname, body, opts = {}) {
	const base = opts.server || DEFAULT_SERVER;
	const url = new URL(pathname, base);
	return new Promise((resolve, reject) => {
		const payload = body == null ? null : Buffer.from(JSON.stringify(body));
		const req = http.request(
			url,
			{
				method,
				headers: {
					'Content-Type': 'application/json',
					'Content-Length': payload ? payload.length : 0,
					...(opts.token ? { 'X-Ocs-Token': opts.token } : {})
				},
				timeout: opts.timeout || 30000
			},
			(res) => {
				let raw = '';
				res.setEncoding('utf8');
				res.on('data', (d) => (raw += d));
				res.on('end', () => {
					let json = null;
					try {
						json = JSON.parse(raw);
					} catch {
						/* 非 JSON */
					}
					resolve({ status: res.statusCode, json, raw });
				});
			}
		);
		req.on('timeout', () => {
			req.destroy(new Error(`请求超时: ${method} ${url.pathname}`));
		});
		req.on('error', reject);
		if (payload) req.write(payload);
		req.end();
	});
}

function print(obj, compact) {
	process.stdout.write(JSON.stringify(obj, null, compact ? 0 : 2) + '\n');
}

function fail(msg, code = 1) {
	process.stderr.write(String(msg) + '\n');
	process.exit(code);
}

/* ---------------------------------------------------------------------- */
/* 命令实现                                                                */
/* ---------------------------------------------------------------------- */

async function cmdWait(args) {
	const timeout = Number(args.timeout || 60) * 1000;
	const interval = Number(args.interval || 500);
	const deadline = Date.now() + timeout;

	while (Date.now() < deadline) {
		const r = await request('GET', `/pending?inline=${args.inline ? 1 : 0}`, null, args);
		if (r.status !== 200) fail(`服务异常 (${r.status}): ${r.raw}`, 2);
		const list = (r.json && r.json.data) || [];

		if (list.length) {
			const items = args.all ? list : [list[0]];
			print(args.all ? items : items[0], !!args.compact);
			return;
		}
		await sleep(interval);
	}

	process.stderr.write('等待超时：队列中没有待答题\n');
	process.exit(3);
}

async function cmdPending(args) {
	const r = await request('GET', `/pending?inline=${args.inline ? 1 : 0}`, null, args);
	if (r.status !== 200) fail(`服务异常 (${r.status}): ${r.raw}`, 2);
	print(r.json.data, !!args.compact);
}

async function cmdShow(args) {
	const id = args._[0];
	if (!id) fail('用法: tiku show <id> [--inline]');
	const r = await request('GET', `/question/${id}?inline=${args.inline ? 1 : 0}`, null, args);
	if (r.status !== 200) fail(`查询失败 (${r.status}): ${r.raw}`, 2);
	print(r.json.data, !!args.compact);
}

async function cmdAnswer(args) {
	let id = args._[0];
	let answers = null;
	let answer = null;
	let confidence = args.confidence != null ? Number(args.confidence) : null;
	let reasoning = args.reason || '';

	// 形态 1：--stdin 读 JSON
	if (args.stdin) {
		const raw = fs.readFileSync(0, 'utf8');
		const body = JSON.parse(raw);
		id = body.id || id;
		answers = body.answers || null;
		answer = body.answer != null ? String(body.answer) : null;
		if (body.confidence != null) confidence = Number(body.confidence);
		if (body.reasoning) reasoning = String(body.reasoning);
	}
	// 形态 2：--answer-file
	else if (args['answer-file']) {
		answer = fs.readFileSync(path.resolve(args['answer-file']), 'utf8').trim();
	}
	// 形态 3：--answers a b c（其余位置参数也视作答案）
	else if (args['answers'] || args._.length > 1) {
		const rest = args._.slice(1);
		const first = args['answers'];
		answers = (Array.isArray(first) ? first : first && first !== true ? [first] : []).concat(rest).map(String);
	}
	// 形态 4：--answer "text"
	else if (args.answer != null) {
		answer = String(args.answer);
	}

	if (!id) fail('用法: tiku answer <id> --answer "..." | --answers a b | --stdin');
	if (!answer && !(answers && answers.length)) fail('缺少答案：--answer / --answers / --answer-file / --stdin');

	const r = await request('POST', '/answer', { id, answer, answers, confidence, reasoning }, args);
	if (r.status !== 200) fail(`提交失败 (${r.status}): ${r.raw}`, 2);
	print({ ok: true, id, answers: answers || [answer], confidence }, !!args.compact);
}

async function cmdSkip(args) {
	const id = args._[0];
	if (!id) fail('用法: tiku skip <id> [--reason "..."]');
	const r = await request('POST', '/skip', { id, reason: args.reason || '' }, args);
	if (r.status !== 200) fail(`跳过失败 (${r.status}): ${r.raw}`, 2);
	print({ ok: true, id, skipped: true }, !!args.compact);
}

async function cmdStats(args) {
	const r = await request('GET', '/stats', null, args);
	if (r.status !== 200) fail(`服务异常 (${r.status}): ${r.raw}`, 2);
	print(r.json.data, !!args.compact);
}

async function cmdHealth(args) {
	try {
		const r = await request('GET', '/health', null, { ...args, timeout: 3000 });
		print(r.json, !!args.compact);
	} catch (e) {
		print({ ok: false, error: e.message, server: args.server || DEFAULT_SERVER }, !!args.compact);
		process.exit(2);
	}
}

async function cmdHistory(args) {
	const limit = Number(args.limit || 30);
	const r = await request('GET', `/history?limit=${limit}`, null, args);
	if (r.status !== 200) fail(`服务异常 (${r.status}): ${r.raw}`, 2);
	print(r.json.data, !!args.compact);
}

/** 离线：用官方匹配引擎验证「答案 → 选项」的落点 */
async function cmdResolve(args) {
	const { resolveAnswer } = require('../lib/matcher');

	let options = [];
	if (args['options-file']) {
		options = fs
			.readFileSync(path.resolve(args['options-file']), 'utf8')
			.split(/\r?\n/)
			.map((s) => s.trim())
			.filter(Boolean);
	} else if (args.options && args.options !== true) {
		options = String(args.options)
			.split(/\s*\|\s*|\r?\n/)
			.map((s) => s.trim())
			.filter(Boolean);
	}

	let answers = [];
	if (args.answer != null) answers = [String(args.answer)];
	if (args['answer-file']) answers = [fs.readFileSync(path.resolve(args['answer-file']), 'utf8').trim()];

	const type = args.type || (options.length === 2 ? 'judgement' : 'single');
	const r = resolveAnswer({
		type,
		answers,
		options,
		blankCount: Number(args.blank) || Math.max(options.length, 1)
	});
	print(r, !!args.compact);
}

function sleep(ms) {
	return new Promise((r) => setTimeout(r, ms));
}

/* ---------------------------------------------------------------------- */
/* 帮助                                                                    */
/* ---------------------------------------------------------------------- */

function help() {
	console.log(`
ocs-agent-tiku CLI

  tiku wait [--timeout 60] [--all] [--inline]   阻塞等待一道待答题
  tiku pending [--inline]                       列出全部待答题
  tiku show <id> [--inline]                     查看单题
  tiku answer <id> --answer "..."               回填答案
             | --answers a b c                  多答案（多选/多空）
             | --answer-file <path>             从文件读取答案
             | --stdin                          从 stdin 读 {id, answer|answers, confidence}
  tiku skip <id> [--reason "..."]               跳过此题
  tiku stats | health | history                 服务状态
  tiku resolve --type single --answer "x" --options "A. x|B. y"   离线验证匹配

全局参数:
  --server <url>    服务地址，默认 ${DEFAULT_SERVER}
  --token <str>     若服务启用了鉴权
  --compact         单行 JSON 输出

环境变量:
  OCS_TIKU_SERVER   等同 --server
`);
}

/* ---------------------------------------------------------------------- */

async function main() {
	const argv = process.argv.slice(2);
	const cmd = argv[0];
	const args = parseArgs(argv.slice(1));

	switch (cmd) {
		case 'wait':
			return cmdWait(args);
		case 'pending':
		case 'list':
			return cmdPending(args);
		case 'show':
			return cmdShow(args);
		case 'answer':
			return cmdAnswer(args);
		case 'skip':
			return cmdSkip(args);
		case 'stats':
			return cmdStats(args);
		case 'health':
		case 'doctor':
			return cmdHealth(args);
		case 'history':
			return cmdHistory(args);
		case 'resolve':
			return cmdResolve(args);
		case 'help':
		case undefined:
			help();
			return;
		default:
			help();
			process.exit(1);
	}
}

main().catch((e) => fail(e && e.message ? e.message : String(e), 2));
