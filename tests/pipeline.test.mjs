// 資料管線測試（scripts/sources/*、scripts/merge.mjs、scripts/compare-nhi.mjs；說明見 docs/PIPELINE.md）。
// 健保署欄位依 data.gov.tw 公開說明以手工小檔模擬（tests/fixtures/pipeline/）；實際檔案格式由 nhi-check.yml 驗證。
// 執行：node --test tests/pipeline.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';
import {
  parseCsv, readTable, mapColumns, normCode, hours21ToMask, parseDate, toIso, telDigits, isValidTel, cityDist, decodeText,
} from '../scripts/sources/util.mjs';
import * as nhiInstitutions from '../scripts/sources/nhi-institutions.mjs';
import * as nhiHours from '../scripts/sources/nhi-hours.mjs';
import * as nhiHoliday from '../scripts/sources/nhi-holiday-hours.mjs';
import * as harvest from '../scripts/sources/harvest.mjs';
import * as niisContract from '../scripts/sources/niis-contract.mjs';
import * as stock from '../scripts/sources/stock.mjs';
import * as geocode from '../scripts/sources/geocode.mjs';
import * as overrides from '../scripts/sources/overrides.mjs';
import { runGates, gateConfig, gateMessage, notify, inCountyBbox } from '../scripts/sources/gates.mjs';
import { mergeSources, computeChanges, changesMarkdown, DEFAULT_PRIORITY, fmtHours } from '../scripts/merge.mjs';
import { compareRoster, compareMarkdown } from '../scripts/compare-nhi.mjs';
import { sanitizeDataset } from '../scripts/sanitize.mjs';

const execFileAsync = promisify(execFile);
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const FX = path.join(ROOT, 'tests/fixtures/pipeline');
const NHI = path.join(FX, 'nhi');
const REAL = JSON.parse(fs.readFileSync(path.join(ROOT, 'public/data/hospitals.json'), 'utf8'));
const TODAY = '2026-12-14';

/** 各來源（過渡模式：沒有署內合約院所與庫存匯出） */
function transitional(extra = {}) {
  return {
    'nhi-institutions': nhiInstitutions.load({ dir: NHI, today: TODAY }),
    'nhi-hours': nhiHours.load({ dir: NHI }),
    'nhi-holiday-hours': nhiHoliday.load({ dir: NHI }),
    harvest: harvest.load({ file: path.join(FX, 'harvest.json') }),
    'niis-contract': niisContract.load({ file: undefined }),
    stock: stock.load({ file: undefined }),
    geocode: geocode.load({ file: path.join(FX, 'geocode-cache.json') }),
    overrides: overrides.load({ file: path.join(FX, 'overrides.json') }),
    ...extra,
  };
}
const byCode = (d) => new Map(d.hospitals.map((h) => [h.code, h]));
const LOOSE = { ...gateConfig({}), minCount: 1 };

/* ------------------------------------------------------------------ *
 * 共用工具
 * ------------------------------------------------------------------ */

test('parseCsv：雙引號欄位內的逗號、換行、"" 跳脫與 CRLF', () => {
  assert.deepEqual(parseCsv('a,b,c\r\n1,"x,y","他說""好"""\r\n2,"多\n行",\n'), [['a', 'b', 'c'], ['1', 'x,y', '他說"好"'], ['2', '多\n行', '']]);
});

test('decodeText 去 BOM；readTable 以 Object.create(null) 建列（__proto__ 欄名不改寫原型）', () => {
  assert.equal(decodeText(Buffer.from('﻿abc')), 'abc');
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'pl-'));
  const f = path.join(tmp, 't.csv');
  fs.writeFileSync(f, '__proto__,醫事機構代碼\nx,0102020011\n');
  const { header, rows } = readTable(f);
  assert.deepEqual(header, ['__proto__', '醫事機構代碼']);
  assert.equal(rows[0]['醫事機構代碼'], '0102020011');
  assert.equal(Object.getPrototypeOf(rows[0]), null);
  fs.rmSync(tmp, { recursive: true });
});

test('mapColumns：必要欄位缺少時，錯誤訊息列出實際欄名', () => {
  assert.throws(() => mapColumns(['代碼', '名稱'], { code: ['醫事機構代碼'] }, { file: 'x.csv', required: ['code'] }), /缺少必要欄位：code（醫事機構代碼）.*實際欄位：代碼,名稱/);
});

test('醫事機構代碼：10 碼、分院區 11 碼保留大小寫；不合格回傳 null', () => {
  assert.equal(normCode('0101090517a'), '0101090517a');
  assert.equal(normCode('0433050018B'), '0433050018B');
  assert.equal(normCode(' 0102020011 '), '0102020011');
  assert.equal(normCode("'0102020011"), '0102020011');
  assert.equal(normCode('350102A107'), '350102A107'); // 現站衛生所類代碼
  for (const bad of ['', '12345', 'bad-code', '01020200111234', '0102020011<', null]) assert.equal(normCode(bad), null, String(bad));
});

