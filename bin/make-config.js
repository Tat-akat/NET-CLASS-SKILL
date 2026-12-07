#!/usr/bin/env node
'use strict';
/**
 * 单独打印 OCS answererWrapper 配置（不需要先启动服务）
 *
 *   node bin/make-config.js --port 8787 > assets/answerer-wrapper.json
 */

const fs = require('fs');
const path = require('path');
const { buildWrapper } = require('./tiku-server');

const argv = process.argv.slice(2);
function opt(name, def) {
	const i = argv.indexOf(`--${name}`);
	return i !== -1 && argv[i + 1] ? argv[i + 1] : def;
}

const host = opt('host', '127.0.0.1');
const port = Number(opt('port', 8787));
const token = opt('token', '');
const out = opt('out', '');

const config = buildWrapper(`http://${host}:${port}`, token);
const text = JSON.stringify(config, null, 2) + '\n';

if (out) {
	fs.writeFileSync(path.resolve(out), text, 'utf8');
	process.stderr.write(`已写入 ${path.resolve(out)}\n`);
} else {
	process.stdout.write(text);
}
