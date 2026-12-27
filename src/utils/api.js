export const FRED_SERIES = {
    GDP: 'GDPC1',
    UNRATE: 'UNRATE',
    CPI: 'CPIAUCSL',
    FEDFUNDS: 'FEDFUNDS',
    DGS1: 'DGS1',
    DGS2: 'DGS2',
    DGS5: 'DGS5',
    DGS10: 'DGS10',
    DGS30: 'DGS30',
};

export class ApiError extends Error {
    constructor(message, status, type) {
        super(message);
        this.status = status;
        this.type = type;
        this.name = 'ApiError';
    }
}

export class SchemaError extends ApiError {
    constructor(message) {
        super(message, null, 'SCHEMA_VALIDATION');
        this.name = 'SchemaError';
    }
}

const cachedBundles = new Map();

/** @internal test helper */
export function clearMacroBundleCache() {
    cachedBundles.clear();
}

export async function loadMacroBundle(file = 'macro.json') {
    if (cachedBundles.has(file)) return cachedBundles.get(file);

    const base = import.meta.env.BASE_URL || '/';
    const url = `${base}data/${file}?_cb=${Date.now()}`;
    console.log(`[ApiClient] Loading ${file}...`);

    const response = await fetch(url);
    if (!response.ok) {
        throw new ApiError(`Failed to load macro data (${response.status})`, response.status, 'NETWORK');
    }

    const contentType = response.headers.get('content-type') || '';
    if (contentType.includes('text/html')) {
        throw new ApiError(`${file} missing from deploy (got HTML). Run npm run data before build.`, response.status, 'MISSING_DATA');
    }

    const json = await response.json();
    if (!json?.series || typeof json.series !== 'object') {
        throw new SchemaError(`Malformed ${file}`);
    }

    cachedBundles.set(file, json);
    console.log(`[ApiClient] Bundle ${file} from ${json.generatedAt || 'unknown'}; series=${Object.keys(json.series).join(',')}`);
    return json;
}