test('看診星期 21 碼 → hours 位元遮罩（N＝開診、Y＝休診；1–7 上午、8–14 下午、15–21 晚上）', () => {
  assert.deepEqual(hours21ToMask('NNNNNNYNNNNNYYNNNNNYY'), [7, 7, 7, 7, 7, 1, 0]);
  assert.deepEqual(hours21ToMask('YYYYYYYYYYYYYYYYYYYYY'), [0, 0, 0, 0, 0, 0, 0]);
  assert.deepEqual(hours21ToMask('NNNNNNN' + 'Y'.repeat(14)), [1, 1, 1, 1, 1, 1, 1]);
  assert.deepEqual(hours21ToMask('Y'.repeat(7) + 'N'.repeat(7) + 'Y'.repeat(7)), [2, 2, 2, 2, 2, 2, 2]);
  assert.deepEqual(hours21ToMask('Y'.repeat(14) + 'NYYYYYN'), [4, 0, 0, 0, 0, 0, 4]);
  assert.deepEqual(hours21ToMask('nnnnnnynnnnnyynnnnnyy'), [7, 7, 7, 7, 7, 1, 0]);
  for (const bad of ['', 'NNNN', 'N'.repeat(22), 'NNNNNNYNNNNNYYNNNNNYX', null]) assert.equal(hours21ToMask(bad), null);
});

test('日期：西元與民國格式都收', () => {
  assert.equal(parseDate('2026-12-14'), '2026-12-14');
  assert.equal(parseDate('2026/1/5'), '2026-01-05');
  assert.equal(parseDate('20261214'), '2026-12-14');
  assert.equal(parseDate('1151214'), '2026-12-14');
  assert.equal(parseDate('115/12/14'), '2026-12-14');
  assert.equal(parseDate('不是日期'), null);
  assert.equal(parseDate('2026-13-01'), null);
  assert.equal(toIso('2026/12/14 05:00:00'), '2026-12-13T21:00:00.000Z');
});

test('電話：主號碼數字與格式檢查（括號區碼補 0、去分機）；現有 hospitals.json 全部通過', () => {
  assert.equal(telDigits('(2)22573198'), '0222573198');
  assert.equal(telDigits('02-2835-3456#5131或5132'), '0228353456');
  assert.equal(telDigits('(02)27603922'), '0227603922');
  assert.ok(isValidTel('07-5552565') && isValidTel('(928)661357') && isValidTel('0912-345-678'));
  assert.ok(!isValidTel('123') && !isValidTel('00-12345678') && !isValidTel(''));
  assert.deepEqual(REAL.hospitals.filter((h) => !isValidTel(h.tel)).map((h) => h.tel), []);
});

test('cityDist：以官方行政區表判斷，與現有資料的縣市行政區一致率 ≥ 99%', () => {
  assert.deepEqual(cityDist('台北市士林區雨聲街105號'), { city: '臺北市', dist: '士林區' });
  assert.deepEqual(cityDist('高雄市前鎮區班超路92號'), { city: '高雄市', dist: '前鎮區' });
  assert.deepEqual(cityDist('臺北縣板橋市文化路1號'), { city: '', dist: '' });
  let same = 0, known = 0;
  for (const h of REAL.hospitals) {
    const c = cityDist(h.addr);
    if (!c.city || !c.dist) continue;
    known++;
    if (c.city === h.city && c.dist === h.dist) same++;
  }
  assert.ok(same / known >= 0.99, `${same}/${known}`);
});

/* ------------------------------------------------------------------ *
 * 各來源 adapter
 * ------------------------------------------------------------------ */

test('nhi-institutions：讀多個分檔（含 BOM、引號欄位），判斷歇業、略過不合格代碼', () => {
  const s = nhiInstitutions.load({ dir: NHI, today: TODAY });
  assert.equal(s.source, 'nhi-institutions');
  assert.equal(s.fetchedAt, '2026-12-14T06:00:00.000Z'); // 多檔取最舊的下載時間
  assert.equal(s.records.length, 7);
  const m = new Map(s.records.map((r) => [r.code, r]));
  assert.equal(m.get('0102020011').name, '高雄市立聯合醫院');
  assert.equal(m.get('0102020011').dataset, '39281');
  assert.equal(m.get('0136010010').dataset, '39282');
  assert.ok(m.has('0433050018B'), '11 碼分院區代碼保留大寫');
  assert.equal(m.get('0101090517a').closed, true);
  assert.equal(m.get('0101090517a').endDate, '2026-06-01');
  assert.equal(m.get('3501010094').closed, false);
  assert.equal(s.warnings.length, 1);
  assert.equal(nhiInstitutions.load({ dir: path.join(FX, 'nope') }), null);
});

