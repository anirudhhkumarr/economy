import { useState } from 'react';
import { useMacroData } from '../hooks/useMacroData';
import { TimelineChart } from './TimelineChart';

const US_SERIES_INFO = {
    SP500: { title: 'S&P 500 (1M Return)', color: '#10b981', type: 'percent', yAxisID: 'y1' },
    UNRATE: { title: 'Unemployment Rate', color: '#f43f5e', type: 'percent', yAxisID: 'y' },
    CPI: { title: 'Inflation Rate (YoY)', color: '#f59e0b', type: 'percent', yAxisID: 'y' },
    GOLD: { title: 'Gold (1M Return)', color: '#eab308', type: 'percent', yAxisID: 'y1' },
    GDP: { title: 'Real GDP Growth (YoY)', color: '#3b82f6', type: 'percent', yAxisID: 'y' },
    FEDFUNDS: { title: 'Fed Funds Rate', color: '#8b5cf6', type: 'percent', yAxisID: 'y' },
    DGS1: { title: '1Y Treasury', color: '#06b6d4', type: 'percent', yAxisID: 'y' },
    DGS5: { title: '5Y Treasury', color: '#14b8a6', type: 'percent', yAxisID: 'y' },
    DGS10: { title: '10Y Treasury', color: '#0ea5e9', type: 'percent', yAxisID: 'y' },
    DGS30: { title: '30Y Treasury', color: '#6366f1', type: 'percent', yAxisID: 'y' },
};

const INDIA_SERIES_INFO = {
    NIFTY50: { title: 'Nifty 50 (1M Return)', color: '#10b981', type: 'percent', yAxisID: 'y1' },
    GOLD_INR: { title: 'Gold INR (1M Return)', color: '#eab308', type: 'percent', yAxisID: 'y1' },
    UNRATE: { title: 'Unemployment Rate (PLFS)', color: '#f43f5e', type: 'percent', yAxisID: 'y' },
    CPI: { title: 'Inflation Rate (YoY)', color: '#f59e0b', type: 'percent', yAxisID: 'y' },
    GDP: { title: 'Real GDP Growth (YoY)', color: '#3b82f6', type: 'percent', yAxisID: 'y' },
    REPO: { title: 'RBI Repo Rate', color: '#8b5cf6', type: 'percent', yAxisID: 'y' },
};

const REGIONS = {
    US: {
        label: 'US',
        file: 'macro.json',
        seriesInfo: US_SERIES_INFO,
        expectedKeys: Object.keys(US_SERIES_INFO),
        rateKeys: ['UNRATE', 'FEDFUNDS', 'DGS1', 'DGS5', 'DGS10', 'DGS30'],
        aggregate1YKeys: ['CPI', 'GDP'],
        aggregate1MKeys: ['SP500', 'GOLD'],
    },
    IN: {
        label: 'India',
        file: 'india.json',
        seriesInfo: INDIA_SERIES_INFO,
        expectedKeys: Object.keys(INDIA_SERIES_INFO),
        rateKeys: ['UNRATE', 'REPO'],
        aggregate1YKeys: ['CPI', 'GDP'],
        aggregate1MKeys: ['NIFTY50', 'GOLD_INR'],
        note: 'Non-FRED sources · CPI thru Dec 2025 (2012 base) · PLFS monthly from Apr 2025 · G-Sec yields unavailable keyless',
    },
};

const RANGES = ['1Y', '2Y', '5Y', '10Y', '15Y', '20Y', '30Y', '50Y', '100Y', 'MAX'];

function allEnabled(seriesInfo) {
    return Object.fromEntries(Object.keys(seriesInfo).map((key) => [key, true]));
}

