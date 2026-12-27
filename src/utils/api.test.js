import { describe, it, expect, beforeEach } from 'vitest';
import { loadMacroBundle, clearMacroBundleCache } from './api';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import process from 'node:process';

describe('macro.json bundle', () => {
    const originalFetch = globalThis.fetch;

    beforeEach(() => {
        clearMacroBundleCache();
        globalThis.fetch = async (url) => {
            const match = String(url).match(/data\/([\w-]+\.json)/);
            if (match) {
                const file = join(process.cwd(), 'public', 'data', match[1]);
                const body = readFileSync(file, 'utf8');
                return new Response(body, {
                    status: 200,
                    headers: { 'content-type': 'application/json' },
                });
            }
            return originalFetch(url);
        };
    });

    it('loads US series with expected keys and history depth', async () => {
        const bundle = await loadMacroBundle();
        expect(bundle.series).toBeTruthy();
        expect(Object.keys(bundle.series).length).toBeGreaterThanOrEqual(5);

        const sp = bundle.series.SP500;
        expect(sp).toBeTruthy();
        const spDates = Object.keys(sp).sort();
        expect(spDates[0] < '1950-01-01').toBe(true);
        expect(sp[spDates[spDates.length - 1]]).toBeGreaterThan(100);

        const gold = bundle.series.GOLD;
        expect(gold).toBeTruthy();
        const goldDates = Object.keys(gold).sort();
        expect(goldDates[0] < '1950-01-01').toBe(true);

        expect(bundle.series.FEDFUNDS).toBeTruthy();
        expect(bundle.series.DGS2).toBeTruthy();
        const dgs2Dates = Object.keys(bundle.series.DGS2).sort();
        expect(dgs2Dates[0] < '1980-01-01').toBe(true);
        expect(bundle.series.DGS10).toBeTruthy();
    });

    it('loads India series with expected keys', async () => {
        const bundle = await loadMacroBundle('india.json');
        expect(bundle.series).toBeTruthy();
        for (const key of ['NIFTY50', 'GOLD_INR', 'REPO', 'GSEC10', 'GDP', 'UNRATE', 'CPI']) {
            expect(bundle.series[key]).toBeTruthy();
            expect(Object.keys(bundle.series[key]).length).toBeGreaterThan(10);
        }
        const repoDates = Object.keys(bundle.series.REPO).sort();
        expect(repoDates[0] < '1960-01-01').toBe(true);
        const cpiDates = Object.keys(bundle.series.CPI).sort();
        expect(cpiDates[cpiDates.length - 1] >= '2026-01-01').toBe(true);
        expect(Object.keys(bundle.series.GSEC10).length).toBeGreaterThan(100);
    });
});