test('nhi-hours：21 碼轉 hours、同院所取較新看診年度、開業狀況非 0 視為歇業', () => {
  const s = nhiHours.load({ dir: NHI });
  const m = new Map(s.records.map((r) => [r.code, r]));
  assert.deepEqual(m.get('0102020011').hours, [7, 7, 7, 7, 7, 1, 0]);
  assert.deepEqual(m.get('3501010094').hours, [3, 3, 3, 3, 3, 1, 0]);
  assert.equal(m.get('3501010094').year, 115);
  assert.equal(m.get('0101090517b').closed, true);
  assert.equal(m.get('0102020011').closed, false);
  assert.equal(m.get('0102020011').sourceUpdatedAt, '2026-12-13T21:00:00.000Z');
  assert.ok(!m.has('0000000001'), '格式錯誤的列略過');
  assert.equal(s.warnings.length, 1);
});

test('mapColumns：全形／半形連字號與空白視為相同，回傳檔案裡的實際欄名', () => {
  const spec = { am: ['節日看診時段-上午'] };
  for (const h of ['節日看診時段-上午', '節日看診時段－上午', '節日看診時段 – 上午']) assert.deepEqual(mapColumns([h], spec), { am: h });
  assert.deepEqual(mapColumns(['節日看診時段－下午'], spec), { am: undefined });
});

test('nhi-holiday-hours：起日（民國／西元）＋逐日三時段 → [{ date, hours }]', () => {
  const s = nhiHoliday.load({ dir: NHI });
  assert.equal(s.records.length, 1);
  const [h1, h2] = s.records[0].holidays;
  assert.equal(h1.start, '2026-12-31');
  assert.deepEqual(h1.days, [{ date: '2026-12-31', hours: 1 }, { date: '2027-01-01', hours: 1 }]);
  assert.equal(h2.start, '2027-02-14');
  assert.deepEqual(h2.days.map((d) => d.hours), [3, 1, 0, 0, 3]);
  assert.equal(s.warnings.length, 1);
});

test('harvest：包裝 normalize 的輸出，提供品項＝stock 的鍵', () => {
  const s = harvest.load({ file: path.join(FX, 'harvest.json') });
  assert.equal(s.fetchedAt, '2026-12-14T02:00:00.000Z');
  assert.equal(s.records.length, 6);
  const r = s.records.find((x) => x.code === '0102020011');
  assert.deepEqual(r.products.sort(), ['antiviral', 'mod_adult', 'mod_child', 'pcv20']);
  assert.equal(r.id, 2050);
  assert.equal(s.vaccines.length, 7);
});

test('niis-contract／stock：未設定環境變數 → 不可用並說明原因；有檔 → 依介面契約解析', () => {
  assert.match(niisContract.load({ file: undefined }).unavailable, /NIIS_CONTRACT_EXPORT/);
  assert.match(stock.load({ file: undefined }).unavailable, /STOCK_EXPORT/);
  assert.match(niisContract.load({ file: '/nonexistent.json' }).unavailable, /找不到/);
  const c = niisContract.load({ file: path.join(FX, 'niis-contract.json') });
  assert.equal(c.fetchedAt, '2026-12-14T00:00:00.000Z');
  assert.equal(c.records.length, 4);
  assert.equal(c.records.find((r) => r.code === '0117030010').apptUrl, undefined, 'javascript: 網址丟棄');
  assert.equal(c.records.find((r) => r.code === '0433050018B').apptTel, '04-22290001');
  const k = stock.load({ file: path.join(FX, 'stock.json') });
  assert.deepEqual(k.records.find((r) => r.code === '0102020011').stock, { flu: 1, pcv20: 0 }, '數量轉成有／無');
});

test('geocode：以正規化地址查快取（台／臺、樓層不影響）', () => {
  const g = geocode.load({ file: path.join(FX, 'geocode-cache.json') });
  assert.equal(g.records.length, 2);
  assert.equal(g.lookup('台中市西區三民路一段201號3樓').lat, 24.140401);
  assert.equal(g.lookup('臺中市西區三民路一段999號'), null);
  assert.equal(geocode.load({ file: '/nonexistent.json' }).records.length, 0);
});

test('geocode：TGOS 呼叫（以假 fetch 驗證參數與回應解析，不連網）', async () => {
  let sent;
  const fake = async (u, opt) => { sent = { u: String(u), body: String(opt.body) }; return new Response('<string xmlns="x">{"AddressList":[{"X":120.5,"Y":24.1}]}</string>'); };
  const r = await geocode.tgosLocate('臺中市西區三民路一段201號', { appId: 'A', key: 'K', fetchImpl: fake });
  assert.deepEqual(r, { lat: 24.1, lng: 120.5 });
  assert.match(sent.body, /oAPPId=A/);
  await assert.rejects(geocode.tgosLocate('x', { appId: 'A', key: 'K', url: 'http://insecure/x', fetchImpl: fake }), /https/);
});

