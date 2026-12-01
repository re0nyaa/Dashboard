import type {
    WeatherActivityIndex,
    WeatherAirQuality,
    WeatherAstronomy,
    WeatherCardData,
    WeatherCardForecastItem,
    WeatherDetails,
    WeatherPollen,
    WeatherUvIndex,
} from "../utils/weather"
import kmaLocationsJson from "../data/kma-locations.json"

type KmaLocationRow = [string, string, string, number, number]
const KMA_LOCATIONS = kmaLocationsJson as KmaLocationRow[]

const OPENWEATHER_BASE = "https://api.openweathermap.org/data/2.5"
const OPENWEATHER_GEO_BASE = "https://api.openweathermap.org/geo/1.0"
const KMA_BASE = "https://apihub.kma.go.kr/api/typ02/openApi"
const KMA_TYP01_BASE = "https://apihub.kma.go.kr/api/typ01/url"
const AIRKOREA_STATION_BASE = "https://apis.data.go.kr/B552584/MsrstnInfoInqireSvc"
const AIRKOREA_AIR_BASE = "https://apis.data.go.kr/B552584/ArpltnInforInqireSvc"

const WEATHER_CACHE_TTL_MS = 15 * 60 * 1000
const DETAILS_EXTRA_CACHE_TTL_MS = 15 * 60 * 1000
const MID_FCST_CACHE_TTL_MS = 30 * 60 * 1000
const LOCATION_CACHE_TTL_MS = 24 * 60 * 60 * 1000

const weatherCache = new Map<string, { expiresAt: number; payload: WeatherCardData }>()
const locationCache = new Map<string, { expiresAt: number; location: string }>()
const airStationCache = new Map<string, { expiresAt: number; stationName: string }>()
const ipGeoCache = new Map<string, { expiresAt: number; lat: number; lon: number }>()
const midFcstCache = new Map<
    string,
    {
        expiresAt: number
        tmFc: string
        taItem: Record<string, any>
        landItem: Record<string, any>
    }
>()
const detailsExtraCache = new Map<
    string,
    {
        expiresAt: number
        data: {
            airQuality?: WeatherAirQuality
            uv?: WeatherUvIndex
            pollen?: WeatherPollen
            pressure?: number
            visibility?: number
            asosDewPoint?: number
            yesterday?: { minTemp: number; maxTemp: number }
        }
    }
>()

function cacheKeyForLatLon(lat: number, lon: number, provider = "kma") {
    return `${provider}:${lat.toFixed(3)},${lon.toFixed(3)}`
}

async function fetchWithTimeout(
    url: string,
    init: RequestInit | undefined,
    timeoutMs: number
): Promise<Response> {
    const controller = new AbortController()
    const timeoutId = setTimeout(() => controller.abort(), timeoutMs)

    try {
        return await fetch(url, { ...init, signal: controller.signal })
    } finally {
        clearTimeout(timeoutId)
    }
}

function delay(ms: number) {
    return new Promise<void>((resolve) => setTimeout(resolve, ms))
}

const SIDO_SHORT_MAP: Record<string, string> = {
    서울특별시: "서울",
    부산광역시: "부산",
    대구광역시: "대구",
    인천광역시: "인천",
    광주광역시: "광주",
    대전광역시: "대전",
    울산광역시: "울산",
    세종특별자치시: "세종",
    경기도: "경기",
    강원특별자치도: "강원",
    강원도: "강원",
    충청북도: "충북",
    충청남도: "충남",
    전북특별자치도: "전북",
    전라북도: "전북",
    전라남도: "전남",
    경상북도: "경북",
    경상남도: "경남",
    제주특별자치도: "제주",
}

function formatKmaSigungu(sigungu: string): string {
    return sigungu.replace(/([가-힣]+시)([가-힣]+구)$/, "$1 $2")
}

function formatKmaLocationLabel(sido: string, sigungu: string, dong: string): string {
    return [sido, formatKmaSigungu(sigungu), dong].filter(Boolean).join(" ")
}

function searchLocationsKma(
    rawQuery: string
): Array<{ name: string; lat: number; lon: number }> {
    let normalized = rawQuery.trim()
    if (!normalized) return []
    for (const [full, short] of Object.entries(SIDO_SHORT_MAP)) {
        if (normalized.includes(full)) normalized = normalized.replaceAll(full, short)
    }

    const tokens = normalized.split(/\s+/).filter(Boolean)
    const compactQuery = tokens.join("")
    const lastToken = tokens[tokens.length - 1]

    const scored: Array<{ score: number; name: string; lat: number; lon: number }> = []
    for (const [sido, sigungu, dong, lat, lon] of KMA_LOCATIONS) {
        const displaySigungu = formatKmaSigungu(sigungu)
        const fullLabel = formatKmaLocationLabel(sido, sigungu, dong)
        const compactFull = `${sido}${sigungu}${dong}`

        const matchedAll = tokens.every(
            (t) =>
                sido.includes(t) ||
                sigungu.includes(t) ||
                displaySigungu.includes(t) ||
                dong.includes(t) ||
                compactFull.includes(t)
        )
        if (!matchedAll) continue

        let score = 50
        if (dong && (dong === compactQuery || dong === lastToken)) {
            score = 0
        } else if (!dong && sigungu && (sigungu === compactQuery || displaySigungu === normalized || sigungu === lastToken)) {
            score = 1
        } else if (!dong && !sigungu && sido === compactQuery) {
            score = 2
        } else if (dong && dong.startsWith(lastToken)) {
            score = 5
        } else if (!dong && (sigungu.startsWith(lastToken) || displaySigungu.startsWith(lastToken))) {
            score = 6
        } else if (dong && dong.includes(lastToken)) {
            score = 10
        } else if (!dong && sigungu) {
            score = 12
        } else if (sigungu.startsWith(lastToken)) {
            score = 15
        } else {
            score = 25
        }

        // 구/시 대표 항목에 약간의 가산점, 짧은 동명 우선
        scored.push({ score: score * 100 + fullLabel.length, name: fullLabel, lat, lon })
    }

    scored.sort((a, b) => a.score - b.score)
    const seen = new Set<string>()
    const out: Array<{ name: string; lat: number; lon: number }> = []
    for (const item of scored) {
        if (seen.has(item.name)) continue
        seen.add(item.name)
        out.push({ name: item.name, lat: item.lat, lon: item.lon })
        if (out.length >= 10) break
    }
    return out
}

function reverseGeocodeKma(lat: number, lon: number): string | undefined {
    if (lat < 32.5 || lat > 39.0 || lon < 124.0 || lon > 132.0) return undefined
    const cosLat = Math.cos((lat * Math.PI) / 180)
    let bestLabel: string | undefined
    let bestDistSq = Infinity

    for (const [sido, sigungu, dong, rLat, rLon] of KMA_LOCATIONS) {
        if (!dong) continue
        const dLat = rLat - lat
        const dLon = (rLon - lon) * cosLat
        const distSq = dLat * dLat + dLon * dLon
        if (distSq < bestDistSq) {
            bestDistSq = distSq
            bestLabel = formatKmaLocationLabel(sido, sigungu, dong)
        }
    }

    // 약 20km 이내일 때만 한국 행정동으로 매칭
    if (bestLabel && bestDistSq <= 0.04) return bestLabel
    return undefined
}

async function resolveLocationFast(
    lat: number,
    lon: number,
    openWeatherApiKey?: string
): Promise<string | undefined> {
    const key = `${lat.toFixed(3)},${lon.toFixed(3)}`
    const cached = locationCache.get(key)
    if (cached && cached.expiresAt > Date.now()) return cached.location

    // 1) 기상청 전국 읍·면·동 오프라인 역지오코딩 (한국 최우선, 0ms)
    const kmaLoc = reverseGeocodeKma(lat, lon)
    if (kmaLoc) {
        locationCache.set(key, {
            expiresAt: Date.now() + LOCATION_CACHE_TTL_MS,
            location: kmaLoc,
        })
        return kmaLoc
    }

    if (openWeatherApiKey) {
        try {
            const owReverseRes = await fetchWithTimeout(
                `${OPENWEATHER_GEO_BASE}/reverse?lat=${lat}&lon=${lon}&limit=1&appid=${openWeatherApiKey}`,
                undefined,
                900
            )
            if (owReverseRes.ok) {
                const owJson = (await owReverseRes.json()) as OpenWeatherReverseGeoItem[]
                if (Array.isArray(owJson) && owJson.length > 0) {
                    const loc = formatLocationFromOpenWeatherGeo(owJson[0])
                    if (loc) {
                        locationCache.set(key, {
                            expiresAt: Date.now() + LOCATION_CACHE_TTL_MS,
                            location: loc,
                        })
                        return loc
                    }
                }
            }
        } catch {
            // ignore
        }
    }

    try {
        const nomRes = await fetchWithTimeout(
            `https://nominatim.openstreetmap.org/reverse?lat=${lat}&lon=${lon}&format=jsonv2&accept-language=ko`,
            { headers: { "User-Agent": "DashboardApp/1.0" } },
            1500
        )
        if (nomRes.ok) {
            const nomJson = (await nomRes.json()) as { address?: Record<string, string> }
            const addr = nomJson?.address ?? {}
            const parts = [
                addr.city || addr.province || addr.state,
                addr.borough || addr.county || addr.district || addr.town || addr.suburb,
            ]
                .map((s) => (s ?? "").trim())
                .filter(Boolean)
            const loc = Array.from(new Set(parts)).join(" ")
            if (loc) {
                locationCache.set(key, {
                    expiresAt: Date.now() + LOCATION_CACHE_TTL_MS,
                    location: loc,
                })
                return loc
            }
        }
    } catch {
        // ignore
    }

    return undefined
}

type OpenWeatherReverseGeoItem = {
    name?: string
    local_names?: Record<string, string>
    country?: string
    state?: string
}

