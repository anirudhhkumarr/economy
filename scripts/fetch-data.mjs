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
const INDIA_OUT = join(__dirname, '..', 'public', 'data', 'india.json');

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

const INDIA_REQUIRED_KEYS = [
    'NIFTY50',
    'GOLD_INR',
    'REPO',
    'GSEC10',
    'GDP',
    'UNRATE',
    'CPI',
];

const MONTH_NAMES = {
    January: '01',
    February: '02',
    March: '03',
    April: '04',
    May: '05',
    June: '06',
    July: '07',
    August: '08',
    September: '09',
    October: '10',
    November: '11',
    December: '12',
};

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

function loadPreviousSeries(path = OUT) {
    if (!existsSync(path)) return {};
    try {
        const parsed = JSON.parse(readFileSync(path, 'utf8'));
        return parsed?.series && typeof parsed.series === 'object' ? parsed.series : {};
    } catch (e) {
        console.warn(`[data] Could not read existing ${path}: ${e.message}`);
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

/** Keyless FRED CSV fallback for BLS series (default fetch headers avoid Akamai bot-block on browser UA). */
async function fetchFredCsvSeries(seriesId) {
    const url = `https://fred.stlouisfed.org/graph/fredgraph.csv?id=${encodeURIComponent(seriesId)}`;
    const res = await fetch(url);
    if (!res.ok) throw new Error(`${res.status} ${res.statusText} for ${url}`);
    const csv = await res.text();
    const lines = csv.trim().split(/\r?\n/);
    if (lines.length < 2 || lines[0].startsWith('<')) {
        throw new Error(`Unexpected response from FRED CSV for ${seriesId}`);
    }
    const out = {};
    for (let i = 1; i < lines.length; i += 1) {
        const [date, raw] = lines[i].split(',');
        if (!/^\d{4}-\d{2}-\d{2}$/.test(date || '') || !raw || raw === '.') continue;
        const val = parseFloat(raw);
        if (!Number.isNaN(val)) out[date] = val;
    }
    if (Object.keys(out).length === 0) throw new Error(`No rows returned by FRED CSV for ${seriesId}`);
    return mergeSorted({}, out);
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
    let out = null;
    let lastErr;
    for (const url of sources) {
        try {
            const csv = await fetchText(url);
            const lines = csv.trim().split(/\r?\n/);
            const parsed = {};
            for (let i = 1; i < lines.length; i += 1) {
                const [month, price] = lines[i].split(',');
                if (!month || !price) continue;
                const date = month.length === 7 ? `${month}-01` : month;
                const num = parseFloat(price);
                if (!Number.isNaN(num)) parsed[date] = num;
            }
            if (Object.keys(parsed).length > 0) {
                out = mergeSorted({}, parsed);
                break;
            }
        } catch (e) {
            lastErr = e;
            console.warn(`[data] Gold source failed: ${e.message}`);
        }
    }
    if (!out) throw lastErr || new Error('Gold history unavailable');

    // Extend past the latest datasets/gold-prices month using Yahoo GC=F MoM ratio to avoid a level jump
    try {
        const res = await fetchResponse(
            'https://query1.finance.yahoo.com/v8/finance/chart/GC%3DF?range=6mo&interval=1d'
        );
        const result = (await res.json())?.chart?.result?.[0];
        const quotes = result?.indicators?.quote?.[0];
        const timestamps = result?.timestamp || [];
        const gcDaily = {};
        timestamps.forEach((ts, i) => {
            const price = quotes?.close?.[i];
            if (price == null) return;
            const date = new Date((ts + 43200) * 1000).toISOString().slice(0, 10);
            gcDaily[date] = price;
        });
        const gcMonthly = toMonthly(gcDaily);
        const baseDates = Object.keys(out).sort();
        const lastBaseDate = baseDates[baseDates.length - 1];
        const gcDates = Object.keys(gcMonthly).sort();
        let prevGcDate = lastBaseDate;
        for (const d of gcDates) {
            if (d <= lastBaseDate) continue;
            if (gcMonthly[prevGcDate] && out[prevGcDate]) {
                out[d] = Number((out[prevGcDate] * (gcMonthly[d] / gcMonthly[prevGcDate])).toFixed(2));
                prevGcDate = d;
            }
        }
    } catch (e) {
        console.warn(`[data] Gold GC=F supplement failed: ${e.message}`);
    }

    return mergeSorted({}, out);
}

/** Fetch all pages of a MoSPI eSankhyiki endpoint. */
async function fetchMospiPages(baseUrl, pageSize = 20) {
    const rows = [];
    for (let page = 1; page <= 50; page += 1) {
        const sep = baseUrl.includes('?') ? '&' : '?';
        const json = await fetchJson(`${baseUrl}${sep}limit=${pageSize}&page=${page}`);
        const batch = json?.data || [];
        rows.push(...batch);
        const totalPages = Number(json?.meta_data?.totalPages || 1);
        if (batch.length === 0 || page >= totalPages) break;
    }
    return rows;
}

/** RBI Repo Rate from BIS WS_CBPOL (monthly back to 1946 + latest daily months). */
async function fetchBisIndiaPolicyRate() {
    console.log('[data] IN BIS WS_CBPOL (RBI repo rate)');
    const parseBisCsv = (csv) => {
        const lines = csv.trim().split(/\r?\n/);
        if (lines.length < 2) return {};
        const header = lines[0].split(',');
        const timeIdx = header.indexOf('TIME_PERIOD');
        const valIdx = header.indexOf('OBS_VALUE');
        if (timeIdx < 0 || valIdx < 0) throw new Error(`Unexpected BIS CSV header: ${lines[0]}`);
        const map = {};
        for (let i = 1; i < lines.length; i += 1) {
            const cols = lines[i].split(',');
            const period = cols[timeIdx];
            const raw = cols[valIdx];
            if (!period || !raw || raw === 'NaN') continue;
            const num = parseFloat(raw);
            if (!Number.isNaN(num)) map[period] = num;
        }
        return map;
    };

    const monthlyRaw = parseBisCsv(
        await fetchText('https://stats.bis.org/api/v1/data/WS_CBPOL/M.IN?format=csv')
    );
    const out = {};
    for (const [period, val] of Object.entries(monthlyRaw)) {
        if (/^\d{4}-\d{2}$/.test(period)) out[`${period}-01`] = val;
    }

    try {
        const dailyRaw = parseBisCsv(
            await fetchText('https://stats.bis.org/api/v1/data/WS_CBPOL/D.IN?lastNObservations=90&format=csv')
        );
        const dailyMonthly = toMonthly(dailyRaw);
        for (const [mKey, val] of Object.entries(dailyMonthly)) {
            if (out[mKey] === undefined) out[mKey] = val;
        }
    } catch (e) {
        console.warn(`[data] IN BIS daily supplement failed: ${e.message}`);
    }

    if (Object.keys(out).length === 0) throw new Error('No BIS WS_CBPOL observations returned for IN');
    return mergeSorted({}, out);
}

/** India Quarterly Real GDP (constant price) from MoSPI NAS, splicing 2011-12 onto 2022-23 by fiscal quarter. */
async function fetchMospiGdp() {
    console.log('[data] IN MoSPI NAS quarterly Real GDP');
    const rows = await fetchMospiPages(
        'https://api.mospi.gov.in/api/nas/getNASData?series=Current&frequency_code=2&indicator_code=5',
        20
    );
    const by22 = {};
    const by11 = {};
    for (const row of rows) {
        const qMatch = String(row.quarter || '').match(/^Q([1-4])$/);
        const yrMatch = String(row.year || '').match(/^(\d{4})-\d{2}$/);
        const val = parseFloat(String(row.constant_price || '').replaceAll(',', ''));
        if (!qMatch || !yrMatch || Number.isNaN(val)) continue;
        const key = `${row.year}:${row.quarter}`;
        if (row.base_year === '2022-23') by22[key] = val;
        else if (row.base_year === '2011-12') by11[key] = val;
    }

    // Same-quarter splice ratio from 2022-23 overlap avoids artificial jump across the base-year change
    const qRatio = {};
    for (const q of ['Q1', 'Q2', 'Q3', 'Q4']) {
        const k = `2022-23:${q}`;
        if (by22[k] && by11[k]) qRatio[q] = by22[k] / by11[k];
    }

    const toIsoQuarter = (fyQuarter) => {
        const [fy, q] = fyQuarter.split(':');
        const startYear = Number(fy.slice(0, 4));
        const qNum = Number(q.slice(1));
        if (qNum === 1) return `${startYear}-04-01`;
        if (qNum === 2) return `${startYear}-07-01`;
        if (qNum === 3) return `${startYear}-10-01`;
        return `${startYear + 1}-01-01`;
    };

    const out = {};
    for (const [k, val] of Object.entries(by11)) {
        const q = k.split(':')[1];
        if (!qRatio[q]) continue;
        out[toIsoQuarter(k)] = Number((val * qRatio[q]).toFixed(2));
    }
    for (const [k, val] of Object.entries(by22)) {
        out[toIsoQuarter(k)] = val;
    }

    if (Object.keys(out).length === 0) throw new Error('No MoSPI NAS GDP observations returned');
    return mergeSorted({}, out);
}

/** India 10Y Government Bond Yield (monthly back to Dec 2011) from OECD SDMX DF_FINMARK. */
async function fetchOecdIndiaGsec10() {
    console.log('[data] IN OECD SDMX 10Y G-Sec yield');
    const csv = await fetchText(
        'https://sdmx.oecd.org/public/rest/data/OECD.SDD.STES,DSD_STES@DF_FINMARK,4.0/IND.M.IRLT.PA._Z._Z._Z._Z.N?format=csvfile&startPeriod=1990-01'
    );
    const lines = csv.trim().split(/\r?\n/);
    if (lines.length < 2) throw new Error('Empty OECD DF_FINMARK CSV response');
    const header = lines[0].split(',');
    const timeIdx = header.indexOf('TIME_PERIOD');
    const valIdx = header.indexOf('OBS_VALUE');
    if (timeIdx < 0 || valIdx < 0) throw new Error(`Unexpected OECD CSV header: ${lines[0]}`);
    const out = {};
    for (let i = 1; i < lines.length; i += 1) {
        const cols = lines[i].split(',');
        const period = cols[timeIdx];
        const val = parseFloat(cols[valIdx]);
        if (!/^\d{4}-\d{2}$/.test(period || '') || Number.isNaN(val)) continue;
        out[`${period}-01`] = val;
    }
    if (Object.keys(out).length === 0) throw new Error('No OECD India 10Y yield observations returned');
    return mergeSorted({}, out);
}

/** India Unemployment Rate (All India, Person, Rural+Urban, 15+, CWS) from MoSPI PLFS (annual back to 2022 + monthly from Apr 2025). */
async function fetchMospiUnrate() {
    console.log('[data] IN MoSPI PLFS unemployment (annual CWS backfill + monthly)');
    const monthlyRows = await fetchMospiPages(
        'https://api.mospi.gov.in/api/plfs/getData?indicator_code=3&frequency_code=3&state_code=99&gender_code=3&sector_code=3&age_code=1',
        100
    );
    const out = {};
    for (const row of monthlyRows) {
        const mm = MONTH_NAMES[row.month];
        const val = parseFloat(row.value);
        if (!mm || !row.year || Number.isNaN(val)) continue;
        out[`${row.year}-${mm}-01`] = val;
    }
    const monthlyDates = Object.keys(out).sort();
    const firstMonthlyYear = monthlyDates.length > 0 ? Number(monthlyDates[0].slice(0, 4)) : Infinity;

    try {
        const annualRows = await fetchMospiPages(
            'https://api.mospi.gov.in/api/plfs/getData?indicator_code=3&frequency_code=1&state_code=99&gender_code=3&sector_code=3&age_code=1',
            100
        );
        for (const row of annualRows) {
            if (row.weekly_status !== 'CWS') continue;
            if (row.religion || row.socialGroup || row.General_Education) continue;
            const yrMatch = String(row.year || '').match(/(\d{4})/);
            const val = parseFloat(row.value);
            if (!yrMatch || Number.isNaN(val)) continue;
            const year = Number(yrMatch[1]);
            // Use official annual CWS only for years before the monthly PLFS series begins
            if (year < firstMonthlyYear) out[`${year}-07-01`] = val;
        }
    } catch (e) {
        console.warn(`[data] IN PLFS annual backfill failed: ${e.message}`);
    }

    if (Object.keys(out).length === 0) throw new Error('No MoSPI PLFS observations returned');
    return mergeSorted({}, out);
}

/** India Monthly CPI (All India, Combined, CPI General, base 2024=100) from MoSPI getCPIData (Back + Current). */
async function fetchMospiCpi() {
    console.log('[data] IN MoSPI CPI monthly (base 2024, Back + Current)');
    const out = {};
    for (const series of ['Back', 'Current']) {
        const rows = await fetchMospiPages(
            `https://api.mospi.gov.in/api/cpi/getCPIData?base_year=2024&series=${series}&state_code=1&sector_code=3&division_code=0`,
            100
        );
        for (const row of rows) {
            if (row.division !== 'CPI (General)' || row.group || row.class || row.sub_class || row.item) continue;
            const mm = MONTH_NAMES[row.month];
            const val = parseFloat(row.index);
            if (!mm || !row.year || Number.isNaN(val)) continue;
            out[`${row.year}-${mm}-01`] = val;
        }
    }
    if (Object.keys(out).length === 0) throw new Error('No MoSPI CPI 2024 observations returned');
    return mergeSorted({}, out);
}

function writeBundle(path, series, errors, requiredKeys) {
    const missingRequired = requiredKeys.filter((k) => !series[k] || Object.keys(series[k]).length === 0);
    if (missingRequired.length > 0) {
        throw new Error(`Missing required series with no fallback (${missingRequired.join(', ')}) for ${path}`);
    }

    const payload = {
        generatedAt: new Date().toISOString(),
        series,
        errors,
    };

    const raw = JSON.stringify(payload);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, raw);
    const kb = (Buffer.byteLength(raw) / 1024).toFixed(1);
    console.log(`[data] Wrote ${path} (${kb} KB)${errors.length ? ` stale: ${errors.join(', ')}` : ''}`);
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
    const prevSeries = loadPreviousSeries(OUT);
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
        console.warn(`  ✗ BLS (UNRATE, CPI): ${e.message} — trying FRED CSV fallback`);
        const fredFallbacks = { UNRATE: 'UNRATE', CPI: 'CPIAUCSL' };
        for (const [key, fredId] of Object.entries(fredFallbacks)) {
            try {
                const updates = await fetchFredCsvSeries(fredId);
                series[key] = mergeSorted(prevSeries[key], updates);
                logSeries(key, series[key], '(FRED CSV)');
                refreshedCount += 1;
            } catch (fe) {
                console.error(`  ✗ ${key} fallback (${fredId}): ${fe.message}${prevSeries[key] ? ' (kept previous)' : ''}`);
                errors.push(key);
            }
        }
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

    if (refreshedCount === 0) {
        console.error('[data] No US series refreshed — aborting without overwriting');
        process.exit(1);
    }
    writeBundle(OUT, series, errors, REQUIRED_KEYS);

    // India bundle (100% non-FRED: Yahoo, datasets/gold-prices, BIS, MoSPI eSankhyiki)
    const prevIndia = loadPreviousSeries(INDIA_OUT);
    const india = { ...prevIndia };
    const indiaErrors = [];
    let indiaRefreshed = 0;

    try {
        india.NIFTY50 = await fetchYahoo('^NSEI');
        logSeries('IN NIFTY50', india.NIFTY50);
        indiaRefreshed += 1;
    } catch (e) {
        console.error(`  ✗ IN NIFTY50: ${e.message}${prevIndia.NIFTY50 ? ' (kept previous)' : ''}`);
        indiaErrors.push('NIFTY50');
    }

    try {
        const usdInr = await fetchYahoo('INR=X');
        const goldUsd = series.GOLD;
        const goldInr = {};
        for (const [date, fx] of Object.entries(usdInr)) {
            if (goldUsd?.[date] != null) {
                goldInr[date] = Number((goldUsd[date] * fx).toFixed(2));
            }
        }
        if (Object.keys(goldInr).length === 0) throw new Error('No overlapping GOLD and INR=X months');
        india.GOLD_INR = mergeSorted({}, goldInr);
        logSeries('IN GOLD_INR', india.GOLD_INR);
        indiaRefreshed += 1;
    } catch (e) {
        console.error(`  ✗ IN GOLD_INR: ${e.message}${prevIndia.GOLD_INR ? ' (kept previous)' : ''}`);
        indiaErrors.push('GOLD_INR');
    }

    try {
        india.REPO = await fetchBisIndiaPolicyRate();
        logSeries('IN REPO', india.REPO);
        indiaRefreshed += 1;
    } catch (e) {
        console.error(`  ✗ IN REPO: ${e.message}${prevIndia.REPO ? ' (kept previous)' : ''}`);
        indiaErrors.push('REPO');
    }

    try {
        india.GSEC10 = await fetchOecdIndiaGsec10();
        logSeries('IN GSEC10', india.GSEC10);
        indiaRefreshed += 1;
    } catch (e) {
        console.error(`  ✗ IN GSEC10: ${e.message}${prevIndia.GSEC10 ? ' (kept previous)' : ''}`);
        indiaErrors.push('GSEC10');
    }

    try {
        india.GDP = await fetchMospiGdp();
        logSeries('IN GDP', india.GDP);
        indiaRefreshed += 1;
    } catch (e) {
        console.error(`  ✗ IN GDP: ${e.message}${prevIndia.GDP ? ' (kept previous)' : ''}`);
        indiaErrors.push('GDP');
    }

    try {
        india.UNRATE = await fetchMospiUnrate();
        logSeries('IN UNRATE', india.UNRATE);
        indiaRefreshed += 1;
    } catch (e) {
        console.error(`  ✗ IN UNRATE: ${e.message}${prevIndia.UNRATE ? ' (kept previous)' : ''}`);
        indiaErrors.push('UNRATE');
    }

    try {
        india.CPI = await fetchMospiCpi();
        logSeries('IN CPI', india.CPI);
        indiaRefreshed += 1;
    } catch (e) {
        console.error(`  ✗ IN CPI: ${e.message}${prevIndia.CPI ? ' (kept previous)' : ''}`);
        indiaErrors.push('CPI');
    }

    if (indiaRefreshed === 0) {
        console.error('[data] No India series refreshed — aborting without overwriting');
        process.exit(1);
    }
    writeBundle(INDIA_OUT, india, indiaErrors, INDIA_REQUIRED_KEYS);
}

main().catch((e) => {
    console.error(e);
    process.exit(1);
});