test('overrides：只收白名單欄位、https、allowedHosts；沒有 updatedAt 的修正略過', () => {
  const o = overrides.load({ file: path.join(FX, 'overrides.json') });
  const m = new Map(o.records.map((r) => [r.code, r]));
  assert.equal(m.get('0102020011').apptUrl, 'https://www.kmuh.gov.tw/appt');
  assert.equal(m.get('0102020011').name, undefined, '名稱不在白名單');
  assert.equal(m.get('0102020011').fetchedAt, '2026-12-14T01:00:00.000Z');
  assert.equal(m.get('0117030010').apptUrl, undefined, 'http 丟棄');
  assert.equal(m.get('3501010094').apptUrl, undefined, '不在 allowedHosts');
  assert.ok(!m.has('0136010010'));
  assert.ok(o.warnings.some((w) => /name 不在白名單/.test(w)));
});

/* ------------------------------------------------------------------ *
 * 合併
 * ------------------------------------------------------------------ */

test('合併（過渡模式）：名稱／地址／電話／時段取健保署，品項／庫存／座標取 harvest；歇業排除', () => {
  const m = mergeSources({ sources: transitional() });
  const H = byCode(m.draft);
  assert.deepEqual([...H.keys()].sort(), ['0102020011', '0117030010', '0136010010', '3501010094']);
  assert.deepEqual(m.closed.map((c) => c.code).sort(), ['0101090517a', '0101090517b']);
  assert.match(m.closed.find((c) => c.code === '0101090517a').reason, /終止合約或歇業日期 2026-06-01/);
  assert.match(m.closed.find((c) => c.code === '0101090517b').reason, /開業狀況代碼 2/);

  const liu = H.get('3501010094');
  assert.equal(liu.name, '劉內科兒科診所');
  assert.equal(liu.tel, '(02)27603922');
  assert.deepEqual(liu.hours, [3, 3, 3, 3, 3, 1, 0]);
  assert.deepEqual(liu.stock, { antiviral: 1 });
  assert.equal(liu.id, 2988, '沿用現站 Id（舊深連結不失效）');
  assert.ok(liu.nameEn && liu.addrEn && liu.cityEn && liu.distEn);

  // 地址變更、快取有新地址 → 座標取 geocode
  const tc = H.get('0117030010');
  assert.equal(tc.addr, '臺中市西區三民路一段201號');
  assert.equal(tc.lat, 24.140401);
  // 地址變更、快取沒有 → 暫用舊座標並列入待定位
  const fy = H.get('0136010010');
  assert.equal(fy.lat, 24.242706);
  assert.deepEqual(m.pendingGeocode, [{ code: '0136010010', addr: '臺中市豐原區安康路102號' }]);

  // 衛生局修正層
  const ks = H.get('0102020011');
  assert.equal(ks.apptUrl, 'https://www.kmuh.gov.tw/appt');
  assert.equal(ks.note, '預約請先電洽');
  assert.equal(ks.name, '高雄市立聯合醫院');

  // 快照時間＝庫存來源（harvest）的時間，不是較新的健保署時間
  assert.equal(m.draft.meta.generatedAt, '2026-12-14T02:00:00.000Z');
  assert.ok(m.holiday['0102020011']);
});

test('provenance：每家每欄記來源與時間', () => {
  const m = mergeSources({ sources: transitional() });
  const p = m.provenance['0117030010'];
  assert.deepEqual(p.name, { source: 'nhi-institutions', fetchedAt: '2026-12-14T06:00:00.000Z' });
  assert.deepEqual(p.addr, { source: 'nhi-institutions', fetchedAt: '2026-12-14T06:00:00.000Z' });
  assert.deepEqual(p.hours, { source: 'nhi-hours', fetchedAt: '2026-12-14T06:02:00.000Z' });
  assert.deepEqual(p.coords, { source: 'geocode', fetchedAt: '2026-12-14T07:00:00.000Z' });
  assert.deepEqual(p.products, { source: 'harvest', fetchedAt: '2026-12-14T02:00:00.000Z' });
  assert.deepEqual(p.stock.pcv20, { source: 'harvest', fetchedAt: '2026-12-14T02:00:00.000Z' });
  assert.deepEqual(p.membership, { source: 'harvest', fetchedAt: '2026-12-14T02:00:00.000Z' });
  assert.equal(m.provenance['0136010010'].coords.stale, true);
  assert.deepEqual(m.provenance['0102020011'].apptUrl, { source: 'overrides', fetchedAt: '2026-12-14T01:00:00.000Z' });
  // 健保署名冊沒有這家 → 退回 harvest
  const m2 = mergeSources({ sources: transitional(), priority: { ...DEFAULT_PRIORITY, excludeClosed: false } });
  assert.equal(m2.provenance['0101090517b'].name.source, 'harvest');
});

