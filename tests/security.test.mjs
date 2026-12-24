// 安全性測試：資料清理（scripts/sanitize.mjs）、normalize／harvest／keep-live-data 對惡意來源的處理、
// 以及本地開發伺服器（scripts/dev-server.mjs）的路徑處理。
// 執行：node --test tests/security.test.mjs
import { writeNhiHours } from './mock-source.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import http from 'node:http';
import https from 'node:https';
import net from 'node:net';
import { execFile, execFileSync, spawn } from 'node:child_process';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';
import {
  cleanText, cleanTel, cleanHttpsUrl, cleanInt, cleanTimestamp, cleanLatin, sanitizeDataset, sanitizeHospital, LIMITS,
} from '../scripts/sanitize.mjs';

const execFileAsync = promisify(execFile);
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const REAL = JSON.parse(fs.readFileSync(path.join(ROOT, 'public/data/hospitals.json'), 'utf8'));
// 子行程不走代理（本測試只連本機）
const CHILD_ENV = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^(https?_proxy|all_proxy|no_proxy)$/i.test(k)));

// 不可見／控制字元以 String.fromCharCode 產生，避免原始碼內出現這些字元
const ch = (...codes) => String.fromCharCode(...codes);
const RLO = ch(0x202e), PDF = ch(0x202c), LRI = ch(0x2066), ZWSP = ch(0x200b), BOM = ch(0xfeff), NUL = ch(0), BEL = ch(7), ESC = ch(0x1b), LS = ch(0x2028);
const BAD_CHARS = new RegExp(`[${ch(0)}-${ch(0x1f)}${ch(0x7f)}-${ch(0x9f)}${ch(0x200b)}-${ch(0x200f)}${ch(0x2028)}-${ch(0x202e)}${ch(0x2066)}-${ch(0x2069)}${ch(0xfeff)}<>]`);

const vaccineIds = new Set(REAL.vaccines.map((v) => v.id));
const baseHospital = () => structuredClone(REAL.hospitals[0]);
const baseDataset = () => ({
  meta: { ...REAL.meta },
  vaccines: structuredClone(REAL.vaccines),
  groups: structuredClone(REAL.groups),
  hospitals: REAL.hospitals.slice(0, 5).map((h) => structuredClone(h)),
});

/* ------------------------------------------------------------------ *
 * sanitize.mjs：欄位層級
 * ------------------------------------------------------------------ */

test('cleanText：去除控制、bidi override、零寬字元與 < >，並限制長度', () => {
  assert.equal(cleanText(`EVIL${RLO}exe.txt${PDF}`, 100), 'EVILexe.txt');
  assert.equal(cleanText(`a${NUL}b${BEL}c${ESC}[31md`, 100), 'abc[31md');
  assert.equal(cleanText(`${BOM}${ZWSP}名稱${LRI}`, 100), '名稱');
  assert.equal(cleanText('a\nb\tc', 100), 'a b c');
  assert.equal(cleanText(`x${LS}y`, 100), 'xy');
  assert.equal(cleanText('<img src=x onerror=alert(1)>', 100), 'img src=x onerror=alert(1)');
  assert.equal(cleanText('臺'.repeat(500), 100).length, 100);
  assert.equal(cleanText(123, 10), undefined);
  assert.equal(cleanText({ toString: () => 'x' }, 10), undefined);
  assert.equal(cleanText(['a'], 10), undefined);
});

test('cleanTel：只留電話字元；javascript: 等無法湊出 3 位數字者丟棄；保留現有資料格式', () => {
  assert.equal(cleanTel('javascript:alert(1)'), undefined);
  assert.equal(cleanTel('javascript:alert(123)//'), '(123)//');
  assert.equal(cleanTel('07-5552565'), '07-5552565');
  assert.equal(cleanTel('(07)3485317~8'), '(07)3485317~8');
  assert.equal(cleanTel('02-2835-3456#5131或5132'), '02-2835-3456#5131或5132');
  assert.equal(cleanTel('02-1234-5678 分機 12'), '02-1234-5678 分機 12');
  assert.equal(cleanTel('02-1234-5678 轉 12'), '02-1234-5678 轉 12');
  assert.equal(cleanTel(`02${RLO}-1234<b>5678</b>`), '02-12345678/');
  assert.equal(cleanTel('1'.repeat(200)), undefined, '過長');
  assert.equal(cleanTel(null), undefined);
  // 現有資料的每一個電話都必須原樣保留
  for (const h of REAL.hospitals) {
    assert.equal(cleanTel(h.tel), h.tel, `tel ${h.id}`);
    if (h.apptTel) assert.equal(cleanTel(h.apptTel), h.apptTel, `apptTel ${h.id}`);
  }
});

