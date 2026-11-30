import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

globalThis.$environment = { "stash-version": "2.6.0" };
globalThis.$persistentStore = { read: () => null, write: () => true };
globalThis.$argument = { LogLevel: "OFF", Storage: "database" };

let httpHandler = () => {
    throw new Error("unexpected http request");
};

globalThis.$httpClient = {
    get(request, callback) {
        httpHandler("GET", request, callback);
    },
    post(request, callback) {
        httpHandler("POST", request, callback);
    },
};

const [{ default: MOENV }, { default: resolveAirQualityProvider, parseAutoRegions }, { Console }] = await Promise.all([
    import("../src/class/MOENV.mjs"),
    import("../src/function/resolveAirQualityProvider.mjs"),
    import("@nsnanocat/util"),
]);
Console.logLevel = "OFF";

test("MOENV.IsTaiwanLocation respects explicit country codes and falls back to bounding boxes when missing", () => {
    assert.equal(MOENV.IsTaiwanLocation("TW", 25.033, 121.565), true);
    assert.equal(MOENV.IsTaiwanLocation("tw", 22.627, 120.301), true);
    // Xiamen (CN) is right next to Kinmen, so explicit CN must NOT be treated as TW
    assert.equal(MOENV.IsTaiwanLocation("CN", 24.48, 118.08), false);
    assert.equal(MOENV.IsTaiwanLocation("JP", 35.68, 139.76), false);

    // Missing country falls back to Taiwan main island / Penghu / Kinmen / Matsu boxes
    assert.equal(MOENV.IsTaiwanLocation(undefined, 25.033, 121.565), true);
    assert.equal(MOENV.IsTaiwanLocation("", 24.432, 118.312), true); // Kinmen
    assert.equal(MOENV.IsTaiwanLocation("", 26.153, 119.952), true); // Matsu
    assert.equal(MOENV.IsTaiwanLocation("", 35.68, 139.76), false); // Tokyo
});

test("MOENV time helpers format, shift, and parse Asia/Taipei timestamps accurately", () => {
    assert.equal(MOENV.ShiftTaipeiHour("2026113000", -1), "2026112923");
    assert.equal(MOENV.ShiftTaipeiHour("2026113010", -24), "2026112910");
    assert.equal(MOENV.ParseTaipeiTime("2026/11/30 11:00"), Math.trunc(Date.UTC(2026, 10, 30, 3, 0, 0) / 1000));
    assert.equal(MOENV.ParseTaipeiTime("2026-11-30 06:00"), Math.trunc(Date.UTC(2026, 10, 29, 22, 0, 0) / 1000));
});

