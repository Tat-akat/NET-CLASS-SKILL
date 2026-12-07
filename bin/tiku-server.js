#!/usr/bin/env node
'use strict';
/**
 * ocs-agent-tiku 服务入口
 *
 *   node bin/tiku-server.js --port 8787 --wait 55
 *
 * 启动后把生成的 answererWrapper 粘贴进 OCS「题库配置」即可。
 */

const path = require('path');
const os = require('os');
const { createAgentTikuServer, VERSION } = require('../lib/server');

function parseArgs(argv) {
	const args = { port: 8787, host: '127.0.0.1', wait: 55, cache: true, verbose: false };
	for (let i = 2; i < argv.length; i++) {
		const a = argv[i];
		switch (a) {
			case '--port':
			case '-p':
				args.port = Number(argv[++i]);
				break;
			case '--host':
				args.host = argv[++i];
				break;
			case '--wait':
				args.wait = Number(argv[++i]);
				break;
			case '--data-dir':
				args.dataDir = argv[++i];
				break;
			case '--token':
				args.token = argv[++i];
				break;
			case '--hook':
				args.hook = argv[++i];
				break;
			case '--no-cache':
				args.cache = false;
				break;
			case '--verbose':
			case '-v':
				args.verbose = true;
				break;
			case '--help':
			case '-h':
				printHelp();
				process.exit(0);
				break;
			default:
				if (a.startsWith('--')) {
					console.error(`未知参数: ${a}`);
					process.exit(1);
				}
		}
	}
	return args;
}

function printHelp() {
	console.log(`
ocs-agent-tiku ${VERSION} — 把 OCS 题库接到当前 agent

用法:
  node bin/tiku-server.js [options]

选项:
  -p, --port <n>        监听端口 (默认 8787)
      --host <addr>     监听地址 (默认 127.0.0.1)
      --wait <sec>      长轮询等待上限 (默认 55，必须小于 OCS 的 60s 超时)
      --data-dir <dir>  队列数据目录 (默认 ${defaultDataDir()})
      --token <str>     简易鉴权，请求需带 X-Ocs-Token 或 ?token=
      --hook <cmd>      外部答题命令：stdin 收题目 JSON，stdout 输出 {answer|answers}
      --no-cache        关闭同题答案缓存
  -v, --verbose         输出请求日志
  -h, --help            显示帮助
`);
}

function defaultDataDir() {
	return path.join(os.homedir(), '.ocs-agent-tiku');
}

function main() {
	const args = parseArgs(process.argv);
	const dataDir = path.resolve(args.dataDir || defaultDataDir());

	const { server, waitSeconds } = createAgentTikuServer({
		dataDir,
		port: args.port,
		host: args.host,
		waitSeconds: args.wait,
		token: args.token,
		hook: args.hook,
		cache: args.cache,
		verbose: args.verbose
	});

	server.listen(args.port, args.host, () => {
		const base = `http://${args.host}:${args.port}`;
		const config = buildWrapper(base, args.token);

		console.log('');
		console.log(`  ocs-agent-tiku v${VERSION} 已启动`);
		console.log(`  ├─ 地址      ${base}`);
		console.log(`  ├─ 数据目录  ${dataDir}`);
		console.log(`  ├─ 长轮询    ${waitSeconds}s`);
		console.log(`  ├─ 缓存      ${args.cache ? '开' : '关'}`);
		console.log(`  └─ hook      ${args.hook || '无（由 agent 通过 CLI 作答）'}`);
		console.log('');
		console.log('  ── 把它粘贴进 OCS 的「题库配置」（数组中的一项）──');
		console.log('');
		console.log(indent(JSON.stringify(config, null, 2), '  '));
		console.log('');
		console.log('  下一步（agent 侧）：');
		console.log('    node bin/tiku.js wait        # 取题');
		console.log('    node bin/tiku.js answer <id> --answer "..."   # 回填');
		console.log('');
	});

	const shutdown = () => {
		console.log('\n正在关闭...');
		server.close(() => process.exit(0));
		setTimeout(() => process.exit(0), 1500).unref();
	};
	process.on('SIGINT', shutdown);
	process.on('SIGTERM', shutdown);
}

/** 生成 OCS answererWrapper（handler 按 answers 数组展开为多行 [题目, 答案]） */
function buildWrapper(base, token) {
	const handler = [
		'return (res) => {',
		"  if (!res || res.code !== 0 || !res.data || res.data.status !== 'answered') return undefined;",
		'  var d = res.data;',
		'  var list = (Array.isArray(d.answers) && d.answers.length) ? d.answers : [d.answer];',
		'  list = list.filter(function (a) { return a !== undefined && a !== null && String(a).trim() !== ""; });',
		'  if (!list.length) return undefined;',
		// 多选/多空必须合成单条答案串：OCS 的 resolveMultiple 把每条 result
		// 当作一个完整答案，展开成多行只会各自命中一个选项而漏选。
		"  return [d.question, list.map(String).join('===')];",
		'}'
	].join('\n');

	const cfg = {
		name: '本地 Agent',
		homepage: base,
		url: `${base}/search`,
		method: 'post',
		type: 'GM_xmlhttpRequest',
		contentType: 'json',
		responseType: 'json',
		headers: { 'Content-Type': 'application/json' },
		data: {
			title: '${title}',
			options: '${options}',
			type: '${type}'
		},
		handler
	};

	// 4.13+ 支持图片题：显式引用 images 才会上传 base64
	cfg.data.images = '${images}';
	cfg.data.suggestion_title = '${suggestion_title}';
	cfg.data.suggestion_options = '${suggestion_options}';

	if (token) cfg.url = `${base}/search?token=${encodeURIComponent(token)}`;
	return cfg;
}

function indent(text, pad) {
	return text
		.split('\n')
		.map((l) => pad + l)
		.join('\n');
}

if (require.main === module) main();

module.exports = { buildWrapper };
