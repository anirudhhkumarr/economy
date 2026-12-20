/**
 * Fetches macro series from official primary publishers and writes public/data/macro.json.
 * Incremental feeds merge onto existing history in public/data/macro.json so historical depth
 * is preserved without hitting rate limits or Akamai-gated endpoints.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const OUT = join(__dirname, '..', 'public', 'data', 'macro.json');

const REQUIRED_KEYS = [
    'GDP',
    'UNRATE',
    'CPI',
    'FEDFUNDS',
    'DGS1',
    'DGS5',
    'DGS10',
    'DGS30',
    'SP500',
    'GOLD',
];

const TREASURY_COLUMNS = {
    DGS1: '1 Yr',
    DGS5: '5 Yr',
    DGS10: '10 Yr',
    DGS30: '30 Yr',
};

const BLS_SERIES = {
    UNRATE: 'LNS14000000',
    CPI: 'CUSR0000SA0',
};

const UA = 'Mozilla/5.0 (compatible; EconomyDashboard/1.0; +https://github.com/anirudhhkumarr/economy)';

function loadPreviousSeries() {
    if (!existsSync(OUT)) return {};
    try {
        const parsed = JSON.parse(readFileSync(OUT, 'utf8'));
        return parsed?.series && typeof parsed.series === 'object' ? parsed.series : {};
    } catch (e) {
        console.warn(`[data] Could not read existing macro.json: ${e.message}`);
        return {};
    }
}

async function fetchResponse(url, options = {}) {
    const res = await fetch(url, {
        ...options,
        headers: { 'User-Agent': UA, ...(options.headers || {}) },
    });
    if (!res.ok) throw new Error(`${res.status} ${res.statusText} for ${url}`);
    return res;
}

async function fetchText(url, options) {
    const res = await fetchResponse(url, options);
    return res.text();
}

async function fetchJson(url, options) {
    const res = await fetchResponse(url, options);
    return res.json();
}

/** Keep last observation per YYYY-MM to shrink daily series. */
function toMonthly(priceMap) {
    const months = {};
    Object.keys(priceMap).sort().forEach((date) => {
        const key = `${date.slice(0, 7)}-01`;
        months[key] = priceMap[date];
    });
    return months;
}

function mergeSorted(base, updates) {
    const merged = { ...(base || {}), ...updates };
    const out = {};
    Object.keys(merged).sort().forEach((date) => {
        out[date] = merged[date];
    });
    return out;
}

function stripQuotes(s) {
    return (s || '').trim().replace(/^"|"$/g, '');
}

/** Real GDP (Chained 2017 Dollars, SAAR, billions) from BEA NIPA Table 1.1.6 line 1 (A191RX). */
async function fetchBeaGdp() {
    const url = 'https://apps.bea.gov/national/Release/TXT/NipaDataQ.txt';
    console.log('[data] BEA Real GDP (A191RX)');
    const res = await fetchResponse(url);
    const contentType = res.headers.get('content-type') || '';
    if (contentType.includes('text/html')) {
        throw new Error(`Unexpected HTML response from BEA (${contentType})`);
    }

    const out = {};
    const decoder = new TextDecoder();
    let remainder = '';
    const parseLine = (line) => {
        if (!line.startsWith('A191RX,')) return;
        const match = line.match(/^A191RX,(\d{4})Q([1-4]),(?:"([^"]+)"|([^,\r\n]+))/);
        if (!match) return;
        const year = match[1];
        const quarter = Number(match[2]);
        const raw = (match[3] || match[4] || '').replaceAll(',', '').trim();
        const num = parseFloat(raw);
        if (Number.isNaN(num)) return;
        const month = String((quarter - 1) * 3 + 1).padStart(2, '0');
        out[`${year}-${month}-01`] = num / 1000;
    };

    for await (const chunk of res.body) {
        const text = remainder + decoder.decode(chunk, { stream: true });
        const lines = text.split(/\r?\n/);
        remainder = lines.pop() ?? '';
        for (const line of lines) parseLine(line);
    }
    if (remainder) parseLine(remainder + decoder.decode());

    if (Object.keys(out).length === 0) {
        throw new Error('No A191RX observations found in BEA NipaDataQ.txt');
    }
    return mergeSorted({}, out);
}