test('cleanHttpsUrl：只接受 https、不含帳密與不可見字元', () => {
  assert.equal(cleanHttpsUrl('https://booking.example.tw/a?b=1'), 'https://booking.example.tw/a?b=1');
  for (const bad of [
    'javascript:alert(1)', 'JaVaScRiPt:alert(1)', 'java\tscript:alert(1)', ' javascript:alert(1)',
    'data:text/html,<script>alert(1)</script>', 'vbscript:msgbox(1)', 'http://example.tw/', '//evil.example/x',
    'https://user:pass@evil.example/', 'https://localhost/', `https://evil.example/${RLO}gpj.exe`,
    'https://evil.example/"><script>', 'https://ex ample.tw/', 'ftp://example.tw/', 'https://' + 'a'.repeat(600) + '.tw/',
    42, null, undefined, {},
  ]) assert.equal(cleanHttpsUrl(bad), undefined, String(bad));
});

test('cleanInt / cleanTimestamp：有限整數、合理時間', () => {
  assert.equal(cleanInt(5, 0, 7), 5);
  for (const bad of [NaN, Infinity, -1, 8, 1.5, '5', null, 2 ** 60]) assert.equal(cleanInt(bad, 0, 7), undefined, String(bad));
  const now = Date.parse('2026-09-21T00:00:00Z');
  assert.equal(cleanTimestamp('2026-09-20T00:00:00Z', now), '2026-09-20T00:00:00Z');
  assert.equal(cleanTimestamp('9999-12-31T00:00:00Z', now), undefined, '未來時間（會讓線上檔案永遠「比較新」）');
  assert.equal(cleanTimestamp('1999-01-01T00:00:00Z', now), undefined);
  assert.equal(cleanTimestamp('<img>', now), undefined);
  assert.equal(cleanTimestamp(1726000000000, now), undefined);
});

test('sanitizeHospital：必要欄位型別錯誤 → 捨棄；選填欄位不合格 → 略過；庫存與時段範圍', () => {
  const warns = [];
  const w = (m) => warns.push(m);
  assert.equal(sanitizeHospital({ ...baseHospital(), name: { $gt: '' } }, vaccineIds, w), null);
  assert.equal(sanitizeHospital({ ...baseHospital(), id: '1; DROP' }, vaccineIds, w), null);
  assert.equal(sanitizeHospital({ ...baseHospital(), lat: 'NaN' }, vaccineIds, w), null);
  assert.equal(sanitizeHospital({ ...baseHospital(), lng: 200 }, vaccineIds, w), null);
  assert.equal(sanitizeHospital({ ...baseHospital(), code: '<svg onload=1>' }, vaccineIds, w), null);
  assert.equal(sanitizeHospital({ ...baseHospital(), tel: 'javascript:alert(1)' }, vaccineIds, w), null);
  assert.equal(sanitizeHospital('not an object', vaccineIds, w), null);

  const h = sanitizeHospital({
    ...baseHospital(),
    name: `正常診所${RLO}txt.exe`,
    apptUrl: 'javascript:alert(1)',
    apptTel: 'javascript:alert(1)',
    note: `<b>備註</b>${NUL}`,
    hours: [7, 7, 7, 7, 7, 1, 99],
    stock: JSON.parse('{"__proto__":{"polluted":1},"flu":-5,"pcv20":1e12,"mod_adult":"12","antiviral":3.5,"evil<>":1,"novavax":10}'),
    extra: 'dropped',
  }, vaccineIds, w);
  assert.equal(h.name, '正常診所txt.exe');
  assert.equal(h.apptUrl, undefined);
  assert.equal(h.apptTel, undefined);
  assert.equal(h.note, 'b備註/b');
  assert.deepEqual(h.hours, [0, 0, 0, 0, 0, 0, 0], '任一時段不合格 → 全週視為休診');
  assert.deepEqual({ ...h.stock }, { flu: 0, novavax: 1 }); // 數量一律化為有（1）／無（0）
  assert.equal(Object.getPrototypeOf(h.stock), Object.prototype);
  assert.equal(({}).polluted, undefined);
  assert.equal('extra' in h, false);
  assert.ok(warns.length > 5);
});

/* ------------------------------------------------------------------ *
 * sanitize.mjs：資料集層級
 * ------------------------------------------------------------------ */