test('合併：欄位優先順序可設定（時段改為 harvest 優先）', () => {
  const pr = structuredClone(DEFAULT_PRIORITY);
  pr.fields.hours = ['harvest', 'nhi-hours'];
  const m = mergeSources({ sources: transitional(), priority: pr });
  assert.deepEqual(byCode(m.draft).get('3501010094').hours, [3, 3, 3, 3, 3, 3, 0]);
  assert.equal(m.provenance['3501010094'].hours.source, 'harvest');
});

test('合併（署內匯出就緒）：名單與品項取 niis-contract、庫存取 stock；11 碼代碼保留、新院所編新 id', () => {
  const src = transitional({
    'niis-contract': niisContract.load({ file: path.join(FX, 'niis-contract.json') }),
    stock: stock.load({ file: path.join(FX, 'stock.json') }),
  });
  const m = mergeSources({ sources: src, idMap: { '0117030010': 2055 } });
  const H = byCode(m.draft);
  assert.deepEqual([...H.keys()].sort(), ['0102020011', '0117030010', '0433050018B', '3501010094']);
  const b = H.get('0433050018B');
  assert.equal(b.code, '0433050018B', '分院區字母大小寫保留');
  assert.equal(b.name, '測試醫院B院區（虛構）');
  assert.equal(b.lat, 24.1403, '不在 harvest：座標取 geocode 快取');
  assert.deepEqual(b.stock, { flu: 1, antiviral: 0 });
  assert.equal(b.apptTel, '04-22290001');
  assert.ok(b.id > 2988, `新 id ${b.id} 大於既有最大值`);
  assert.equal(m.idMap['0433050018B'], b.id);
  // 品項以合約檔為準；stock 檔沒有的品項退回 harvest，再沒有則視為無庫存
  const ks = H.get('0102020011');
  assert.deepEqual(ks.stock, { flu: 1, pcv20: 0, antiviral: 1 });
  assert.equal(m.provenance['0102020011'].stock.flu.source, 'stock');
  assert.equal(m.provenance['0102020011'].stock.antiviral.source, 'harvest');
  // 快照時間＝庫存來源中最舊的時間
  assert.equal(m.draft.meta.generatedAt, '2026-12-14T02:00:00.000Z');
  // 同一份 idMap 再跑一次，id 不變
  const again = mergeSources({ sources: src, idMap: m.idMap });
  assert.equal(byCode(again.draft).get('0433050018B').id, b.id);
});

test('合併結果通過 sanitize.mjs（清理前後完全相同）', () => {
  for (const sources of [transitional(), transitional({ 'niis-contract': niisContract.load({ file: path.join(FX, 'niis-contract.json') }) })]) {
    const { draft } = mergeSources({ sources });
    const clean = sanitizeDataset(draft);
    assert.deepEqual(clean.hospitals, draft.hospitals);
    assert.equal(clean.meta.count, draft.hospitals.length);
  }
});

test('合併：只有 harvest 時，輸出與現有 hospitals.json 的院所完全相同（前端契約不變）', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'pl-'));
  const empty = { 'nhi-institutions': null, 'nhi-hours': null, 'nhi-holiday-hours': null, geocode: geocode.load({ file: path.join(tmp, 'none.json') }), 'niis-contract': { unavailable: 'x' }, stock: { unavailable: 'x' }, overrides: { unavailable: 'x' } };
  const m = mergeSources({ sources: { ...empty, harvest: harvest.load({ file: path.join(ROOT, 'public/data/hospitals.json') }) } });
  const clean = sanitizeDataset(m.draft);
  assert.deepEqual(clean.hospitals, REAL.hospitals);
  assert.deepEqual(clean.vaccines, REAL.vaccines);
  fs.rmSync(tmp, { recursive: true });
});

test('合併：沒有可用名單來源 → 丟出例外', () => {
  assert.throws(() => mergeSources({ sources: { harvest: { unavailable: 'x' } } }), /合約院所名單/);
});

/* ------------------------------------------------------------------ *
 * 異動紀錄
 * ------------------------------------------------------------------ */

