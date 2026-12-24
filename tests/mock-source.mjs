// 模擬 2026-12-24 改版後的現站（供 harvest.test.mjs 使用）：
// - 首頁的 <div id="VaccData"> 是品項目錄；
// - GetHospitalData 每次最多回 500 筆精簡資料（沒有時段、庫存），排除逗號分隔的 ids，帶 vaccLabel 時只回該品項有庫存的院所；
// - GetHospitalOne 回單一院所的完整資料；少了 X-Requested-With 回 404。
// 另產生健保署時段檔（39291.csv），刻意缺少部分院所。overrides 可改變行為，用來模擬現站再次改版。
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';

const escapeHtml = (s) => s.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;')
  .replace(/[^\x00-\x7f]/g, (c) => `&#x${c.codePointAt(0).toString(16).toUpperCase()};`);

export function startMockSource(rawPath, { honorIds = true, filter = 'stock', withCatalog = true, listItem = (x) => x } = {}) {
  const raw = JSON.parse(zlib.gunzipSync(fs.readFileSync(rawPath)));
  // 快照裡列出的品項都有庫存；把一部分改成 0，才測得出「有提供但無庫存」
  for (const h of raw.hospitals) h.VaccData.forEach((v, i) => { if ((h.Id + i) % 3 === 0) v.VaccInventory = 0; });
  const stats = { list: 0, one: 0 };
  const hasStock = (h, id) => h.VaccData.some((v) => v.VaccineId === id && v.VaccInventory > 0);
  const slim = (h) => listItem({
    Id: h.Id, HospitalId: h.HospitalId, HospitalName: h.HospitalName, City: h.City ?? null, Dist: h.Dist ? h.Dist + '   ' : null,
    Address: h.Address, Phone: h.Phone, Lat: h.Lat, Long: h.Long, CoV: true, Antiflu: true, Note: null, Opening: !!h.Opening,
    VaccData: h.VaccData.map((v) => ({ VaccineId: v.VaccineId, VaccineName: v.VaccineName })),
  });
  const server = http.createServer((req, res) => {
    if (req.method === 'GET') {
      res.setHeader('Set-Cookie', 'sid=mock; Path=/');
      res.end(`<html>${withCatalog ? `<div id="VaccData" style="display:none;">${escapeHtml(JSON.stringify(raw.catalog))}</div>` : ''}</html>`);
      return;
    }
    let body = '';
    req.on('data', (c) => (body += c));
    req.on('end', () => {
      const p = new URLSearchParams(body);
      const json = (v) => { res.setHeader('Content-Type', 'application/json; charset=utf-8'); res.end(JSON.stringify(v)); };
      if (req.headers['x-requested-with'] !== 'XMLHttpRequest') { res.statusCode = 404; res.end('<!DOCTYPE html>404'); return; }
      if (req.url === '/Home/GetHospitalOne') {
        stats.one++;
        json({ ...raw.hospitals.find((h) => h.Id === Number(p.get('id'))), InfoWindowMessage: '<div>html</div>' });
        return;
      }
      if (req.url !== '/Home/GetHospitalData') { res.statusCode = 404; res.end(); return; }
      stats.list++;
      const ids = new Set(honorIds ? (p.get('ids') || '').split(',').map(Number) : []);
      const product = p.get('vaccLabel[0][VaccId]');
      const [b, l, r, t] = ['bottom', 'left', 'right', 'top'].map((k) => Number(p.get(k)));
      const match = (h) => !product || filter === 'ignored' || (filter === 'stock' && hasStock(h, product));
      json(raw.hospitals.filter((h) => h.Lat >= b && h.Lat <= t && h.Long >= l && h.Long <= r && !ids.has(h.Id) && match(h)).slice(0, 500).map(slim));
    });
  });
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () =>
    resolve({ url: `http://127.0.0.1:${server.address().port}`, stats, hospitals: raw.hospitals, close: () => { server.closeAllConnections(); server.close(); } })));
}

/** 產生健保署「固定服務時段」檔；keep 決定哪些院所出現在檔案裡 */
export function writeNhiHours(dir, hospitals, keep = () => true) {
  fs.mkdirSync(dir, { recursive: true });
  const rows = hospitals.filter(keep).map((h) => {
    const day = [1, 2, 3, 4, 5, 6, 7].map((d) => h.FluOperationTimeData?.['Day' + d] || 0);
    const week = [1, 2, 4].map((bit) => day.map((v) => (v & bit ? 'N' : 'Y')).join('')).join('');
    return `${h.HospitalId},院所,1,4,115,${week},,0,2026/12/24 05:00:00`;
  });
  fs.writeFileSync(path.join(dir, '39291.csv'), '醫事機構代碼,醫事機構名稱,業務組別,特約類別,看診年度,看診星期,看診備註,開業狀況,資料集更新時間\n' + rows.join('\n') + '\n');
}