test("MOENV keyless airtw flow fetches nearest station, parses pollutants/units, and supports yesterday comparison", async () => {
    const requests = [];
    httpHandler = (method, request, callback) => {
        requests.push({ method, url: request.url, body: request.body });
        if (method === "POST" && request.url === "https://airtw.moenv.gov.tw/ajax.aspx") {
            if (request.body.includes("Target=neighbor_site")) {
                return callback(null, { headers: {}, status: 200 }, JSON.stringify({ SiteID: 29, SiteName: "松山", County_eng: "Taipei" }));
            }
            if (request.body.includes("Target=system_time")) {
                return callback(null, { headers: {}, status: 200 }, JSON.stringify({ tw_time: "2026113010", tw_post_time: "2026/11/30 10:00:00", now_time: "2026/11/30 11:20:00" }));
            }
        }
        if (method === "GET" && request.url.endsWith("airlist_29_2026113010.json")) {
            return callback(
                null,
                { headers: {}, status: 200 },
                JSON.stringify([
                    { date: "2026/11/30 11:00" },
                    { county: "臺北市" },
                    { sitename: "松山" },
                    { sitetype: "一般站" },
                    { AQI: "55" },
                    { AVPM25: "11.1" },
                    { PM25_FIX: "10" },
                    { AVPM10: "35" },
                    { PM10_FIX: "36" },
                    { AVO3: "19" },
                    { O3_FIX: "36" },
                    { AVCO: "0.30" },
                    { CO_FIX: "0.22" },
                    { SO2_FIX: "2.8" },
                    { NO2_FIX: "9" },
                    { POLLUTANT: "2" },
                    { AVSO2: "1" },
                ]),
            );
        }
        if (method === "GET" && request.url.endsWith("airlist_29_2026112910.json")) {
            return callback(
                null,
                { headers: {}, status: 200 },
                JSON.stringify([
                    { date: "2026/11/29 11:00" },
                    { county: "臺北市" },
                    { sitename: "松山" },
                    { AQI: "112" },
                    { PM25_FIX: "40" },
                    { POLLUTANT: "1" },
                ]),
            );
        }
        callback(null, { headers: {}, status: 404 }, "");
    };

    const moenv = new MOENV({ country: "TW", language: "zh-Hant", latitude: 25.033, longitude: 121.565, version: "v2" });
    const current = await moenv.CurrentAirQuality();

    assert.equal(current.metadata.temporarilyUnavailable, false);
    assert.equal(current.metadata.providerName, "環境部空氣品質監測網\n測站：臺北市 松山");
    assert.equal(current.metadata.attributionUrl, "https://airtw.moenv.gov.tw/");
    assert.equal(current.metadata.sourceType, "STATION");
    assert.equal(current.index, 55);
    assert.equal(current.categoryIndex, 2);
    assert.equal(current.isSignificant, false);
    assert.equal(current.primaryPollutant, "PM10");
    assert.equal(current.scale, "EPA_NowCast");

    const byType = Object.fromEntries(current.pollutants.map(p => [p.pollutantType, p]));
    assert.deepEqual(byType.PM2_5, { amount: 10, pollutantType: "PM2_5", units: "MICROGRAMS_PER_CUBIC_METER" });
    assert.deepEqual(byType.PM10, { amount: 36, pollutantType: "PM10", units: "MICROGRAMS_PER_CUBIC_METER" });
    assert.deepEqual(byType.OZONE, { amount: 36, pollutantType: "OZONE", units: "PARTS_PER_BILLION" });
    assert.deepEqual(byType.CO, { amount: 220, pollutantType: "CO", units: "PARTS_PER_BILLION" });
    assert.deepEqual(byType.SO2, { amount: 2.8, pollutantType: "SO2", units: "PARTS_PER_BILLION" });
    assert.deepEqual(byType.NO2, { amount: 9, pollutantType: "NO2", units: "PARTS_PER_BILLION" });

    const yesterday = await moenv.YesterdayAirQuality();
    assert.equal(yesterday.metadata.temporarilyUnavailable, false);
    assert.equal(yesterday.index, 112);
    assert.equal(yesterday.categoryIndex, 3);
    assert.equal(yesterday.primaryPollutant, "PM2_5");
    // Station & system_time should be cached, so total requests = 2 POST + 2 GET = 4
    assert.equal(requests.length, 4);
});

test("MOENV airtw automatically retries previous hour when latest hour JSON is not yet published", async () => {
    httpHandler = (method, request, callback) => {
        if (method === "POST" && request.body.includes("Target=neighbor_site")) {
            return callback(null, { headers: {}, status: 200 }, JSON.stringify({ SiteID: 1, SiteName: "二林", County_eng: "Changhua" }));
        }
        if (method === "POST" && request.body.includes("Target=system_time")) {
            return callback(null, { headers: {}, status: 200 }, JSON.stringify({ tw_time: "2026113011" }));
        }
        if (method === "GET" && request.url.endsWith("airlist_1_2026113011.json")) {
            return callback(null, { headers: {}, status: 404 }, "");
        }
        if (method === "GET" && request.url.endsWith("airlist_1_2026113010.json")) {
            return callback(
                null,
                { headers: {}, status: 200 },
                JSON.stringify([
                    { date: "2026/11/30 11:00" },
                    { county: "彰化縣" },
                    { sitename: "二林" },
                    { AQI: "113" },
                    { PM25_FIX: "-" },
                    { AVPM25: "35.3" },
                    { POLLUTANT: "1" },
                ]),
            );
        }
        callback(null, { headers: {}, status: 404 }, "");
    };

    const moenv = new MOENV({ country: "TW", language: "zh-Hant", latitude: 23.92, longitude: 120.41, version: "v2" });
    const current = await moenv.CurrentAirQuality();

    assert.equal(current.metadata.temporarilyUnavailable, false);
    assert.equal(current.index, 113);
    assert.equal(current.categoryIndex, 3);
    assert.equal(current.isSignificant, true);
    assert.equal(current.primaryPollutant, "PM2_5");
    // PM25_FIX was "-", so it should fall back to AVPM25 = 35.3
    assert.deepEqual(current.pollutants, [{ amount: 35.3, pollutantType: "PM2_5", units: "MICROGRAMS_PER_CUBIC_METER" }]);
});

