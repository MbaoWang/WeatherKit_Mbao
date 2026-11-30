import { Console, fetch } from "@nsnanocat/util";
import AirQuality from "./AirQuality.mjs";
import providerNameToLogo from "../function/providerNameToLogo.mjs";

export default class MOENV {
    static Name = "MOENV";
    static Version = "1.0.0";

    /**
     * 判斷是否為臺灣地區（優先依據 WeatherKit country 代碼；若缺省則以經緯度範圍判斷）。
     * Determine whether a location belongs to Taiwan (prefer WeatherKit country code; fall back to Taiwan bounding boxes when missing).
     *
     * @param {string | null | undefined} country - ISO 3166-1 alpha-2 國家或地區代碼。
     * @param {number | string | null | undefined} latitude - 緯度。
     * @param {number | string | null | undefined} longitude - 經度。
     * @returns {boolean} 是否屬於臺灣地區。
     */
    static IsTaiwanLocation(country, latitude, longitude) {
        const normalizedCountry = String(country ?? "")
            .trim()
            .toUpperCase();
        if (normalizedCountry === "TW") return true;
        if (normalizedCountry) return false;

        const lat = Number(latitude);
        const lon = Number(longitude);
        if (!Number.isFinite(lat) || !Number.isFinite(lon)) return false;

        // 臺灣本島、澎湖、綠島、蘭嶼
        const inMainOrPenghu = lat >= 21.8 && lat <= 25.4 && lon >= 119.3 && lon <= 122.1;
        // 金門
        const inKinmen = lat >= 24.35 && lat <= 24.55 && lon >= 118.2 && lon <= 118.5;
        // 馬祖（連江縣）
        const inMatsu = lat >= 25.9 && lat <= 26.4 && lon >= 119.85 && lon <= 120.55;
        return inMainOrPenghu || inKinmen || inMatsu;
    }

