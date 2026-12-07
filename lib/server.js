'use strict';
/**
 * Agent 题库桥接服务
 *
 * 把 OCS 的“题库请求”转成“给当前 agent 的题目任务”：
 *
 *   OCS(浏览器)  --POST /search-->  本服务  --入队-->  queue/pending/*.json
 *                                      ^                        |
 *                                      |                  agent 读取题目
 *                                      |                        v
 *                                      +----POST /answer---- agent 推理结果
 *
 * 服务对 OCS 保持同步语义（长轮询，默认 55s），对上层的 answererWrapper
 * 完全兼容，因此 OCS 侧无需改一行代码，只需把题库地址指向本服务。
 */

const http = require('http');
const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');
const { Store, STATUS } = require('./store');

const VERSION = '1.0.0';

/**
 * @param {object} opts
 * @param {string} opts.dataDir
 * @param {number} [opts.port]
 * @param {string} [opts.host]
 * @param {number} [opts.waitSeconds] 长轮询上限，需小于 OCS 的 60s
 * @param {string} [opts.token]      简易鉴权
 * @param {string} [opts.hook]       外部答题命令（stdin JSON → stdout JSON）
 * @param {boolean} [opts.cache]     是否命中已答缓存
 * @param {boolean} [opts.verbose]
 */
