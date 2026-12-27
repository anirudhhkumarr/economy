import { useState } from 'react';
import { useMacroData } from '../hooks/useMacroData';
import { TimelineChart } from './TimelineChart';

const US_SERIES_INFO = {
    SP500: { title: 'S&P 500 (1M Return)', color: '#10b981', yAxisID: 'y1' },
    UNRATE: { title: 'Unemployment Rate', color: '#f43f5e', yAxisID: 'y' },
    CPI: { title: 'Inflation Rate (YoY)', color: '#f59e0b', yAxisID: 'y' },
    GOLD: { title: 'Gold (1M Return)', color: '#eab308', yAxisID: 'y1' },
    GDP: { title: 'Real GDP Growth (YoY)', color: '#3b82f6', yAxisID: 'y' },
    FEDFUNDS: { title: 'Fed Funds Rate', color: '#8b5cf6', yAxisID: 'y' },
    DGS1: { title: '1Y Treasury', color: '#06b6d4', yAxisID: 'y' },
    DGS2: { title: '2Y Treasury', color: '#d946ef', yAxisID: 'y' },
    DGS5: { title: '5Y Treasury', color: '#14b8a6', yAxisID: 'y' },
    DGS10: { title: '10Y Treasury', color: '#0ea5e9', yAxisID: 'y' },
    DGS30: { title: '30Y Treasury', color: '#6366f1', yAxisID: 'y' },
};

const INDIA_SERIES_INFO = {
    NIFTY50: { title: 'Nifty 50 (1M Return)', color: '#10b981', yAxisID: 'y1' },
    GOLD_INR: { title: 'Gold INR (1M Return)', color: '#eab308', yAxisID: 'y1' },
    UNRATE: { title: 'Unemployment Rate (PLFS)', color: '#f43f5e', yAxisID: 'y' },
    CPI: { title: 'Inflation Rate (YoY)', color: '#f59e0b', yAxisID: 'y' },
    GDP: { title: 'Real GDP Growth (YoY)', color: '#3b82f6', yAxisID: 'y' },
    REPO: { title: 'RBI Repo Rate', color: '#8b5cf6', yAxisID: 'y' },
    GSEC10: { title: '10Y G-Sec Yield', color: '#0ea5e9', yAxisID: 'y' },
};

const REGIONS = {
    US: {
        label: 'US',
        file: 'macro.json',
        seriesInfo: US_SERIES_INFO,
        expectedKeys: Object.keys(US_SERIES_INFO),
        rateKeys: ['UNRATE', 'FEDFUNDS', 'DGS1', 'DGS2', 'DGS5', 'DGS10', 'DGS30'],
        aggregate1YKeys: ['CPI', 'GDP'],
        aggregate1MKeys: ['SP500', 'GOLD'],
    },
    IN: {
        label: 'India',
        file: 'india.json',
        seriesInfo: INDIA_SERIES_INFO,
        expectedKeys: Object.keys(INDIA_SERIES_INFO),
        rateKeys: ['UNRATE', 'REPO', 'GSEC10'],
        aggregate1YKeys: ['CPI', 'GDP'],
        aggregate1MKeys: ['NIFTY50', 'GOLD_INR'],
    },
};

const RANGES = ['1Y', '2Y', '5Y', '10Y', '15Y', '20Y', '30Y', '50Y', '100Y', 'MAX'];

function allEnabled(seriesInfo) {
    return Object.fromEntries(Object.keys(seriesInfo).map((key) => [key, true]));
}

function pillStyle(isActive, { bg, border, color, padding, radius, fontSize }) {
    return {
        background: isActive ? bg : 'rgba(255,255,255,0.05)',
        border: `1px solid ${isActive ? border : 'rgba(255,255,255,0.1)'}`,
        color: isActive ? color : 'var(--text-muted)',
        padding,
        borderRadius: radius,
        cursor: 'pointer',
        fontWeight: isActive ? 600 : 400,
        fontSize,
        transition: 'all 0.2s ease',
    };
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
                    {Object.entries(REGIONS).map(([code, cfg]) => (
                        <button
                            key={code}
                            onClick={() => setRegion(code)}
                            style={pillStyle(region === code, {
                                bg: 'rgba(56, 189, 248, 0.2)',
                                border: 'rgba(56, 189, 248, 0.8)',
                                color: '#38bdf8',
                                padding: '6px 16px',
                                radius: '20px',
                                fontSize: '0.9rem',
                            })}
                            className="hover-lift"
                        >
                            {cfg.label}
                        </button>
                    ))}
                </div>

                <div style={{ display: 'flex', gap: '1rem', flexWrap: 'wrap', alignItems: 'center' }}>
                    <span style={{ fontWeight: 600, color: 'var(--text-muted)', minWidth: '70px' }}>Metrics:</span>
                    {Object.entries(regionConfig.seriesInfo).map(([key, info]) => (
                        <button
                            key={key}
                            onClick={() => toggleSeries(key)}
                            style={pillStyle(activeSeries[key], {
                                bg: `${info.color}22`,
                                border: info.color,
                                color: info.color,
                                padding: '6px 14px',
                                radius: '20px',
                                fontSize: '0.9rem',
                            })}
                            className="hover-lift"
                        >
                            {info.title}
                        </button>
                    ))}
                </div>

                <div style={{ display: 'flex', gap: '0.5rem', flexWrap: 'wrap', alignItems: 'center' }}>
                    <span style={{ fontWeight: 600, color: 'var(--text-muted)', minWidth: '70px' }}>Range:</span>
                    {RANGES.map(range => (
                        <button
                            key={range}
                            onClick={() => setFilterRange(range)}
                            style={pillStyle(filterRange === range, {
                                bg: 'rgba(56, 189, 248, 0.2)',
                                border: 'rgba(56, 189, 248, 0.8)',
                                color: '#38bdf8',
                                padding: '4px 12px',
                                radius: '6px',
                                fontSize: '0.85rem',
                            })}
                            className="hover-lift"
                        >
                            {range}
                        </button>
                    ))}
                </div>
            </div>

            <main>
                <TimelineChart
                    data={timeline}
                    activeSeries={activeSeries}
                    seriesInfo={regionConfig.seriesInfo}
                />
            </main>
        </div>
    );
}