function formatLocationFromOpenWeatherGeo(item: OpenWeatherReverseGeoItem): string | undefined {
    const place = (item.local_names?.ko ?? item.name ?? "").trim()
    if (!place) return undefined

    const state = (item.state ?? "").trim()
    if (state && state !== place) return `${state} ${place}`
    return place
}

function toCondition(main: string, cloudiness?: number): string {
    switch (main) {
        case "Clear":
            return "맑음"
        case "Clouds": {
            if (cloudiness === undefined) return "흐림"
            if (cloudiness <= 50) return "구름 약간"
            if (cloudiness <= 84) return "구름 많음"
            return "흐림"
        }
        case "Rain":
        case "Drizzle":
            return "비"
        case "Thunderstorm":
            return "뇌우"
        case "Snow":
            return "눈"
        case "Mist":
        case "Smoke":
        case "Haze":
        case "Dust":
        case "Fog":
        case "Sand":
        case "Ash":
        case "Squall":
            return "안개"
        default:
            return main
    }
}

function weekdayKorean(date: Date) {
    return ["일", "월", "화", "수", "목", "금", "토"][date.getDay()] + "요일"
}

function weekdayKoreanFromIsoDate(isoDate: string) {
    const [y, m, d] = isoDate.split("-").map(Number)
    const utcDay = new Date(Date.UTC(y, m - 1, d)).getUTCDay()
    return ["일", "월", "화", "수", "목", "금", "토"][utcDay] + "요일"
}

type DayAgg = {
    min: number
    max: number
    iconAM?: string
    iconPM?: string
}

// ============================================================================
// 기상청 (KMA API Hub) 구현
// ============================================================================

const KST_OFFSET_MS = 9 * 60 * 60 * 1000

type KstParts = {
    year: number
    month: number
    day: number
    hour: number
    minute: number
    yyyymmdd: string
    isoDate: string
}

function toKstParts(utcMs: number): KstParts {
    const d = new Date(utcMs + KST_OFFSET_MS)
    const year = d.getUTCFullYear()
    const month = d.getUTCMonth() + 1
    const day = d.getUTCDate()
    const hour = d.getUTCHours()
    const minute = d.getUTCMinutes()
    const mm = String(month).padStart(2, "0")
    const dd = String(day).padStart(2, "0")
    return {
        year,
        month,
        day,
        hour,
        minute,
        yyyymmdd: `${year}${mm}${dd}`,
        isoDate: `${year}-${mm}-${dd}`,
    }
}

function formatYmdToIso(ymd: string): string {
    return `${ymd.slice(0, 4)}-${ymd.slice(4, 6)}-${ymd.slice(6, 8)}`
}

function addDaysToYmd(ymd: string, days: number): string {
    const y = Number(ymd.slice(0, 4))
    const m = Number(ymd.slice(4, 6))
    const d = Number(ymd.slice(6, 8))
    const dt = new Date(Date.UTC(y, m - 1, d + days))
    const yy = dt.getUTCFullYear()
    const mm = String(dt.getUTCMonth() + 1).padStart(2, "0")
    const dd = String(dt.getUTCDate()).padStart(2, "0")
    return `${yy}${mm}${dd}`
}

function toKmaGrid(lat: number, lon: number): { nx: number; ny: number } {
    const RE = 6371.00877
    const GRID = 5.0
    const SLAT1 = 30.0
    const SLAT2 = 60.0
    const OLON = 126.0
    const OLAT = 38.0
    const XO = 43
    const YO = 136
    const DEGRAD = Math.PI / 180.0

    const re = RE / GRID
    const slat1 = SLAT1 * DEGRAD
    const slat2 = SLAT2 * DEGRAD
    const olon = OLON * DEGRAD
    const olat = OLAT * DEGRAD

    let sn = Math.tan(Math.PI * 0.25 + slat2 * 0.5) / Math.tan(Math.PI * 0.25 + slat1 * 0.5)
    sn = Math.log(Math.cos(slat1) / Math.cos(slat2)) / Math.log(sn)
    let sf = Math.tan(Math.PI * 0.25 + slat1 * 0.5)
    sf = (Math.pow(sf, sn) * Math.cos(slat1)) / sn
    let ro = Math.tan(Math.PI * 0.25 + olat * 0.5)
    ro = (re * sf) / Math.pow(ro, sn)

    let ra = Math.tan(Math.PI * 0.25 + lat * DEGRAD * 0.5)
    ra = (re * sf) / Math.pow(ra, sn)
    let theta = lon * DEGRAD - olon
    if (theta > Math.PI) theta -= 2.0 * Math.PI
    if (theta < -Math.PI) theta += 2.0 * Math.PI
    theta *= sn

    return {
        nx: Math.floor(ra * Math.sin(theta) + XO + 0.5),
        ny: Math.floor(ro - ra * Math.cos(theta) + YO + 0.5),
    }
}

type KmaRegionInfo = {
    name: string
    sidoName: string
    lat: number
    lon: number
    taRegId: string
    landRegId: string
    areaNo: string
    asosStn: number
}

const KMA_MID_REGIONS: KmaRegionInfo[] = [
    { name: "서울", sidoName: "서울", lat: 37.5665, lon: 126.978, taRegId: "11B10101", landRegId: "11B00000", areaNo: "1100000000", asosStn: 108 },
    { name: "인천", sidoName: "인천", lat: 37.4563, lon: 126.7052, taRegId: "11B20201", landRegId: "11B00000", areaNo: "2800000000", asosStn: 112 },
    { name: "수원", sidoName: "경기", lat: 37.2636, lon: 127.0286, taRegId: "11B20601", landRegId: "11B00000", areaNo: "4111000000", asosStn: 119 },
    { name: "춘천", sidoName: "강원", lat: 37.8813, lon: 127.7298, taRegId: "11D10301", landRegId: "11D10000", areaNo: "5111000000", asosStn: 101 },
    { name: "원주", sidoName: "강원", lat: 37.3422, lon: 127.9202, taRegId: "11D10401", landRegId: "11D10000", areaNo: "5113000000", asosStn: 114 },
    { name: "강릉", sidoName: "강원", lat: 37.7519, lon: 128.8761, taRegId: "11D20501", landRegId: "11D20000", areaNo: "5115000000", asosStn: 105 },
    { name: "청주", sidoName: "충북", lat: 36.6424, lon: 127.489, taRegId: "11C10301", landRegId: "11C10000", areaNo: "4311000000", asosStn: 131 },
    { name: "대전", sidoName: "대전", lat: 36.3504, lon: 127.3845, taRegId: "11C20401", landRegId: "11C20000", areaNo: "3000000000", asosStn: 133 },
    { name: "서산", sidoName: "충남", lat: 36.7845, lon: 126.4503, taRegId: "11C20101", landRegId: "11C20000", areaNo: "4421000000", asosStn: 129 },
    { name: "전주", sidoName: "전북", lat: 35.8242, lon: 127.148, taRegId: "11F10201", landRegId: "11F10000", areaNo: "5211000000", asosStn: 146 },
    { name: "광주", sidoName: "광주", lat: 35.1595, lon: 126.8526, taRegId: "11F20501", landRegId: "11F20000", areaNo: "2900000000", asosStn: 156 },
    { name: "목포", sidoName: "전남", lat: 34.8118, lon: 126.3922, taRegId: "21F20801", landRegId: "11F20000", areaNo: "4611000000", asosStn: 165 },
    { name: "여수", sidoName: "전남", lat: 34.7604, lon: 127.6622, taRegId: "11F20401", landRegId: "11F20000", areaNo: "4613000000", asosStn: 168 },
    { name: "대구", sidoName: "대구", lat: 35.8714, lon: 128.6014, taRegId: "11H10701", landRegId: "11H10000", areaNo: "2700000000", asosStn: 143 },
    { name: "안동", sidoName: "경북", lat: 36.5684, lon: 128.7294, taRegId: "11H10501", landRegId: "11H10000", areaNo: "4717000000", asosStn: 136 },
    { name: "포항", sidoName: "경북", lat: 36.019, lon: 129.3435, taRegId: "11H10201", landRegId: "11H10000", areaNo: "4711000000", asosStn: 138 },
    { name: "부산", sidoName: "부산", lat: 35.1796, lon: 129.0756, taRegId: "11H20201", landRegId: "11H20000", areaNo: "2600000000", asosStn: 159 },
    { name: "울산", sidoName: "울산", lat: 35.5384, lon: 129.3114, taRegId: "11H20101", landRegId: "11H20000", areaNo: "3100000000", asosStn: 152 },
    { name: "창원", sidoName: "경남", lat: 35.228, lon: 128.6811, taRegId: "11H20301", landRegId: "11H20000", areaNo: "4812000000", asosStn: 155 },
    { name: "제주", sidoName: "제주", lat: 33.4996, lon: 126.5312, taRegId: "11G00201", landRegId: "11G00000", areaNo: "5011000000", asosStn: 184 },
]

function nearestKmaMidRegion(lat: number, lon: number): KmaRegionInfo {
    let best = KMA_MID_REGIONS[0]
    let bestDist = Infinity
    for (const r of KMA_MID_REGIONS) {
        const d = (r.lat - lat) ** 2 + (r.lon - lon) ** 2
        if (d < bestDist) {
            bestDist = d
            best = r
        }
    }
    return best
}