test('異動紀錄：新增／歇業／改時段／改地址／改名；寫法差異（台臺、電話格式）不算異動', () => {
  const prev = sanitizeDataset(JSON.parse(fs.readFileSync(path.join(FX, 'harvest.json'), 'utf8')));
  const m = mergeSources({ sources: transitional({ 'niis-contract': niisContract.load({ file: path.join(FX, 'niis-contract.json') }) }) });
  const next = sanitizeDataset(m.draft);
  const ch = computeChanges(prev, next, { closed: m.closed, provenance: m.provenance });
  assert.deepEqual(ch.added.map((x) => x.code), ['0433050018B']);
  assert.deepEqual(ch.closed.map((x) => x.code).sort(), ['0101090517a', '0101090517b', '0136010010']);
  // 名單改由合約院所檔決定時，移出原因以合約檔為準
  assert.match(ch.closed.find((x) => x.code === '0101090517a').reason, /不在本版合約院所名單/);
  assert.match(ch.closed.find((x) => x.code === '0136010010').reason, /不在本版合約院所名單/);
  assert.deepEqual(ch.hoursChanged.map((x) => x.code).sort(), ['0117030010', '3501010094']);
  assert.deepEqual(ch.addressChanged.map((x) => x.code), ['0117030010']);
  assert.equal(ch.addressChanged[0].coordsStale, false);
  assert.deepEqual(ch.nameChanged.map((x) => x.code), ['3501010094']);
  assert.deepEqual(ch.telChanged, [], '02-27603922 與 (02)27603922 是同一支電話');
  const text = changesMarkdown(ch);
  assert.match(text, /\| 新增 \| 1 \|/);
  assert.match(text, /0433050018B/);
  assert.match(text, /六:早 日:休/);
  assert.equal(fmtHours([7, 0, 1, 2, 4, 3, 5]), '一:早午晚 二:休 三:早 四:午 五:晚 六:早午 日:早晚');
});

/* ------------------------------------------------------------------ *
 * 品質閘門
 * ------------------------------------------------------------------ */

const H0 = () => REAL.hospitals.slice(0, 200).map((h) => structuredClone(h));
const ds = (hospitals) => ({ meta: { ...REAL.meta, count: hospitals.length }, vaccines: REAL.vaccines, groups: REAL.groups, hospitals });
const gate = (r, id) => r.results.find((x) => x.id === id);

test('閘門：一般情況全部通過', () => {
  const prev = ds(H0());
  const r = runGates({ prev, next: ds(H0()), config: LOOSE });
  assert.ok(r.ok, gateMessage(r));
  assert.match(gateMessage(r), /全部通過/);
});

test('閘門：代碼重複 → 不通過', () => {
  const next = H0();
  next[1].code = next[0].code;
  const r = runGates({ prev: ds(H0()), next: ds(next), config: LOOSE });
  assert.equal(r.ok, false);
  assert.equal(gate(r, 'duplicate-code').ok, false);
});

test('閘門：總數較前版少超過 5% → 不通過；剛好 5% 通過', () => {
  const prev = ds(H0());
  assert.equal(gate(runGates({ prev, next: ds(H0().slice(0, 189)), config: LOOSE }), 'total-drop').ok, false);
  assert.equal(gate(runGates({ prev, next: ds(H0().slice(0, 190)), config: LOOSE }), 'total-drop').ok, true);
  assert.equal(gate(runGates({ prev: null, next: ds(H0()), config: LOOSE }), 'total-drop').ok, true, '沒有前一版時略過');
});

test('閘門：院所總數低於下限 → 不通過', () => {
  const r = runGates({ prev: null, next: ds(H0()), config: gateConfig({}) });
  assert.equal(gate(r, 'min-count').ok, false);
  assert.equal(gateConfig({ GATE_MIN_COUNT: '10' }).minCount, 10);
});

test('閘門：某品項院所數單日少超過 20% → 不通過；前版家數太少不檢查', () => {
  const prev = ds(H0());
  const next = H0();
  const withPcv = next.filter((h) => 'pcv20' in h.stock);
  assert.ok(withPcv.length >= 20);
  withPcv.slice(0, Math.ceil(withPcv.length * 0.25)).forEach((h) => delete h.stock.pcv20);
  const r = runGates({ prev, next: ds(next), config: LOOSE });
  assert.equal(gate(r, 'product-drop').ok, false);
  assert.match(gate(r, 'product-drop').detail, /pcv20/);
  assert.equal(gate(runGates({ prev, next: ds(next), config: { ...LOOSE, productMinBase: 10000 } }), 'product-drop').ok, true);
});