/** Unemployment Rate (LNS14000000) and CPI-U SA (CUSR0000SA0) via BLS Public API v2. */
async function fetchBlsRecent(currentYear, lookbackYears = 2) {
    const startyear = String(currentYear - lookbackYears);
    const endyear = String(currentYear);
    const url = 'https://api.bls.gov/publicAPI/v2/timeseries/data/';
    console.log(`[data] BLS ${Object.values(BLS_SERIES).join(', ')} (${startyear}-${endyear})`);

    const json = await fetchJson(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
            seriesid: Object.values(BLS_SERIES),
            startyear,
            endyear,
        }),
    });

    if (json?.status !== 'REQUEST_SUCCEEDED') {
        throw new Error(`BLS API error: ${json?.message?.join('; ') || json?.status || 'unknown'}`);
    }

    const byId = {};
    for (const s of json.Results?.series || []) {
        const map = {};
        for (const row of s.data || []) {
            if (!/^M(0[1-9]|1[0-2])$/.test(row.period)) continue;
            const val = parseFloat(row.value);
            if (Number.isNaN(val)) continue;
            map[`${row.year}-${row.period.slice(1)}-01`] = val;
        }
        byId[s.seriesID] = map;
    }

    const result = {};
    for (const [key, seriesId] of Object.entries(BLS_SERIES)) {
        if (!byId[seriesId] || Object.keys(byId[seriesId]).length === 0) {
            throw new Error(`No observations returned for BLS ${seriesId}`);
        }
        result[key] = byId[seriesId];
    }
    return result;
}

/** Monthly Effective Federal Funds Rate (calendar-day weighted avg, matching FRED FEDFUNDS) via NY Fed. */
async function fetchNyFedEffr(startYear, endDateStr) {
    // Pull slightly before Jan 1 so weekends/holidays at the start of startYear carry a valid prior rate
    const queryStart = `${startYear - 1}-12-20`;
    const url = `https://markets.newyorkfed.org/api/rates/unsecured/effr/search.json?startDate=${queryStart}&endDate=${endDateStr}`;
    console.log(`[data] NY Fed EFFR (${startYear} to ${endDateStr})`);
    const json = await fetchJson(url);
    const rows = (json?.refRates || [])
        .filter((r) => r.effectiveDate && typeof r.percentRate === 'number')
        .sort((a, b) => a.effectiveDate.localeCompare(b.effectiveDate));

    if (rows.length === 0) {
        throw new Error('No EFFR observations returned by NY Fed');
    }

    const dailyMap = Object.fromEntries(rows.map((r) => [r.effectiveDate, r.percentRate]));
    const latestRateDate = rows[rows.length - 1].effectiveDate;
    const stopMs = Date.parse(`${latestRateDate}T00:00:00Z`);
    const emitStart = `${startYear}-01-01`;
    const byMonth = {};
    let lastRate = null;

    for (let t = Date.parse(`${queryStart}T00:00:00Z`); t <= stopMs; t += 86400000) {
        const dStr = new Date(t).toISOString().slice(0, 10);
        if (dailyMap[dStr] !== undefined) lastRate = dailyMap[dStr];
        if (lastRate === null || dStr < emitStart) continue;
        const mKey = `${dStr.slice(0, 7)}-01`;
        if (!byMonth[mKey]) byMonth[mKey] = [];
        byMonth[mKey].push(lastRate);
    }

    const out = {};
    for (const mKey of Object.keys(byMonth).sort()) {
        const vals = byMonth[mKey];
        out[mKey] = Number((vals.reduce((a, b) => a + b, 0) / vals.length).toFixed(2));
    }
    return out;
}