// WGS84 -> GRS80 중부원점 TM 좌표 (EPSG:5181, 에어코리아 getNearbyMsrstnList ver=1.1용)
function toKoreaTmCoords(lat: number, lon: number): { tmX: number; tmY: number } {
    const a = 6378137.0
    const f = 1 / 298.257222101
    const e2 = 2 * f - f * f
    const ep2 = e2 / (1 - e2)
    const rad = Math.PI / 180
    const phi = lat * rad
    const lam = lon * rad
    const phi0 = 38.0 * rad
    const lam0 = 127.0 * rad
    const k0 = 1.0
    const x0 = 200000.0
    const y0 = 500000.0

    const calcM = (p: number) =>
        a *
        ((1 - e2 / 4 - (3 * e2 * e2) / 64 - (5 * e2 * e2 * e2) / 256) * p -
            ((3 * e2) / 8 + (3 * e2 * e2) / 32 + (45 * e2 * e2 * e2) / 1024) * Math.sin(2 * p) +
            ((15 * e2 * e2) / 256 + (45 * e2 * e2 * e2) / 1024) * Math.sin(4 * p) -
            ((35 * e2 * e2 * e2) / 3072) * Math.sin(6 * p))

    const sinP = Math.sin(phi)
    const cosP = Math.cos(phi)
    const tanP = Math.tan(phi)
    const N = a / Math.sqrt(1 - e2 * sinP * sinP)
    const T = tanP * tanP
    const C = ep2 * cosP * cosP
    const A = (lam - lam0) * cosP
    const M = calcM(phi)
    const M0 = calcM(phi0)

    const tmX =
        x0 +
        k0 *
            N *
            (A +
                ((1 - T + C) * A ** 3) / 6 +
                ((5 - 18 * T + T * T + 72 * C - 58 * ep2) * A ** 5) / 120)
    const tmY =
        y0 +
        k0 *
            (M -
                M0 +
                N *
                    tanP *
                    ((A * A) / 2 +
                        ((5 - T + 9 * C + 4 * C * C) * A ** 4) / 24 +
                        ((61 - 58 * T + T * T + 600 * C - 330 * ep2) * A ** 6) / 720))

    return { tmX: Math.round(tmX * 100) / 100, tmY: Math.round(tmY * 100) / 100 }
}

function calcDewPoint(tempC: number, humidityPct: number): number {
    const a = 17.27
    const b = 237.7
    const rh = Math.max(1, Math.min(100, humidityPct))
    const alpha = (a * tempC) / (b + tempC) + Math.log(rh / 100)
    return (b * alpha) / (a - alpha)
}

function windDirToKorean(deg: number): string {
    const dirs = [
        "북",
        "북북동",
        "북동",
        "동북동",
        "동",
        "동남동",
        "남동",
        "남남동",
        "남",
        "남남서",
        "남서",
        "서남서",
        "서",
        "서북서",
        "북서",
        "북북서",
    ]
    const norm = ((deg % 360) + 360) % 360
    return dirs[Math.round(norm / 22.5) % 16]
}

// 천문 계산 (일출/일몰, 월출/월몰, 달 위상) - 외부 API 불필요
function computeAstronomy(lat: number, lon: number, nowMs: number): WeatherAstronomy {
    const rad = Math.PI / 180
    const e = 23.4397 * rad
    const latRad = lat * rad

    const toDays = (ms: number) => ms / 86400000 - 0.5 + 2440588 - 2451545

    const sunCoords = (d: number) => {
        const M = (357.5291 + 0.98560028 * d) * rad
        const C = (1.9148 * Math.sin(M) + 0.02 * Math.sin(2 * M) + 0.0003 * Math.sin(3 * M)) * rad
        const L = M + C + 102.9372 * rad + Math.PI
        const ra = Math.atan2(Math.sin(L) * Math.cos(e), Math.cos(L))
        const dec = Math.asin(Math.sin(e) * Math.sin(L))
        return { ra, dec, lon: L }
    }

    const moonCoords = (d: number) => {
        const L = (218.316 + 13.176396 * d) * rad
        const M = (134.963 + 13.064993 * d) * rad
        const F = (93.272 + 13.22935 * d) * rad
        const l = L + 6.289 * rad * Math.sin(M)
        const b = 5.128 * rad * Math.sin(F)
        const ra = Math.atan2(Math.sin(l) * Math.cos(e) - Math.tan(b) * Math.sin(e), Math.cos(l))
        const dec = Math.asin(Math.sin(b) * Math.cos(e) + Math.cos(b) * Math.sin(e) * Math.sin(l))
        return { ra, dec, lon: l }
    }

    const altitudeAt = (ms: number, body: "sun" | "moon") => {
        const d = toDays(ms)
        const c = body === "sun" ? sunCoords(d) : moonCoords(d)
        const lw = -lon * rad
        const sidereal = (280.16 + 360.9856235 * d) * rad - lw
        const H = sidereal - c.ra
        return Math.asin(
            Math.sin(latRad) * Math.sin(c.dec) + Math.cos(latRad) * Math.cos(c.dec) * Math.cos(H)
        )
    }

    const kstNow = toKstParts(nowMs)
    const kstMidnightUtcMs =
        Date.UTC(kstNow.year, kstNow.month - 1, kstNow.day, 0, 0, 0) - KST_OFFSET_MS

    const findRiseSet = (body: "sun" | "moon", h0Deg: number) => {
        const h0 = h0Deg * rad
        const stepMs = 10 * 60 * 1000
        let rise: string | undefined
        let set: string | undefined
        let prevH = altitudeAt(kstMidnightUtcMs, body) - h0
        for (let m = 1; m <= 144; m++) {
            const t2 = kstMidnightUtcMs + m * stepMs
            const currH = altitudeAt(t2, body) - h0
            if (prevH < 0 && currH >= 0 && !rise) {
                let lo = t2 - stepMs
                let hi = t2
                for (let i = 0; i < 6; i++) {
                    const mid = (lo + hi) / 2
                    if (altitudeAt(mid, body) - h0 < 0) lo = mid
                    else hi = mid
                }
                const p = toKstParts((lo + hi) / 2)
                rise = `${String(p.hour).padStart(2, "0")}:${String(p.minute).padStart(2, "0")}`
            } else if (prevH >= 0 && currH < 0 && !set) {
                let lo = t2 - stepMs
                let hi = t2
                for (let i = 0; i < 6; i++) {
                    const mid = (lo + hi) / 2
                    if (altitudeAt(mid, body) - h0 >= 0) lo = mid
                    else hi = mid
                }
                const p = toKstParts((lo + hi) / 2)
                set = `${String(p.hour).padStart(2, "0")}:${String(p.minute).padStart(2, "0")}`
            }
            prevH = currH
        }
        return { rise, set }
    }

    const sunRS = findRiseSet("sun", -0.833)
    const moonRS = findRiseSet("moon", 0.125)

    const dNow = toDays(nowMs)
    const s = sunCoords(dNow)
    const m = moonCoords(dNow)
    const twoPi = Math.PI * 2
    const phase = (((m.lon - s.lon) % twoPi) + twoPi) % twoPi / twoPi
    const illumination = Math.round(((1 - Math.cos(phase * twoPi)) / 2) * 100)

    let moonPhaseName = "보름달"
    if (phase < 0.03 || phase >= 0.97) moonPhaseName = "삭"
    else if (phase < 0.22) moonPhaseName = "초승달"
    else if (phase < 0.28) moonPhaseName = "상현달"
    else if (phase < 0.47) moonPhaseName = "차오르는 달"
    else if (phase < 0.53) moonPhaseName = "보름달"
    else if (phase < 0.72) moonPhaseName = "기우는 달"
    else if (phase < 0.78) moonPhaseName = "하현달"
    else moonPhaseName = "그믐달"

    return {
        sunrise: sunRS.rise,
        sunset: sunRS.set,
        moonrise: moonRS.rise,
        moonset: moonRS.set,
        moonPhase: Number(phase.toFixed(3)),
        moonPhaseName,
        moonIllumination: illumination,
    }
}

function pm10GradeText(value?: number, code?: string): string {
    if (code === "1") return "좋음"
    if (code === "2") return "보통"
    if (code === "3") return "나쁨"
    if (code === "4") return "매우 나쁨"
    if (value === undefined) return "정보 없음"
    if (value <= 30) return "좋음"
    if (value <= 80) return "보통"
    if (value <= 150) return "나쁨"
    return "매우 나쁨"
}

function pm25GradeText(value?: number, code?: string): string {
    if (code === "1") return "좋음"
    if (code === "2") return "보통"
    if (code === "3") return "나쁨"
    if (code === "4") return "매우 나쁨"
    if (value === undefined) return "정보 없음"
    if (value <= 15) return "좋음"
    if (value <= 35) return "보통"
    if (value <= 75) return "나쁨"
    return "매우 나쁨"
}

function uvGradeText(val: number): string {
    if (val <= 2) return "낮음"
    if (val <= 5) return "보통"
    if (val <= 7) return "높음"
    if (val <= 10) return "매우 높음"
    return "위험"
}

function pollenGradeText(code?: string): string {
    if (code === "0") return "낮음"
    if (code === "1") return "보통"
    if (code === "2") return "높음"
    if (code === "3") return "매우 높음"
    return "없음"
}