test('閘門：新出現的座標越界 → 不通過；既有越界只報告', () => {
  assert.ok(inCountyBbox({ city: '高雄市', lat: 22.65, lng: 120.29 }));
  assert.ok(!inCountyBbox({ city: '高雄市', lat: 25.04, lng: 121.57 }));
  assert.ok(!inCountyBbox({ city: '不存在縣', lat: 22.65, lng: 120.29 }));
  const bad = H0();
  const i = bad.findIndex((h) => h.city === '臺北市');
  bad[i].lat = 22.6; // 臺北市院所落在高雄
  const r = runGates({ prev: ds(H0()), next: ds(bad), config: LOOSE });
  assert.equal(gate(r, 'county-bbox').ok, false);
  assert.match(gate(r, 'county-bbox').items[0], new RegExp(bad[i].code));
  // 前一版就已越界 → 不擋
  assert.equal(gate(runGates({ prev: ds(structuredClone(bad)), next: ds(bad), config: LOOSE }), 'county-bbox').ok, true);
});

test('閘門：新出現的電話格式錯誤 → 不通過', () => {
  const bad = H0();
  bad[3].tel = '12345';
  const r = runGates({ prev: ds(H0()), next: ds(bad), config: LOOSE });
  assert.equal(gate(r, 'tel-format').ok, false);
  assert.equal(gate(runGates({ prev: ds(structuredClone(bad)), next: ds(bad), config: LOOSE }), 'tel-format').ok, true);
});

test('閘門：缺英文欄位 → 不通過', () => {
  const bad = H0();
  delete bad[0].nameEn;
  assert.equal(gate(runGates({ prev: ds(H0()), next: ds(bad), config: LOOSE }), 'english-fields').ok, false);
});

test('閘門失敗訊息：說明不發布、沿用上一版與處理方式', () => {
  const r = runGates({ prev: ds(H0()), next: ds(H0().slice(0, 100)), config: LOOSE });
  const msg = gateMessage(r);
  assert.match(msg, /不發布，線上沿用上一版/);
  assert.match(msg, /GATE_MAX_TOTAL_DROP/);
});

test('通知：未設定不送、非 chat.googleapis.com 拒絕、送出失敗不丟例外', async () => {
  assert.equal((await notify('x', { url: undefined })).sent, false);
  assert.match((await notify('x', { url: 'https://evil.example.com/hook' })).reason, /chat\.googleapis\.com/);
  assert.match((await notify('x', { url: 'http://chat.googleapis.com/v1' })).reason, /chat\.googleapis\.com/);
  let body;
  const ok = await notify('閘門未通過', { url: 'https://chat.googleapis.com/v1/spaces/X/messages?key=k', fetchImpl: async (u, o) => { body = JSON.parse(o.body); return new Response('{}'); } });
  assert.equal(ok.sent, true);
  assert.equal(body.text, '閘門未通過');
  const fail = await notify('x', { url: 'https://chat.googleapis.com/v1', fetchImpl: async () => { throw new Error('down'); } });
  assert.equal(fail.sent, false);
});

/* ------------------------------------------------------------------ *
 * 比對報告
 * ------------------------------------------------------------------ */

test('比對報告：相符／只在擷取／只在健保署／名稱地址電話不一致／時段差異', () => {
  const r = compareRoster({
    nhi: nhiInstitutions.load({ dir: NHI, today: TODAY }),
    harvest: harvest.load({ file: path.join(FX, 'harvest.json') }),
    hours: nhiHours.load({ dir: NHI }),
  });
  assert.equal(r.counts.harvest, 6);
  assert.equal(r.counts.matched, 5);
  assert.deepEqual(r.onlyInHarvest.map((x) => x.code), ['0101090517b']);
  assert.equal(r.counts.onlyInNhi, 2);
  assert.deepEqual(r.closedInNhi.map((x) => x.code), ['0101090517a']);
  assert.deepEqual(r.nameMismatch.map((x) => x.code), ['3501010094']);
  assert.deepEqual(r.addrMismatch.map((x) => x.code).sort(), ['0117030010', '0136010010']);
  assert.deepEqual(r.telMismatch, []);
  assert.deepEqual({ compared: r.hours.compared, same: r.hours.same, differ: r.hours.differ, missing: r.hours.missing }, { compared: 4, same: 2, differ: 2, missing: 1 });
  const text = compareMarkdown(r);
  assert.match(text, /代碼相符 \| 5 \| 83\.3%/);
  assert.match(text, /39283 健保特約醫事機構-診所：2/);
});

/* ------------------------------------------------------------------ *
 * 命令列：整條流程與失敗處理
 * ------------------------------------------------------------------ */

function cliEnv(tmp, extra = {}) {
  return {
    ...process.env, NHI_DIR: NHI, HARVEST_FILE: path.join(FX, 'harvest.json'), GEOCODE_CACHE: path.join(FX, 'geocode-cache.json'),
    OVERRIDES_FILE: path.join(FX, 'overrides.json'), NIIS_CONTRACT_EXPORT: '', STOCK_EXPORT: '', GCHAT_WEBHOOK_URL: '',
    PIPELINE_OUT_DIR: path.join(tmp, 'out'), PIPELINE_STATE_DIR: path.join(tmp, 'state'), PREV_FILE: '',
    GATE_MIN_COUNT: '1', GATE_MAX_TOTAL_DROP: '0.5', ...extra,
  };
}

