import fs from 'node:fs';

const OUT = 'prices.json';
const US_AND_MACRO = [
  'AAPL', 'MSFT', 'NVDA', 'GOOGL', 'AMZN', 'META', 'TSM', 'VOO', 'QQQ',
  'GC=F', 'USDTWD=X', 'JPYTWD=X',
];

function rocToIso(roc) {
  const s = String(roc || '').trim();
  const m = s.match(/^(\d{2,3})(\d{2})(\d{2})$/);
  if (!m) return '';
  return `${Number(m[1]) + 1911}-${m[2]}-${m[3]}`;
}

function toPosNum(v) {
  const n = Number(String(v ?? '').replace(/,/g, '').trim());
  return Number.isFinite(n) && n > 0 ? n : null;
}

async function fetchYahoo(symbol) {
  const url = `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(symbol)}?interval=1d&range=5d`;
  const r = await fetch(url, { headers: { 'User-Agent': 'Mozilla/5.0' } });
  if (!r.ok) throw new Error(`HTTP ${r.status}`);
  const j = await r.json();
  const meta = j?.chart?.result?.[0]?.meta;
  const price = Number(meta?.regularMarketPrice);
  if (!Number.isFinite(price) || price <= 0) throw new Error('invalid price');
  return { price, currency: meta?.currency || 'USD', marketTime: meta?.regularMarketTime || null };
}

const prev = fs.existsSync(OUT) ? JSON.parse(fs.readFileSync(OUT, 'utf8')) : { quotes: {}, tw: {} };
const tw = { ...(prev.tw || {}) };
const quotes = { ...(prev.quotes || {}) };
const errors = [];
let tradeDate = prev.tradeDate || '';
let twCount = 0;

// 1. 證交所（上市全市場）
try {
  const r = await fetch('https://openapi.twse.com.tw/v1/exchangeReport/STOCK_DAY_ALL', {
    headers: { 'User-Agent': 'Mozilla/5.0' },
  });
  if (!r.ok) throw new Error(`HTTP ${r.status}`);
  const rows = await r.json();
  let maxD = '';
  for (const row of rows) {
    const code = String(row.Code || '').trim();
    const close = toPosNum(row.ClosingPrice);
    if (!code || close === null) continue;
    tw[code] = close;
    twCount++;
    const iso = rocToIso(row.Date);
    if (iso > maxD) maxD = iso;
  }
  if (maxD && maxD > tradeDate) tradeDate = maxD;
  console.log(`TWSE OK: ${rows.length} rows, date=${maxD}`);
} catch (e) {
  errors.push(`TWSE(${e.message})`);
  console.error('TWSE FAIL:', e.message);
}

// 2. 櫃買中心（上櫃全市場）
try {
  const r = await fetch('https://www.tpex.org.tw/openapi/v1/tpex_mainboard_quotes', {
    headers: { 'User-Agent': 'Mozilla/5.0' },
  });
  if (!r.ok) throw new Error(`HTTP ${r.status}`);
  const rows = await r.json();
  let maxD = '';
  for (const row of rows) {
    const code = String(row.SecuritiesCompanyCode || '').trim();
    const close = toPosNum(row.Close);
    if (!code || close === null) continue;
    tw[code] = close;
    twCount++;
    const iso = rocToIso(row.Date);
    if (iso > maxD) maxD = iso;
  }
  if (maxD && maxD > tradeDate) tradeDate = maxD;
  console.log(`TPEX OK: ${rows.length} rows, date=${maxD}`);
} catch (e) {
  errors.push(`TPEX(${e.message})`);
  console.error('TPEX FAIL:', e.message);
}

// 3. 熱門美股大型股、國際黃金與匯率（失敗時保留舊價）
let macroOk = 0;
for (const sym of US_AND_MACRO) {
  try {
    const q = await fetchYahoo(sym);
    quotes[sym] = q;
    macroOk++;
  } catch (e) {
    errors.push(`${sym}(${e.message})`);
    console.error(`${sym} FAIL:`, e.message);
  }
}
console.log(`Yahoo OK: ${macroOk}/${US_AND_MACRO.length}`);

// 若至少抓到一部分資料才更新檔案；全掛就不覆蓋
if (twCount === 0 && macroOk === 0) {
  console.error('All sources failed; keeping previous prices.json');
  process.exit(1);
}

const out = {
  tradeDate,
  updatedAt: new Date().toISOString(),
  twCount: Object.keys(tw).length,
  macroOk,
  macroTotal: US_AND_MACRO.length,
  errors,
  tw,
  quotes,
};
fs.writeFileSync(OUT, JSON.stringify(out));
console.log(`Wrote ${OUT}: tradeDate=${tradeDate}, tw=${out.twCount}, errors=${errors.length}`);