async function fetchAirQuality(
    lat: number,
    lon: number,
    region: KmaRegionInfo,
    dataGoKey?: string
): Promise<WeatherAirQuality | undefined> {
    if (!dataGoKey) return undefined
    const coordKey = `${lat.toFixed(2)},${lon.toFixed(2)}`
    let stationName: string | undefined

    const cachedStation = airStationCache.get(coordKey)
    if (cachedStation && cachedStation.expiresAt > Date.now()) {
        stationName = cachedStation.stationName
    } else {
        try {
            const { tmX, tmY } = toKoreaTmCoords(lat, lon)
            const stnUrl = `${AIRKOREA_STATION_BASE}/getNearbyMsrstnList?serviceKey=${encodeURIComponent(dataGoKey)}&returnType=json&tmX=${tmX}&tmY=${tmY}&ver=1.1`
            const stnRes = await fetchWithTimeout(stnUrl, undefined, 3500)
            if (stnRes.ok) {
                const stnJson = (await stnRes.json()) as any
                const items = stnJson?.response?.body?.items
                const first = Array.isArray(items) ? items[0] : items
                if (first?.stationName) {
                    stationName = String(first.stationName)
                    airStationCache.set(coordKey, {
                        expiresAt: Date.now() + LOCATION_CACHE_TTL_MS,
                        stationName,
                    })
                }
            }
        } catch {
            // fallback below
        }
    }

    const parseAirItem = (item: any, stn?: string): WeatherAirQuality | undefined => {
        if (!item) return undefined
        const pm10Num = Number(item.pm10Value)
        const pm25Num = Number(item.pm25Value)
        const pm10 = Number.isFinite(pm10Num) ? pm10Num : undefined
        const pm25 = Number.isFinite(pm25Num) ? pm25Num : undefined
        if (pm10 === undefined && pm25 === undefined) return undefined
        return {
            stationName: stn ?? (item.stationName ? String(item.stationName) : undefined),
            pm10,
            pm10Grade: pm10GradeText(pm10, item.pm10Grade1h ?? item.pm10Grade),
            pm25,
            pm25Grade: pm25GradeText(pm25, item.pm25Grade1h ?? item.pm25Grade),
        }
    }

    if (stationName) {
        try {
            const airUrl = `${AIRKOREA_AIR_BASE}/getMsrstnAcctoRltmMesureDnsty?serviceKey=${encodeURIComponent(dataGoKey)}&returnType=json&stationName=${encodeURIComponent(stationName)}&dataTerm=DAILY&pageNo=1&numOfRows=6&ver=1.3`
            const airRes = await fetchWithTimeout(airUrl, undefined, 3500)
            if (airRes.ok) {
                const airJson = (await airRes.json()) as any
                const items = airJson?.response?.body?.items
                const list = Array.isArray(items) ? items : items ? [items] : []
                for (const item of list) {
                    const parsed = parseAirItem(item, stationName)
                    if (parsed) return parsed
                }
            }
        } catch {
            // fallback to sido
        }
    }

    try {
        const sidoUrl = `${AIRKOREA_AIR_BASE}/getCtprvnRltmMesureDnsty?serviceKey=${encodeURIComponent(dataGoKey)}&returnType=json&sidoName=${encodeURIComponent(region.sidoName)}&pageNo=1&numOfRows=10&ver=1.3`
        const sidoRes = await fetchWithTimeout(sidoUrl, undefined, 3500)
        if (sidoRes.ok) {
            const sidoJson = (await sidoRes.json()) as any
            const items = sidoJson?.response?.body?.items
            const list = Array.isArray(items) ? items : items ? [items] : []
            for (const item of list) {
                const parsed = parseAirItem(item)
                if (parsed) return parsed
            }
        }
    } catch {
        // ignore
    }

    return undefined
}

async function fetchKmaUvAndPollen(
    region: KmaRegionInfo,
    nowMs: number,
    kmaApiKey: string
): Promise<{ uv?: WeatherUvIndex; pollen: WeatherPollen }> {
    const kstNow = toKstParts(nowMs)
    const kstPrev3 = toKstParts(nowMs - 3 * 3600 * 1000)
    const uvTimeNow = `${kstNow.yyyymmdd}${String(kstNow.hour).padStart(2, "0")}`
    const uvTimePrev = `${kstPrev3.yyyymmdd}${String(kstPrev3.hour).padStart(2, "0")}`
    const pollenTime =
        kstNow.hour >= 18
            ? `${kstNow.yyyymmdd}18`
            : kstNow.hour >= 6
              ? `${kstNow.yyyymmdd}06`
              : `${addDaysToYmd(kstNow.yyyymmdd, -1)}18`

    const month = kstNow.month
    const inTreePollenSeason = month >= 4 && month <= 6
    const inWeedsPollenSeason = month >= 8 && month <= 10

    const [uvItems, oakItems, pineItems, weedsItems] = await Promise.all([
        fetchKmaWithFallback<Record<string, any>>(
            "LivingWthrIdxServiceV3/getUVIdxV3",
            [
                { pageNo: 1, numOfRows: 10, dataType: "JSON", areaNo: region.areaNo, time: uvTimeNow, authKey: kmaApiKey },
                { pageNo: 1, numOfRows: 10, dataType: "JSON", areaNo: region.areaNo, time: uvTimePrev, authKey: kmaApiKey },
            ],
            6000
        ).catch(() => [] as Record<string, any>[]),
        inTreePollenSeason
            ? fetchKmaItems<Record<string, any>>(
                  "HealthWthrIdxServiceV2/getOakPollenRiskIdxV2",
                  { pageNo: 1, numOfRows: 10, dataType: "JSON", areaNo: region.areaNo, time: pollenTime, authKey: kmaApiKey },
                  5000
              ).catch(() => [] as Record<string, any>[])
            : Promise.resolve([] as Record<string, any>[]),
        inTreePollenSeason
            ? fetchKmaItems<Record<string, any>>(
                  "HealthWthrIdxServiceV2/getPinePollenRiskIdxV2",
                  { pageNo: 1, numOfRows: 10, dataType: "JSON", areaNo: region.areaNo, time: pollenTime, authKey: kmaApiKey },
                  5000
              ).catch(() => [] as Record<string, any>[])
            : Promise.resolve([] as Record<string, any>[]),
        inWeedsPollenSeason
            ? fetchKmaItems<Record<string, any>>(
                  "HealthWthrIdxServiceV2/getWeedsPollenRiskndxV2",
                  { pageNo: 1, numOfRows: 10, dataType: "JSON", areaNo: region.areaNo, time: pollenTime, authKey: kmaApiKey },
                  5000
              ).catch(() => [] as Record<string, any>[])
            : Promise.resolve([] as Record<string, any>[]),
    ])

    let uv: WeatherUvIndex | undefined
    const uvRow = uvItems[0]
    if (uvRow) {
        const raw = uvRow.h0 !== "" && uvRow.h0 !== undefined ? uvRow.h0 : uvRow.h3
        const num = Number(raw)
        if (Number.isFinite(num)) {
            uv = { value: num, grade: uvGradeText(num) }
        }
    }

    const pollen: WeatherPollen = {
        oak: pollenGradeText(oakItems[0]?.today !== undefined ? String(oakItems[0].today) : undefined),
        pine: pollenGradeText(pineItems[0]?.today !== undefined ? String(pineItems[0].today) : undefined),
        weeds: pollenGradeText(weedsItems[0]?.today !== undefined ? String(weedsItems[0].today) : undefined),
    }

    return { uv, pollen }
}

function extractKmaTyp01DataLine(text: string): string | undefined {
    const lines = text
        .split(/\r?\n/)
        .map((l) => l.trim())
        .filter(Boolean)
    let dataLine: string | undefined
    for (const line of lines) {
        if (line.startsWith("#")) continue
        if (/^\d{8}/.test(line)) dataLine = line
    }
    return dataLine
}

async function fetchKmaAsos(
    region: KmaRegionInfo,
    nowMs: number,
    kmaApiKey: string
): Promise<{
    pressure?: number
    visibility?: number
    asosDewPoint?: number
    yesterday?: { minTemp: number; maxTemp: number }
}> {
    const kstHr0 = toKstParts(nowMs - 20 * 60 * 1000)
    const kstHr1 = toKstParts(nowMs - 80 * 60 * 1000)
    const tmHr0 = `${kstHr0.yyyymmdd}${String(kstHr0.hour).padStart(2, "0")}00`
    const tmHr1 = `${kstHr1.yyyymmdd}${String(kstHr1.hour).padStart(2, "0")}00`
    const yesterdayYmd = addDaysToYmd(toKstParts(nowMs).yyyymmdd, -1)

    const fetchHrLine = async () => {
        for (const tm of [tmHr0, tmHr1]) {
            try {
                const res = await fetchWithTimeout(
                    `${KMA_TYP01_BASE}/kma_sfctm2.php?tm=${tm}&stn=${region.asosStn}&help=0&authKey=${encodeURIComponent(kmaApiKey)}`,
                    { headers: { Connection: "close" } },
                    8000
                )
                if (!res.ok) continue
                const line = extractKmaTyp01DataLine(await res.text())
                if (line) return line
            } catch {
                // retry previous hour
            }
        }
        return undefined
    }

    const hrLine = await fetchHrLine()
    const ddText = await fetchWithTimeout(
        `${KMA_TYP01_BASE}/kma_sfcdd.php?tm=${yesterdayYmd}&stn=${region.asosStn}&help=0&authKey=${encodeURIComponent(kmaApiKey)}`,
        { headers: { Connection: "close" } },
        8000
    )
        .then((r) => (r.ok ? r.text() : ""))
        .catch(() => "")

    let pressure: number | undefined
    let visibility: number | undefined
    let asosDewPoint: number | undefined
    let yesterday: { minTemp: number; maxTemp: number } | undefined

    // kma_sfctm2.php: 공백 구분 (8:PS 해면기압, 12:TD 이슬점, 32:VS 시정 10m)
    if (hrLine) {
        const cols = hrLine.split(/\s+/)
        const ps = Number(cols[8])
        if (Number.isFinite(ps) && ps > 800 && ps < 1100) pressure = Math.round(ps)
        const td = Number(cols[12])
        if (Number.isFinite(td) && td > -60 && td < 60 && td !== -9 && td !== -99) {
            asosDewPoint = Math.round(td)
        }
        const vs = Number(cols[32])
        if (Number.isFinite(vs) && vs > 0) visibility = Math.round((vs / 100) * 100) / 100
    }

    // kma_sfcdd.php: 콤마 구분 CSV (11:TA_MAX 최고기온, 13:TA_MIN 최저기온)
    const ddLine = extractKmaTyp01DataLine(ddText)
    if (ddLine) {
        const cols = ddLine.split(",").map((s) => s.trim())
        const tMax = Number(cols[11])
        const tMin = Number(cols[13])
        if (
            Number.isFinite(tMin) &&
            Number.isFinite(tMax) &&
            tMin > -60 &&
            tMax > -60 &&
            tMin !== -9 &&
            tMax !== -9 &&
            tMin !== -99 &&
            tMax !== -99
        ) {
            yesterday = { minTemp: Math.round(tMin), maxTemp: Math.round(tMax) }
        }
    }

    return { pressure, visibility, asosDewPoint, yesterday }
}