export function Dashboard() {
    const [region, setRegion] = useState('US');
    const [activeByRegion, setActiveByRegion] = useState({
        US: allEnabled(US_SERIES_INFO),
        IN: allEnabled(INDIA_SERIES_INFO),
    });
    const [filterRange, setFilterRange] = useState('10Y');

    const regionConfig = REGIONS[region];
    const activeSeries = activeByRegion[region];
    const { timeline, loading, error } = useMacroData(filterRange, regionConfig);

    const toggleSeries = (key) => {
        setActiveByRegion(prev => ({
            ...prev,
            [region]: {
                ...prev[region],
                [key]: !prev[region][key],
            },
        }));
    };

    if (loading) {
        return (
            <div className="loading-state">
                <div className="spinner"></div>
                <p>Gathering Macroeconomic Data...</p>
            </div>
        );
    }

    if (error) {
        return (
            <div className="error-state glassmorphism">
                <h2>Data Fetch Error</h2>
                <p>{error}</p>
            </div>
        );
    }

    return (
        <div className="dashboard-container" style={{ maxWidth: '100%' }}>
            <div className="controls-ribbon glassmorphism" style={{ padding: '1.5rem', marginBottom: '2rem', display: 'flex', flexDirection: 'column', gap: '1rem' }}>
                <div style={{ display: 'flex', gap: '0.5rem', flexWrap: 'wrap', alignItems: 'center' }}>
                    <span style={{ fontWeight: 600, color: 'var(--text-muted)', minWidth: '70px' }}>Region:</span>
                    {Object.entries(REGIONS).map(([code, cfg]) => {
                        const isActive = region === code;
                        return (
                            <button
                                key={code}
                                onClick={() => setRegion(code)}
                                style={{
                                    background: isActive ? 'rgba(56, 189, 248, 0.2)' : 'rgba(255,255,255,0.05)',
                                    border: `1px solid ${isActive ? 'rgba(56, 189, 248, 0.8)' : 'rgba(255,255,255,0.1)'}`,
                                    color: isActive ? '#38bdf8' : 'var(--text-muted)',
                                    padding: '6px 16px',
                                    borderRadius: '20px',
                                    cursor: 'pointer',
                                    fontWeight: isActive ? 600 : 400,
                                    fontSize: '0.9rem',
                                    transition: 'all 0.2s ease',
                                }}
                                className="hover-lift"
                            >
                                {cfg.label}
                            </button>
                        );
                    })}
                    {regionConfig.note ? (
                        <span style={{ color: 'var(--text-muted)', fontSize: '0.8rem', marginLeft: '0.5rem' }}>
                            {regionConfig.note}
                        </span>
                    ) : null}
                </div>

                <div style={{ display: 'flex', gap: '1rem', flexWrap: 'wrap', alignItems: 'center' }}>
                    <span style={{ fontWeight: 600, color: 'var(--text-muted)', minWidth: '70px' }}>Metrics:</span>
                    {Object.entries(regionConfig.seriesInfo).map(([key, info]) => {
                        const isActive = activeSeries[key];
                        return (
                            <button
                                key={key}
                                onClick={() => toggleSeries(key)}
                                style={{
                                    background: isActive ? `${info.color}22` : 'rgba(255,255,255,0.05)',
                                    border: `1px solid ${isActive ? info.color : 'rgba(255,255,255,0.1)'}`,
                                    color: isActive ? info.color : 'var(--text-muted)',
                                    padding: '6px 14px',
                                    borderRadius: '20px',
                                    cursor: 'pointer',
                                    fontWeight: isActive ? 600 : 400,
                                    fontSize: '0.9rem',
                                    transition: 'all 0.2s ease',
                                }}
                                className="hover-lift"
                            >
                                {info.title}
                            </button>
                        );
                    })}
                </div>

                <div style={{ display: 'flex', gap: '0.5rem', flexWrap: 'wrap', alignItems: 'center' }}>
                    <span style={{ fontWeight: 600, color: 'var(--text-muted)', minWidth: '70px' }}>Range:</span>
                    {RANGES.map(range => {
                        const isActive = filterRange === range;
                        return (
                            <button
                                key={range}
                                onClick={() => setFilterRange(range)}
                                style={{
                                    background: isActive ? `rgba(56, 189, 248, 0.2)` : 'rgba(255,255,255,0.05)',
                                    border: `1px solid ${isActive ? 'rgba(56, 189, 248, 0.8)' : 'rgba(255,255,255,0.1)'}`,
                                    color: isActive ? '#38bdf8' : 'var(--text-muted)',
                                    padding: '4px 12px',
                                    borderRadius: '6px',
                                    cursor: 'pointer',
                                    fontWeight: isActive ? 600 : 400,
                                    fontSize: '0.85rem',
                                    transition: 'all 0.2s ease',
                                }}
                                className="hover-lift"
                            >
                                {range}
                            </button>
                        );
                    })}
                </div>
            </div>

            <main className="charts-grid-full">
                <TimelineChart
                    data={timeline}
                    activeSeries={activeSeries}
                    seriesInfo={regionConfig.seriesInfo}
                    filterRange={filterRange}
                />
            </main>
        </div>
    );
}
