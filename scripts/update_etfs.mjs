#!/usr/bin/env node
/**
 * Daily US & Euro (UCITS) ETF Monitor — Data Fetcher & Indicator Engine
 * Zero external dependencies (requires Node.js 18+).
 *
 * Usage:
 *   node scripts/update_etfs.mjs
 *   node scripts/update_etfs.mjs --validate
 *   node --use-system-ca scripts/update_etfs.mjs --validate
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, '..');
const WATCHLIST_PATH = path.join(ROOT_DIR, 'watchlist.json');
const DATA_DIR = path.join(ROOT_DIR, 'data');
const OUT_JSON = path.join(DATA_DIR, 'etf_data.json');
const OUT_JS = path.join(DATA_DIR, 'etf_data.js');

const VALIDATE = process.argv.includes('--validate');

const YAHOO_HOSTS = [
  'https://query1.finance.yahoo.com',
  'https://query2.finance.yahoo.com',
];

function round(val, decimals = 2) {
  if (val === null || val === undefined || !Number.isFinite(val)) return null;
  const factor = 10 ** decimals;
  return Math.round(val * factor) / factor;
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function fetchYahooChart(ticker, range = '2y') {
  let lastError = null;
  for (let attempt = 0; attempt < 4; attempt++) {
    const host = YAHOO_HOSTS[attempt % YAHOO_HOSTS.length];
    const url = `${host}/v8/finance/chart/${encodeURIComponent(ticker)}?range=${range}&interval=1d&events=div,splits`;
    try {
      const res = await fetch(url, {
        headers: {
          'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36',
          'Accept': 'application/json',
        },
      });
      if (!res.ok) {
        throw new Error(`HTTP ${res.status} for ${ticker}`);
      }
      const payload = await res.json();
      const result = payload?.chart?.result?.[0];
      if (!result || !result.timestamp?.length) {
        throw new Error(`Empty chart result for ${ticker}`);
      }
      return parseSeries(ticker, result);
    } catch (err) {
      lastError = err;
      await sleep(400 * (attempt + 1));
    }
  }
  throw lastError;
}

function parseSeries(ticker, result) {
  const meta = result.meta || {};
  const gmtoffset = Number.isFinite(meta.gmtoffset) ? meta.gmtoffset : 0;
  const timestamps = result.timestamp || [];
  const quote = result.indicators?.quote?.[0] || {};
  const closes = quote.close || [];
  const adjCloses = result.indicators?.adjclose?.[0]?.adjclose || closes;

  const byDate = new Map();
  for (let i = 0; i < timestamps.length; i++) {
    const ts = timestamps[i];
    const close = closes[i];
    const adj = adjCloses[i] ?? close;
    if (!Number.isFinite(close) || !Number.isFinite(adj) || close <= 0 || adj <= 0) {
      continue;
    }
    const localDate = new Date((ts + gmtoffset) * 1000).toISOString().slice(0, 10);
    byDate.set(localDate, { date: localDate, ts, close, adj });
  }

  const bars = Array.from(byDate.values()).sort((a, b) => a.date.localeCompare(b.date));
  if (bars.length < 30) {
    throw new Error(`Insufficient daily bars (${bars.length}) for ${ticker}`);
  }

  return {
    ticker,
    currency: meta.currency || 'USD',
    exchangeName: meta.exchangeName || '',
    timezone: meta.exchangeTimezoneName || 'UTC',
    shortName: meta.shortName || meta.longName || ticker,
    bars,
  };
}

function computeSMA(values, period) {
  const out = new Array(values.length).fill(null);
  let sum = 0;
  for (let i = 0; i < values.length; i++) {
    sum += values[i];
    if (i >= period) {
      sum -= values[i - period];
    }
    if (i >= period - 1) {
      out[i] = sum / period;
    }
  }
  return out;
}

function computeWilderRSI(values, period = 14) {
  const out = new Array(values.length).fill(null);
  if (values.length <= period) return out;

  let gainSum = 0;
  let lossSum = 0;
  for (let i = 1; i <= period; i++) {
    const diff = values[i] - values[i - 1];
    if (diff >= 0) gainSum += diff;
    else lossSum -= diff;
  }

  let avgGain = gainSum / period;
  let avgLoss = lossSum / period;
  out[period] = avgLoss === 0 ? 100 : 100 - 100 / (1 + avgGain / avgLoss);

  for (let i = period + 1; i < values.length; i++) {
    const diff = values[i] - values[i - 1];
    const gain = diff > 0 ? diff : 0;
    const loss = diff < 0 ? -diff : 0;
    avgGain = (avgGain * (period - 1) + gain) / period;
    avgLoss = (avgLoss * (period - 1) + loss) / period;
    out[i] = avgLoss === 0 ? 100 : 100 - 100 / (1 + avgGain / avgLoss);
  }
  return out;
}

function pctReturnByOffset(values, tradingDaysBack) {
  const n = values.length;
  if (n <= tradingDaysBack) return null;
  const prev = values[n - 1 - tradingDaysBack];
  const curr = values[n - 1];
  if (!Number.isFinite(prev) || prev <= 0) return null;
  return ((curr / prev) - 1) * 100;
}

function pctReturnYTD(bars) {
  const last = bars[bars.length - 1];
  const currentYear = last.date.slice(0, 4);
  const cutoff = `${currentYear}-01-01`;
  let base = null;
  for (let i = bars.length - 1; i >= 0; i--) {
    if (bars[i].date < cutoff) {
      base = bars[i].adj;
      break;
    }
  }
  if (!base) base = bars[0].adj;
  return ((last.adj / base) - 1) * 100;
}

function pctReturnByCalendarDays(bars, calendarDays) {
  const last = bars[bars.length - 1];
  const targetMs = Date.parse(last.date) - calendarDays * 86400 * 1000;
  let base = null;
  for (let i = bars.length - 1; i >= 0; i--) {
    if (Date.parse(bars[i].date) <= targetMs) {
      base = bars[i].adj;
      break;
    }
  }
  if (!base) return null;
  return ((last.adj / base) - 1) * 100;
}

function computeAssetMetrics(series) {
  const bars = series.bars;
  const n = bars.length;
  const adj = bars.map((b) => b.adj);
  const last = bars[n - 1];

  const sma50Arr = computeSMA(adj, 50);
  const sma200Arr = computeSMA(adj, 200);
  const rsi14Arr = computeWilderRSI(adj, 14);

  const sma50 = sma50Arr[n - 1];
  const sma200 = sma200Arr[n - 1];
  const rsi14 = rsi14Arr[n - 1];

  const dist50 = sma50 ? ((last.adj / sma50) - 1) * 100 : null;
  const dist200 = sma200 ? ((last.adj / sma200) - 1) * 100 : null;
  const spread50_200 = sma50 && sma200 ? ((sma50 / sma200) - 1) * 100 : null;

  let trendRegime = 'Neutral';
  if (sma50 !== null && sma200 !== null) {
    if (last.adj >= sma50 && sma50 >= sma200) trendRegime = 'Strong Uptrend';
    else if (last.adj < sma50 && last.adj >= sma200) trendRegime = 'Pullback';
    else if (last.adj >= sma50 && last.adj < sma200) trendRegime = 'Recovery';
    else trendRegime = 'Bearish';
  }

  // 52-week high/low over last 252 trading days (on adj close to avoid dividend distortion)
  const slice52 = adj.slice(Math.max(0, n - 252));
  const high52w = Math.max(...slice52);
  const low52w = Math.min(...slice52);
  const drawdown52w = ((last.adj / high52w) - 1) * 100;
  const rangeSpan = high52w - low52w;
  const range52wPct = rangeSpan > 0
    ? Math.max(0, Math.min(100, ((last.adj - low52w) / rangeSpan) * 100))
    : 50;

  // 30-day realized volatility & 1D Z-score
  const dailyRets = [];
  for (let i = Math.max(1, n - 30); i < n; i++) {
    dailyRets.push(((adj[i] / adj[i - 1]) - 1) * 100);
  }
  const meanRet = dailyRets.reduce((a, b) => a + b, 0) / dailyRets.length;
  const variance = dailyRets.reduce((acc, r) => acc + (r - meanRet) ** 2, 0) / Math.max(1, dailyRets.length - 1);
  const dailyStd = Math.sqrt(variance);
  const vol30dAnn = dailyStd * Math.sqrt(252);
  const ret1d = pctReturnByOffset(adj, 1);
  const zScore1d = dailyStd > 0 && ret1d !== null ? ret1d / dailyStd : 0;

  // 30-day sparkline normalized to % change from 30 bars ago
  const sparkSlice = adj.slice(Math.max(0, n - 30));
  const sparkBase = sparkSlice[0];
  const spark30 = sparkSlice.map((v) => round(((v / sparkBase) - 1) * 100, 2));

  const returns = {
    '1d': round(ret1d, 2),
    '1w': round(pctReturnByOffset(adj, 5), 2),
    '1m': round(pctReturnByOffset(adj, 21), 2),
    '3m': round(pctReturnByOffset(adj, 63), 2),
    'ytd': round(pctReturnYTD(bars), 2),
    '1y': round(pctReturnByCalendarDays(bars, 365) ?? pctReturnByOffset(adj, 252), 2),
  };

  return {
    ticker: series.ticker,
    currency: series.currency,
    lastDate: last.date,
    price: round(last.close, last.close < 10 ? 4 : 2),
    returns,
    sma50: round(sma50, 2),
    sma200: round(sma200, 2),
    dist50Pct: round(dist50, 2),
    dist200Pct: round(dist200, 2),
    spread50_200Pct: round(spread50_200, 2),
    trendRegime,
    rsi14: round(rsi14, 1),
    high52w: round(high52w, 2),
    low52w: round(low52w, 2),
    drawdown52wPct: round(drawdown52w, 2),
    range52wPct: round(range52wPct, 1),
    vol30dAnnPct: round(vol30dAnn, 1),
    zScore1d: round(zScore1d, 2),
    spark30,
    _internal: { bars, adj, sma50Arr, sma200Arr, rsi14Arr },
  };
}

function buildFxLookup(fxSeries) {
  const map = new Map();
  for (const b of fxSeries.bars) {
    map.set(b.date, b.close);
  }
  const sortedDates = fxSeries.bars.map((b) => b.date);
  return {
    getOnOrBefore(dateStr) {
      if (map.has(dateStr)) return map.get(dateStr);
      // Binary search for latest date <= dateStr
      let lo = 0;
      let hi = sortedDates.length - 1;
      let ans = -1;
      while (lo <= hi) {
        const mid = (lo + hi) >> 1;
        if (sortedDates[mid] <= dateStr) {
          ans = mid;
          lo = mid + 1;
        } else {
          hi = mid - 1;
        }
      }
      return ans >= 0 ? map.get(sortedDates[ans]) : map.get(sortedDates[0]);
    },
  };
}

function computeAttribution(usMetrics, euMetrics, fxMetrics, hedged) {
  const horizons = ['1d', '1w', '1m', '3m', 'ytd', '1y'];
  const out = {};
  for (const h of horizons) {
    const usRet = usMetrics.returns[h];
    const euRet = euMetrics.returns[h];
    const fxChg = fxMetrics.returns[h];
    if (usRet === null || euRet === null || fxChg === null) {
      out[h] = null;
      continue;
    }
    const fxEffectPct = ((1 / (1 + fxChg / 100)) - 1) * 100;
    const impliedUnhedgedEuPct = (((1 + usRet / 100) / (1 + fxChg / 100)) - 1) * 100;
    const residualPct = hedged
      ? euRet - usRet
      : euRet - impliedUnhedgedEuPct;

    out[h] = {
      usReturnPct: round(usRet, 2),
      euReturnPct: round(euRet, 2),
      fxChangePct: round(fxChg, 2),
      fxEffectPct: round(fxEffectPct, 2),
      impliedUnhedgedEuPct: round(impliedUnhedgedEuPct, 2),
      residualPct: round(residualPct, 2),
    };
  }
  return out;
}

function computeImpliedEuGap(usMetrics, euMetrics, fxMetrics, hedged) {
  const usDate = usMetrics.lastDate;
  const euDate = euMetrics.lastDate;
  const us1d = usMetrics.returns['1d'];
  const eu1d = euMetrics.returns['1d'];
  const fx1d = fxMetrics.returns['1d'];

  if (us1d === null || eu1d === null || fx1d === null) {
    return { gapPct: null, status: 'unavailable' };
  }

  const usInEur1d = hedged
    ? us1d
    : (((1 + us1d / 100) / (1 + fx1d / 100)) - 1) * 100;

  if (usDate === euDate) {
    return {
      gapPct: round(usInEur1d - eu1d, 2),
      status: 'same_day_close_offset',
    };
  }
  if (usDate > euDate) {
    return {
      gapPct: round(usInEur1d, 2),
      status: 'eu_holiday_catchup',
    };
  }
  return {
    gapPct: null,
    status: 'us_pending',
  };
}

function buildAlignedChartSeries(usMetrics, euMetrics, fxLookup) {
  const usBars = usMetrics._internal.bars;
  const usSma50 = usMetrics._internal.sma50Arr;
  const usSma200 = usMetrics._internal.sma200Arr;
  const usRsi14 = usMetrics._internal.rsi14Arr;

  const euMap = new Map();
  for (const b of euMetrics._internal.bars) {
    euMap.set(b.date, b.adj);
  }
  const euDates = euMetrics._internal.bars.map((b) => b.date);
  function getEuOnOrBefore(dateStr) {
    if (euMap.has(dateStr)) return euMap.get(dateStr);
    let lo = 0;
    let hi = euDates.length - 1;
    let ans = -1;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      if (euDates[mid] <= dateStr) {
        ans = mid;
        lo = mid + 1;
      } else {
        hi = mid - 1;
      }
    }
    return ans >= 0 ? euMap.get(euDates[ans]) : euMap.get(euDates[0]);
  }

  // Last 260 US trading days (~1 full calendar year + buffer)
  const startIdx = Math.max(0, usBars.length - 260);
  const dates = [];
  const usAdj = [];
  const euAdj = [];
  const usInEur = [];
  const sma50 = [];
  const sma200 = [];
  const rsi14 = [];

  for (let i = startIdx; i < usBars.length; i++) {
    const b = usBars[i];
    const fx = fxLookup.getOnOrBefore(b.date);
    const euVal = getEuOnOrBefore(b.date);
    dates.push(b.date);
    usAdj.push(round(b.adj, 3));
    euAdj.push(round(euVal, 3));
    usInEur.push(round(b.adj / fx, 3));
    sma50.push(round(usSma50[i], 3));
    sma200.push(round(usSma200[i], 3));
    rsi14.push(round(usRsi14[i], 1));
  }

  return { dates, usAdj, euAdj, usInEur, sma50, sma200, rsi14 };
}

function stripInternal(metrics) {
  const { _internal, ...clean } = metrics;
  return clean;
}

function validateOutput(data) {
  const errors = [];
  const raw = JSON.stringify(data);
  if (raw.includes('NaN') || raw.includes('Infinity')) {
    errors.push('Serialized JSON contains NaN or Infinity.');
  }
  if (!data.macro?.eurusd?.price) {
    errors.push('Missing EUR/USD macro data.');
  }
  if (!data.pairs?.length) {
    errors.push('No ETF pairs in output.');
  }
  for (const p of data.pairs) {
    for (const side of ['us', 'eu']) {
      const m = p[side];
      if (!m || !Number.isFinite(m.price) || m.price <= 0) {
        errors.push(`${p.id}.${side}: invalid price`);
      }
      if (m.rsi14 === null || m.rsi14 < 0 || m.rsi14 > 100) {
        errors.push(`${p.id}.${side}: RSI out of bounds (${m.rsi14})`);
      }
      if (m.range52wPct === null || m.range52wPct < 0 || m.range52wPct > 100) {
        errors.push(`${p.id}.${side}: 52W range out of bounds (${m.range52wPct})`);
      }
      if (m.drawdown52wPct === null || m.drawdown52wPct > 0.01) {
        errors.push(`${p.id}.${side}: drawdown > 0 (${m.drawdown52wPct})`);
      }
    }
    const ytdAttr = p.attribution?.ytd;
    if (ytdAttr && !p.hedged) {
      const recomputed = (((1 + ytdAttr.usReturnPct / 100) / (1 + ytdAttr.fxChangePct / 100)) - 1) * 100;
      if (Math.abs(recomputed - ytdAttr.impliedUnhedgedEuPct) > 0.05) {
        errors.push(`${p.id}: FX attribution identity mismatch`);
      }
    }
    if (!p.chart?.dates?.length || p.chart.dates.length < 180) {
      errors.push(`${p.id}: chart series too short (${p.chart?.dates?.length})`);
    }
  }
  return errors;
}

async function main() {
  console.log('Loading watchlist from', WATCHLIST_PATH);
  const watchlist = JSON.parse(fs.readFileSync(WATCHLIST_PATH, 'utf8'));

  const uniqueTickers = new Set();
  for (const m of watchlist.macro) uniqueTickers.add(m.ticker);
  for (const p of watchlist.pairs) {
    uniqueTickers.add(p.us.ticker);
    uniqueTickers.add(p.eu.ticker);
  }

  console.log(`Fetching daily 2Y history for ${uniqueTickers.size} tickers...`);
  const seriesMap = new Map();
  const tickerList = Array.from(uniqueTickers);

  // Polite batched concurrency (4 at a time)
  const BATCH = 4;
  for (let i = 0; i < tickerList.length; i += BATCH) {
    const slice = tickerList.slice(i, i + BATCH);
    const results = await Promise.all(
      slice.map(async (t) => {
        const s = await fetchYahooChart(t, '2y');
        console.log(`  [OK] ${t.padEnd(10)} ${s.currency.padEnd(4)} last=${s.bars[s.bars.length - 1].date} (${s.bars.length} bars)`);
        return [t, s];
      })
    );
    for (const [t, s] of results) seriesMap.set(t, s);
  }

  const macro = {};
  const macroRawMetrics = {};
  for (const m of watchlist.macro) {
    const metrics = computeAssetMetrics(seriesMap.get(m.ticker));
    macroRawMetrics[m.id] = metrics;
    const clean = stripInternal(metrics);
    if (m.id === 'vix') {
      const v = clean.price;
      clean.regime = v < 15 ? 'Calm' : v < 20 ? 'Normal' : v < 30 ? 'Elevated' : 'Stress';
    } else if (m.id === 'us10y') {
      const bars = seriesMap.get(m.ticker).bars;
      const bps1d = bars.length >= 2
        ? round((bars[bars.length - 1].close - bars[bars.length - 2].close) * 100, 1)
        : null;
      clean.changeBps1d = bps1d;
    }
    macro[m.id] = {
      ...m,
      ...clean,
    };
  }

  const fxSeries = seriesMap.get('EURUSD=X');
  const fxLookup = buildFxLookup(fxSeries);
  const fxMetrics = macroRawMetrics.eurusd;

  const pairs = [];
  let above200Count = 0;
  let above50Count = 0;
  let latestUsDate = '';
  let latestEuDate = '';

  for (const p of watchlist.pairs) {
    const usMetrics = computeAssetMetrics(seriesMap.get(p.us.ticker));
    const euMetrics = computeAssetMetrics(seriesMap.get(p.eu.ticker));

    if (usMetrics.dist200Pct !== null && usMetrics.dist200Pct >= 0) above200Count++;
    if (usMetrics.dist50Pct !== null && usMetrics.dist50Pct >= 0) above50Count++;
    if (usMetrics.lastDate > latestUsDate) latestUsDate = usMetrics.lastDate;
    if (euMetrics.lastDate > latestEuDate) latestEuDate = euMetrics.lastDate;

    const attribution = computeAttribution(usMetrics, euMetrics, fxMetrics, p.hedged);
    const impliedEuGap = computeImpliedEuGap(usMetrics, euMetrics, fxMetrics, p.hedged);
    const chart = buildAlignedChartSeries(usMetrics, euMetrics, fxLookup);

    pairs.push({
      id: p.id,
      name: p.name,
      index: p.index,
      category: p.category,
      hedged: Boolean(p.hedged),
      note: p.note,
      us: { ...p.us, ...stripInternal(usMetrics) },
      eu: { ...p.eu, ...stripInternal(euMetrics) },
      attribution,
      impliedEuGap,
      chart,
    });
  }

  const output = {
    meta: {
      title: watchlist.title,
      generatedAtUtc: new Date().toISOString(),
      latestUsDate,
      latestEuDate,
      pairCount: pairs.length,
      breadth: {
        above200Count,
        above50Count,
        total: pairs.length,
      },
    },
    macro,
    pairs,
  };

  if (VALIDATE) {
    const errors = validateOutput(output);
    if (errors.length > 0) {
      console.error('Validation FAILED:');
      for (const e of errors) console.error('  -', e);
      process.exit(1);
    }
    console.log(`Validation PASSED (${pairs.length} pairs, 0 errors).`);
  }

  fs.mkdirSync(DATA_DIR, { recursive: true });
  const compactJson = JSON.stringify(output);
  fs.writeFileSync(OUT_JSON, compactJson + '\n', 'utf8');
  fs.writeFileSync(OUT_JS, `window.ETF_MONITOR_DATA = ${compactJson};\n`, 'utf8');
  console.log(`Wrote ${OUT_JSON} and ${OUT_JS}`);
}

main().catch((err) => {
  console.error('Fatal error:', err);
  process.exit(1);
});
