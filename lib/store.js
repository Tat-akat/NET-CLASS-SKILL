'use strict';
/**
 * 文件队列存储
 *
 * 目录结构：
 *   <dataDir>/queue/pending/<id>.json     等待 agent 作答
 *   <dataDir>/queue/answered/<id>.json    已回答 / 跳过 / 超时
 *   <dataDir>/images/<id>-<n>.<ext>       图片题附件
 *   <dataDir>/state.json                  自增序号等状态
 *
 * 全部使用原子写入（tmp + rename），可在多进程下安全读写。
 */

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const STATUS = {
	PENDING: 'pending',
	ANSWERED: 'answered',
	SKIPPED: 'skipped',
	TIMEOUT: 'timeout'
};

class Store {
	/**
	 * @param {string} dataDir 数据目录绝对路径
	 */
	constructor(dataDir) {
		this.dataDir = dataDir;
		this.pendingDir = path.join(dataDir, 'queue', 'pending');
		this.answeredDir = path.join(dataDir, 'queue', 'answered');
		this.imagesDir = path.join(dataDir, 'images');
		this.stateFile = path.join(dataDir, 'state.json');

		for (const d of [this.pendingDir, this.answeredDir, this.imagesDir]) {
			fs.mkdirSync(d, { recursive: true });
		}
	}

	/* ---------------- 状态 ---------------- */

	_readState() {
		try {
			return JSON.parse(fs.readFileSync(this.stateFile, 'utf8'));
		} catch {
			return { seq: 0, createdAt: Date.now() };
		}
	}

	_writeState(state) {
		atomicWrite(this.stateFile, JSON.stringify(state, null, 2));
	}

	/** 生成下一个题号，形如 Q-000001 */
	nextId() {
		const state = this._readState();
		state.seq = (state.seq || 0) + 1;
		this._writeState(state);
		return 'Q-' + String(state.seq).padStart(6, '0');
	}

	/* ---------------- 读写 ---------------- */

	pendingPath(id) {
		return path.join(this.pendingDir, `${id}.json`);
	}

	answeredPath(id) {
		return path.join(this.answeredDir, `${id}.json`);
	}

	read(id) {
		for (const p of [this.pendingPath(id), this.answeredPath(id)]) {
			try {
				return JSON.parse(fs.readFileSync(p, 'utf8'));
			} catch {
				/* continue */
			}
		}
		return null;
	}

	writePending(question) {
		atomicWrite(this.pendingPath(question.id), JSON.stringify(question, null, 2));
	}

	writeAnswered(question) {
		atomicWrite(this.answeredPath(question.id), JSON.stringify(question, null, 2));
		try {
			fs.unlinkSync(this.pendingPath(question.id));
		} catch {
			/* 已被移走 */
		}
	}

	listPending() {
		return this._listDir(this.pendingDir).sort(byCreatedAt);
	}

	listAnswered(limit = 50) {
		return this._listDir(this.answeredDir)
			.sort(byCreatedAt)
			.reverse()
			.slice(0, limit);
	}

	_listDir(dir) {
		let names = [];
		try {
			names = fs.readdirSync(dir).filter((n) => n.endsWith('.json'));
		} catch {
			return [];
		}
		const out = [];
		for (const name of names) {
			try {
				out.push(JSON.parse(fs.readFileSync(path.join(dir, name), 'utf8')));
			} catch {
				/* 跳过损坏文件 */
			}
		}
		return out;
	}

	/* ---------------- 缓存 ---------------- */

	/** 题目指纹：title + options + type */
	static fingerprint({ title = '', options = [], type = '' }) {
		const raw = `${type}\u0000${compact(title)}\u0000${(options || []).map(compact).join('\u0001')}`;
		return crypto.createHash('sha1').update(raw).digest('hex');
	}

	/** 按指纹查已答缓存（只返回命中且非跳过的） */
	findByFingerprint(fp) {
		const hits = this._listDir(this.answeredDir).filter(
			(q) => q.fingerprint === fp && q.status === STATUS.ANSWERED && q.answer
		);
		if (!hits.length) return null;
		return hits.sort((a, b) => (b.answeredAt || 0) - (a.answeredAt || 0))[0];
	}

	/* ---------------- 图片 ---------------- */

	/**
	 * 保存 data URL 图片，返回相对路径（相对 dataDir）。
	 * @param {string} id
	 * @param {number} index
	 * @param {string} dataUrl
	 */
	saveImage(id, index, dataUrl) {
		const m = /^data:(image\/[a-zA-Z0-9.+-]+);base64,(.*)$/s.exec(String(dataUrl));
		if (!m) return null;
		const extMap = {
			'image/png': 'png',
			'image/jpeg': 'jpg',
			'image/jpg': 'jpg',
			'image/gif': 'gif',
			'image/webp': 'webp',
			'image/bmp': 'bmp',
			'image/svg+xml': 'svg'
		};
		const ext = extMap[m[1].toLowerCase()] || 'png';
		const name = `${id}-${index}.${ext}`;
		const abs = path.join(this.imagesDir, name);
		fs.writeFileSync(abs, Buffer.from(m[2], 'base64'));
		return `images/${name}`;
	}

	/** 读取图片为 data URL */
	readImageAsDataUrl(relPath) {
		const abs = path.resolve(this.dataDir, relPath);
		if (!abs.startsWith(path.resolve(this.dataDir))) return null;
		try {
			const buf = fs.readFileSync(abs);
			const ext = path.extname(abs).slice(1).toLowerCase();
			const mime = ext === 'jpg' ? 'image/jpeg' : `image/${ext}`;
			return `data:${mime};base64,${buf.toString('base64')}`;
		} catch {
			return null;
		}
	}

	/* ---------------- 统计 ---------------- */

	stats() {
		const answered = this._listDir(this.answeredDir);
		const byStatus = {};
		for (const q of answered) byStatus[q.status] = (byStatus[q.status] || 0) + 1;
		return {
			pending: this._listDir(this.pendingDir).length,
			answered: answered.length,
			byStatus,
			dataDir: this.dataDir
		};
	}
}

/* ---------------- 工具 ---------------- */

function compact(s) {
	return String(s || '')
		.replace(/\s+/g, '')
		.trim();
}

function byCreatedAt(a, b) {
	return (a.createdAt || 0) - (b.createdAt || 0);
}

/** 原子写入：先写同目录临时文件再 rename，避免读到半截 JSON */
function atomicWrite(file, content) {
	const tmp = `${file}.${process.pid}.${Date.now()}.tmp`;
	fs.writeFileSync(tmp, content, 'utf8');
	fs.renameSync(tmp, file);
}

module.exports = { Store, STATUS, atomicWrite };