function calcRunningActivity(
    tempC: number,
    pty: number,
    windMs: number,
    air?: WeatherAirQuality
): WeatherActivityIndex {
    const badAir =
        air?.pm10Grade === "나쁨" ||
        air?.pm10Grade === "매우 나쁨" ||
        air?.pm25Grade === "나쁨" ||
        air?.pm25Grade === "매우 나쁨"

    if (pty > 0) {
        return { label: "달리기", grade: "나쁨", description: "강수가 있어 실내 운동을 권장해요." }
    }
    if (badAir) {
        return { label: "달리기", grade: "나쁨", description: "대기질이 나빠 야외 운동에 주의하세요." }
    }
    if (tempC <= 0) {
        return { label: "달리기", grade: "나쁨", description: "기온이 낮아 보온에 유의하세요." }
    }
    if (tempC >= 30) {
        return { label: "달리기", grade: "나쁨", description: "무더운 날씨로 온열질환에 주의하세요." }
    }
    if (windMs >= 9 || tempC < 6 || tempC > 25) {
        return { label: "달리기", grade: "보통", description: "가벼운 야외 활동에 무난한 날씨예요." }
    }
    return { label: "달리기", grade: "좋음", description: "야외 러닝하기 쾌적한 날씨예요." }
}

function buildWeatherSummary(
    todayMin: number,
    todayMax: number,
    pty: number,
    yesterday?: { minTemp: number; maxTemp: number },
    air?: WeatherAirQuality
): string {
    if (pty > 0) return "강수가 예보되어 있으니 우산을 챙기세요."
    if (air?.pm25Grade === "나쁨" || air?.pm25Grade === "매우 나쁨") {
        return "초미세먼지 농도가 높으니 마스크 착용을 권장해요."
    }
    const diff = todayMax - todayMin
    if (diff >= 10) {
        return `아침 최저(${Math.round(todayMin)}°)와 낮 최고(${Math.round(todayMax)}°) 기온 차가 크니 겉옷을 챙기세요.`
    }
    if (yesterday) {
        const maxDiff = Math.round(todayMax) - yesterday.maxTemp
        if (maxDiff >= 3) return `어제보다 낮 기온이 ${maxDiff}° 높아요.`
        if (maxDiff <= -3) return `어제보다 낮 기온이 ${Math.abs(maxDiff)}° 낮아요.`
    }
    return `오늘 최저 ${Math.round(todayMin)}°, 최고 ${Math.round(todayMax)}°의 무난한 날씨예요.`
}

function calcKmaFeelsLike(tempC: number, humidityPct: number, windMs: number): number {
    if (tempC <= 10 && windMs >= 1.3) {
        const vKmh = windMs * 3.6
        const vPow = Math.pow(vKmh, 0.16)
        return 13.12 + 0.6215 * tempC - 11.37 * vPow + 0.3965 * vPow * tempC
    }
    if (tempC >= 20) {
        const rh = Math.max(1, Math.min(100, humidityPct))
        const tw =
            tempC * Math.atan(0.151977 * Math.sqrt(rh + 8.313659)) +
            Math.atan(tempC + rh) -
            Math.atan(rh - 1.676331) +
            0.00391838 * Math.pow(rh, 1.5) * Math.atan(0.023101 * rh) -
            4.686035
        return -0.2442 + 0.55399 * tw + 0.45535 * tempC - 0.0022 * tw * tw + 0.00278 * tw * tempC + 3.0
    }
    return tempC
}

function kmaSkyPtyToWeather(
    sky: number,
    pty: number,
    hour: number,
    lgt = 0
): { condition: string; iconCode: string } {
    const dn = hour >= 6 && hour < 19 ? "d" : "n"
    if (lgt > 0) return { condition: "뇌우", iconCode: `11${dn}` }
    if (pty === 1 || pty === 5) return { condition: "비", iconCode: `10${dn}` }
    if (pty === 4) return { condition: "비", iconCode: `09${dn}` }
    if (pty === 2 || pty === 3 || pty === 6 || pty === 7) {
        return { condition: "눈", iconCode: `13${dn}` }
    }
    if (sky === 1) return { condition: "맑음", iconCode: `01${dn}` }
    if (sky === 3) return { condition: "구름 많음", iconCode: `03${dn}` }
    if (sky === 4) return { condition: "흐림", iconCode: `04${dn}` }
    return { condition: "맑음", iconCode: `01${dn}` }
}

function kmaMidTextToIcon(wf: string | undefined): string {
    const text = (wf ?? "").trim()
    if (text.includes("눈")) return "13d"
    if (text.includes("소나기")) return "09d"
    if (text.includes("비")) return "10d"
    if (text.includes("흐림") || text.includes("흐리")) return "04d"
    if (text.includes("구름")) return "03d"
    return "01d"
}

type KmaNcstItem = { category: string; obsrValue: string }
type KmaFcstItem = {
    category: string
    fcstDate: string
    fcstTime: string
    fcstValue: string
}

async function fetchKmaItems<T>(
    endpoint: string,
    params: Record<string, string | number>,
    timeoutMs = 5000
): Promise<T[]> {
    const qs = new URLSearchParams()
    for (const [k, v] of Object.entries(params)) {
        qs.set(k, String(v))
    }
    const res = await fetchWithTimeout(
        `${KMA_BASE}/${endpoint}?${qs.toString()}`,
        { headers: { Connection: "close" } },
        timeoutMs
    )
    if (!res.ok) throw new Error(`KMA ${endpoint} HTTP ${res.status}`)
    const json = (await res.json()) as {
        response?: {
            header?: { resultCode?: string; resultMsg?: string }
            body?: { items?: { item?: T[] | T } | string }
        }
    }
    const code = json?.response?.header?.resultCode
    if (code !== "00") {
        throw new Error(`KMA ${endpoint} code=${code ?? "UNKNOWN"} ${json?.response?.header?.resultMsg ?? ""}`)
    }
    const bodyItems = json?.response?.body?.items
    if (!bodyItems || typeof bodyItems === "string") return []
    const item = bodyItems.item
    if (!item) return []
    return Array.isArray(item) ? item : [item]
}

function getUltraSrtNcstBase(nowMs: number, offsetHours = 0) {
    const kst = toKstParts(nowMs - 15 * 60 * 1000 - offsetHours * 3600 * 1000)
    return {
        base_date: kst.yyyymmdd,
        base_time: `${String(kst.hour).padStart(2, "0")}00`,
    }
}

function getUltraSrtFcstBase(nowMs: number, offsetHours = 0) {
    const kst = toKstParts(nowMs - 45 * 60 * 1000 - offsetHours * 3600 * 1000)
    return {
        base_date: kst.yyyymmdd,
        base_time: `${String(kst.hour).padStart(2, "0")}30`,
    }
}

function getVilageFcstBase(nowMs: number, stepBack = 0) {
    const baseHours = [2, 5, 8, 11, 14, 17, 20, 23]
    const shifted = toKstParts(nowMs - 15 * 60 * 1000 - stepBack * 3 * 3600 * 1000)
    let chosen = -1
    for (const h of baseHours) {
        if (h <= shifted.hour) chosen = h
    }
    if (chosen === -1) {
        return {
            base_date: addDaysToYmd(shifted.yyyymmdd, -1),
            base_time: "2300",
        }
    }
    return {
        base_date: shifted.yyyymmdd,
        base_time: `${String(chosen).padStart(2, "0")}00`,
    }
}

async function fetchKmaWithFallback<T>(
    endpoint: string,
    attempts: Array<Record<string, string | number>>,
    timeoutMs = 5000
): Promise<T[]> {
    let lastErr: unknown
    for (const params of attempts) {
        try {
            const items = await fetchKmaItems<T>(endpoint, params, timeoutMs)
            if (items.length > 0) return items
        } catch (err) {
            lastErr = err
        }
    }
    if (lastErr) throw lastErr
    return []
}