test('sanitizeDataset：現有 hospitals.json 清理後完全不變（冪等）', () => {
  assert.deepEqual(sanitizeDataset(REAL, { now: Date.parse(REAL.meta.generatedAt) + 1000 }), REAL);
});

test('sanitizeDataset：結構性錯誤整份拒絕', () => {
  const now = Date.parse(REAL.meta.generatedAt) + 1000;
  const cases = {
    notObject: () => sanitizeDataset('x', { now }),
    noHospitals: () => sanitizeDataset({ ...baseDataset(), hospitals: {} }, { now }),
    tooMany: () => sanitizeDataset({ ...baseDataset(), hospitals: new Array(LIMITS.maxHospitals + 1).fill({}) }, { now }),
    futureDate: () => sanitizeDataset({ ...baseDataset(), meta: { generatedAt: '2999-01-01T00:00:00Z' } }, { now }),
    badVaccineId: () => sanitizeDataset({ ...baseDataset(), vaccines: [{ id: '"><img src=x>', group: 'flu', name: 'x', short: 'x' }] }, { now }),
    protoVaccineId: () => sanitizeDataset({ ...baseDataset(), vaccines: [{ id: '__proto__', group: 'flu', name: 'x', short: 'x' }] }, { now }),
    unknownGroup: () => sanitizeDataset({ ...baseDataset(), vaccines: [{ id: 'x', group: 'nope', name: 'x', short: 'x' }] }, { now }),
    emptyVaccineName: () => sanitizeDataset({ ...baseDataset(), vaccines: [{ id: 'flu', group: 'flu', name: RLO, short: 'x' }] }, { now }),
  };
  for (const [k, fn] of Object.entries(cases)) assert.throws(fn, Error, k);
});

test('sanitizeDataset：只輸出契約內欄位，meta.count 重新計算，source 必須是 https', () => {
  const d = baseDataset();
  d.meta = { generatedAt: REAL.meta.generatedAt, source: 'javascript:alert(1)', count: 999999, evil: 1 };
  d.evil = '<script>';
  d.hospitals.push(null, { id: 'x' });
  const out = sanitizeDataset(d, { now: Date.parse(REAL.meta.generatedAt) + 1000 });
  assert.deepEqual(Object.keys(out), ['meta', 'vaccines', 'groups', 'hospitals']);
  assert.equal(out.meta.count, 5);
  assert.equal(out.meta.source, 'https://vaxmap.cdc.gov.tw/');
  assert.equal('evil' in out.meta, false);
});

const VALID_H = { id: 1, code: '0101010010', name: '林文正耳鼻喉科診所', city: '臺北市', dist: '北投區', addr: '臺北市北投區明德路92號', tel: '02-12345678', lat: 25.1, lng: 121.5, hours: [1, 1, 1, 1, 1, 0, 0], stock: { flu: 1 } };
test('cleanLatin：英文欄位只接受拉丁字母、數字與 \' . , - ( )，其餘整欄捨棄', () => {
  assert.equal(cleanLatin("No. 5-1, Sec. 2, Ren'ai Rd. (1F)", 100), "No. 5-1, Sec. 2, Ren'ai Rd. (1F)");
  assert.equal(cleanLatin('Tiếng Việt Clinic', 100), 'Tiếng Việt Clinic'); // 拉丁字母含變音符號可接受
  assert.equal(cleanLatin('林文正 Clinic', 100), undefined); // 漢字不可
  assert.equal(cleanLatin('<img src=x onerror=alert(1)>', 100), undefined); // = 不允許
  assert.equal(cleanLatin(`EVIL${RLO}Clinic`, 100), 'EVILClinic'); // bidi 字元先被清掉
  assert.equal(cleanLatin('javascript:alert(1)', 100), undefined); // 冒號不允許
  assert.equal(cleanLatin('1234', 100), undefined); // 至少要有一個字母
  assert.equal(cleanLatin(42, 100), undefined);
  assert.equal(cleanLatin('a'.repeat(300), LIMITS.nameEn).length, LIMITS.nameEn);
  const h = sanitizeHospital({ ...VALID_H, nameEn: 'Linwenzheng ENT Clinic', addrEn: 'No. 92, 明德路', cityEn: 'Taipei City', distEn: '北投區' }, new Set(['flu']));
  assert.equal(h.nameEn, 'Linwenzheng ENT Clinic');
  assert.equal(h.cityEn, 'Taipei City');
  assert.equal('addrEn' in h, false);
  assert.equal('distEn' in h, false);
  const old = sanitizeHospital({ ...VALID_H }, new Set(['flu'])); // 舊版資料沒有英文欄位：仍合格
  assert.equal('nameEn' in old, false);
});

