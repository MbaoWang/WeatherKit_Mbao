import MOENV from "../class/MOENV.mjs";

const QWEATHER_AIR_QUALITY_COUNTRIES = new Set([
    "AD", "BE", "BG", "CA", "CN", "HR", "CZ", "DK", "FI", "FR", "DE", "GI", "GR",
    "HK", "HU", "IE", "JP", "KR", "LV", "LT", "MO", "MT", "NL", "MK", "NO", "PL",
    "PT", "RO", "RS", "SG", "SK", "SI", "ES", "SE", "CH", "TW", "TH", "GB", "US",
]);

/**
 * 解析自訂的地區→資料來源對照表（相容陣列、逗號/分號/換行字串與純物件）。
 * Parse custom region-to-provider mappings from array, delimited string, or plain object.
 *
 * @param {string | string[] | Record<string, string> | null | undefined} rawRegions
 * @returns {Record<string, string>}
 */
export function parseAutoRegions(rawRegions) {
    const result = {};
    if (!rawRegions) return result;

    if (typeof rawRegions === "object" && !Array.isArray(rawRegions)) {
        for (const [region, provider] of Object.entries(rawRegions)) {
            const normalizedRegion = String(region ?? "").trim().toUpperCase();
            const normalizedProvider = String(provider ?? "").trim();
            if (normalizedRegion && normalizedProvider) result[normalizedRegion] = normalizedProvider;
        }
        return result;
    }

    const entries = Array.isArray(rawRegions)
        ? rawRegions.flatMap(item => String(item ?? "").split(/[,;\n]/))
        : String(rawRegions).split(/[,;\n]/);

    for (const entry of entries) {
        const trimmed = entry.trim();
        if (!trimmed) continue;
        const separatorIndex = trimmed.search(/[:=]/);
        if (separatorIndex <= 0) continue;
        const region = trimmed.slice(0, separatorIndex).trim().toUpperCase();
        const provider = trimmed.slice(separatorIndex + 1).trim();
        if (region && provider) result[region] = provider;
    }
    return result;
}

/**
 * 將單一資料來源名稱展開為污染物、指數與昨日對比的預設策略。
 * Expand a provider token into pollutants, index, and comparison strategies.
 */
function expandRegionRule(ruleProvider, region) {
    const defaultPollutants = QWEATHER_AIR_QUALITY_COUNTRIES.has(region) ? "QWeather" : "ColorfulClouds";
    switch (ruleProvider) {
        case "MOENV":
            return {
                pollutantsProvider: "MOENV",
                indexProvider: "MOENV",
                comparisonProvider: "MOENV",
                forceReplace: true,
                keepNative: false,
            };
        case "WAQI":
            return {
                pollutantsProvider: defaultPollutants,
                indexProvider: "WAQI",
                comparisonProvider: "ColorfulCloudsUS",
                forceReplace: true,
                keepNative: false,
            };
        case "QWeather":
            return {
                pollutantsProvider: "QWeather",
                indexProvider: "QWeather",
                comparisonProvider: "QWeather",
                forceReplace: false,
                keepNative: false,
            };
        case "ColorfulClouds":
            return {
                pollutantsProvider: "ColorfulClouds",
                indexProvider: "Calculate",
                comparisonProvider: "ColorfulCloudsUS",
                forceReplace: false,
                keepNative: false,
            };
        case "ColorfulCloudsUS":
            return {
                pollutantsProvider: "ColorfulClouds",
                indexProvider: "ColorfulCloudsUS",
                comparisonProvider: "ColorfulCloudsUS",
                forceReplace: false,
                keepNative: false,
            };
        case "ColorfulCloudsCN":
            return {
                pollutantsProvider: "ColorfulClouds",
                indexProvider: "ColorfulCloudsCN",
                comparisonProvider: "ColorfulCloudsCN",
                forceReplace: false,
                keepNative: false,
            };
        case "Calculate":
            return {
                pollutantsProvider: defaultPollutants,
                indexProvider: "Calculate",
                comparisonProvider: "ColorfulCloudsUS",
                forceReplace: false,
                keepNative: false,
            };
        case "WeatherKit":
            return {
                pollutantsProvider: "WeatherKit",
                indexProvider: "WeatherKit",
                comparisonProvider: "WeatherKit",
                forceReplace: false,
                keepNative: true,
            };
        default:
            return null;
    }
}