async function fetchKmaPayload(
    lat: number,
    lon: number,
    kmaApiKey: string,
    dataGoKey: string | undefined,
    locationPromise: Promise<string | undefined>,
    forceRefresh = false
): Promise<WeatherCardData> {
    const nowMs = Date.now()
    const nowKst = toKstParts(nowMs)
    const { nx, ny } = toKmaGrid(lat, lon)
    const region = nearestKmaMidRegion(lat, lon)

    const ncst0 = getUltraSrtNcstBase(nowMs, 0)
    const ncst1 = getUltraSrtNcstBase(nowMs, 1)
    const vsrt0 = getUltraSrtFcstBase(nowMs, 0)
    const vsrt1 = getUltraSrtFcstBase(nowMs, 1)
    const shrt0 = getVilageFcstBase(nowMs, 0)
    const shrt1 = getVilageFcstBase(nowMs, 1)

    const needToday0200 = shrt0.base_date === nowKst.yyyymmdd && Number(shrt0.base_time) >= 500

    const extraKey = `${lat.toFixed(2)},${lon.toFixed(2)}`
    const cachedExtra = detailsExtraCache.get(extraKey)
    const hasFreshExtra = Boolean(cachedExtra && cachedExtra.expiresAt > nowMs && !forceRefresh)

    // 1단계: 핵심 기상청 단기/초단기 + 에어코리아(타 도메인) 병렬 조회 (동시 연결 부하 분산)
    const airPromise = hasFreshExtra
        ? Promise.resolve(cachedExtra!.data.airQuality)
        : fetchAirQuality(lat, lon, region, dataGoKey)

    const [ncstRes, vsrtRes, shrtItems, today0200Items] = await Promise.all([
        fetchKmaWithFallback<KmaNcstItem>(
            "VilageFcstInfoService_2.0/getUltraSrtNcst",
            [
                { pageNo: 1, numOfRows: 100, dataType: "JSON", ...ncst0, nx, ny, authKey: kmaApiKey },
                { pageNo: 1, numOfRows: 100, dataType: "JSON", ...ncst1, nx, ny, authKey: kmaApiKey },
            ],
            8000
        ).catch(() => [] as KmaNcstItem[]),
        fetchKmaWithFallback<KmaFcstItem>(
            "VilageFcstInfoService_2.0/getUltraSrtFcst",
            [
                { pageNo: 1, numOfRows: 100, dataType: "JSON", ...vsrt0, nx, ny, authKey: kmaApiKey },
                { pageNo: 1, numOfRows: 100, dataType: "JSON", ...vsrt1, nx, ny, authKey: kmaApiKey },
            ],
            8000
        ).catch(() => [] as KmaFcstItem[]),
        fetchKmaWithFallback<KmaFcstItem>(
            "VilageFcstInfoService_2.0/getVilageFcst",
            [
                { pageNo: 1, numOfRows: 1500, dataType: "JSON", ...shrt0, nx, ny, authKey: kmaApiKey },
                { pageNo: 1, numOfRows: 1500, dataType: "JSON", ...shrt1, nx, ny, authKey: kmaApiKey },
            ],
            12000
        ),
        needToday0200
            ? fetchKmaItems<KmaFcstItem>(
                  "VilageFcstInfoService_2.0/getVilageFcst",
                  {
                      pageNo: 1,
                      numOfRows: 300,
                      dataType: "JSON",
                      base_date: nowKst.yyyymmdd,
                      base_time: "0200",
                      nx,
                      ny,
                      authKey: kmaApiKey,
                  },
                  8000
              ).catch(() => [] as KmaFcstItem[])
            : Promise.resolve([] as KmaFcstItem[]),
    ])

    // 2단계: 부가 기상청 지표(UV·꽃가루·ASOS) 10분 캐시 적용 조회 (일시 실패 시 이전 정상값 보존, 최초 응답은 2.2초 상한)
    const prevExtra = cachedExtra?.data
    const extraPromise = hasFreshExtra
        ? Promise.resolve(cachedExtra!.data)
        : Promise.all([
              airPromise,
              fetchKmaUvAndPollen(region, nowMs, kmaApiKey),
              fetchKmaAsos(region, nowMs, kmaApiKey),
          ]).then(([airQuality, uvPollen, asos]) => {
              const data = {
                  airQuality: airQuality ?? prevExtra?.airQuality,
                  uv: uvPollen.uv ?? prevExtra?.uv,
                  pollen: uvPollen.pollen ?? prevExtra?.pollen,
                  pressure: asos.pressure ?? prevExtra?.pressure,
                  visibility: asos.visibility ?? prevExtra?.visibility,
                  asosDewPoint: asos.asosDewPoint ?? prevExtra?.asosDewPoint,
                  yesterday: asos.yesterday ?? prevExtra?.yesterday,
              }
              const ttl =
                  data.pressure !== undefined && data.visibility !== undefined
                      ? DETAILS_EXTRA_CACHE_TTL_MS
                      : 60 * 1000
              detailsExtraCache.set(extraKey, {
                  expiresAt: Date.now() + ttl,
                  data,
              })
              return data
          })

    const extraDetails: {
        airQuality?: WeatherAirQuality
        uv?: WeatherUvIndex
        pollen?: WeatherPollen
        pressure?: number
        visibility?: number
        asosDewPoint?: number
        yesterday?: { minTemp: number; maxTemp: number }
    } = hasFreshExtra
        ? await extraPromise
        : await Promise.race([
              extraPromise,
              delay(forceRefresh ? 3000 : 2200).then(() => prevExtra ?? {}),
          ])

    // 1) 초단기실황 파싱
    const ncstMap: Record<string, number> = {}
    for (const item of ncstRes) {
        const val = Number(item.obsrValue)
        if (Number.isFinite(val)) ncstMap[item.category] = val
    }

    // 2) 초단기예보 파싱 (현재 시각 기준 가장 가까운 예보 시각의 SKY/LGT/보조값)
    const vsrtBySlot = new Map<string, Record<string, number>>()
    for (const item of vsrtRes) {
        const slot = `${item.fcstDate}${item.fcstTime}`
        let rec = vsrtBySlot.get(slot)
        if (!rec) {
            rec = {}
            vsrtBySlot.set(slot, rec)
        }
        const val = Number(item.fcstValue)
        if (Number.isFinite(val)) rec[item.category] = val
    }
    const sortedVsrtSlots = Array.from(vsrtBySlot.keys()).sort()
    const nearestVsrt = sortedVsrtSlots.length > 0 ? vsrtBySlot.get(sortedVsrtSlots[0]) : undefined

    // 3) 단기예보 파싱
    const shrtBySlot = new Map<string, Record<string, number>>()
    const dayMinMax = new Map<
        string,
        { tmn?: number; tmx?: number; minTmp: number; maxTmp: number; tmpCount: number; maxPop: number }
    >()

    const recordForDay = (ymd: string, category: string, val: number) => {
        let entry = dayMinMax.get(ymd)
        if (!entry) {
            entry = { minTmp: Infinity, maxTmp: -Infinity, tmpCount: 0, maxPop: 0 }
            dayMinMax.set(ymd, entry)
        }
        if (category === "TMN") entry.tmn = val
        else if (category === "TMX") entry.tmx = val
        else if (category === "TMP") {
            entry.minTmp = Math.min(entry.minTmp, val)
            entry.maxTmp = Math.max(entry.maxTmp, val)
            entry.tmpCount += 1
        } else if (category === "POP") {
            entry.maxPop = Math.max(entry.maxPop, val)
        }
    }

    for (const item of today0200Items) {
        if (item.fcstDate !== nowKst.yyyymmdd) continue
        const val = Number(item.fcstValue)
        if (Number.isFinite(val)) recordForDay(item.fcstDate, item.category, val)
    }

    for (const item of shrtItems) {
        const slot = `${item.fcstDate}${item.fcstTime}`
        let rec = shrtBySlot.get(slot)
        if (!rec) {
            rec = {}
            shrtBySlot.set(slot, rec)
        }
        const val = Number(item.fcstValue)
        if (Number.isFinite(val)) {
            rec[item.category] = val
            recordForDay(item.fcstDate, item.category, val)
        }
    }

    const sortedShrtSlots = Array.from(shrtBySlot.keys()).sort()
    const nowSlot = `${nowKst.yyyymmdd}${String(nowKst.hour).padStart(2, "0")}00`
    const nearestShrtSlot = sortedShrtSlots.find((s) => s >= nowSlot) ?? sortedShrtSlots[0]
    const nearestShrt = nearestShrtSlot ? shrtBySlot.get(nearestShrtSlot) : undefined

    // 현재 날씨 합성
    const currentTemp = ncstMap.T1H ?? nearestVsrt?.T1H ?? nearestShrt?.TMP ?? 0
    const currentReh = ncstMap.REH ?? nearestVsrt?.REH ?? nearestShrt?.REH ?? 50
    const currentWsd = ncstMap.WSD ?? nearestVsrt?.WSD ?? nearestShrt?.WSD ?? 1
    const currentVec = ncstMap.VEC ?? nearestVsrt?.VEC ?? nearestShrt?.VEC ?? 0
    const currentPty = ncstMap.PTY ?? nearestVsrt?.PTY ?? nearestShrt?.PTY ?? 0
    const currentSky = nearestVsrt?.SKY ?? nearestShrt?.SKY ?? 1
    const currentLgt = nearestVsrt?.LGT ?? 0

    const currentWeather = kmaSkyPtyToWeather(currentSky, currentPty, nowKst.hour, currentLgt)
    const feelsLike = calcKmaFeelsLike(currentTemp, currentReh, currentWsd)
    const dewPoint = extraDetails.asosDewPoint ?? Math.round(calcDewPoint(currentTemp, currentReh))

    const todayAgg = dayMinMax.get(nowKst.yyyymmdd)
    const todayMin =
        todayAgg?.tmn ??
        (todayAgg && Number.isFinite(todayAgg.minTmp)
            ? Math.min(todayAgg.minTmp, currentTemp)
            : currentTemp)
    const todayMax =
        todayAgg?.tmx ??
        (todayAgg && Number.isFinite(todayAgg.maxTmp)
            ? Math.max(todayAgg.maxTmp, currentTemp)
            : currentTemp)

    // 시간별 예보 (현재 시각 이후 24개)
    const hourly: { dt: string; temp: number; pop: number; iconCode: string }[] = []
    for (const slot of sortedShrtSlots) {
        if (slot <= nowSlot) continue
        const rec = shrtBySlot.get(slot)
        if (!rec || rec.TMP === undefined) continue
        const ymd = slot.slice(0, 8)
        const hh = slot.slice(8, 10)
        const hour = Number(hh)
        const w = kmaSkyPtyToWeather(rec.SKY ?? 1, rec.PTY ?? 0, hour)
        hourly.push({
            dt: `${formatYmdToIso(ymd)} ${hh}:00:00`,
            temp: rec.TMP,
            pop: Math.max(0, Math.min(1, (rec.POP ?? 0) / 100)),
            iconCode: w.iconCode,
        })
        if (hourly.length >= 24) break
    }

    // 일별 예보 (내일부터 최대 7일, 단기예보 우선 + 중기예보 보충)
    const byDateIcons = new Map<string, { am?: string; pm?: string }>()
    for (const slot of sortedShrtSlots) {
        const ymd = slot.slice(0, 8)
        if (ymd <= nowKst.yyyymmdd) continue
        const rec = shrtBySlot.get(slot)
        if (!rec) continue
        const hour = Number(slot.slice(8, 10))
        let icons = byDateIcons.get(ymd)
        if (!icons) {
            icons = {}
            byDateIcons.set(ymd, icons)
        }
        const dayIcon = kmaSkyPtyToWeather(rec.SKY ?? 1, rec.PTY ?? 0, 12).iconCode
        if (hour <= 12 && (!icons.am || hour === 9)) {
            icons.am = dayIcon
        }
        if (hour >= 13 && (!icons.pm || hour === 15)) {
            icons.pm = dayIcon
        }
    }

    const forecastMap = new Map<string, WeatherCardForecastItem>()
    const futureYmds = Array.from(dayMinMax.keys())
        .filter((ymd) => ymd > nowKst.yyyymmdd)
        .sort()

    for (const ymd of futureYmds) {
        const agg = dayMinMax.get(ymd)!
        const hasFullDay = (agg.tmn !== undefined && agg.tmx !== undefined) || agg.tmpCount >= 12
        if (!hasFullDay) continue
        const minVal = agg.tmn ?? agg.minTmp
        const maxVal = agg.tmx ?? agg.maxTmp
        if (!Number.isFinite(minVal) || !Number.isFinite(maxVal)) continue
        const icons = byDateIcons.get(ymd)
        const isoDate = formatYmdToIso(ymd)
        forecastMap.set(ymd, {
            date: isoDate,
            weekday: weekdayKoreanFromIsoDate(isoDate),
            minTemp: Math.round(minVal),
            maxTemp: Math.round(maxVal),
            iconCodeAM: icons?.am ?? icons?.pm ?? "01d",
            iconCodePM: icons?.pm ?? icons?.am ?? "01d",
            pop: Math.round(agg.maxPop),
        })
    }

    // 7일치 미만이면 중기예보(getMidTa + getMidLandFcst)로 D+4~D+10 보충 (30분 캐시, 15초 타임아웃)
    if (forecastMap.size < 7) {
        const midKey = `${region.taRegId}:${region.landRegId}`
        const cachedMid = midFcstCache.get(midKey)

        let midTmFc = cachedMid?.tmFc ?? ""
        let midTaItem: Record<string, any> | undefined = cachedMid?.taItem
        let midLandItem: Record<string, any> | undefined = cachedMid?.landItem

        if (!cachedMid || cachedMid.expiresAt <= nowMs) {
            const midCandidates: string[] = []
            if (nowKst.hour > 18 || (nowKst.hour === 18 && nowKst.minute >= 10)) {
                midCandidates.push(`${nowKst.yyyymmdd}1800`)
                midCandidates.push(`${addDaysToYmd(nowKst.yyyymmdd, -1)}1800`)
            } else {
                midCandidates.push(`${addDaysToYmd(nowKst.yyyymmdd, -1)}1800`)
                if (nowKst.hour > 6 || (nowKst.hour === 6 && nowKst.minute >= 10)) {
                    midCandidates.push(`${nowKst.yyyymmdd}0600`)
                }
            }

            try {
                for (const tmFc of midCandidates) {
                    try {
                        const taList = await fetchKmaItems<Record<string, any>>(
                            "MidFcstInfoService/getMidTa",
                            {
                                pageNo: 1,
                                numOfRows: 10,
                                dataType: "JSON",
                                regId: region.taRegId,
                                tmFc,
                                authKey: kmaApiKey,
                            },
                            10000
                        )
                        if (!taList[0]) continue

                        const landList = await fetchKmaItems<Record<string, any>>(
                            "MidFcstInfoService/getMidLandFcst",
                            {
                                pageNo: 1,
                                numOfRows: 10,
                                dataType: "JSON",
                                regId: region.landRegId,
                                tmFc,
                                authKey: kmaApiKey,
                            },
                            10000
                        ).catch(() => [] as Record<string, any>[])

                        midTmFc = tmFc
                        midTaItem = taList[0]
                        midLandItem = landList[0] ?? {}
                        if (landList[0]) {
                            midFcstCache.set(midKey, {
                                expiresAt: Date.now() + MID_FCST_CACHE_TTL_MS,
                                tmFc,
                                taItem: taList[0],
                                landItem: landList[0],
                            })
                        }
                        break
                    } catch {
                        // try next candidate
                    }
                }
            } catch {
                // 실패 시 이전 캐시 유지
            }
        }

        if (midTaItem && midTmFc) {
            const land = midLandItem ?? {}
            const tmFcYmd = midTmFc.slice(0, 8)
            for (let d = 4; d <= 10 && forecastMap.size < 7; d++) {
                const targetYmd = addDaysToYmd(tmFcYmd, d)
                if (targetYmd <= nowKst.yyyymmdd || forecastMap.has(targetYmd)) continue
                const minVal = Number(midTaItem[`taMin${d}`])
                const maxVal = Number(midTaItem[`taMax${d}`])
                if (!Number.isFinite(minVal) || !Number.isFinite(maxVal)) continue
                const isoDate = formatYmdToIso(targetYmd)
                const wfAm = d <= 7 ? land[`wf${d}Am`] : land[`wf${d}`]
                const wfPm = d <= 7 ? land[`wf${d}Pm`] : land[`wf${d}`]
                const rnAm = Number(d <= 7 ? land[`rnSt${d}Am`] : land[`rnSt${d}`])
                const rnPm = Number(d <= 7 ? land[`rnSt${d}Pm`] : land[`rnSt${d}`])
                const pop = Math.max(
                    Number.isFinite(rnAm) ? rnAm : 0,
                    Number.isFinite(rnPm) ? rnPm : 0
                )
                forecastMap.set(targetYmd, {
                    date: isoDate,
                    weekday: weekdayKoreanFromIsoDate(isoDate),
                    minTemp: Math.round(minVal),
                    maxTemp: Math.round(maxVal),
                    iconCodeAM: kmaMidTextToIcon(wfAm),
                    iconCodePM: kmaMidTextToIcon(wfPm),
                    pop,
                })
            }
        }
    }

    const forecast = Array.from(forecastMap.entries())
        .sort(([a], [b]) => a.localeCompare(b))
        .slice(0, 7)
        .map(([, v]) => v)

    const astronomy = computeAstronomy(lat, lon, nowMs)
    const activity = calcRunningActivity(currentTemp, currentPty, currentWsd, extraDetails.airQuality)
    const summary = buildWeatherSummary(
        todayMin,
        todayMax,
        currentPty,
        extraDetails.yesterday,
        extraDetails.airQuality
    )

    const details: WeatherDetails = {
        humidity: Math.round(currentReh),
        windSpeed: Math.round(currentWsd * 10) / 10,
        windDirection: Math.round(currentVec),
        windDirectionText: windDirToKorean(currentVec),
        dewPoint,
        pressure: extraDetails.pressure,
        visibility: extraDetails.visibility,
        yesterday: extraDetails.yesterday,
        airQuality: extraDetails.airQuality,
        uv: extraDetails.uv,
        pollen: extraDetails.pollen,
        astronomy,
        activity,
        summary,
    }

    let resolvedLocation: string | undefined = undefined
    try {
        resolvedLocation = await Promise.race([locationPromise, delay(400).then(() => undefined)])
    } catch {
        resolvedLocation = undefined
    }

    return {
        location: resolvedLocation ?? region.name,
        temperature: Math.round(currentTemp),
        feelsLike: Math.round(feelsLike),
        minTemp: Math.round(todayMin),
        maxTemp: Math.round(todayMax),
        condition: currentWeather.condition,
        iconCode: currentWeather.iconCode,
        forecast,
        hourly,
        lastUpdated: new Date().toISOString(),
        details,
    }
}