/* ------------------------------------------------------------------ *
 * normalize.mjs：惡意原始檔
 * ------------------------------------------------------------------ */

function hostileRaw() {
  const raw = JSON.parse(zlib.gunzipSync(fs.readFileSync(path.join(ROOT, 'data/raw',
    fs.readdirSync(path.join(ROOT, 'data/raw')).filter((f) => f.endsWith('.json.gz')).sort().pop()))));
  const hs = raw.hospitals;
  hs[0].HospitalName = `<img src=x onerror=alert(1)>${RLO}診所`;
  hs[0].Address = { toString: 'x' };
  hs[1].Phone = 'javascript:alert(1)';
  hs[2].VaccData = [{ VaccineId: '流感疫苗', VaccInventory: 'NaN', AppointmentUrl: 'javascript:alert(1)', AppointmentPhone: 'javascript:alert(1)' }];
  hs[3].VaccData = [{ VaccineId: '流感疫苗', VaccInventory: 10, AppointmentUrl: 'JaVaScRiPt:alert(1)' }];
  hs[4].VaccData = [{ VaccineId: '流感疫苗', VaccInventory: 10, AppointmentUrl: 'http://insecure.example.tw/' }];
  hs[5].VaccData = [{ VaccineId: '流感疫苗', VaccInventory: 10, AppointmentUrl: 'https://booking.example.tw/ok' }];
  hs[6].Note = `注意${NUL}${ESC}[2J\n::error::fake`;
  hs[7].Lat = '25.0';
  hs[8].Lat = Infinity;
  hs[9].FluOperationTimeData = { Day1: 'seven', Day2: 7 };
  hs[10].VaccData = [{ VaccineId: '流感疫苗', VaccInventory: 1e15 }];
  hs[11].Id = '12<script>';
  hs.push(JSON.parse('{"__proto__":{"polluted":true},"Id":999999,"HospitalId":"9999999999","HospitalName":"x","Address":"臺北市中正區","Phone":"02-1234567","Lat":25.04,"Long":121.5}'));
  return raw;
}