test("MOENV Open Data API supports 2026 top-level array format and picks nearest valid station", async () => {
    httpHandler = (method, request, callback) => {
        assert.equal(method, "GET");
        assert.match(request.url, /data\.moenv\.gov\.tw\/api\/v2\/aqx_p_432/);
        assert.match(request.url, /api_key=test-moenv-key/);
        callback(
            null,
            { headers: {}, status: 200 },
            JSON.stringify([
                {
                    sitename: "左營",
                    county: "高雄市",
                    aqi: "68",
                    pollutant: "細懸浮微粒",
                    "pm2.5": "20",
                    pm10: "40",
                    o3: "27.9",
                    co: "0.26",
                    so2: "1.4",
                    no2: "10.4",
                    publishtime: "2026-11-30 06:00",
                    longitude: "120.292917",
                    latitude: "22.674861",
                },
                {
                    sitename: "松山",
                    county: "臺北市",
                    aqi: "45",
                    pollutant: "",
                    "pm2.5": "10",
                    pm10: "23",
                    o3: "20.3",
                    co: "0.18",
                    so2: "1.6",
                    no2: "8.9",
                    publishtime: "2026-11-30 06:00",
                    longitude: "121.578611",
                    latitude: "25.05",
                },
            ]),
        );
    };

    const moenv = new MOENV({ country: "TW", language: "zh-Hant", latitude: 25.033, longitude: 121.565, version: "v2" }, "test-moenv-key");
    const current = await moenv.CurrentAirQuality();

    assert.equal(current.metadata.temporarilyUnavailable, false);
    assert.equal(current.metadata.providerName, "環境部空氣品質監測網\n測站：臺北市 松山");
    assert.equal(current.index, 45);
    assert.equal(current.categoryIndex, 1);
    assert.equal(current.primaryPollutant, "NOT_AVAILABLE");
});

test("MOENV Open Data API falls back to keyless airtw when API key fails", async () => {
    httpHandler = (method, request, callback) => {
        if (request.url.includes("data.moenv.gov.tw")) {
            return callback(null, { headers: {}, status: 200 }, "api_key 不存在。");
        }
        if (method === "POST" && request.body.includes("Target=neighbor_site")) {
            return callback(null, { headers: {}, status: 200 }, JSON.stringify({ SiteID: 35, SiteName: "前金", County_eng: "Kaohsiung" }));
        }
        if (method === "POST" && request.body.includes("Target=system_time")) {
            return callback(null, { headers: {}, status: 200 }, JSON.stringify({ tw_time: "2026113010" }));
        }
        if (method === "GET" && request.url.endsWith("airlist_35_2026113010.json")) {
            return callback(null, { headers: {}, status: 200 }, JSON.stringify([{ date: "2026/11/30 11:00" }, { county: "高雄市" }, { sitename: "前金" }, { AQI: "67" }, { POLLUTANT: "2" }]));
        }
        callback(null, { headers: {}, status: 404 }, "");
    };

    const moenv = new MOENV({ country: "TW", language: "zh-Hant", latitude: 22.627, longitude: 120.301, version: "v2" }, "invalid-key");
    const current = await moenv.CurrentAirQuality();

    assert.equal(current.metadata.temporarilyUnavailable, false);
    assert.equal(current.metadata.providerName, "環境部空氣品質監測網\n測站：高雄市 前金");
    assert.equal(current.index, 67);
});

test("parseAutoRegions handles delimited strings, arrays (getStorage split), and plain objects", () => {
    assert.deepEqual(parseAutoRegions("TW:MOENV,CN:ColorfulClouds,JP:WAQI"), {
        TW: "MOENV",
        CN: "ColorfulClouds",
        JP: "WAQI",
    });
    assert.deepEqual(parseAutoRegions(["TW:MOENV", "HK:QWeather", "US=WeatherKit"]), {
        TW: "MOENV",
        HK: "QWeather",
        US: "WeatherKit",
    });
    assert.deepEqual(parseAutoRegions({ tw: "MOENV", "*": "WeatherKit" }), {
        TW: "MOENV",
        "*": "WeatherKit",
    });
});

