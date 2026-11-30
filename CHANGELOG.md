### 🆕 New Features
  * 新增臺灣環境部官方「空氣品質監測網」（`airtw.moenv.gov.tw`）直連資料來源 [`MOENV`](https://github.com/MbaoWang/WeatherKit_Mbao/blob/main/src/class/MOENV.mjs)：免 API Key 即可自動依座標配對最近官方測站，提供即時 AQI、主要指標污染物、六項污染物濃度與昨日同時段對比；亦支援選填 `API.MOENV.Token` 介接 `data.moenv.gov.tw` 開放資料平臺（`AQX_P_432`）。
  * 新增依地區自動選擇空氣品質資料來源（`Auto` 模式）：臺灣（`TW`）自動切換環境部官方空品網並替換原生資料、中國大陸（`CN`）自動補齊污染物並以演算法計算、香港／澳門（`HK` / `MO`）自動選用和風天氣、其餘地區保留當地 WeatherKit 標準；並支援透過 `AirQuality.Auto.Regions` 自訂各國／地區對應來源。
  * 新增 Stash 專用開箱即用覆寫檔 `WeatherKit.Stash.stoverride`，並更新 `iRingo.WeatherKit.stoverride` 指向本倉庫 Release 腳本。

### 🛠️ Bug Fixes
  * 修正 `AirQuality.ConvertPollutants` 在 `Auto` 模式下對本地計算結果的判斷。
  * 補上 `InjectComparison` 呼叫 `colorfulCloudsComparison` 遺漏的 `await`。

### 🔄 Other Changes
  * 更新 GitHub Actions 建置權限（`packages: read` 與 `GITHUB_TOKEN` 回退），支援 Fork 倉庫免額外 Secret 自動編譯與發佈 Stash 腳本與覆寫檔。
  * 新增臺灣環境部空品網與依地區自動選源測試（`tests/moenvAndAutoRegion.test.mjs`）。