function createAgentTikuServer(opts) {
	const dataDir = path.resolve(opts.dataDir);
	const store = new Store(dataDir);
	const waitSeconds = clamp(opts.waitSeconds == null ? 55 : opts.waitSeconds, 1, 120);
	const token = opts.token || '';
	const hook = opts.hook || '';
	const useCache = opts.cache !== false;
	const verbose = !!opts.verbose;

	/** id -> { resolve } 等待中的长轮询 */
	const waiters = new Map();

	function log(...args) {
		if (!verbose) return;
		const line = `[${new Date().toISOString()}] ${args.join(' ')}`;
		console.log(line);
		try {
			fs.appendFileSync(path.join(dataDir, 'server.log'), line + '\n');
		} catch {
			/* ignore */
		}
	}

	/* ------------------------------------------------------------------ */
	/* 题目入队 + 等待                                                     */
	/* ------------------------------------------------------------------ */

	/**
	 * 登记一道题并等待 agent 作答。
	 * @returns {Promise<object>} 题目对象（带 status/answer）
	 */
	function submitQuestion(payload) {
		const type = normalizeType(payload.type, payload.options);
		const options = normalizeOptions(payload.options);
		const title = String(payload.title == null ? '' : payload.title);
		const blankCount = Number(payload.blankCount) > 0 ? Number(payload.blankCount) : Math.max(options.length, 1);

		const fingerprint = Store.fingerprint({ title, options, type });

		// 缓存命中：同一道题已经答过，直接复用
		if (useCache) {
			const hit = store.findByFingerprint(fingerprint);
			if (hit) {
				log('cache hit', fingerprint.slice(0, 8), hit.id);
				return Promise.resolve({ ...hit, cached: true, status: STATUS.ANSWERED });
			}
		}

		const id = store.nextId();
		const question = {
			id,
			seq: Number(id.replace(/\D/g, '')),
			createdAt: Date.now(),
			status: STATUS.PENDING,
			type,
			title,
			options,
			optionRaw: options.join('\n'),
			blankCount,
			fingerprint,
			images: [],
			suggestionTitle: payload.suggestion_title || '',
			suggestionOptions: payload.suggestion_options || '',
			answer: null,
			answers: null,
			confidence: null,
			reasoning: '',
			source: '',
			answeredAt: null
		};

		// 图片落盘，JSON 里只留相对路径，避免单文件膨胀
		if (Array.isArray(payload.images)) {
			payload.images.forEach((img, i) => {
				if (typeof img === 'string' && img.startsWith('data:image/')) {
					const rel = store.saveImage(id, i + 1, img);
					if (rel) question.images.push(rel);
				}
			});
		}

		store.writePending(question);
		log('queued', id, type, JSON.stringify(title.slice(0, 40)));

		const promise = new Promise((resolve) => {
			const timer = setTimeout(() => {
				waiters.delete(id);
				const q = store.read(id) || question;
				if (q.status === STATUS.PENDING) {
					q.status = STATUS.TIMEOUT;
					q.answeredAt = Date.now();
					store.writeAnswered(q);
				}
				resolve(q);
			}, waitSeconds * 1000);

			waiters.set(id, {
				resolve: (q) => {
					clearTimeout(timer);
					waiters.delete(id);
					resolve(q);
				}
			});
		});

		// 外部 hook 模式：把题目交给自定义命令处理
		if (hook) {
			runHook(hook, question)
				.then((result) => {
					if (result && (result.answer || (result.answers && result.answers.length))) {
						answerQuestion(id, result);
					}
				})
				.catch((err) => log('hook error', String(err && err.message ? err.message : err)));
		}

		return promise;
	}

	/** 回填答案（同时唤醒等待者） */
	function answerQuestion(id, payload) {
		const q = store.read(id);
		if (!q) return { ok: false, error: `题目不存在: ${id}` };
		if (q.status === STATUS.ANSWERED) return { ok: true, already: true, question: q };

		let answers = null;
		let answer = null;

		if (Array.isArray(payload.answers) && payload.answers.length) {
			answers = payload.answers.map((a) => String(a).trim()).filter(Boolean);
			answer = answers.length === 1 ? answers[0] : JSON.stringify(answers);
		} else if (payload.answer != null && String(payload.answer).trim() !== '') {
			answer = String(payload.answer).trim();
			// 允许 agent 直接提交 JSON 数组字符串
			try {
				const parsed = JSON.parse(answer);
				if (Array.isArray(parsed)) answers = parsed.map(String);
			} catch {
				/* 普通字符串 */
			}
			if (!answers) answers = [answer];
		} else {
			return { ok: false, error: '缺少 answer 或 answers' };
		}

		q.answer = answer;
		q.answers = answers;
		q.confidence = payload.confidence == null ? null : Number(payload.confidence);
		q.reasoning = payload.reasoning ? String(payload.reasoning).slice(0, 4000) : '';
		q.source = payload.source || 'agent';
		q.status = STATUS.ANSWERED;
		q.answeredAt = Date.now();
		q.waitedMs = q.answeredAt - q.createdAt;

		store.writeAnswered(q);
		log('answered', id, JSON.stringify(answer).slice(0, 60));

		const w = waiters.get(id);
		if (w) w.resolve(q);
		return { ok: true, question: q };
	}

	/** 跳过（明确不答） */
	function skipQuestion(id, reason) {
		const q = store.read(id);
		if (!q) return { ok: false, error: `题目不存在: ${id}` };
		q.status = STATUS.SKIPPED;
		q.reasoning = reason ? String(reason) : '';
		q.answeredAt = Date.now();
		store.writeAnswered(q);
		const w = waiters.get(id);
		if (w) w.resolve(q);
		log('skipped', id);
		return { ok: true, question: q };
	}

	/* ------------------------------------------------------------------ */
	/* HTTP                                                               */
	/* ------------------------------------------------------------------ */

	const server = http.createServer(async (req, res) => {
		const started = Date.now();
		try {
			const url = new URL(req.url, `http://${req.headers.host || '127.0.0.1'}`);

			// CORS：OCS 页面与本地服务跨源，且公网页面访问 127.0.0.1 需 Private Network 许可
			res.setHeader('Access-Control-Allow-Origin', '*');
			res.setHeader('Access-Control-Allow-Methods', 'GET,POST,OPTIONS');
			res.setHeader('Access-Control-Allow-Headers', 'Content-Type,X-Ocs-Token');
			res.setHeader('Access-Control-Allow-Private-Network', 'true');
			res.setHeader('Access-Control-Max-Age', '86400');

			if (req.method === 'OPTIONS') {
				res.writeHead(204);
				res.end();
				return;
			}

			if (token && !checkToken(req, url, token)) {
				return sendJson(res, 401, { code: 401, msg: 'token 无效' });
			}

			const p = url.pathname.replace(/\/+$/, '') || '/';

			/* --- 健康检查 --- */
			if (p === '/' || p === '/health') {
				return sendJson(res, 200, {
					code: 0,
					data: {
						ok: true,
						service: 'ocs-agent-tiku',
						version: VERSION,
						waitSeconds,
						hook: hook ? path.basename(hook) : null,
						cache: useCache,
						uptime: Math.round(process.uptime()),
						...store.stats()
					}
				});
			}

			/* --- 搜题（OCS 入口） --- */
			if (p === '/search') {
				const body = req.method === 'POST' ? await readBody(req) : queryToPayload(url);
				const payload = normalizePayload(body, url);
				if (!payload.title) {
					return sendJson(res, 400, { code: 400, msg: '缺少 title' });
				}
				const q = await submitQuestion(payload);
				return sendJson(res, 200, toSearchResponse(q));
			}

			/* --- 队列查询 --- */
			if (p === '/pending') {
				const items = store.listPending().map((q) => publicView(q, url.searchParams.get('inline') === '1', store));
				return sendJson(res, 200, { code: 0, data: items, count: items.length });
			}

			if (p.startsWith('/question/')) {
				const id = p.slice('/question/'.length);
				const q = store.read(id);
				if (!q) return sendJson(res, 404, { code: 404, msg: '题目不存在' });
				return sendJson(res, 200, {
					code: 0,
					data: publicView(q, url.searchParams.get('inline') === '1', store)
				});
			}

			/* --- 作答 --- */
			if (p === '/answer' && req.method === 'POST') {
				const body = await readBody(req);
				if (!body.id) return sendJson(res, 400, { code: 400, msg: '缺少 id' });
				const r = answerQuestion(body.id, body);
				return sendJson(res, r.ok ? 200 : 400, { code: r.ok ? 0 : 400, ...r });
			}

			if (p === '/skip' && req.method === 'POST') {
				const body = await readBody(req);
				if (!body.id) return sendJson(res, 400, { code: 400, msg: '缺少 id' });
				const r = skipQuestion(body.id, body.reason);
				return sendJson(res, r.ok ? 200 : 400, { code: r.ok ? 0 : 400, ...r });
			}

			/* --- 本地判定（不经过 OCS，直接验证匹配引擎） --- */
			if (p === '/resolve' && req.method === 'POST') {
				const body = await readBody(req);
				const { resolveAnswer } = require('./matcher');
				const r = resolveAnswer({
					type: body.type,
					answers: Array.isArray(body.answers) ? body.answers : [String(body.answer || '')],
					options: normalizeOptions(body.options),
					blankCount: body.blankCount,
					separators: body.separators
				});
				return sendJson(res, 200, { code: 0, data: r });
			}

			/* --- 统计 --- */
			if (p === '/stats') {
				return sendJson(res, 200, { code: 0, data: store.stats() });
			}

			if (p === '/history') {
				const limit = Number(url.searchParams.get('limit')) || 30;
				const items = store.listAnswered(limit).map((q) => publicView(q, false, store));
				return sendJson(res, 200, { code: 0, data: items });
			}

			return sendJson(res, 404, { code: 404, msg: `未知路由: ${p}` });
		} catch (err) {
			log('error', err && err.stack ? err.stack : String(err));
			return sendJson(res, 500, { code: 500, msg: err && err.message ? err.message : String(err) });
		} finally {
			if (verbose && req.url !== '/health') {
				log(`${req.method} ${req.url} ${Date.now() - started}ms`);
			}
		}
	});

	server.on('error', (err) => {
		if (err.code === 'EADDRINUSE') {
			console.error(`\n[FATAL] 端口 ${opts.port} 已被占用。换端口：--port 8788\n`);
		}
		throw err;
	});

	return { server, store, answerQuestion, skipQuestion, submitQuestion, dataDir, waitSeconds };
}