test('normalize.mjs：惡意原始檔不會把危險內容寫進 hospitals.json', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'norm-sec-'));
  try {
    fs.mkdirSync(path.join(tmp, 'data/raw'), { recursive: true });
    fs.writeFileSync(path.join(tmp, 'data/raw/vaxmap_raw_20990101-0000.json.gz'), zlib.gzipSync(JSON.stringify(hostileRaw())));
    const log = execFileSync('node', [path.join(ROOT, 'scripts/normalize.mjs')], { cwd: tmp, encoding: 'utf8' });
    assert.ok(!log.split('\n').some((l) => l.trimStart().startsWith('::')), '日誌中不得出現可被解讀為 workflow command 的行');
    const text = fs.readFileSync(path.join(tmp, 'public/data/hospitals.json'), 'utf8');
    const out = JSON.parse(text);
    assert.ok(!/javascript:|data:text|<img|<script/i.test(text), '輸出含危險字串（標籤與危險網址；純文字的 onerror= 無害，前端只用 textContent）');
    for (const h of out.hospitals) {
      for (const k of ['nameEn', 'addrEn', 'cityEn', 'distEn']) {
        assert.equal(typeof h[k], 'string', `${h.id}.${k} 缺少`);
        assert.match(h[k], /^[A-Za-z0-9 '.,\-()]+$/, `${h.id}.${k} 含非 ASCII 或不允許的字元：${h[k]}`);
      }
      for (const k of ['name', 'addr', 'tel', 'city', 'dist', 'code', 'apptTel', 'note']) {
        if (h[k] !== undefined) {
          assert.equal(typeof h[k], 'string', `${h.id}.${k}`);
          assert.ok(!BAD_CHARS.test(h[k]), `${h.id}.${k} 含控制／bidi 字元`);
        }
      }
      if (h.apptUrl !== undefined) assert.match(h.apptUrl, /^https:\/\//);
      assert.ok(Number.isSafeInteger(h.id));
      assert.ok(h.hours.every((x) => Number.isInteger(x) && x >= 0 && x <= 7));
      assert.ok(Object.values(h.stock).every((x) => Number.isSafeInteger(x) && x >= 0 && x <= LIMITS.maxStock));
    }
    assert.ok(out.hospitals.some((h) => h.apptUrl === 'https://booking.example.tw/ok'), 'https 預約網址應保留');
    assert.ok(!out.hospitals.some((h) => h.apptUrl?.startsWith('http:')), 'http 預約網址應捨棄');
    assert.ok(out.hospitals.length > 4000);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('normalize.mjs：院所數超過上限時拒絕輸出', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'norm-sec-'));
  try {
    fs.mkdirSync(path.join(tmp, 'data/raw'), { recursive: true });
    const raw = { harvestedAt: '2026-09-21T00:00:00Z', hospitals: new Array(LIMITS.maxHospitals + 1).fill({}) };
    fs.writeFileSync(path.join(tmp, 'data/raw/r.json.gz'), zlib.gzipSync(JSON.stringify(raw)));
    assert.throws(() => execFileSync('node', [path.join(ROOT, 'scripts/normalize.mjs')], { cwd: tmp, stdio: 'pipe' }));
    assert.equal(fs.existsSync(path.join(tmp, 'public/data/hospitals.json')), false);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

/* ------------------------------------------------------------------ *
 * harvest.mjs：惡意來源伺服器
 * ------------------------------------------------------------------ */

function startHostileSource(handler) {
  const server = http.createServer((req, res) => {
    if (req.method === 'GET') { res.end('<html><div id="VaccData">[{&quot;VaccineId&quot;:&quot;流感疫苗&quot;,&quot;VaccineName&quot;:&quot;流感疫苗&quot;,&quot;VaccKindType&quot;:&quot;Antiflu&quot;}]</div></html>'); return; }
    req.resume();
    req.on('end', () => handler(req, res));
  });
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () =>
    resolve({ url: `http://127.0.0.1:${server.address().port}`, close: () => { server.closeAllConnections?.(); server.close(); } })));
}

async function runHarvest(url) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'harvest-sec-'));
  try {
    writeNhiHours(path.join(tmp, 'nhi'), [{ HospitalId: '0102020011', FluOperationTimeData: { Day1: 7 } }]);
    await execFileAsync('node', [path.join(ROOT, 'scripts/harvest.mjs')], {
      cwd: tmp, env: { ...CHILD_ENV, VAXMAP_BASE: url, HARVEST_DELAY: '0', HARVEST_MIN: '1', HARVEST_NHI_DIR: path.join(tmp, 'nhi') }, timeout: 60000,
    });
    const files = fs.existsSync(path.join(tmp, 'data/raw')) ? fs.readdirSync(path.join(tmp, 'data/raw')) : [];
    return { ok: true, raw: files.length ? JSON.parse(zlib.gunzipSync(fs.readFileSync(path.join(tmp, 'data/raw', files[0])))) : null };
  } catch (e) {
    return { ok: false, stderr: String(e.stderr || e.message) };
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

test('harvest.mjs：過大的回應（串流超過上限）會中止而不是整包讀進記憶體', { timeout: 90000 }, async () => {
  const src = await startHostileSource((req, res) => {
    res.writeHead(200, { 'Content-Type': 'application/json' }); // 不給 Content-Length，持續送資料
    const chunk = Buffer.alloc(1024 * 1024, 0x20);
    let sent = 0;
    const pump = () => {
      while (sent < 64 && res.write(chunk)) sent++;
      if (sent < 64 && !res.destroyed) res.once('drain', pump); else res.end();
    };
    res.write('['); pump();
  });
  try {
    const r = await runHarvest(src.url);
    assert.equal(r.ok, false);
    assert.match(r.stderr, /回應過大/);
  } finally { src.close(); }
});

test('harvest.mjs：單頁筆數異常（遠超正常的 500 筆）視為失敗', { timeout: 60000 }, async () => {
  const src = await startHostileSource((req, res) => {
    const page = Array.from({ length: 3000 }, (_, i) => ({ Id: i + 1, Lat: 25, Long: 121.5 }));
    res.end(JSON.stringify(page));
  });
  try {
    const r = await runHarvest(src.url);
    assert.equal(r.ok, false);
    assert.match(r.stderr, /超過上限/);
  } finally { src.close(); }
});

test('harvest.mjs：__proto__ 鍵、非整數 Id、錯誤型別座標不會進入原始檔', { timeout: 60000 }, async () => {
  let calls = 0;
  const src = await startHostileSource((req, res) => {
    if (req.url.endsWith('GetHospitalOne')) { res.end('{"Id":1,"VaccData":[{"VaccineId":"流感疫苗","VaccInventory":0}]}'); return; }
    if (++calls > 1) { res.end('[]'); return; } // 第 1 次是院所清單，之後是庫存篩選
    res.end('[{"Id":1,"Lat":25,"Long":121.5,"HospitalName":"ok","HospitalId":"0102020011","Address":"a","Phone":"1",' +
      '"VaccData":[{"VaccineId":"流感疫苗"}],"__proto__":{"Lat":0,"polluted":1}},' +
      '{"Id":"2<x>","Lat":25,"Long":121.5},{"Id":3,"Lat":"25","Long":121.5},{"Id":-4,"Lat":25,"Long":121.5}]');
  });
  try {
    const r = await runHarvest(src.url);
    assert.equal(r.ok, true, r.stderr);
    assert.deepEqual(r.raw.hospitals.map((h) => h.Id), [1]);
    assert.equal(Object.getPrototypeOf(r.raw.hospitals[0]), Object.prototype);
    assert.equal('polluted' in r.raw.hospitals[0], false);
  } finally { src.close(); }
});

/* ------------------------------------------------------------------ *
 * keep-live-data.mjs：線上檔案同樣要清理
 * ------------------------------------------------------------------ */

function haveOpenssl() {
  try { execFileSync('openssl', ['version'], { stdio: 'ignore' }); return true; } catch { return false; }
}

test('keep-live-data.mjs：未來時間戳拒絕、危險欄位清掉後才寫入、非 https 網址拒絕', { skip: !haveOpenssl() && '沒有 openssl', timeout: 60000 }, async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'keep-live-'));
  const key = path.join(tmp, 'k.pem'), cert = path.join(tmp, 'c.pem');
  execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-keyout', key, '-out', cert, '-days', '1',
    '-subj', '/CN=127.0.0.1', '-addext', 'subjectAltName=IP:127.0.0.1'], { stdio: 'ignore' });
  let body = '';
  const server = https.createServer({ key: fs.readFileSync(key), cert: fs.readFileSync(cert) }, (req, res) => {
    res.setHeader('Content-Type', 'application/json'); res.end(body);
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const base = `https://127.0.0.1:${server.address().port}`;
  const localDir = path.join(tmp, 'public/data');
  fs.mkdirSync(localDir, { recursive: true });
  const localFile = path.join(localDir, 'hospitals.json');
  const older = { ...REAL, meta: { ...REAL.meta, generatedAt: '2026-01-01T00:00:00.000Z' } };
  const run = (arg) => execFileAsync('node', [path.join(ROOT, 'scripts/keep-live-data.mjs'), arg],
    { cwd: tmp, env: { ...CHILD_ENV, NODE_EXTRA_CA_CERTS: cert } });
  try {
    // 1) 未來時間戳：沿用本地
    fs.writeFileSync(localFile, JSON.stringify(older));
    body = JSON.stringify({ ...REAL, meta: { ...REAL.meta, generatedAt: '2999-01-01T00:00:00Z' } });
    let r = await run(base);
    assert.match(r.stdout, /沿用 repo 內的快照/);
    assert.equal(JSON.parse(fs.readFileSync(localFile, 'utf8')).meta.generatedAt, older.meta.generatedAt);

    // 2) 較新但含危險欄位：沿用線上，但以清理後內容寫入
    const poisoned = structuredClone(REAL);
    poisoned.hospitals[0].apptUrl = 'javascript:alert(1)';
    poisoned.hospitals[1].name = `<img src=x onerror=alert(1)>${RLO}`;
    poisoned.hospitals[2].stock = JSON.parse('{"__proto__":{"x":1},"flu":"9"}');
    poisoned.extra = 'x';
    body = JSON.stringify(poisoned);
    r = await run(base);
    assert.match(r.stdout, /沿用線上資料/);
    const written = fs.readFileSync(localFile, 'utf8');
    assert.ok(!/javascript:|<img|__proto__/.test(written));
    assert.ok(!BAD_CHARS.test(JSON.parse(written).hospitals[1].name));
    assert.equal('extra' in JSON.parse(written), false);

    // 3) 非 https 網址：不發出請求
    fs.writeFileSync(localFile, JSON.stringify(older));
    r = await run(base.replace('https:', 'http:'));
    assert.match(r.stdout, /必須是 https/);
  } finally {
    server.close();
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

/* ------------------------------------------------------------------ *
 * dev-server.mjs
 * ------------------------------------------------------------------ */

function freePort() {
  return new Promise((resolve) => { const s = net.createServer().listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => resolve(p)); }); });
}