test('merge.mjs：通過閘門 → 寫 hospitals.json、provenance、異動紀錄、id 對照', { timeout: 60000 }, async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'pl-'));
  try {
    const { stdout } = await execFileAsync('node', [path.join(ROOT, 'scripts/merge.mjs')], { cwd: ROOT, env: cliEnv(tmp) });
    assert.match(stdout, /品質閘門：全部通過/);
    const out = path.join(tmp, 'out');
    const d = JSON.parse(fs.readFileSync(path.join(out, 'hospitals.json'), 'utf8'));
    assert.equal(d.hospitals.length, 4);
    assert.deepEqual(sanitizeDataset(d), d, '輸出檔通過 sanitize（清理後不變）');
    const prov = JSON.parse(fs.readFileSync(path.join(out, 'provenance.json'), 'utf8'));
    assert.equal(prov.hospitals['3501010094'].name.source, 'nhi-institutions');
    assert.equal(prov.sources['niis-contract'].available, false);
    const ch = JSON.parse(fs.readFileSync(path.join(out, 'changes.json'), 'utf8'));
    assert.equal(ch.summary.closed, 2);
    assert.match(fs.readFileSync(path.join(out, 'changes.md'), 'utf8'), /# 院所異動紀錄/);
    assert.equal(JSON.parse(fs.readFileSync(path.join(tmp, 'state/ids.json'), 'utf8')).ids['3501010094'], 2988);
    assert.ok(JSON.parse(fs.readFileSync(path.join(out, 'holiday-hours.json'), 'utf8')).sites['0102020011']);
    assert.equal(JSON.parse(fs.readFileSync(path.join(out, 'gates.json'), 'utf8')).ok, true);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('merge.mjs：閘門未通過 → 結束碼 2、不覆蓋上一版、被擋版本放 rejected/', { timeout: 60000 }, async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'pl-'));
  try {
    // 上一版是完整的全國資料（4,653 家），本次只有 4 家 → 總數大跌
    const out = path.join(tmp, 'out');
    fs.mkdirSync(out, { recursive: true });
    const prevText = fs.readFileSync(path.join(ROOT, 'public/data/hospitals.json'), 'utf8');
    fs.writeFileSync(path.join(out, 'hospitals.json'), prevText);
    const err = await execFileAsync('node', [path.join(ROOT, 'scripts/merge.mjs')], { cwd: ROOT, env: cliEnv(tmp, { GATE_MAX_TOTAL_DROP: '0.05' }) }).catch((e) => e);
    assert.equal(err.code, 2);
    assert.match(err.stdout, /品質閘門未通過：本次不發布，線上沿用上一版資料/);
    assert.match(err.stdout, /✗ 總院所數減少不超過 5\.0%/);
    assert.equal(fs.readFileSync(path.join(out, 'hospitals.json'), 'utf8'), prevText, '上一版原封不動');
    assert.ok(fs.existsSync(path.join(out, 'rejected/hospitals.json')));
    assert.equal(JSON.parse(fs.readFileSync(path.join(out, 'gates.json'), 'utf8')).ok, false);
    assert.ok(!fs.existsSync(path.join(tmp, 'state/ids.json')), '狀態檔不更新');
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('merge.mjs：來源檔格式錯誤 → 結束碼 1，訊息指出哪個來源', { timeout: 60000 }, async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'pl-'));
  try {
    const dir = path.join(tmp, 'nhi');
    fs.mkdirSync(dir);
    fs.writeFileSync(path.join(dir, '39291.csv'), '代碼,星期\n0102020011,NNN\n');
    const err = await execFileAsync('node', [path.join(ROOT, 'scripts/merge.mjs')], { cwd: ROOT, env: cliEnv(tmp, { NHI_DIR: dir }) }).catch((e) => e);
    assert.equal(err.code, 1);
    assert.match(err.stderr, /來源 nhi-hours 讀取失敗.*缺少必要欄位/);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('compare-nhi.mjs：產生 compare.md 與 compare.json', { timeout: 60000 }, async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'pl-'));
  try {
    const { stdout } = await execFileAsync('node', [path.join(ROOT, 'scripts/compare-nhi.mjs'), '--nhi-dir', NHI, '--harvest', path.join(FX, 'harvest.json'), '--out', tmp], { cwd: ROOT });
    assert.match(stdout, /代碼相符 5/);
    assert.match(fs.readFileSync(path.join(tmp, 'compare.md'), 'utf8'), /比對報告/);
    assert.equal(JSON.parse(fs.readFileSync(path.join(tmp, 'compare.json'), 'utf8')).counts.matched, 5);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