test("resolveAirQualityProvider automatically selects MOENV for Taiwan and appropriate providers for other regions", () => {
    const autoSettings = {
        AirQuality: {
            Auto: { Regions: ["TW:MOENV", "CN:ColorfulClouds", "HK:QWeather", "MO:QWeather"] },
            Current: { Pollutants: { Provider: "Auto" }, Index: { Provider: "Auto" } },
            Comparison: { Yesterday: { IndexProvider: "Auto" } },
        },
    };

    // Taiwan -> official MOENV with full replacement
    const tw = resolveAirQualityProvider({ country: "TW", latitude: 25.033, longitude: 121.565, Settings: autoSettings });
    assert.equal(tw.region, "TW");
    assert.equal(tw.pollutantsProvider, "MOENV");
    assert.equal(tw.indexProvider, "MOENV");
    assert.equal(tw.comparisonProvider, "MOENV");
    assert.equal(tw.forceReplace, true);

    // Missing country + Taipei coordinates -> auto-detected as TW -> MOENV
    const twByCoords = resolveAirQualityProvider({ country: undefined, latitude: 25.033, longitude: 121.565, Settings: autoSettings });
    assert.equal(twByCoords.region, "TW");
    assert.equal(twByCoords.indexProvider, "MOENV");
    assert.equal(twByCoords.forceReplace, true);

    // China -> ColorfulClouds pollutants + Calculate index (non-forceReplace, relies on Index.Replace)
    const cn = resolveAirQualityProvider({ country: "CN", latitude: 31.23, longitude: 121.47, Settings: autoSettings });
    assert.equal(cn.region, "CN");
    assert.equal(cn.pollutantsProvider, "ColorfulClouds");
    assert.equal(cn.indexProvider, "Calculate");
    assert.equal(cn.forceReplace, false);

    // Hong Kong -> QWeather
    const hk = resolveAirQualityProvider({ country: "HK", latitude: 22.32, longitude: 114.17, Settings: autoSettings });
    assert.equal(hk.region, "HK");
    assert.equal(hk.pollutantsProvider, "QWeather");
    assert.equal(hk.indexProvider, "QWeather");

    // Japan with valid WeatherKit data -> keeps native unless scale is in Index.Replace
    const jp = resolveAirQualityProvider({
        country: "JP",
        latitude: 35.68,
        longitude: 139.76,
        Settings: autoSettings,
        airQuality: { index: 32, metadata: { temporarilyUnavailable: false } },
    });
    assert.equal(jp.region, "JP");
    assert.equal(jp.pollutantsProvider, "QWeather");
    assert.equal(jp.forceReplace, false);

    // Custom override: US:WeatherKit keeps native, JP:WAQI forces WAQI
    const customSettings = {
        AirQuality: {
            Auto: { Regions: "TW:MOENV,US:WeatherKit,JP:WAQI" },
            Current: { Pollutants: { Provider: "Auto" }, Index: { Provider: "Auto" } },
            Comparison: { Yesterday: { IndexProvider: "Auto" } },
        },
    };
    const usNative = resolveAirQualityProvider({ country: "US", latitude: 37.77, longitude: -122.41, Settings: customSettings });
    assert.equal(usNative.keepNative, true);
    const jpWaqi = resolveAirQualityProvider({ country: "JP", latitude: 35.68, longitude: 139.76, Settings: customSettings });
    assert.equal(jpWaqi.indexProvider, "WAQI");
    assert.equal(jpWaqi.forceReplace, true);
});