/** Daily Treasury Par Yield Curve Rates (1Y, 5Y, 10Y, 30Y) -> monthly last observation. */
async function fetchTreasuryYields(years) {
    const daily = { DGS1: {}, DGS5: {}, DGS10: {}, DGS30: {} };

    for (const year of years) {
        const url = `https://home.treasury.gov/resource-center/data-chart-center/interest-rates/daily-treasury-rates.csv/${year}/all?type=daily_treasury_yield_curve&field_tdr_date_value=${year}&page&_format=csv`;
        console.log(`[data] US Treasury yield curve ${year}`);
        const csv = await fetchText(url);
        const lines = csv.trim().split(/\r?\n/);
        if (lines.length < 2) continue;

        const header = lines[0].split(',').map(stripQuotes);
        const dateIdx = header.indexOf('Date');
        const colIdx = Object.fromEntries(
            Object.entries(TREASURY_COLUMNS).map(([key, label]) => [key, header.indexOf(label)])
        );
        if (dateIdx < 0 || Object.values(colIdx).some((idx) => idx < 0)) {
            throw new Error(`Unexpected US Treasury CSV header for ${year}: ${lines[0]}`);
        }

        for (let i = 1; i < lines.length; i += 1) {
            const cols = lines[i].split(',').map(stripQuotes);
            const rawDate = cols[dateIdx];
            const m = rawDate.match(/^(\d{2})\/(\d{2})\/(\d{4})$/);
            if (!m) continue;
            const isoDate = `${m[3]}-${m[1]}-${m[2]}`;
            for (const [key, idx] of Object.entries(colIdx)) {
                const rawVal = cols[idx];
                if (!rawVal || rawVal === 'N/A') continue;
                const num = parseFloat(rawVal);
                if (!Number.isNaN(num)) daily[key][isoDate] = num;
            }
        }
    }

    const monthly = {};
    for (const key of Object.keys(TREASURY_COLUMNS)) {
        const converted = toMonthly(daily[key]);
        if (Object.keys(converted).length === 0) {
            throw new Error(`No US Treasury observations returned for ${key}`);
        }
        monthly[key] = converted;
    }
    return monthly;
}

async function fetchYahoo(symbol) {
    const period1 = Math.floor(Date.UTC(1900, 0, 1) / 1000);
    const period2 = Math.floor(Date.now() / 1000) + 86400;
    const url = `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(symbol)}?period1=${period1}&period2=${period2}&interval=1d&events=history&includeAdjustedClose=true`;
    console.log(`[data] Yahoo ${symbol}`);
    const json = await fetchJson(url);
    const result = json?.chart?.result?.[0];
    if (!result) throw new Error(`Malformed Yahoo response for ${symbol}`);
    const quotes = result.indicators?.quote?.[0];
    const timestamps = result.timestamp || [];
    const priceMap = {};
    timestamps.forEach((ts, i) => {
        const price = quotes?.close?.[i];
        if (price == null) return;
        const date = new Date((ts + 43200) * 1000).toISOString().slice(0, 10);
        priceMap[date] = price;
    });
    return toMonthly(priceMap);
}

async function fetchGold() {
    const sources = [
        'https://raw.githubusercontent.com/datasets/gold-prices/master/data/monthly.csv',
        'https://cdn.jsdelivr.net/gh/datasets/gold-prices@master/data/monthly.csv',
    ];
    console.log('[data] Gold monthly');
    let lastErr;
    for (const url of sources) {
        try {
            const csv = await fetchText(url);
            const lines = csv.trim().split(/\r?\n/);
            const out = {};
            for (let i = 1; i < lines.length; i += 1) {
                const [month, price] = lines[i].split(',');
                if (!month || !price) continue;
                const date = month.length === 7 ? `${month}-01` : month;
                const num = parseFloat(price);
                if (!Number.isNaN(num)) out[date] = num;
            }
            if (Object.keys(out).length > 0) return out;
        } catch (e) {
            lastErr = e;
            console.warn(`[data] Gold source failed: ${e.message}`);
        }
    }
    throw lastErr || new Error('Gold history unavailable');
}

