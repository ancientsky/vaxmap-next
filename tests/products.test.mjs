// 品項對應（scripts/products.mjs）：2026-12 新冠疫苗換成 XFG 株後，現站換了品項代碼，舊對照表全部對不到，新冠群組變 0 家。
// 這裡鎖住：已知代碼照舊、換季的新代碼依目錄類別與名稱推斷、本站認得的類別對應不到就要被擋下。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { VACCINES, inferProduct, buildProductMap, unmappedKnownKinds } from '../scripts/products.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const cat = (VaccineId, VaccineName, VaccKindType, AbbrVaccName = VaccineName) => ({ VaccineId, VaccineName, VaccKindType, AbbrVaccName });

// 2026-09-21 快照的真實目錄（data/raw）
const SEPT = [
  cat('抗病毒藥劑', '抗病毒藥劑', 'Antiflu'),
  cat('流感疫苗', '流感疫苗', 'Antiflu'),
  cat('20價結合型肺炎鏈球菌疫苗', '20價結合型肺炎鏈球菌疫苗', 'PCV'),
  cat('21價結合型肺炎鏈球菌疫苗', '21價結合型肺炎鏈球菌疫苗', 'PCV'),
  cat('COVID-19疫苗(Novavax)', 'COVID-19疫苗(Novavax)', 'CoV', 'Novavax JN.1(≧12歲)'),
  cat('Moderna_Adult_LP81', 'Moderna LP.8.1(滿12歲以上)', 'CoV'),
  cat('Moderna_Child_LP81', 'Moderna LP.8.1(滿6個月未滿12歲)', 'CoV'),
];
// 115 年度可能的新代碼（實際代碼要在國內擷取機器上看；這裡涵蓋幾種寫法）
const XFG = [
  cat('Moderna_Adult_XFG', 'Moderna XFG(滿12歲以上)', 'CoV'),
  cat('Moderna_Child_XFG', 'Moderna XFG(滿6個月未滿12歲)', 'CoV'),
  cat('COVID-19疫苗(Novavax XFG)', 'COVID-19疫苗(Novavax XFG)', 'CoV', 'Novavax XFG(≧12歲)'),
  cat('莫德納XFG單劑型', '莫德納XFG新冠疫苗單劑型', 'CoV'),
  cat('莫德納XFG多劑型', '莫德納XFG新冠疫苗多劑型', 'CoV'),
  cat('加強型流感疫苗', '加強型流感疫苗', 'Antiflu'),
];

test('9 月真實目錄：全部走固定表，沒有推斷、沒有對應不到', () => {
  const r = buildProductMap(SEPT);
  assert.equal(r.inferred.length, 0);
  assert.equal(r.unmapped.length, 0);
  for (const v of VACCINES) assert.equal(r.map.get(v.srcId), v.id);
});

test('換季新代碼：依類別與名稱對應到穩定 id（不帶疫苗株）', () => {
  const r = buildProductMap([...SEPT, ...XFG]);
  assert.deepEqual(r.unmapped, []);
  assert.equal(r.map.get('Moderna_Adult_XFG'), 'mod_adult');
  assert.equal(r.map.get('Moderna_Child_XFG'), 'mod_child');
  assert.equal(r.map.get('COVID-19疫苗(Novavax XFG)'), 'novavax');
  assert.equal(r.map.get('莫德納XFG單劑型'), 'mod_adult');
  assert.equal(r.map.get('莫德納XFG多劑型'), 'mod_child');
  assert.equal(r.map.get('加強型流感疫苗'), 'flu');
  assert.ok(VACCINES.every((v) => !/LP\.8\.1|JN\.1|XFG/.test(v.name)), '本站品項名稱不寫疫苗株');
});

test('本站認得的類別卻推不出 ⇒ unmappedKnownKinds 擋下；不認得的類別只警告', () => {
  const r = buildProductMap([cat('CoV_Unknown_Brand', '某新廠牌新冠疫苗', 'CoV'), cat('RSV疫苗', 'RSV疫苗', 'RSV')]);
  assert.deepEqual(unmappedKnownKinds(r.unmapped).map((u) => u.srcId), ['CoV_Unknown_Brand']);
  assert.equal(r.unmapped.length, 2);
  assert.equal(inferProduct(null), null);
});

// normalize.mjs 端到端：用 9 月真實原始檔，把新冠代碼改成 XFG 代碼，新冠群組不得變 0；再放一個對不到的新冠品項 ⇒ 不寫檔、exit 1
const RAW = path.join(ROOT, 'data/raw/vaxmap_raw_20260921-1128.json.gz');
test('normalize：XFG 新代碼仍有新冠院所；對應不到的新冠品項擋下發布', { skip: !fs.existsSync(RAW) && '沒有原始檔' }, () => {
  const raw = JSON.parse(zlib.gunzipSync(fs.readFileSync(RAW)));
  const rename = { Moderna_Adult_LP81: 'Moderna_Adult_XFG', Moderna_Child_LP81: 'Moderna_Child_XFG', 'COVID-19疫苗(Novavax)': 'COVID-19疫苗(Novavax XFG)' };
  const ren = (o) => (o && rename[o.VaccineId] ? { ...o, VaccineId: rename[o.VaccineId], VaccineName: o.VaccineName.replace(/LP\.8\.1|JN\.1/, 'XFG') } : o);
  raw.catalog = raw.catalog.map(ren);
  raw.hospitals = raw.hospitals.map((h) => ({ ...h, VaccData: (h.VaccData || []).map(ren) }));
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'vx-prod-'));
  fs.mkdirSync(path.join(tmp, 'data/raw'), { recursive: true });
  const f = path.join(tmp, 'data/raw/x.json');
  fs.writeFileSync(f, JSON.stringify(raw));
  const out = execFileSync('node', [path.join(ROOT, 'scripts/normalize.mjs'), f], { cwd: tmp, encoding: 'utf8' });
  assert.match(out, /品項對應（依目錄推斷）：Moderna_Adult_XFG → mod_adult/);
  const d = JSON.parse(fs.readFileSync(path.join(tmp, 'public/data/hospitals.json'), 'utf8'));
  const covid = d.hospitals.filter((h) => ['mod_adult', 'mod_child', 'novavax'].some((p) => p in h.stock)).length;
  assert.ok(covid > 500, `新冠院所 ${covid} 家`);

  raw.catalog.push(cat('CoV_Unknown_Brand', '某新廠牌新冠疫苗', 'CoV'));
  fs.writeFileSync(f, JSON.stringify(raw));
  fs.rmSync(path.join(tmp, 'public'), { recursive: true });
  let failed = false;
  try {
    execFileSync('node', [path.join(ROOT, 'scripts/normalize.mjs'), f], { cwd: tmp, stdio: 'pipe' });
  } catch (e) {
    failed = e.status === 1 && /CoV_Unknown_Brand/.test(String(e.stderr));
  }
  assert.ok(failed, '對應不到的新冠品項應 exit 1 並列出代碼');
  assert.ok(!fs.existsSync(path.join(tmp, 'public/data/hospitals.json')), '不寫檔');
  fs.rmSync(tmp, { recursive: true, force: true });
});