/**
 * 依據地區與使用者設定自動解析空氣品質資料來源。
 * Automatically resolve air quality providers based on region and user settings.
 *
 * @param {{
 *   country?: string,
 *   latitude?: number | string,
 *   longitude?: number | string,
 *   Settings?: any,
 *   airQuality?: any
 * }} params
 * @returns {{
 *   region: string,
 *   pollutantsProvider: string,
 *   indexProvider: string,
 *   comparisonProvider: string,
 *   forceReplace: boolean,
 *   keepNative: boolean
 * }}
 */
export default function resolveAirQualityProvider({ country, latitude, longitude, Settings, airQuality } = {}) {
    const isTaiwan = MOENV.IsTaiwanLocation(country, latitude, longitude);
    const region = isTaiwan ? "TW" : String(country ?? "").trim().toUpperCase();

    const configuredPollutants = Settings?.AirQuality?.Current?.Pollutants?.Provider || "Auto";
    const configuredIndex = Settings?.AirQuality?.Current?.Index?.Provider || "Auto";
    const configuredComparison = Settings?.AirQuality?.Comparison?.Yesterday?.IndexProvider || "Auto";

    const customRegions = parseAutoRegions(Settings?.AirQuality?.Auto?.Regions);
    const customRuleName = customRegions[region] ?? customRegions["*"] ?? customRegions.DEFAULT;
    const customStrategy = customRuleName ? expandRegionRule(customRuleName, region) : null;

    // 內建預設的地區自動選擇規則：
    // - TW：優先使用環境部空氣品質監測網（MOENV）官方即時測站資料並替換 Apple/BreezoMeter
    // - CN：使用彩云天氣補齊污染物並以內建演算法計算（替換 HJ6332012）
    // - HK / MO：優先和風天氣補齊污染物，必要時依設定演算法計算
    // - 其他地區：預設保留 WeatherKit 原生當地標準；缺資料時依覆蓋範圍選擇和風天氣或 WAQI
    let defaultStrategy;
    if (customStrategy) {
        defaultStrategy = customStrategy;
    } else if (region === "TW") {
        defaultStrategy = expandRegionRule("MOENV", region);
    } else if (region === "CN") {
        defaultStrategy = expandRegionRule("ColorfulClouds", region);
    } else if (region === "HK" || region === "MO") {
        defaultStrategy = {
            pollutantsProvider: "QWeather",
            indexProvider: "Calculate",
            comparisonProvider: "ColorfulCloudsUS",
            forceReplace: false,
            keepNative: false,
        };
    } else {
        const weatherKitUnavailable = !airQuality || airQuality?.metadata?.temporarilyUnavailable || !Number.isFinite(airQuality?.index);
        const supportsQWeather = QWEATHER_AIR_QUALITY_COUNTRIES.has(region);
        defaultStrategy = {
            pollutantsProvider: supportsQWeather ? "QWeather" : "ColorfulClouds",
            indexProvider: weatherKitUnavailable ? (supportsQWeather ? "QWeather" : "WAQI") : "Calculate",
            comparisonProvider: "ColorfulCloudsUS",
            forceReplace: false,
            keepNative: false,
        };
    }

    const pollutantsProvider = configuredPollutants === "Auto" ? defaultStrategy.pollutantsProvider : configuredPollutants;
    const indexProvider = configuredIndex === "Auto" ? defaultStrategy.indexProvider : configuredIndex;
    const comparisonProvider = configuredComparison === "Auto" ? defaultStrategy.comparisonProvider : configuredComparison;

    // 當最終選擇 MOENV 且位於臺灣，或自訂 Auto.Regions 明確指定強制替換（如 MOENV / WAQI）時，主動替換 Apple 原始空品資料。
    const isExplicitMoenvInTaiwan = indexProvider === "MOENV" && isTaiwan;
    const forceReplace = isExplicitMoenvInTaiwan || (configuredIndex === "Auto" && Boolean(defaultStrategy.forceReplace));
    const keepNative = configuredIndex === "Auto" && configuredPollutants === "Auto" && Boolean(defaultStrategy.keepNative);

    return {
        region,
        pollutantsProvider,
        indexProvider,
        comparisonProvider,
        forceReplace,
        keepNative,
    };
}