/* ---------------------------------------------------------------------- */
/* 响应与工具                                                              */
/* ---------------------------------------------------------------------- */

/** 转成 OCS answererWrapper handler 期望的结构 */
function toSearchResponse(q) {
	const answered = q.status === STATUS.ANSWERED && (q.answer || (q.answers && q.answers.length));
	return {
		code: answered ? 0 : 1,
		msg: answered ? 'ok' : q.status,
		data: {
			id: q.id,
			question: q.title,
			answer: q.answer,
			answers: q.answers,
			status: q.status,
			confidence: q.confidence,
			cached: !!q.cached,
			source: q.source || 'agent'
		}
	};
}

/** 对外可见的题目视图 */
function publicView(q, inlineImages, store) {
	const view = { ...q };
	if (inlineImages && q.images && q.images.length) {
		view.images = q.images.map((rel) => store.readImageAsDataUrl(rel)).filter(Boolean);
	}
	// 绝对路径方便 agent 直接用 read 工具打开
	view.imagePaths = (q.images || []).map((rel) => path.join(store.dataDir, rel));
	return view;
}

function normalizePayload(body, url) {
	const b = body || {};
	return {
		title: b.title != null ? b.title : url.searchParams.get('title'),
		options: b.options != null ? b.options : url.searchParams.get('options'),
		type: b.type != null ? b.type : url.searchParams.get('type'),
		blankCount: b.blankCount != null ? b.blankCount : url.searchParams.get('blankCount'),
		images: b.images,
		suggestion_title: b.suggestion_title,
		suggestion_options: b.suggestion_options
	};
}