async function resolveIpCoords(request: Request): Promise<{ lat: number; lon: number } | undefined> {
    const forwarded = request.headers.get("x-forwarded-for")?.split(",")[0]?.trim()
    const realIp = request.headers.get("x-real-ip")?.trim()
    const rawIp = forwarded || realIp || ""
    const isPrivateOrLocal =
        !rawIp ||
        rawIp === "::1" ||
        rawIp.startsWith("127.") ||
        rawIp.startsWith("10.") ||
        rawIp.startsWith("192.168.") ||
        /^172\.(1[6-9]|2\d|3[01])\./.test(rawIp)

    const cacheKey = isPrivateOrLocal ? "self" : rawIp
    const cached = ipGeoCache.get(cacheKey)
    if (cached && cached.expiresAt > Date.now()) {
        return { lat: cached.lat, lon: cached.lon }
    }

    try {
        const ipPath = isPrivateOrLocal ? "" : `/${encodeURIComponent(rawIp)}`
        const res = await fetchWithTimeout(
            `http://ip-api.com/json${ipPath}?fields=status,lat,lon`,
            undefined,
            1800
        )
        if (res.ok) {
            const json = (await res.json()) as { status?: string; lat?: number; lon?: number }
            if (json.status === "success" && Number.isFinite(json.lat) && Number.isFinite(json.lon)) {
                const coords = { lat: json.lat as number, lon: json.lon as number }
                ipGeoCache.set(cacheKey, {
                    expiresAt: Date.now() + 30 * 60 * 1000,
                    ...coords,
                })
                return coords
            }
        }
    } catch {
        // fallback to env coords
    }
    return undefined
}

// ============================================================================
// OpenWeatherMap 구현 (WEATHER_PROVIDER=openweathermap 설정 시 사용)
// ============================================================================