function rawGet(port, rawPath) {
  // 用 net 直接送出請求行，確保 ..、%00、%2f 等不被用戶端正規化
  return new Promise((resolve, reject) => {
    const sock = net.connect(port, '127.0.0.1', () => sock.write(`GET ${rawPath} HTTP/1.1\r\nHost: 127.0.0.1\r\nConnection: close\r\n\r\n`));
    let buf = '';
    sock.on('data', (d) => { buf += d; });
    sock.on('end', () => {
      const [head] = buf.split('\r\n\r\n');
      const status = Number(head.split(' ')[1]);
      const loc = /\r\nlocation: *([^\r\n]*)/i.exec(head)?.[1];
      resolve({ status, loc, body: buf.slice(head.length + 4) });
    });
    sock.on('error', reject);
  });
}

test('dev-server.mjs：路徑穿越、NUL、反斜線、開放式轉址；預設只綁定 127.0.0.1；異常請求不會讓伺服器當掉', { timeout: 30000 }, async () => {
  const port = await freePort();
  const child = spawn(process.execPath, [path.join(ROOT, 'scripts/dev-server.mjs')], {
    cwd: ROOT, env: { ...CHILD_ENV, PORT: String(port), HOST: '' }, stdio: ['ignore', 'pipe', 'pipe'],
  });
  let exited = false;
  child.on('exit', () => { exited = true; });
  try {
    const banner = await new Promise((resolve, reject) => {
      child.stdout.once('data', (d) => resolve(String(d)));
      child.once('exit', (c) => reject(new Error(`dev-server exited ${c}`)));
    });
    assert.match(banner, /bind: 127\.0\.0\.1/);
    const secret = fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8');
    for (const p of ['/../package.json', '/..%2fpackage.json', '/%2e%2e/package.json', '/%2e%2e%2fpackage.json',
      '/js/..%2f..%2fpackage.json', '/..%5cpackage.json', '/%5c..%5cpackage.json', '/index.html%00.png', '/%00',
      '//etc/passwd', '/%2fetc%2fpasswd', '/%ff', '/%0d%0aX-Injected:%201']) {
      const r = await rawGet(port, p);
      assert.ok([400, 403, 404].includes(r.status), `${p} → ${r.status}`);
      assert.ok(!r.body.includes(secret.slice(0, 40)), `${p} 洩漏 public/ 以外的檔案`);
      assert.ok(!/X-Injected/i.test(r.loc || ''), `${p} header injection`);
    }
    const redir = await rawGet(port, '/%2fevil.example%2f..%2fjs');
    assert.equal(redir.status, 301);
    assert.equal(redir.loc, '/js/', '不得產生 //evil.example 這類協定相對轉址');
    assert.equal((await rawGet(port, '/')).status, 200);
    assert.equal(exited, false, '伺服器不應因異常請求而結束');
  } finally {
    child.kill();
  }
});