/** GET 模式下把 query 转成与 POST 相同形状 */
function queryToPayload(url) {
	return {
		title: url.searchParams.get('title') || '',
		options: url.searchParams.get('options') || '',
		type: url.searchParams.get('type') || '',
		blankCount: url.searchParams.get('blankCount') || undefined
	};
}

/** 选项归一化为字符串数组（支持字符串按行拆分 / 数组） */
function normalizeOptions(options) {
	if (options == null) return [];
	if (Array.isArray(options)) return options.map((o) => String(o)).filter((o) => o.trim() !== '');
	const text = String(options);
	if (!text.trim()) return [];
	return text
		.split(/\r?\n/)
		.map((s) => s.trim())
		.filter(Boolean);
}

function normalizeType(type, options) {
	const t = String(type || '').toLowerCase().trim();
	if (['single', 'multiple', 'judgement', 'completion'].includes(t)) return t;
	if (['judge', 'truefalse', 'tf'].includes(t)) return 'judgement';
	if (['fill', 'blank', 'text'].includes(t)) return 'completion';
	if (['multi', 'checkbox'].includes(t)) return 'multiple';
	if (['choice', 'radio'].includes(t)) return 'single';
	// 未知类型：按选项数量猜
	const opts = normalizeOptions(options);
	return opts.length === 2 ? 'judgement' : opts.length > 2 ? 'single' : 'completion';
}

function checkToken(req, url, token) {
	const fromHeader = req.headers['x-ocs-token'];
	const fromQuery = url.searchParams.get('token');
	return fromHeader === token || fromQuery === token;
}

function readBody(req) {
	return new Promise((resolve, reject) => {
		let raw = '';
		req.on('data', (chunk) => {
			raw += chunk;
			if (raw.length > 20 * 1024 * 1024) {
				reject(new Error('请求体过大（>20MB）'));
				req.destroy();
			}
		});
		req.on('end', () => {
			if (!raw) return resolve({});
			try {
				resolve(JSON.parse(raw));
			} catch {
				// 兼容 form / 纯文本
				try {
					resolve(Object.fromEntries(new URLSearchParams(raw)));
				} catch {
					reject(new Error('无法解析请求体'));
				}
			}
		});
		req.on('error', reject);
	});
}

function sendJson(res, status, obj) {
	const body = JSON.stringify(obj);
	res.writeHead(status, {
		'Content-Type': 'application/json; charset=utf-8',
		'Content-Length': Buffer.byteLength(body),
		'Cache-Control': 'no-store'
	});
	res.end(body);
}

function clamp(n, min, max) {
	const v = Number(n);
	if (!Number.isFinite(v)) return min;
	return Math.max(min, Math.min(max, v));
}

/** 调用外部答题命令：stdin 传题目 JSON，stdout 期望 JSON */
function runHook(command, question) {
	return new Promise((resolve, reject) => {
		const child = spawn(command, {
			shell: true,
			stdio: ['pipe', 'pipe', 'pipe'],
			env: { ...process.env, OCS_QUESTION_ID: question.id }
		});
		let out = '';
		let err = '';
		const timer = setTimeout(() => {
			child.kill();
			reject(new Error('hook 超时'));
		}, 50000);

		child.stdout.on('data', (d) => (out += d));
		child.stderr.on('data', (d) => (err += d));
		child.on('error', (e) => {
			clearTimeout(timer);
			reject(e);
		});
		child.on('close', (code) => {
			clearTimeout(timer);
			if (code !== 0) return reject(new Error(`hook 退出码 ${code}: ${err.slice(0, 300)}`));
			try {
				resolve(JSON.parse(out));
			} catch {
				reject(new Error(`hook 输出不是 JSON: ${out.slice(0, 300)}`));
			}
		});

		child.stdin.write(JSON.stringify(question));
		child.stdin.end();
	});
}

module.exports = { createAgentTikuServer, normalizeOptions, normalizeType, VERSION };