function logSeries(key, map, note = '') {
    const dates = Object.keys(map).sort();
    const last = dates[dates.length - 1] || 'none';
    console.log(`  → ${key}: ${dates.length} pts (latest ${last})${note ? ` ${note}` : ''}`);
}

async function main() {
    const now = new Date();
    const currentYear = now.getUTCFullYear();
    const todayIso = now.toISOString().slice(0, 10);
    const prevSeries = loadPreviousSeries();
    const series = { ...prevSeries };
    const errors = [];
    let refreshedCount = 0;

    try {
        series.GDP = await fetchBeaGdp();
        logSeries('GDP', series.GDP);
        refreshedCount += 1;
    } catch (e) {
        console.error(`  ✗ GDP: ${e.message}${prevSeries.GDP ? ' (kept previous)' : ''}`);
        errors.push('GDP');
    }

    try {
        const bls = await fetchBlsRecent(currentYear, 2);
        for (const [key, updates] of Object.entries(bls)) {
            series[key] = mergeSorted(prevSeries[key], updates);
            logSeries(key, series[key]);
            refreshedCount += 1;
        }
    } catch (e) {
        console.error(`  ✗ BLS (UNRATE, CPI): ${e.message}${prevSeries.UNRATE && prevSeries.CPI ? ' (kept previous)' : ''}`);
        errors.push('UNRATE', 'CPI');
    }

    try {
        const effr = await fetchNyFedEffr(currentYear - 2, todayIso);
        series.FEDFUNDS = mergeSorted(prevSeries.FEDFUNDS, effr);
        logSeries('FEDFUNDS', series.FEDFUNDS);
        refreshedCount += 1;
    } catch (e) {
        console.error(`  ✗ FEDFUNDS: ${e.message}${prevSeries.FEDFUNDS ? ' (kept previous)' : ''}`);
        errors.push('FEDFUNDS');
    }

    try {
        const yields = await fetchTreasuryYields([currentYear - 1, currentYear]);
        for (const [key, updates] of Object.entries(yields)) {
            series[key] = mergeSorted(prevSeries[key], updates);
            logSeries(key, series[key]);
            refreshedCount += 1;
        }
    } catch (e) {
        console.error(`  ✗ US Treasury (DGS*): ${e.message}`);
        errors.push(...Object.keys(TREASURY_COLUMNS));
    }

    try {
        series.SP500 = await fetchYahoo('^GSPC');
        logSeries('SP500', series.SP500);
        refreshedCount += 1;
    } catch (e) {
        console.error(`  ✗ SP500: ${e.message}${prevSeries.SP500 ? ' (kept previous)' : ''}`);
        errors.push('SP500');
    }

    try {
        series.GOLD = await fetchGold();
        logSeries('GOLD', series.GOLD);
        refreshedCount += 1;
    } catch (e) {
        console.error(`  ✗ GOLD: ${e.message}${prevSeries.GOLD ? ' (kept previous)' : ''}`);
        errors.push('GOLD');
    }

    const missingRequired = REQUIRED_KEYS.filter((k) => !series[k] || Object.keys(series[k]).length === 0);
    if (missingRequired.length > 0) {
        console.error(`[data] Missing required series with no fallback (${missingRequired.join(', ')}) — aborting without overwriting`);
        process.exit(1);
    }

    if (refreshedCount === 0) {
        console.error('[data] No series refreshed — aborting without overwriting');
        process.exit(1);
    }

    const payload = {
        generatedAt: new Date().toISOString(),
        series,
        errors,
    };

    mkdirSync(dirname(OUT), { recursive: true });
    writeFileSync(OUT, JSON.stringify(payload));
    const kb = (Buffer.byteLength(JSON.stringify(payload)) / 1024).toFixed(1);
    console.log(`[data] Wrote ${OUT} (${kb} KB)${errors.length ? ` stale: ${errors.join(', ')}` : ''}`);
}

main().catch((e) => {
    console.error(e);
    process.exit(1);
});
