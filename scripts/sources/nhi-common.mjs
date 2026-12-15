// 健保署 adapter 共用：找檔、決定 fetchedAt。
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { readJson, mtimeIso } from './util.mjs';

export const DATASETS = readJson(fileURLToPath(new URL('./nhi-datasets.json', import.meta.url))).datasets;
export const DEFAULT_NHI_DIR = 'data/pipeline/sources/nhi';

/** 某類（institutions／hours／holiday-hours）在目錄裡實際存在的檔案：[{ id, title, file }] */
export function findFiles(dir, kind) {
  const out = [];
  for (const d of DATASETS.filter((x) => x.kind === kind)) {
    for (const ext of ['csv', 'json']) {
      const f = path.join(dir, `${d.id}.${ext}`);
      if (fs.existsSync(f)) { out.push({ id: d.id, title: d.title, file: f }); break; }
    }
  }
  return out;
}

/**
 * fetchedAt：優先用下載時寫的 manifest.json（nhi-download.mjs 記下的下載時間），沒有就用檔案修改時間。
 * 為什麼不用資料集內的「資料集更新時間」欄位：那是健保署端的產製時間，我們要的是「這份檔我們何時拿到」，
 * 兩者都記：產製時間放在 record 的 sourceUpdatedAt。
 */
export function fetchedAtFor(dir, id, file) {
  const m = readJson(path.join(dir, 'manifest.json'), null);
  const t = m?.datasets?.[id]?.downloadedAt;
  return typeof t === 'string' && Number.isFinite(Date.parse(t)) ? t : mtimeIso(file);
}