async function fetchOpenWeatherPayload(
    lat: number,
    lon: number,
    apiKey: string,
    locationPromise: Promise<string | undefined>
): Promise<WeatherCardData> {
    const currentUrl = `${OPENWEATHER_BASE}/weather?lat=${lat}&lon=${lon}&appid=${apiKey}&units=metric&lang=kr`
    const forecastUrl = `${OPENWEATHER_BASE}/forecast?lat=${lat}&lon=${lon}&appid=${apiKey}&units=metric&lang=kr`

    const [currentRes, forecastRes] = await Promise.all([
        fetchWithTimeout(currentUrl, undefined, 3500),
        fetchWithTimeout(forecastUrl, undefined, 3500),
    ])

    if (!currentRes.ok) throw new Error("Current weather fetch failed")
    if (!forecastRes.ok) throw new Error("Forecast fetch failed")
    const [current, forecastJson] = await Promise.all([currentRes.json(), forecastRes.json()])

    const byDate: Record<string, DayAgg> = {}
    const hourlyArray: { dt: string; temp: number; pop: number; iconCode: string }[] = []

    const nowDate = new Date()
    const tomorrowEnd = new Date(nowDate)
    tomorrowEnd.setDate(tomorrowEnd.getDate() + 2)

    for (const item of forecastJson.list) {
        const [date, time] = item.dt_txt.split(" ")
        const hour = Number(time.split(":")[0])

        const temp = item.main.temp
        const iconCode = item.weather[0].icon

        const itemDate = new Date(item.dt_txt)
        if (itemDate >= nowDate && itemDate < tomorrowEnd) {
            hourlyArray.push({ dt: item.dt_txt, temp, pop: item.pop ?? 0, iconCode })
        }

        if (!byDate[date]) {
            byDate[date] = {
                min: temp,
                max: temp,
            }
        }

        const day = byDate[date]
        const pop = item.pop ?? 0
        const rain = item.rain?.["3h"] ?? item.snow?.["3h"] ?? 0
        void pop
        void rain

        day.min = Math.min(day.min, temp)
        day.max = Math.max(day.max, temp)

        if (hour <= 12 && !day.iconAM) {
            day.iconAM = iconCode
        }

        if (hour >= 13 && !day.iconPM) {
            day.iconPM = iconCode
        }
    }

    const forecast: WeatherCardForecastItem[] = Object.entries(byDate)
        .slice(0, 5)
        .map(([date, v]) => {
            const d = new Date(date)
            return {
                date,
                weekday: weekdayKorean(d),
                minTemp: Math.round(v.min),
                maxTemp: Math.round(v.max),
                iconCodeAM: v.iconAM ?? "01d",
                iconCodePM: v.iconPM ?? "01n",
            }
        })
        .slice(1)

    let resolvedLocation: string | undefined = undefined
    try {
        resolvedLocation = await Promise.race([locationPromise, delay(250).then(() => undefined)])
    } catch {
        resolvedLocation = undefined
    }

    return {
        location: resolvedLocation ?? current.name,
        temperature: Math.round(current.main.temp),
        feelsLike: Math.round(current.main.feels_like),
        minTemp: Math.round(current.main.temp_min),
        maxTemp: Math.round(current.main.temp_max),
        condition: toCondition(current.weather[0].main, current.clouds?.all),
        iconCode: current.weather[0].icon,
        forecast,
        hourly: hourlyArray,
        lastUpdated: new Date().toISOString(),
    }
}

export async function loader({ request }: { request: Request }) {
    const openWeatherApiKey = process.env.OPENWEATHER_API_KEY
    const kmaApiKey = process.env.KMA_API_KEY
    const dataGoKey = process.env.DATA_GO_KR_API_KEY
    const providerRaw = (process.env.WEATHER_PROVIDER ?? "").trim().toLowerCase()
    const provider = providerRaw === "openweathermap" ? "openweathermap" : "kma"

    const toFiniteNumber = (value: string | null): number | undefined => {
        if (!value) return undefined
        const n = Number(value)
        return Number.isFinite(n) ? n : undefined
    }

    const url = new URL(request.url)
    const searchQuery = url.searchParams.get("search")?.trim()
    if (searchQuery) {
        const kmaMapped = searchLocationsKma(searchQuery)
        if (kmaMapped.length > 0) {
            return Response.json(kmaMapped, { headers: { "cache-control": "no-store" } })
        }

        try {
            const nomRes = await fetchWithTimeout(
                `https://nominatim.openstreetmap.org/search?q=${encodeURIComponent(searchQuery)}&format=jsonv2&addressdetails=1&accept-language=ko&limit=6`,
                {
                    headers: {
                        "User-Agent": "DashboardApp/1.0",
                    },
                },
                3500
            )
            if (nomRes.ok) {
                const list = (await nomRes.json()) as Array<{
                    lat?: string
                    lon?: string
                    display_name?: string
                    address?: Record<string, string>
                }>
                const mapped = (Array.isArray(list) ? list : [])
                    .map((item) => {
                        const latNum = Number(item.lat)
                        const lonNum = Number(item.lon)
                        if (!Number.isFinite(latNum) || !Number.isFinite(lonNum)) return null
                        const addr = item.address ?? {}
                        const parts = [
                            addr.province || addr.state,
                            addr.city || addr.county || addr.town,
                            addr.borough || addr.district || addr.suburb,
                            addr.quarter || addr.neighbourhood || addr.village,
                        ]
                            .map((s) => (s ?? "").trim())
                            .filter(Boolean)
                        const deduped = Array.from(new Set(parts))
                        const name =
                            deduped.length > 0
                                ? deduped.join(" ")
                                : (item.display_name ?? searchQuery)
                                      .split(",")
                                      .slice(0, 3)
                                      .reverse()
                                      .map((s) => s.trim())
                                      .join(" ")
                        return { name, lat: latNum, lon: lonNum }
                    })
                    .filter((x): x is { name: string; lat: number; lon: number } => Boolean(x))
                if (mapped.length > 0) {
                    return Response.json(mapped, { headers: { "cache-control": "no-store" } })
                }
            }
        } catch {
            // fallback to OpenWeather geocoding
        }

        if (openWeatherApiKey) {
            try {
                const geoRes = await fetchWithTimeout(
                    `${OPENWEATHER_GEO_BASE}/direct?q=${encodeURIComponent(searchQuery)}&limit=5&appid=${openWeatherApiKey}`,
                    undefined,
                    3000
                )
                if (!geoRes.ok) return Response.json([])
                const list = (await geoRes.json()) as Array<
                    OpenWeatherReverseGeoItem & { lat?: number; lon?: number }
                >
                const mapped = (Array.isArray(list) ? list : [])
                    .filter((x) => typeof x.lat === "number" && typeof x.lon === "number")
                    .map((x) => {
                        const place = formatLocationFromOpenWeatherGeo(x) || x.name || searchQuery
                        const label =
                            x.country && !place.includes(x.country)
                                ? `${place}, ${x.country}`
                                : place
                        return {
                            name: label,
                            lat: x.lat as number,
                            lon: x.lon as number,
                        }
                    })
                return Response.json(mapped, { headers: { "cache-control": "no-store" } })
            } catch {
                return Response.json([])
            }
        }
        return Response.json([], { headers: { "cache-control": "no-store" } })
    }

    if (provider === "kma" && !kmaApiKey) {
        return new Response("Missing KMA_API_KEY", { status: 500 })
    }
    if (provider === "openweathermap" && !openWeatherApiKey) {
        return new Response("Missing OPENWEATHER_API_KEY", { status: 500 })
    }

    const latParam = toFiniteNumber(url.searchParams.get("lat"))
    const lonParam = toFiniteNumber(url.searchParams.get("lon"))

    const autoLocationEnabled =
        String(process.env.LOCATION_AUTO ?? process.env.VITE_LOCATION_AUTO ?? "")
            .trim()
            .toLowerCase() === "true"
    const ipCoords =
        (latParam === undefined || lonParam === undefined) && autoLocationEnabled
            ? await resolveIpCoords(request)
            : undefined

    const latEnv = toFiniteNumber(process.env.LOCATION_LAT ?? process.env.VITE_LOCATION_LAT ?? null)
    const lonEnv = toFiniteNumber(process.env.LOCATION_LON ?? process.env.VITE_LOCATION_LON ?? null)

    const lat = latParam ?? ipCoords?.lat ?? latEnv
    const lon = lonParam ?? ipCoords?.lon ?? lonEnv

    if (lat === undefined || lon === undefined) {
        return new Response(
            "Missing location. Provide ?lat=...&lon=... or set LOCATION_LAT/LOCATION_LON",
            { status: 400 }
        )
    }

    const key = cacheKeyForLatLon(lat, lon, provider)
    const cachedWeather = weatherCache.get(key)
    const urlParams = url.searchParams
    const upd = urlParams.get("update")
    const forceRefresh = upd === "1" || upd === "true" || request.method === "POST"

    if (cachedWeather && cachedWeather.expiresAt > Date.now() && !forceRefresh) {
        return new Response(JSON.stringify(cachedWeather.payload), {
            status: 200,
            headers: {
                "content-type": "application/json; charset=utf-8",
                "cache-control": "public, max-age=600",
            },
        })
    }

    const locationPromise = resolveLocationFast(lat, lon, openWeatherApiKey)

    let payload: WeatherCardData
    try {
        payload =
            provider === "openweathermap"
                ? await fetchOpenWeatherPayload(lat, lon, openWeatherApiKey!, locationPromise)
                : await fetchKmaPayload(lat, lon, kmaApiKey!, dataGoKey, locationPromise, forceRefresh)
    } catch (err) {
        if (cachedWeather) {
            return new Response(JSON.stringify(cachedWeather.payload), {
                status: 200,
                headers: {
                    "content-type": "application/json; charset=utf-8",
                    "cache-control": "public, max-age=600",
                    "x-cache-stale": "true",
                },
            })
        }
        throw err
    }

    weatherCache.set(key, {
        expiresAt: Date.now() + WEATHER_CACHE_TTL_MS,
        payload,
    })

    return new Response(JSON.stringify(payload), {
        status: 200,
        headers: {
            "content-type": "application/json; charset=utf-8",
            "cache-control": forceRefresh ? "no-store" : "public, max-age=900",
        },
    })
}
