#!/usr/bin/env node
// 下載健保署開放資料（清單見 scripts/sources/nhi-datasets.json）→ <目錄>/<資料集 id>.csv ＋ manifest.json。
//
// 用法：node scripts/sources/nhi-download.mjs [--out 目錄] [--only 資料集id]（預設 data/pipeline/sources/nhi、全部資料集）
//
// 為什麼下載網址不寫死：政府資料開放平臺的下載網址偶爾會因為資源改版而變（資料集 id 不變）。
// 所以先問 data.gov.tw 的資料集 API 拿「現在的」CSV 下載網址；拿不到才用環境變數 NHI_URL_<id>，
// 最後才試健保署下載端點的慣用格式。三種方式的實際回應格式都「待以實際執行驗證」——
// 這支程式就是 nhi-check.yml 在 GitHub Actions 上跑的那一步，manifest.json 會記錄實際用了哪個網址、
// 檔案表頭長什麼樣子，供對照修正。
//
// 安全：只連 https，且主機必須是 data.gov.tw 或 nhi.gov.tw（含子網域）；單檔大小上限 200 MB。
// 環境變數：
//   NHI_URL_<id>   指定某資料集的下載網址（例如 NHI_URL_39291=https://…）
//   NHI_UA         User-Agent（預設 vaxmap-pipeline/1.0）
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { DATASETS, DEFAULT_NHI_DIR } from './nhi-common.mjs';
import { decodeText, logSafe } from './util.mjs';

const MAX_BYTES = 200 * 1024 * 1024;
const UA = process.env.NHI_UA || 'vaxmap-pipeline/1.0 (daily open-data download)';
const ALLOWED = (h) => ['data.gov.tw', 'nhi.gov.tw'].some((d) => h === d || h.endsWith('.' + d));

function checkUrl(u) {
  const url = new URL(u);
  if (url.protocol !== 'https:' || url.username || url.password || !ALLOWED(url.hostname)) throw new Error(`不允許的下載網址：${logSafe(u)}`);
  return url;
}

async function get(u, { max = MAX_BYTES, timeout = 120000 } = {}) {
  const res = await fetch(checkUrl(u), { headers: { 'User-Agent': UA }, redirect: 'follow', signal: AbortSignal.timeout(timeout) });
  checkUrl(res.url); // 轉址後也必須在允許的主機
  if (!res.ok) { await res.body?.cancel(); throw new Error(`HTTP ${res.status}`); }
  const len = Number(res.headers.get('content-length'));
  if (Number.isFinite(len) && len > max) { await res.body?.cancel(); throw new Error(`檔案過大（${len} bytes）`); }
  const reader = res.body.getReader();
  const chunks = [];
  let n = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    n += value.byteLength;
    if (n > max) { await reader.cancel(); throw new Error(`檔案過大（超過 ${max} bytes）`); }
    chunks.push(value);
  }
  return { buf: Buffer.concat(chunks), type: res.headers.get('content-type') || '', url: res.url };
}

/** 問 data.gov.tw 資料集 API 取 CSV 下載網址（回應格式待驗證：依序嘗試幾種常見鍵名） */
async function discover(id) {
  const { buf } = await get(`https://data.gov.tw/api/v2/rest/dataset/${id}`, { max: 5 * 1024 * 1024, timeout: 30000 });
  const j = JSON.parse(buf.toString('utf8'));
  const dist = j?.result?.distribution || j?.distribution || [];
  const list = Array.isArray(dist) ? dist : [];
  const url = (d) => d?.resourceDownloadUrl || d?.downloadURL || d?.accessURL;
  const csv = list.find((d) => /csv/i.test(d?.resourceFormat || d?.format || '') && url(d)) || list.find((d) => url(d));
  return { url: csv ? url(csv) : null, meta: { title: j?.result?.title, modified: j?.result?.modifiedDate || j?.result?.modified, formats: list.map((d) => d?.resourceFormat || d?.format) } };
}

async function main() {
  const i = process.argv.indexOf('--out');
  const dir = i > 0 ? process.argv[i + 1] : (process.env.NHI_DIR || DEFAULT_NHI_DIR);
  fs.mkdirSync(dir, { recursive: true });
  const manifest = { generatedAt: new Date().toISOString(), datasets: {} };
  let failed = 0;
  const o = process.argv.indexOf('--only');
  const datasets = o > 0 ? DATASETS.filter((d) => d.id === process.argv[o + 1]) : DATASETS;
  if (!datasets.length) throw new Error('--only 指定的資料集不在清單內');
  for (const d of datasets) {
    const tries = [];
    const candidates = [];
    if (process.env[`NHI_URL_${d.id}`]) candidates.push({ via: `env NHI_URL_${d.id}`, url: process.env[`NHI_URL_${d.id}`] });
    candidates.push({ via: 'data.gov.tw API', url: null });
    // 待驗證：健保署下載端點的慣用格式
    if (d.rid) candidates.push({ via: 'info.nhi.gov.tw rId', url: `https://info.nhi.gov.tw/api/iode0000s01/Dataset?rId=${encodeURIComponent(d.rid)}` });
    let done = null;
    for (const c of candidates) {
      try {
        let url = c.url;
        let meta;
        if (!url) ({ url, meta } = await discover(d.id));
        if (!url) throw new Error('API 回應中找不到下載網址');
        const r = await get(url);
        const text = decodeText(r.buf);
        const firstLine = text.split(/\r?\n/, 1)[0];
        if (/^\s*</.test(text.slice(0, 100))) throw new Error('回應是 HTML／XML，不是資料檔');
        const ext = /^\s*[[{]/.test(text.slice(0, 50)) ? 'json' : 'csv';
        const file = path.join(dir, `${d.id}.${ext}`);
        fs.writeFileSync(file, r.buf);
        done = {
          title: d.title, file, via: c.via, url: r.url, contentType: r.type, bytes: r.buf.length,
          sha256: crypto.createHash('sha256').update(r.buf).digest('hex'), downloadedAt: new Date().toISOString(),
          header: ext === 'csv' ? firstLine.replace(/^﻿/, '').slice(0, 1000) : '(JSON)', lines: text.split('\n').length - 1, apiMeta: meta,
        };
        break;
      } catch (e) {
        tries.push(`${c.via}：${logSafe(e?.message || e)}`);
      }
    }
    if (done) {
      manifest.datasets[d.id] = { ...done, failedAttempts: tries };
      console.log(`✓ ${d.id} ${d.title}：${done.bytes} bytes（${done.via}）`);
      console.log(`    表頭：${logSafe(done.header)}`);
    } else {
      failed++;
      manifest.datasets[d.id] = { title: d.title, error: true, failedAttempts: tries };
      console.log(`✗ ${d.id} ${d.title}：下載失敗\n    ${tries.join('\n    ')}`);
    }
  }
  fs.writeFileSync(path.join(dir, 'manifest.json'), JSON.stringify(manifest, null, 1) + '\n');
  if (failed) { console.error(`${failed} 個資料集下載失敗（見 ${path.join(dir, 'manifest.json')}）`); process.exitCode = 1; }
}

main().catch((e) => { console.error('下載失敗：' + logSafe(e?.message || e)); process.exit(1); });