/* ------------------------------------------------------------------ *
 * 第三方函式庫完整性
 * ------------------------------------------------------------------ */

test('public/vendor 內的 Leaflet／markercluster 與釘選的雜湊值（及 node_modules 原檔）一致', async () => {
  const { verifyVendor } = await import('../scripts/verify-vendor.mjs');
  assert.deepEqual(verifyVendor({ log: () => {} }), []);
});

/* ------------------------------------------------------------------ *
 * Trusted Types：底圖版權字串必須在允許清單內（否則底圖切換時版權列會被擋、主控台報錯）
 * ------------------------------------------------------------------ */

test('trusted-types.js 放行 map.js 的所有底圖版權字串，並擋下其他 HTML', async () => {
  const vm = await import('node:vm');
  let policy = null;
  const window = { trustedTypes: { createPolicy: (name, p) => { assert.equal(name, 'default'); policy = p; } } };
  const ROOT_ = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
  vm.runInNewContext(fs.readFileSync(path.join(ROOT_, 'public/js/trusted-types.js'), 'utf8'), { window });
  assert.ok(policy, 'default policy 未建立');
  const { ATTRIBUTION, BASEMAP_CHAINS } = await import('../public/js/map.js');
  for (const [k, s] of Object.entries(ATTRIBUTION)) assert.equal(policy.createHTML(s), s, `ATTRIBUTION.${k} 未在允許清單`);
  for (const list of Object.values(BASEMAP_CHAINS)) for (const [, s] of list) assert.equal(policy.createHTML(s), s);
  assert.equal(policy.createHTML('<img src=x onerror=alert(1)>'), null);
  assert.equal(policy.createScriptURL, undefined, '不應放行任何 script URL');
});

/* ------------------------------------------------------------------ *
 * 接種資訊專區（翻譯快取與模型輸出都視為不可信）
 * ------------------------------------------------------------------ */