    /**
     * 計算兩點之間的 Haversine 球面距離（公里）。
     * Compute great-circle Haversine distance in kilometers.
     */
    static #HaversineKm(lat1, lon1, lat2, lon2) {
        const R = 6371;
        const dLat = ((lat2 - lat1) * Math.PI) / 180;
        const dLon = ((lon2 - lon1) * Math.PI) / 180;
        const a = Math.sin(dLat / 2) ** 2 + Math.cos((lat1 * Math.PI) / 180) * Math.cos((lat2 * Math.PI) / 180) * Math.sin(dLon / 2) ** 2;
        return R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
    }

    /**
     * 計算臺灣時間（UTC+8）對應 airtw.moenv.gov.tw JSON 檔名的 YYYYMMDDHH 字串。
     * Compute the YYYYMMDDHH string in Asia/Taipei (UTC+8) used by airtw.moenv.gov.tw JSON endpoints.
     */
    static FormatTaipeiHour(timestampMs) {
        const taipeiDate = new Date(timestampMs + 8 * 60 * 60 * 1000);
        const year = taipeiDate.getUTCFullYear();
        const month = String(taipeiDate.getUTCMonth() + 1).padStart(2, "0");
        const day = String(taipeiDate.getUTCDate()).padStart(2, "0");
        const hour = String(taipeiDate.getUTCHours()).padStart(2, "0");
        return `${year}${month}${day}${hour}`;
    }

    /**
     * 將 airtw tw_time（YYYYMMDDHH）平移指定小時數。
     * Shift an airtw YYYYMMDDHH timestamp string by deltaHours.
     */
    static ShiftTaipeiHour(twTime, deltaHours) {
        const match = String(twTime ?? "").match(/^(\d{4})(\d{2})(\d{2})(\d{2})$/);
        if (!match) return "";
        const [, year, month, day, hour] = match;
        // 視為 UTC+8 時間，轉回 UTC 毫秒後再平移
        const utcMs = Date.UTC(Number(year), Number(month) - 1, Number(day), Number(hour)) - 8 * 60 * 60 * 1000;
        return MOENV.FormatTaipeiHour(utcMs + deltaHours * 60 * 60 * 1000);
    }

    /**
     * 將環境部臺灣時間字串（如 "2026/11/30 11:00" 或 "2026-11-30 06:00"）轉成 Unix 秒級時間戳。
     * Parse a MOENV Taipei time string into a Unix timestamp in seconds.
     */
    static ParseTaipeiTime(dateString) {
        const match = String(dateString ?? "")
            .trim()
            .match(/^(\d{4})[-/](\d{1,2})[-/](\d{1,2})\s+(\d{1,2}):(\d{2})(?::(\d{2}))?$/);
        if (!match) return undefined;
        const [, year, month, day, hour, minute, second = "0"] = match;
        const utcMs = Date.UTC(Number(year), Number(month) - 1, Number(day), Number(hour), Number(minute), Number(second)) - 8 * 60 * 60 * 1000;
        return Math.trunc(utcMs / 1000);
    }

    constructor(parameters, token = "") {
        this.Name = MOENV.Name;
        this.Version = MOENV.Version;
        Console.log(`🟧 ${this.Name} v${this.Version}`);
        this.token = String(token ?? "").trim();
        this.version = parameters.version;
        this.language = parameters.language;
        this.latitude = Number(parameters.latitude);
        this.longitude = Number(parameters.longitude);
        this.country = parameters.country;
        this.headers = {
            Accept: "application/json, text/javascript, */*; q=0.01",
            Referer: "https://airtw.moenv.gov.tw/CHT/Default.aspx",
        };
    }

    #cache = {
        site: null,
        twTime: null,
        current: null,
        yesterday: null,
    };

    #Config = {
        // airtw.moenv.gov.tw airlist JSON 的 POLLUTANT 欄位（對應官網 .allif li:nth-child(1..6)）
        AirListPollutantIndex: {
            1: "PM2_5",
            2: "PM10",
            3: "OZONE",
            4: "CO",
            5: "SO2",
            6: "NO2",
        },
        // data.moenv.gov.tw aqx_p_432 的 pollutant 欄位（支援中文與英文）
        OpenDataPollutantName: {
            細懸浮微粒: "PM2_5",
            "pm2.5": "PM2_5",
            pm25: "PM2_5",
            懸浮微粒: "PM10",
            pm10: "PM10",
            臭氧: "OZONE",
            臭氧八小時: "OZONE",
            o3: "OZONE",
            o3_8hr: "OZONE",
            一氧化碳: "CO",
            co: "CO",
            co_8hr: "CO",
            二氧化硫: "SO2",
            so2: "SO2",
            二氧化氮: "NO2",
            no2: "NO2",
        },
    };

    #ParseNumber(value) {
        if (value === null || value === undefined) return Number.NaN;
        const text = String(value).trim();
        if (!text || text === "-" || text === "--" || text === "ND" || text === "*") return Number.NaN;
        const parsed = Number.parseFloat(text);
        return Number.isFinite(parsed) && parsed >= 0 ? parsed : Number.NaN;
    }

    #PickFirstNumber(...values) {
        for (const value of values) {
            const parsed = this.#ParseNumber(value);
            if (Number.isFinite(parsed)) return parsed;
        }
        return Number.NaN;
    }

    #MapPrimaryPollutant(value, fromAirList = false) {
        const text = String(value ?? "").trim();
        if (!text) return "NOT_AVAILABLE";
        if (fromAirList) {
            return this.#Config.AirListPollutantIndex[text] || "NOT_AVAILABLE";
        }
        const normalized = text.toLowerCase();
        return this.#Config.OpenDataPollutantName[text] || this.#Config.OpenDataPollutantName[normalized] || "NOT_AVAILABLE";
    }

    #BuildPollutants({ pm25, pm10, o3, coPpm, so2, no2, no, nox }) {
        const { ugm3, ppb, ppm } = AirQuality.Config.Units.WeatherKit;
        const pollutants = [];

        if (Number.isFinite(pm25)) pollutants.push({ amount: pm25, pollutantType: "PM2_5", units: ugm3 });
        if (Number.isFinite(pm10)) pollutants.push({ amount: pm10, pollutantType: "PM10", units: ugm3 });
        if (Number.isFinite(o3)) pollutants.push({ amount: o3, pollutantType: "OZONE", units: ppb });
        if (Number.isFinite(coPpm)) {
            const coPpb = AirQuality.ConvertUnit(coPpm, ppm, ppb);
            if (Number.isFinite(coPpb) && coPpb >= 0) pollutants.push({ amount: coPpb, pollutantType: "CO", units: ppb });
        }
        if (Number.isFinite(so2)) pollutants.push({ amount: so2, pollutantType: "SO2", units: ppb });
        if (Number.isFinite(no2)) pollutants.push({ amount: no2, pollutantType: "NO2", units: ppb });
        if (Number.isFinite(no)) pollutants.push({ amount: no, pollutantType: "NO", units: ppb });
        if (Number.isFinite(nox)) pollutants.push({ amount: nox, pollutantType: "NOX", units: ppb });

        return pollutants;
    }

    #Metadata({ county, siteName, reportedTime, latitude, longitude, attributionUrl = "https://airtw.moenv.gov.tw/", temporarilyUnavailable = false } = {}) {
        const readTime = Math.trunc(Date.now() / 1000);
        const stationLabel = [county, siteName]
            .map(item => String(item ?? "").trim())
            .filter(Boolean)
            .join(" ");
        const providerName = stationLabel ? `環境部空氣品質監測網\n測站：${stationLabel}` : "環境部空氣品質監測網";
        const providerLogo = providerNameToLogo("MOENV", this.version);

        return {
            attributionUrl,
            expireTime: readTime + 60 * 60,
            language: this.language || "zh-Hant",
            latitude: Number.isFinite(latitude) ? latitude : this.latitude,
            longitude: Number.isFinite(longitude) ? longitude : this.longitude,
            ...(providerLogo ? { providerLogo } : {}),
            providerName,
            readTime,
            reportedTime: Number.isFinite(reportedTime) ? reportedTime : readTime,
            sourceType: "STATION",
            temporarilyUnavailable,
        };
    }

    #NormalizeRecord({ aqi, primaryPollutant, pollutants, county, siteName, reportedTime, latitude, longitude, attributionUrl }) {
        const scale = AirQuality.Config.Scales.EPA_NowCast;
        const numericIndex = Math.round(aqi);
        const categoryIndex = AirQuality.CategoryIndex(numericIndex, scale.categories);
        if (!Number.isFinite(numericIndex) || numericIndex < 0 || categoryIndex <= 0) {
            return {
                metadata: this.#Metadata({ county, siteName, reportedTime, latitude, longitude, attributionUrl, temporarilyUnavailable: true }),
                pollutants,
                previousDayComparison: AirQuality.Config.CompareCategoryIndexes.UNKNOWN,
            };
        }

        return {
            categoryIndex,
            index: numericIndex,
            isSignificant: categoryIndex >= scale.categories.significantIndex,
            metadata: this.#Metadata({ county, siteName, reportedTime, latitude, longitude, attributionUrl, temporarilyUnavailable: false }),
            pollutants,
            previousDayComparison: AirQuality.Config.CompareCategoryIndexes.UNKNOWN,
            primaryPollutant: primaryPollutant || "NOT_AVAILABLE",
            scale: AirQuality.ToWeatherKitScale(scale.weatherKitScale),
        };
    }

    /**
     * 從 airtw.moenv.gov.tw 查詢距離座標最近的官方測站。
     * Query the nearest MOENV monitoring station from airtw.moenv.gov.tw.
     */
    async #FetchNearestSite() {
        if (this.#cache.site) return this.#cache.site;
        const request = {
            url: "https://airtw.moenv.gov.tw/ajax.aspx",
            method: "POST",
            headers: {
                ...this.headers,
                "Content-Type": "application/x-www-form-urlencoded; charset=UTF-8",
            },
            body: `Target=neighbor_site&Lat=${encodeURIComponent(this.latitude)}&Lon=${encodeURIComponent(this.longitude)}`,
        };
        const response = await fetch(request);
        const body = JSON.parse(response?.body ?? "{}");
        const siteId = String(body?.SiteID ?? "").trim();
        if (!siteId) throw new Error(`MOENV neighbor_site returned empty SiteID: ${response?.body}`);
        this.#cache.site = {
            siteId,
            siteName: String(body?.SiteName ?? "").trim(),
            countyEng: String(body?.County_eng ?? "").trim(),
        };
        return this.#cache.site;
    }

    /**
     * 從 airtw.moenv.gov.tw 取得最新資料發布時段（tw_time）；失敗時依 UTC+8 本地推算。
     * Fetch the latest airtw publishing hour (tw_time), with a local UTC+8 fallback.
     */
    async #FetchSystemTime() {
        if (this.#cache.twTime) return this.#cache.twTime;
        try {
            const request = {
                url: "https://airtw.moenv.gov.tw/ajax.aspx",
                method: "POST",
                headers: {
                    ...this.headers,
                    "Content-Type": "application/x-www-form-urlencoded; charset=UTF-8",
                },
                body: "Target=system_time",
            };
            const response = await fetch(request);
            const body = JSON.parse(response?.body ?? "{}");
            const twTime = String(body?.tw_time ?? "").trim();
            if (/^\d{10}$/.test(twTime)) {
                this.#cache.twTime = twTime;
                return twTime;
            }
        } catch (error) {
            Console.warn("MOENV", `system_time fallback to local UTC+8: ${error}`);
        }
        // airtw 檔名時間較發布小時少 1 小時；整點前 7 分鐘尚未發布，多退 1 小時。
        const nowMs = Date.now();
        const taipeiMinute = new Date(nowMs + 8 * 60 * 60 * 1000).getUTCMinutes();
        const offsetHours = taipeiMinute < 10 ? -2 : -1;
        const fallbackTwTime = MOENV.FormatTaipeiHour(nowMs + offsetHours * 60 * 60 * 1000);
        this.#cache.twTime = fallbackTwTime;
        return fallbackTwTime;
    }

    /**
     * 抓取指定測站與時段的 airtw airlist JSON 並整理為平鋪物件。
     * Fetch an airtw airlist JSON file and flatten its single-key array entries.
     */
    async #FetchAirList(siteId, twTime) {
        const request = {
            url: `https://airtw.moenv.gov.tw/json/airlist/airlist_${encodeURIComponent(siteId)}_${encodeURIComponent(twTime)}.json`,
            method: "GET",
            headers: this.headers,
        };
        const response = await fetch(request);
        if (response?.ok === false) return null;
        const items = JSON.parse(response?.body ?? "null");
        if (!Array.isArray(items) || items.length === 0) return null;
        return Object.assign({}, ...items);
    }

    /**
     * 透過免金鑰的官方空氣品質監測網（airtw.moenv.gov.tw）取得即時空品資料。
     * Fetch real-time air quality data from the keyless official airtw.moenv.gov.tw endpoint.
     */
    async #CurrentFromAirTw() {
        const [site, twTime] = await Promise.all([this.#FetchNearestSite(), this.#FetchSystemTime()]);
        let record = await this.#FetchAirList(site.siteId, twTime);
        let usedTwTime = twTime;

        // 整點剛過可能尚未生成最新檔案，自動回退一小時重試。
        if (!record || !Number.isFinite(this.#ParseNumber(record.AQI))) {
            const previousHour = MOENV.ShiftTaipeiHour(twTime, -1);
            if (previousHour) {
                const retryRecord = await this.#FetchAirList(site.siteId, previousHour);
                if (retryRecord && Number.isFinite(this.#ParseNumber(retryRecord.AQI))) {
                    record = retryRecord;
                    usedTwTime = previousHour;
                    this.#cache.twTime = previousHour;
                }
            }
        }

        if (!record) return null;

        const aqi = this.#ParseNumber(record.AQI);
        const pollutants = this.#BuildPollutants({
            pm25: this.#PickFirstNumber(record.PM25_FIX, record.AVPM25),
            pm10: this.#PickFirstNumber(record.PM10_FIX, record.AVPM10),
            o3: this.#PickFirstNumber(record.O3_FIX, record.AVO3),
            coPpm: this.#PickFirstNumber(record.CO_FIX, record.AVCO),
            so2: this.#PickFirstNumber(record.SO2_FIX, record.AVSO2),
            no2: this.#ParseNumber(record.NO2_FIX),
        });

        Console.debug("MOENV", `airtw station=${record.county}${record.sitename} (#${site.siteId}), twTime=${usedTwTime}, AQI=${aqi}`);
        return this.#NormalizeRecord({
            aqi,
            primaryPollutant: this.#MapPrimaryPollutant(record.POLLUTANT, true),
            pollutants,
            county: record.county,
            siteName: record.sitename || site.siteName,
            reportedTime: MOENV.ParseTaipeiTime(record.date),
            latitude: this.latitude,
            longitude: this.longitude,
            attributionUrl: "https://airtw.moenv.gov.tw/",
        });
    }

    /**
     * 透過環境部環境資料開放平臺 Open Data API v2（AQX_P_432）取得即時空品資料。
     * Fetch real-time air quality data from MOENV Open Data API v2 (AQX_P_432) when an API key is provided.
     */
    async #CurrentFromOpenData() {
        const url = new URL("https://data.moenv.gov.tw/api/v2/aqx_p_432");
        url.searchParams.set("format", "json");
        url.searchParams.set("limit", "1000");
        url.searchParams.set("api_key", this.token);

        const response = await fetch({
            url: url.toString(),
            method: "GET",
            headers: { Accept: "application/json" },
        });
        if (response?.ok === false) throw new Error(`MOENV OpenData HTTP ${response.status}`);

        const body = JSON.parse(response?.body ?? "null");
        // 2026-01 起環境部 API 回傳頂層陣列；同步相容舊版 { records: [...] } 結構。
        const records = Array.isArray(body) ? body : Array.isArray(body?.records) ? body.records : [];
        if (records.length === 0) throw new Error("MOENV OpenData returned empty records");

        let nearestValid = null;
        let nearestValidDist = Number.POSITIVE_INFINITY;
        let nearestAny = null;
        let nearestAnyDist = Number.POSITIVE_INFINITY;

        for (const item of records) {
            const lat = Number.parseFloat(item?.latitude);
            const lon = Number.parseFloat(item?.longitude);
            if (!Number.isFinite(lat) || !Number.isFinite(lon)) continue;
            const dist = MOENV.#HaversineKm(this.latitude, this.longitude, lat, lon);
            if (dist < nearestAnyDist) {
                nearestAnyDist = dist;
                nearestAny = item;
            }
            if (Number.isFinite(this.#ParseNumber(item?.aqi)) && dist < nearestValidDist) {
                nearestValidDist = dist;
                nearestValid = item;
            }
        }

        const station = nearestValid ?? nearestAny;
        if (!station) throw new Error("MOENV OpenData found no station with valid coordinates");

        const aqi = this.#ParseNumber(station.aqi);
        const pollutants = this.#BuildPollutants({
            pm25: this.#PickFirstNumber(station["pm2.5"], station["pm2.5_avg"]),
            pm10: this.#PickFirstNumber(station.pm10, station.pm10_avg),
            o3: this.#PickFirstNumber(station.o3, station.o3_8hr),
            coPpm: this.#PickFirstNumber(station.co, station.co_8hr),
            so2: this.#PickFirstNumber(station.so2, station.so2_avg),
            no2: this.#ParseNumber(station.no2),
            no: this.#ParseNumber(station.no),
            nox: this.#ParseNumber(station.nox),
        });

        return this.#NormalizeRecord({
            aqi,
            primaryPollutant: this.#MapPrimaryPollutant(station.pollutant, false),
            pollutants,
            county: station.county,
            siteName: station.sitename,
            reportedTime: MOENV.ParseTaipeiTime(station.publishtime),
            latitude: Number.parseFloat(station.latitude),
            longitude: Number.parseFloat(station.longitude),
            attributionUrl: "https://airtw.moenv.gov.tw/",
        });
    }

    /**
     * 取得臺灣環境部官方即時空氣品質資料並轉換為 WeatherKit 格式。
     * Fetch official Taiwan MOENV real-time air quality data and normalize it for WeatherKit.
     */
    async CurrentAirQuality() {
        Console.info("☑️ MOENV.CurrentAirQuality");
        if (this.#cache.current) {
            Console.info("✅ MOENV.CurrentAirQuality (cached)");
            return this.#cache.current;
        }

        const failedAirQuality = {
            metadata: this.#Metadata({ temporarilyUnavailable: true }),
            pollutants: [],
            previousDayComparison: AirQuality.Config.CompareCategoryIndexes.UNKNOWN,
        };

        if (!MOENV.IsTaiwanLocation(this.country, this.latitude, this.longitude)) {
            Console.warn("MOENV.CurrentAirQuality", `Unsupported country/location: ${this.country} (${this.latitude}, ${this.longitude})`);
            return failedAirQuality;
        }

        try {
            // 若使用者提供環境部開放平臺 API Key，優先使用 AQX_P_432；否則（或失敗時）使用免金鑰的官方空氣品質監測網 airtw.moenv.gov.tw。
            if (this.token) {
                try {
                    const openDataResult = await this.#CurrentFromOpenData();
                    if (openDataResult?.metadata && !openDataResult.metadata.temporarilyUnavailable) {
                        this.#cache.current = openDataResult;
                        Console.info("✅ MOENV.CurrentAirQuality (OpenData)");
                        return openDataResult;
                    }
                } catch (error) {
                    Console.warn("MOENV.CurrentAirQuality", `OpenData failed, falling back to airtw: ${error}`);
                }
            }

            const airTwResult = await this.#CurrentFromAirTw();
            if (airTwResult?.metadata && !airTwResult.metadata.temporarilyUnavailable) {
                this.#cache.current = airTwResult;
                Console.info("✅ MOENV.CurrentAirQuality (airtw)");
                return airTwResult;
            }
        } catch (error) {
            Console.error("MOENV.CurrentAirQuality", `${error}`);
        }

        Console.info("✅ MOENV.CurrentAirQuality (unavailable)");
        return failedAirQuality;
    }

    /**
     * 取得昨日同時段臺灣環境部官方測站的空氣品質，用於計算昨日對比。
     * Fetch yesterday's air quality at the same hour from the same MOENV station for previous-day comparison.
     */
    async YesterdayAirQuality() {
        Console.info("☑️ MOENV.YesterdayAirQuality");
        if (this.#cache.yesterday) {
            Console.info("✅ MOENV.YesterdayAirQuality (cached)");
            return this.#cache.yesterday;
        }

        const failedAirQuality = {
            categoryIndex: -1,
            metadata: this.#Metadata({ temporarilyUnavailable: true }),
            pollutants: [],
            previousDayComparison: AirQuality.Config.CompareCategoryIndexes.UNKNOWN,
        };

        if (!MOENV.IsTaiwanLocation(this.country, this.latitude, this.longitude)) {
            Console.warn("MOENV.YesterdayAirQuality", `Unsupported country/location: ${this.country}`);
            return failedAirQuality;
        }

        try {
            const [site, twTime] = await Promise.all([this.#FetchNearestSite(), this.#FetchSystemTime()]);
            const yesterdayTwTime = MOENV.ShiftTaipeiHour(twTime, -24);
            if (!yesterdayTwTime) return failedAirQuality;

            const record = await this.#FetchAirList(site.siteId, yesterdayTwTime);
            if (!record) return failedAirQuality;

            const aqi = this.#ParseNumber(record.AQI);
            const pollutants = this.#BuildPollutants({
                pm25: this.#PickFirstNumber(record.PM25_FIX, record.AVPM25),
                pm10: this.#PickFirstNumber(record.PM10_FIX, record.AVPM10),
                o3: this.#PickFirstNumber(record.O3_FIX, record.AVO3),
                coPpm: this.#PickFirstNumber(record.CO_FIX, record.AVCO),
                so2: this.#PickFirstNumber(record.SO2_FIX, record.AVSO2),
                no2: this.#ParseNumber(record.NO2_FIX),
            });

            const result = this.#NormalizeRecord({
                aqi,
                primaryPollutant: this.#MapPrimaryPollutant(record.POLLUTANT, true),
                pollutants,
                county: record.county,
                siteName: record.sitename || site.siteName,
                reportedTime: MOENV.ParseTaipeiTime(record.date),
                latitude: this.latitude,
                longitude: this.longitude,
                attributionUrl: "https://airtw.moenv.gov.tw/",
            });

            if (result?.metadata && !result.metadata.temporarilyUnavailable) {
                this.#cache.yesterday = result;
                Console.info("✅ MOENV.YesterdayAirQuality");
                return result;
            }
        } catch (error) {
            Console.error("MOENV.YesterdayAirQuality", `${error}`);
        }

        Console.info("✅ MOENV.YesterdayAirQuality (unavailable)");
        return failedAirQuality;
    }
}