test("InjectAirQuality replaces Taiwan BreezoMeter data with official MOENV and strips stale logo", async () => {
    const { InjectAirQuality } = await import("../src/process/Response.mjs");
    const Settings = {
        AirQuality: {
            Auto: { Regions: ["TW:MOENV", "CN:ColorfulClouds", "HK:QWeather", "MO:QWeather"] },
            Current: {
                Pollutants: { Provider: "Auto", Units: { Replace: [], Mode: "Scale" } },
                Index: { Replace: ["HJ6332012"], Provider: "Auto", ForceCNPrimaryPollutants: true },
            },
            Comparison: { ReplaceWhenCurrentChange: false, Yesterday: { PollutantsProvider: "QWeather", IndexProvider: "Auto" } },
            Calculate: { Algorithm: "EU_EAQI", AllowOverRange: true },
        },
    };

    const breezoMeterOriginal = {
        categoryIndex: 1,
        index: 38,
        isSignificant: false,
        metadata: {
            attributionUrl: "https://www.breezometer.com/",
            providerLogo: "https://weatherkit.apple.com/assets/v2/BreezoMeter.png",
            providerName: "BreezoMeter",
            temporarilyUnavailable: false,
        },
        pollutants: [{ amount: 8, pollutantType: "PM2_5", units: "MICROGRAMS_PER_CUBIC_METER" }],
        previousDayComparison: "SAME",
        primaryPollutant: "PM2_5",
        scale: "EPA_NowCast",
    };

    const enviroments = {
        country: "TW",
        latitude: 25.033,
        longitude: 121.565,
        moenv: {
            async CurrentAirQuality() {
                return {
                    categoryIndex: 2,
                    index: 55,
                    isSignificant: false,
                    metadata: {
                        attributionUrl: "https://airtw.moenv.gov.tw/",
                        providerName: "環境部空氣品質監測網\n測站：臺北市 松山",
                        sourceType: "STATION",
                        temporarilyUnavailable: false,
                    },
                    pollutants: [
                        { amount: 10, pollutantType: "PM2_5", units: "MICROGRAMS_PER_CUBIC_METER" },
                        { amount: 36, pollutantType: "PM10", units: "MICROGRAMS_PER_CUBIC_METER" },
                    ],
                    previousDayComparison: "UNKNOWN",
                    primaryPollutant: "PM10",
                    scale: "EPA_NowCast",
                };
            },
            async YesterdayAirQuality() {
                return {
                    categoryIndex: 3,
                    index: 112,
                    metadata: { providerName: "環境部空氣品質監測網\n測站：臺北市 松山", temporarilyUnavailable: false },
                };
            },
        },
    };

    const result = await InjectAirQuality(breezoMeterOriginal, Settings, {}, enviroments);
    assert.equal(result.index, 55);
    assert.equal(result.categoryIndex, 2);
    assert.equal(result.primaryPollutant, "PM10");
    assert.equal(result.scale, "EPA_NowCast");
    assert.equal(result.metadata.providerName, "環境部空氣品質監測網\n測站：臺北市 松山");
    assert.equal(result.metadata.attributionUrl, "https://airtw.moenv.gov.tw/");
    assert.equal(result.metadata.providerLogo, undefined);
    assert.equal(result.previousDayComparison, "BETTER");
    assert.equal(result.pollutants.length, 2);
});

test("InjectAirQuality safely falls back to original WeatherKit data when MOENV is temporarily unavailable", async () => {
    const { InjectAirQuality } = await import("../src/process/Response.mjs");
    const Settings = {
        AirQuality: {
            Auto: { Regions: "TW:MOENV" },
            Current: {
                Pollutants: { Provider: "Auto", Units: { Replace: [], Mode: "Scale" } },
                Index: { Replace: ["HJ6332012"], Provider: "Auto", ForceCNPrimaryPollutants: true },
            },
            Comparison: { ReplaceWhenCurrentChange: false, Yesterday: { PollutantsProvider: "QWeather", IndexProvider: "Auto" } },
            Calculate: { Algorithm: "EU_EAQI", AllowOverRange: true },
        },
    };

    const breezoMeterOriginal = {
        categoryIndex: 1,
        index: 38,
        isSignificant: false,
        metadata: { providerName: "BreezoMeter", temporarilyUnavailable: false },
        pollutants: [{ amount: 8, pollutantType: "PM2_5", units: "MICROGRAMS_PER_CUBIC_METER" }],
        previousDayComparison: "SAME",
        primaryPollutant: "PM2_5",
        scale: "EPA_NowCast",
    };

    const enviroments = {
        country: "TW",
        latitude: 25.033,
        longitude: 121.565,
        moenv: {
            async CurrentAirQuality() {
                return { metadata: { providerName: "環境部空氣品質監測網", temporarilyUnavailable: true }, pollutants: [] };
            },
        },
    };

    const result = await InjectAirQuality(breezoMeterOriginal, Settings, {}, enviroments);
    assert.equal(result.index, 38);
    assert.equal(result.metadata.providerName, "BreezoMeter");
    assert.equal(result.previousDayComparison, "SAME");
});

test("Stash override and template point to MbaoWang/WeatherKit_Mbao with Auto region defaults", async () => {
    const [stashOverride, stashTemplate] = await Promise.all([
        readFile(new URL("../stash/WeatherKit.Stash.stoverride", import.meta.url), "utf8"),
        readFile(new URL("../template/stash.handlebars", import.meta.url), "utf8"),
    ]);

    for (const content of [stashOverride, stashTemplate]) {
        assert.match(content, /github\.com\/MbaoWang\/WeatherKit_Mbao\/releases/);
        assert.match(content, /AirQuality\.Current\.Index\.Provider=Auto/);
        assert.match(content, /AirQuality\.Auto\.Regions=TW:MOENV/);
        assert.match(content, /binary-mode: true/);
    }
});