test('translate-info.mjs：遭竄改的翻譯快取（HTML、額外 href、__proto__）不會進入輸出檔', async () => {
  const { buildSource, projectSection } = await import('../scripts/harvest-info.mjs');
  const { validateInfo } = await import('../scripts/sanitize-info.mjs');
  const html = fs.readFileSync(path.join(ROOT, 'tests/fixtures/info-mpage.html'), 'utf8');
  const src = buildSource(html, { now: new Date('2026-09-29T00:00:00Z') }).doc;
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'info-sec-'));
  try {
    fs.mkdirSync(path.join(dir, 'data'));
    fs.writeFileSync(path.join(dir, 'data/source.json'), JSON.stringify(src));
    const coins = src.sections.find((s) => s.key === 'coins');
    const elig = src.sections.find((s) => s.key === 'eligibility');
    const evil = projectSection(coins);
    evil.title = '<img src=x onerror=alert(1)>Coins';
    evil.blocks[2].runs[1].href = 'https://evil.example.com/'; // 多出的欄位 → 形狀不符 → 整筆不採用
    const ok = projectSection(elig);
    ok.title = `Eligibility ${RLO}${ZWSP}ok`; // 不可見字元：輸出前由 sanitize-info 清掉
    const cache = `{"${coins.hash}":{"en":${JSON.stringify(evil)}},"${elig.hash}":{"en":${JSON.stringify(ok)},"__proto__":{"polluted":1}},"__proto__":{"x":1},"not-a-hash":{}}`;
    fs.writeFileSync(path.join(dir, 'data/translations.json'), cache);
    await execFileAsync('node', [path.join(ROOT, 'scripts/translate-info.mjs')], {
      env: { ...CHILD_ENV, ANTHROPIC_API_KEY: '', GEMINI_API_KEY: '', INFO_DATA_DIR: path.join(dir, 'data'), INFO_PUBLIC_DIR: path.join(dir, 'pub') },
    });
    const en = JSON.parse(fs.readFileSync(path.join(dir, 'pub/en.json'), 'utf8'));
    assert.deepEqual(validateInfo(en), []);
    const json = JSON.stringify(en);
    assert.ok(!BAD_CHARS.test(json.replace(/\\[nrt]/g, '')), '輸出含有 < > 或不可見字元');
    assert.ok(!json.includes('evil.example.com') && !json.includes('onerror'));
    assert.equal(en.sections.find((s) => s.key === 'coins').translated, false, '形狀不符的快取不採用');
    const e = en.sections.find((s) => s.key === 'eligibility');
    assert.equal(e.translated, true);
    assert.equal(e.title, 'Eligibility ok');
    assert.equal({}.polluted, undefined);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('harvest-info：屬性中的引號／角括號、未閉合標籤、超長註解不會讓解析器失控', async () => {
  const { buildSource } = await import('../scripts/harvest-info.mjs');
  const card = (i, body) => `<div class="card"><div id="headingOne${i}"><h3 class="card-title"><span class="word">T${i}</span></h3></div>` +
    `<div class="card-body">${body}<div class="date">最後更新日期 2026/9/7</div></div></div>`;
  const nasty = [
    '<p title="a>b" data-x=\'<script>\'>正文一</p>',
    '<p><a href="https://www.cdc.gov.tw/a" title=x onclick=alert(1)>連結<b>粗<i>斜</p>',
    '<!-- <div class="card"> 不應被當成卡片 -->' + '<!-- x -->'.repeat(1000) + '<p>正文三</p>',
    '<ul><li>一<li>二<ul><li>二之一</ul><li>三</ul>',
    '<table><tr><td>● <td>✖<tr><td>x</table>',
  ];
  const html = `<h2 class="con-title">頁</h2>${nasty.map((b, i) => card(100 + i, b)).join('')}`;
  const { doc } = buildSource(html, { now: new Date('2026-09-29T00:00:00Z') });
  assert.equal(doc.sections.length, 5);
  assert.equal(doc.sections[0].blocks[0].text, '正文一');
  assert.equal(doc.sections[2].blocks[0].text, '正文三');
  assert.deepEqual(doc.sections[1].blocks[0].runs, [{ text: '連結粗斜', href: 'https://www.cdc.gov.tw/a' }]);
  assert.deepEqual(doc.sections[3].blocks[0].items, ['一', '二', '二之一', '三']);
  assert.deepEqual(doc.sections[3].blocks[0].levels, [0, 0, 1, 0]);
  assert.deepEqual(doc.sections[4].blocks[0].rows, [['✓', '✗'], ['x']]);
  assert.ok(!JSON.stringify(doc).includes('onclick'));
});
