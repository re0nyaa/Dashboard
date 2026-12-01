import { useEffect, useState, useRef, useCallback } from "react"
import { fetchWeather, getLocationPreference, type WeatherCardData } from "../utils/weather"
import { FaLocationDot } from "react-icons/fa6"
import { FaRedoAlt } from "react-icons/fa"

function LargeWeatherIcon({ iconCode }: { iconCode?: string }) {
    if (iconCode) {
        return <OWIcon icon={iconCode} size={180} />
    }
    return null
}

function SmallWeatherIcon({ iconCode }: { iconCode?: string }) {
    if (iconCode) {
        return <OWIcon icon={iconCode} size={48} />
    }
    return null
}

function OWIcon({ icon, size = 150 }: { icon: string; size?: number }) {
    return <img src={`/weather/${icon}.svg`} width={size} height={size} alt="" draggable={false} />
}

const WEATHER_CACHE_KEY = "dashboard.weather.data.v1"
const WEATHER_CLIENT_TTL_MS = 15 * 60 * 1000
let memoryWeatherCache: { key: string; data: WeatherCardData } | null = null

function weatherCacheKeyForPref(pref: ReturnType<typeof getLocationPreference>): string {
    return pref.mode === "manual"
        ? `manual:${pref.lat.toFixed(3)},${pref.lon.toFixed(3)}`
        : "auto"
}

function loadWeatherCache(): WeatherCardData | null {
    const key = weatherCacheKeyForPref(getLocationPreference())
    if (memoryWeatherCache && memoryWeatherCache.key === key) {
        return memoryWeatherCache.data
    }
    if (typeof window === "undefined") return null
    try {
        const raw = localStorage.getItem(WEATHER_CACHE_KEY)
        if (!raw) return null
        const parsed = JSON.parse(raw) as { key?: string; data?: WeatherCardData }
        if (parsed?.key === key && parsed.data && typeof parsed.data === "object") {
            memoryWeatherCache = { key, data: parsed.data }
            return parsed.data
        }
    } catch {
        // ignore
    }
    return null
}

function saveWeatherCache(data: WeatherCardData): void {
    const key = weatherCacheKeyForPref(getLocationPreference())
    memoryWeatherCache = { key, data }
    if (typeof window === "undefined") return
    try {
        localStorage.setItem(WEATHER_CACHE_KEY, JSON.stringify({ key, data }))
    } catch {
        // ignore
    }
}

export function WeatherWidget() {
    const [data, setData] = useState<WeatherCardData | null>(() => loadWeatherCache())
    const [showDetail, setShowDetail] = useState(false)

    const containerRef = useRef<HTMLDivElement | null>(null)
    const detailRef = useRef<HTMLDivElement | null>(null)
    const dragScrollRef = useRef<{
        active: boolean
        startY: number
        startX: number
        startScrollTop: number
        axisLocked: "none" | "y" | "x"
    } | null>(null)
    const isCancelledRef = useRef(false)
    const [lastUpdated, setLastUpdated] = useState<Date | null>(() => {
        const c = loadWeatherCache()
        return c?.lastUpdated ? new Date(c.lastUpdated) : null
    })
    const [isRefreshing, setIsRefreshing] = useState(false)

    const autoLocationRaw =
        (import.meta as any).env?.VITE_LOCATION_AUTO ?? (import.meta as any).env?.LOCATION_AUTO
    const autoLocation =
        String(autoLocationRaw ?? "")
            .trim()
            .toLowerCase() === "true"

    const getCoords = () =>
        new Promise<{ lat: number; lon: number } | null>((resolve) => {
            if (!("geolocation" in navigator)) return resolve(null)

            navigator.geolocation.getCurrentPosition(
                (pos) =>
                    resolve({
                        lat: pos.coords.latitude,
                        lon: pos.coords.longitude,
                    }),
                () => resolve(null),
                {
                    enableHighAccuracy: false,
                    timeout: 6000,
                    maximumAge: 10 * 60 * 1000,
                }
            )
        })

    const readCachedCoords = (): { lat: number; lon: number } | null => {
        try {
            const raw = localStorage.getItem("weather:lastCoords")
            if (!raw) return null
            const parsed = JSON.parse(raw) as {
                lat?: unknown
                lon?: unknown
                ts?: unknown
            }
            const lat = Number(parsed.lat)
            const lon = Number(parsed.lon)
            const ts = Number(parsed.ts)
            if (!Number.isFinite(lat) || !Number.isFinite(lon)) return null
            if (!Number.isFinite(ts)) return { lat, lon }

            // 10분 이내 좌표만 즉시 사용
            if (Date.now() - ts > 10 * 60 * 1000) return null
            return { lat, lon }
        } catch {
            return null
        }
    }

    const writeCachedCoords = (coords: { lat: number; lon: number }) => {
        try {
            localStorage.setItem(
                "weather:lastCoords",
                JSON.stringify({ ...coords, ts: Date.now() })
            )
        } catch {
            // ignore
        }
    }

    const load = useCallback(async (force = false) => {
        if (!force) {
            const cachedWeather = loadWeatherCache()
            const updatedAt = cachedWeather?.lastUpdated ? Date.parse(cachedWeather.lastUpdated) : NaN
            if (Number.isFinite(updatedAt) && Date.now() - updatedAt < WEATHER_CLIENT_TTL_MS) {
                return
            }
        }

        const applyData = (next: WeatherCardData | null) => {
            if (!isCancelledRef.current && next) {
                saveWeatherCache(next)
                setData(next)
                setLastUpdated(next.lastUpdated ? new Date(next.lastUpdated) : new Date())
            }
        }

        const pref = getLocationPreference()
        if (pref.mode === "manual") {
            applyData(await fetchWeather({ lat: pref.lat, lon: pref.lon }, force))
            return
        }

        if (autoLocation) {
            const cached = readCachedCoords()
            if (cached) {
                applyData(await fetchWeather(cached, force))
                return
            }

            if (force) {
                const coords = await getCoords()
                if (coords) {
                    writeCachedCoords(coords)
                    applyData(await fetchWeather(coords, true))
                    return
                }
                applyData(await fetchWeather(undefined, true))
                return
            }

            applyData(await fetchWeather(undefined, false))
            const coords = await getCoords()
            if (!coords) return
            writeCachedCoords(coords)
            applyData(await fetchWeather(coords, false))
            return
        }

        applyData(await fetchWeather(undefined, force))
    }, [])

    useEffect(() => {
        isCancelledRef.current = false
        load()
        const onLocationChange = () => {
            void load(true)
        }
        const onVisibilityChange = () => {
            if (document.visibilityState === "visible") {
                void load(false)
            }
        }
        window.addEventListener("dashboard:location-changed", onLocationChange)
        document.addEventListener("visibilitychange", onVisibilityChange)
        const interval = window.setInterval(() => void load(false), 60 * 1000)
        return () => {
            isCancelledRef.current = true
            window.removeEventListener("dashboard:location-changed", onLocationChange)
            document.removeEventListener("visibilitychange", onVisibilityChange)
            window.clearInterval(interval)
        }
    }, [load])
    const location = data?.location ?? "알 수 없는 위치"
    const temperature = data?.temperature ?? 0
    const condition = data?.condition ?? "정보 없음"
    const minTemp = data?.minTemp ?? temperature
    const maxTemp = data?.maxTemp ?? temperature
    const feelsLike = data?.feelsLike ?? temperature
    const forecastAll = (data?.forecast ?? []).slice(0, 7)
    const hourly = data?.hourly ?? []
    const details = data?.details

    const gradientMap: Record<string, [string, string]> = {
        맑음: ["#538FFF", "#C7DBFF"],
        흐림: ["#8A94A6", "#D1D6DE"],
        비: ["#4A6FA5", "#AFC4DE"],
        눈: ["#D9D9D9", "#B7D6E3"],
        뇌우: ["#3B3F58", "#8A90B2"],
        안개: ["#7FAFD1", "#D6E4F0"],
        "구름 약간": ["#7FAFD1", "#D6E4F0"],
        "구름 많음": ["#7FAFD1", "#D6E4F0"],
    }

    const [fromHex, toHex] = gradientMap[condition] ?? ["#38BDF8", "#DBEAFE"]

    const isNight = data?.iconCode?.endsWith("n")

    let finalFrom = fromHex
    let finalTo = toHex

    if (isNight) {
        const fromHsl = hexToHsl(fromHex)
        const toHsl = hexToHsl(toHex)

        finalFrom = hslToHex(fromHsl.h, Math.max(fromHsl.s - 25, 0), Math.max(fromHsl.l - 40, 8))

        finalTo = hslToHex(toHsl.h, Math.max(toHsl.s - 30, 0), Math.max(toHsl.l - 30, 12))
    }

    const formatTime = (d: Date) =>
        d.toLocaleTimeString("ko-KR", { hour: "numeric", minute: "numeric" })

    const formatAmPm = (hhmm?: string) => {
        if (!hhmm || !hhmm.includes(":")) return "-"
        const [hStr, mStr] = hhmm.split(":")
        const h = Number(hStr)
        if (!Number.isFinite(h)) return hhmm
        const prefix = h < 12 ? "오전" : "오후"
        const h12 = h % 12 === 0 ? 12 : h % 12
        return `${prefix} ${h12}:${mStr}`
    }

    const gradeBarColor = (grade?: string) => {
        switch (grade) {
            case "좋음":
            case "낮음":
            case "없음":
                return "#38BDF8"
            case "보통":
                return "#4ADE80"
            case "높음":
            case "나쁨":
                return "#FB923C"
            case "매우 높음":
            case "매우 나쁨":
            case "위험":
                return "#F87171"
            default:
                return "#94A3B8"
        }
    }

    const pm10Pct = Math.min(100, Math.max(6, ((details?.airQuality?.pm10 ?? 0) / 150) * 100))
    const pm25Pct = Math.min(100, Math.max(6, ((details?.airQuality?.pm25 ?? 0) / 75) * 100))
    const uvPct = Math.min(100, Math.max(4, ((details?.uv?.value ?? 0) / 11) * 100))
    const humidityPct = Math.min(100, Math.max(0, details?.humidity ?? 0))
    const pressurePct = Math.min(100, Math.max(0, (((details?.pressure ?? 1013) - 960) / 100) * 100))

    const toggleDetailScroll = (e: React.MouseEvent) => {
        e.stopPropagation()
        if (!showDetail) {
            setShowDetail(true)
            detailRef.current?.scrollIntoView({ behavior: "smooth", block: "start" })
        } else {
            setShowDetail(false)
            containerRef.current?.scrollTo({ top: 0, behavior: "smooth" })
        }
    }

    const handleDragStart: React.PointerEventHandler<HTMLDivElement> = (e) => {
        if (e.button !== 0 && e.pointerType === "mouse") return
        const target = e.target as HTMLElement | null
        if (target?.closest("button, a, input, select, textarea")) return
        const el = containerRef.current
        if (!el) return
        dragScrollRef.current = {
            active: true,
            startY: e.clientY,
            startX: e.clientX,
            startScrollTop: el.scrollTop,
            axisLocked: "none",
        }
    }

    const handleDragMove: React.PointerEventHandler<HTMLDivElement> = (e) => {
        const drag = dragScrollRef.current
        const el = containerRef.current
        if (!drag || !drag.active || !el) return
        if (e.pointerType === "mouse" && e.buttons === 0) {
            dragScrollRef.current = null
            return
        }

        const dx = e.clientX - drag.startX
        const dy = e.clientY - drag.startY

        if (drag.axisLocked === "none") {
            if (Math.abs(dy) > 8 && Math.abs(dy) > Math.abs(dx)) {
                drag.axisLocked = "y"
            } else if (Math.abs(dx) > 12 && Math.abs(dx) > Math.abs(dy)) {
                drag.axisLocked = "x"
                drag.active = false
                return
            } else {
                return
            }
        }

        if (drag.axisLocked === "y") {
            el.scrollTop = drag.startScrollTop - dy
        }
    }

    const handleDragEnd = () => {
        dragScrollRef.current = null
    }

    return (
        <div
            ref={containerRef}
            onPointerDown={handleDragStart}
            onPointerMove={handleDragMove}
            onPointerUp={handleDragEnd}
            onPointerCancel={handleDragEnd}
            onScroll={(e) => {
                const top = e.currentTarget.scrollTop
                if (top > 120 && !showDetail) setShowDetail(true)
                else if (top <= 120 && showDetail) setShowDetail(false)
            }}
            className="relative w-full h-full overflow-y-auto overflow-x-hidden touch-pan-y overscroll-y-contain no-scrollbar select-none"
            style={{
                background: `linear-gradient(135deg, ${finalFrom}, ${finalTo})`,
                WebkitOverflowScrolling: "touch",
            }}
        >
            {/* 1화면: 심플 히어로 뷰 (현재 날씨 + 요약 + 시간별 예보) */}
            <div className="relative min-h-full w-full max-w-[1440px] mx-auto px-6 sm:px-14 lg:px-20 py-14 sm:py-16 flex flex-col justify-between gap-6">
                {/* 상단: 위치 & 상세/업데이트 */}
                <div className="flex items-center justify-between text-white/85">
                    <div className="flex items-center gap-2 text-base sm:text-xl font-bold">
                        <FaLocationDot className="w-4 h-4 sm:w-5 sm:h-5" />
                        <span>{location}</span>
                    </div>
                    <div className="flex items-center gap-2">
                        {details && (
                            <button
                                type="button"
                                onClick={toggleDetailScroll}
                                className="text-xs sm:text-sm font-medium bg-black/15 hover:bg-black/25 backdrop-blur-md px-3.5 py-1.5 rounded-full transition-colors cursor-pointer"
                            >
                                {showDetail ? "요약 ↑" : "상세 ↓"}
                            </button>
                        )}
                        <button
                            type="button"
                            disabled={isRefreshing}
                            className="flex items-center gap-2 text-xs sm:text-sm font-medium bg-black/15 hover:bg-black/25 backdrop-blur-md px-3.5 py-1.5 rounded-full transition-colors cursor-pointer disabled:opacity-70"
                            onClick={async (e) => {
                                e.stopPropagation()
                                if (isRefreshing) return
                                setIsRefreshing(true)
                                try {
                                    await load(true)
                                } catch (err) {
                                    console.error(err)
                                } finally {
                                    setIsRefreshing(false)
                                }
                            }}
                        >
                            <span>{lastUpdated ? formatTime(lastUpdated) : "업데이트 없음"}</span>
                            <FaRedoAlt className={`w-3 h-3 ${isRefreshing ? "animate-spin" : ""}`} />
                        </button>
                    </div>
                </div>

                {/* 중단: 현재 기온·상태·최고/최저·체감·요약 */}
                <div className="my-auto flex flex-col items-start">
                    <div className="flex items-center gap-6 sm:gap-10">
                        <div className="text-white text-[clamp(5.5rem,12vw,10rem)] font-black leading-none tracking-tight">
                            {temperature}°
                        </div>
                        <div className="-mt-4 sm:-mt-6 animate-[float-slow_5s_ease-in-out_infinite] shrink-0">
                            <LargeWeatherIcon iconCode={data?.iconCode} />
                        </div>
                    </div>
                    <div className="mt-2 text-white/95 text-[clamp(1.75rem,3.5vw,3rem)] font-extrabold leading-tight">
                        {condition}
                    </div>
                    <div className="mt-4 flex flex-wrap items-center gap-x-5 gap-y-1 text-white/85 text-base sm:text-xl font-semibold">
                        <span>
                            최고 {maxTemp}° · 최저 {minTemp}°
                        </span>
                        <span>체감 {feelsLike}°</span>
                    </div>
                    {details?.summary && (
                        <p className="mt-3 text-white/80 text-sm sm:text-base font-medium">
                            {details.summary}
                        </p>
                    )}
                </div>

                {/* 하단: 시간별 예보 */}
                <div className="rounded-3xl bg-black/15 backdrop-blur-xl ring-1 ring-white/15 px-3 sm:px-8 py-4 sm:py-6 overflow-x-auto no-scrollbar mb-4 sm:mb-6 shrink-0">
                    <div className="grid grid-cols-8 gap-1 sm:gap-3">
                        {hourly.slice(0, 8).map(({ dt, temp, pop, iconCode }, idx) => (
                            <div
                                key={idx}
                                className="flex flex-col items-center justify-center gap-1.5 text-center text-white"
                            >
                                <div className="text-xs sm:text-sm font-semibold text-white/80">
                                    {dt.split(" ")[1].slice(0, 2)}시
                                </div>
                                <div className="my-1">
                                    <SmallWeatherIcon iconCode={iconCode} />
                                </div>
                                <div className="text-sm sm:text-base font-bold leading-none">
                                    {Math.round(temp)}°
                                </div>
                                <div className="text-[11px] sm:text-xs font-medium text-sky-100/80 leading-none pt-0.5">
                                    {Math.round(pop * 100)}%
                                </div>
                            </div>
                        ))}
                    </div>
                </div>
            </div>

            {/* 2화면 (스크롤 상세 정보): 주간예보 · 대기질 · 활동/꽃가루 · 상세 지표 6종 · 일출/일몰 · 달 위상 */}
            {details && (
                <div
                    ref={detailRef}
                    className="w-full max-w-[1440px] mx-auto px-6 sm:px-14 lg:px-20 pb-16 pt-6 flex flex-col gap-5 text-white"
                >
                    {/* 주간 상세 예보 (어제 + 최대 7일 + 강수확률) */}
                    {forecastAll.length > 0 && (
                        <div className="rounded-3xl bg-black/15 backdrop-blur-xl ring-1 ring-white/15 px-6 sm:px-8 py-5">
                            <div className="flex items-center justify-between mb-3">
                                <span className="text-sm font-bold text-white/75">주간 예보</span>
                            </div>
                            <div className="divide-y divide-white/15">
                                {details.yesterday && (
                                    <div className="grid grid-cols-[80px_56px_1fr_110px] items-center py-2 text-white/60 text-sm sm:text-base font-semibold">
                                        <div>어제</div>
                                        <div />
                                        <div />
                                        <div className="text-right tabular-nums whitespace-nowrap">
                                            <span>{details.yesterday.maxTemp}°</span>
                                            <span className="ml-2">{details.yesterday.minTemp}°</span>
                                        </div>
                                    </div>
                                )}
                                <div className="grid grid-cols-[80px_56px_1fr_110px] items-center py-2">
                                    <div className="text-white text-base sm:text-lg font-bold">오늘</div>
                                    <div className="text-sky-200/85 text-xs sm:text-sm font-semibold tabular-nums">
                                        {hourly[0] ? `${Math.round(hourly[0].pop * 100)}%` : ""}
                                    </div>
                                    <div className="flex items-center justify-center gap-2">
                                        <div className="w-10 flex items-center justify-center">
                                            <OWIcon icon={data?.iconCode ?? "01d"} size={36} />
                                        </div>
                                        <div className="w-10 flex items-center justify-center">
                                            <OWIcon icon={data?.iconCode ?? "01d"} size={36} />
                                        </div>
                                    </div>
                                    <div className="text-right text-white text-base sm:text-lg font-bold tabular-nums whitespace-nowrap">
                                        <span>{maxTemp}°</span>
                                        <span className="text-white/55 ml-2">{minTemp}°</span>
                                    </div>
                                </div>
                                {forecastAll.map((f, idx) => (
                                    <div
                                        key={`detail-${f.date}-${idx}`}
                                        className="grid grid-cols-[80px_56px_1fr_110px] items-center py-2"
                                    >
                                        <div className="text-white text-base sm:text-lg font-bold">
                                            {f.weekday}
                                        </div>
                                        <div className="text-sky-200/85 text-xs sm:text-sm font-semibold tabular-nums">
                                            {f.pop !== undefined ? `${f.pop}%` : ""}
                                        </div>
                                        <div className="flex items-center justify-center gap-2">
                                            <div className="w-10 flex items-center justify-center">
                                                <OWIcon icon={f.iconCodeAM} size={36} />
                                            </div>
                                            <div className="w-10 flex items-center justify-center">
                                                <OWIcon icon={f.iconCodePM} size={36} />
                                            </div>
                                        </div>
                                        <div className="text-right text-white text-base sm:text-lg font-bold tabular-nums whitespace-nowrap">
                                            <span>{f.maxTemp}°</span>
                                            <span className="text-white/55 ml-2">{f.minTemp}°</span>
                                        </div>
                                    </div>
                                ))}
                            </div>
                        </div>
                    )}
                    {/* 대기질 + 활동/꽃가루 */}
                    <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
                        {/* 미세먼지 / 초미세먼지 */}
                        <div className="lg:col-span-6 rounded-3xl bg-black/15 backdrop-blur-xl ring-1 ring-white/15 p-6 flex flex-col justify-between gap-4">
                            <div className="flex items-center justify-between">
                                <span className="text-sm font-bold text-white/75">대기질</span>
                                {details.airQuality?.stationName && (
                                    <span className="text-xs text-white/60">
                                        {details.airQuality.stationName} 측정소
                                    </span>
                                )}
                            </div>
                            <div className="space-y-4">
                                <div>
                                    <div className="flex items-baseline justify-between mb-1.5">
                                        <span className="text-xs sm:text-sm text-white/75">미세먼지 (PM10)</span>
                                        <span className="text-base sm:text-lg font-bold">
                                            {details.airQuality?.pm10Grade ?? "정보 없음"}
                                            {details.airQuality?.pm10 !== undefined && (
                                                <span className="text-sm font-medium text-white/75 ml-1.5">
                                                    {details.airQuality.pm10} µg/m³
                                                </span>
                                            )}
                                        </span>
                                    </div>
                                    <div className="h-2 rounded-full bg-white/15 overflow-hidden">
                                        <div
                                            className="h-full rounded-full transition-all"
                                            style={{
                                                width: `${details.airQuality?.pm10 !== undefined ? pm10Pct : 0}%`,
                                                backgroundColor: gradeBarColor(details.airQuality?.pm10Grade),
                                            }}
                                        />
                                    </div>
                                </div>
                                <div>
                                    <div className="flex items-baseline justify-between mb-1.5">
                                        <span className="text-xs sm:text-sm text-white/75">초미세먼지 (PM2.5)</span>
                                        <span className="text-base sm:text-lg font-bold">
                                            {details.airQuality?.pm25Grade ?? "정보 없음"}
                                            {details.airQuality?.pm25 !== undefined && (
                                                <span className="text-sm font-medium text-white/75 ml-1.5">
                                                    {details.airQuality.pm25} µg/m³
                                                </span>
                                            )}
                                        </span>
                                    </div>
                                    <div className="h-2 rounded-full bg-white/15 overflow-hidden">
                                        <div
                                            className="h-full rounded-full transition-all"
                                            style={{
                                                width: `${details.airQuality?.pm25 !== undefined ? pm25Pct : 0}%`,
                                                backgroundColor: gradeBarColor(details.airQuality?.pm25Grade),
                                            }}
                                        />
                                    </div>
                                </div>
                            </div>
                        </div>

                        {/* 꽃가루 지수 & 활동 지수 */}
                        <div className="lg:col-span-6 grid grid-cols-1 sm:grid-cols-2 gap-5">
                            {/* 꽃가루 */}
                            <div className="rounded-3xl bg-black/15 backdrop-blur-xl ring-1 ring-white/15 p-6 flex flex-col justify-between gap-4">
                                <span className="text-sm font-bold text-white/75">꽃가루 지수</span>
                                <div className="grid grid-cols-3 gap-2 text-center my-auto">
                                    {[
                                        { label: "참나무", value: details.pollen?.oak ?? "없음" },
                                        { label: "소나무", value: details.pollen?.pine ?? "없음" },
                                        { label: "잡초류", value: details.pollen?.weeds ?? "없음" },
                                    ].map((item) => (
                                        <div
                                            key={item.label}
                                            className="rounded-2xl bg-white/5 py-3 px-2 flex flex-col items-center gap-1"
                                        >
                                            <span className="text-xs text-white/70">{item.label}</span>
                                            <span
                                                className="text-sm sm:text-base font-bold"
                                                style={{ color: gradeBarColor(item.value) }}
                                            >
                                                {item.value}
                                            </span>
                                        </div>
                                    ))}
                                </div>
                            </div>

                            {/* 야외활동 지수 */}
                            <div className="rounded-3xl bg-black/15 backdrop-blur-xl ring-1 ring-white/15 p-6 flex flex-col justify-between gap-3">
                                <div className="flex items-center justify-between">
                                    <span className="text-sm font-bold text-white/75">
                                        {details.activity?.label ?? "야외활동"} 지수
                                    </span>
                                    <span
                                        className="px-2.5 py-0.5 rounded-full text-xs font-bold bg-black/25"
                                        style={{ color: gradeBarColor(details.activity?.grade) }}
                                    >
                                        {details.activity?.grade ?? "보통"}
                                    </span>
                                </div>
                                <div className="text-2xl font-extrabold">
                                    {details.activity?.grade ?? "보통"}
                                </div>
                                <p className="text-xs sm:text-sm text-white/80 leading-relaxed">
                                    {details.activity?.description ?? "야외 활동 전 기온과 바람을 확인하세요."}
                                </p>
                            </div>
                        </div>
                    </div>

                    {/* 상세 기상 지표 6종 (자외선 · 습도 · 바람 · 이슬점 · 기압 · 가시거리) */}
                    <div className="grid grid-cols-2 md:grid-cols-3 lg:grid-cols-6 gap-4">
                        {/* 자외선 */}
                        <div className="rounded-3xl bg-black/15 backdrop-blur-xl ring-1 ring-white/15 p-5 flex flex-col justify-between gap-3">
                            <span className="text-xs sm:text-sm font-bold text-white/75">자외선 지수</span>
                            <div>
                                <div className="text-2xl font-extrabold">
                                    {details.uv?.grade ?? "낮음"}
                                </div>
                                {details.uv?.value !== undefined && (
                                    <div className="text-xs text-white/70 mt-0.5">지수 {details.uv.value}</div>
                                )}
                            </div>
                            <div className="relative h-2 rounded-full bg-gradient-to-r from-emerald-400 via-amber-400 to-rose-500">
                                <div
                                    className="absolute top-1/2 -translate-y-1/2 w-3 h-3 rounded-full bg-white shadow ring-2 ring-black/30"
                                    style={{ left: `calc(${uvPct}% - 6px)` }}
                                />
                            </div>
                        </div>

                        {/* 습도 */}
                        <div className="rounded-3xl bg-black/15 backdrop-blur-xl ring-1 ring-white/15 p-5 flex flex-col justify-between gap-3">
                            <span className="text-xs sm:text-sm font-bold text-white/75">습도</span>
                            <div className="text-2xl font-extrabold tabular-nums">
                                {details.humidity !== undefined ? `${details.humidity}%` : "-"}
                            </div>
                            <div className="h-2 rounded-full bg-white/15 overflow-hidden">
                                <div
                                    className="h-full rounded-full bg-sky-300"
                                    style={{ width: `${humidityPct}%` }}
                                />
                            </div>
                        </div>

                        {/* 바람 */}
                        <div className="rounded-3xl bg-black/15 backdrop-blur-xl ring-1 ring-white/15 p-5 flex flex-col justify-between gap-2">
                            <span className="text-xs sm:text-sm font-bold text-white/75">바람</span>
                            <div className="flex items-center justify-between gap-2">
                                <div>
                                    <div className="text-2xl font-extrabold tabular-nums">
                                        {details.windSpeed !== undefined ? `${details.windSpeed}` : "-"}
                                        <span className="text-xs font-semibold text-white/75 ml-1">m/s</span>
                                    </div>
                                    <div className="text-xs text-white/70 mt-0.5">
                                        {details.windDirectionText ? `${details.windDirectionText}풍` : ""}
                                    </div>
                                </div>
                                <div className="w-11 h-11 rounded-full ring-1 ring-white/25 flex items-center justify-center shrink-0">
                                    <svg
                                        width="24"
                                        height="24"
                                        viewBox="0 0 24 24"
                                        style={{
                                            transform: `rotate(${(details.windDirection ?? 0) + 180}deg)`,
                                        }}
                                    >
                                        <path
                                            d="M12 3L16 19L12 15.5L8 19L12 3Z"
                                            fill="currentColor"
                                            className="text-sky-200"
                                        />
                                    </svg>
                                </div>
                            </div>
                        </div>

                        {/* 이슬점 */}
                        <div className="rounded-3xl bg-black/15 backdrop-blur-xl ring-1 ring-white/15 p-5 flex flex-col justify-between gap-3">
                            <span className="text-xs sm:text-sm font-bold text-white/75">이슬점</span>
                            <div className="text-2xl font-extrabold tabular-nums">
                                {details.dewPoint !== undefined ? `${details.dewPoint}°` : "-"}
                            </div>
                            <div className="text-xs text-white/65">
                                {details.dewPoint !== undefined && details.dewPoint <= 5
                                    ? "건조한 대기"
                                    : details.dewPoint !== undefined && details.dewPoint >= 20
                                      ? "후텁지근함"
                                      : "쾌적한 수준"}
                            </div>
                        </div>

                        {/* 기압 */}
                        <div className="rounded-3xl bg-black/15 backdrop-blur-xl ring-1 ring-white/15 p-5 flex flex-col justify-between gap-2">
                            <span className="text-xs sm:text-sm font-bold text-white/75">기압</span>
                            <div className="text-2xl font-extrabold tabular-nums">
                                {details.pressure !== undefined ? details.pressure : "-"}
                                <span className="text-xs font-semibold text-white/75 ml-1">hPa</span>
                            </div>
                            <div className="h-2 rounded-full bg-white/15 overflow-hidden">
                                <div
                                    className="h-full rounded-full bg-indigo-200"
                                    style={{ width: `${details.pressure !== undefined ? pressurePct : 0}%` }}
                                />
                            </div>
                        </div>

                        {/* 가시거리 */}
                        <div className="rounded-3xl bg-black/15 backdrop-blur-xl ring-1 ring-white/15 p-5 flex flex-col justify-between gap-3">
                            <span className="text-xs sm:text-sm font-bold text-white/75">가시거리</span>
                            <div className="text-2xl font-extrabold tabular-nums">
                                {details.visibility !== undefined ? `${details.visibility}` : "-"}
                                <span className="text-xs font-semibold text-white/75 ml-1">km</span>
                            </div>
                            <div className="text-xs text-white/65">
                                {details.visibility !== undefined
                                    ? details.visibility >= 15
                                        ? "매우 양호"
                                        : details.visibility >= 5
                                          ? "양호"
                                          : "시정 주의"
                                    : "관측 정보 없음"}
                            </div>
                        </div>
                    </div>

                    {/* 천문: 일출/일몰 & 달 위상/월출·월몰 */}
                    {details.astronomy && (
                        <div className="grid grid-cols-1 md:grid-cols-2 gap-5">
                            {/* 일출 / 일몰 */}
                            <div className="rounded-3xl bg-black/15 backdrop-blur-xl ring-1 ring-white/15 p-6 flex flex-col justify-between gap-4">
                                <div className="flex items-center justify-between">
                                    <span className="text-sm font-bold text-white/75">일출 · 일몰</span>
                                    <SunStatusLabel
                                        sunrise={details.astronomy.sunrise}
                                        sunset={details.astronomy.sunset}
                                    />
                                </div>
                                <SunArcSvg
                                    sunrise={details.astronomy.sunrise}
                                    sunset={details.astronomy.sunset}
                                />
                                <div className="flex items-center justify-between text-sm sm:text-base font-bold">
                                    <div>
                                        <div className="text-xs text-white/65 font-medium">일출</div>
                                        <div>{formatAmPm(details.astronomy.sunrise)}</div>
                                    </div>
                                    <div className="text-right">
                                        <div className="text-xs text-white/65 font-medium">일몰</div>
                                        <div>{formatAmPm(details.astronomy.sunset)}</div>
                                    </div>
                                </div>
                            </div>

                            {/* 달 위상 & 월출/월몰 */}
                            <div className="rounded-3xl bg-black/15 backdrop-blur-xl ring-1 ring-white/15 p-6 flex items-center justify-between gap-6">
                                <div className="flex items-center gap-4">
                                    <MoonPhaseIcon phase={details.astronomy.moonPhase} />
                                    <div>
                                        <div className="text-xs text-white/65 font-medium">달 위상</div>
                                        <div className="text-lg sm:text-xl font-extrabold">
                                            {details.astronomy.moonPhaseName}
                                        </div>
                                        <div className="text-xs text-white/70 mt-0.5">
                                            조도 {details.astronomy.moonIllumination}%
                                        </div>
                                    </div>
                                </div>
                                <div className="text-right space-y-2 text-sm sm:text-base font-bold">
                                    <div>
                                        <div className="text-xs text-white/65 font-medium">월출</div>
                                        <div>{formatAmPm(details.astronomy.moonrise)}</div>
                                    </div>
                                    <div>
                                        <div className="text-xs text-white/65 font-medium">월몰</div>
                                        <div>{formatAmPm(details.astronomy.moonset)}</div>
                                    </div>
                                </div>
                            </div>
                        </div>
                    )}
                </div>
            )}
        </div>
    )
}

function parseHhmmMinutes(hhmm?: string): number | null {
    if (!hhmm || !hhmm.includes(":")) return null
    const [hStr, mStr] = hhmm.split(":")
    const h = Number(hStr)
    const m = Number(mStr)
    if (!Number.isFinite(h) || !Number.isFinite(m)) return null
    return h * 60 + m
}

function getSunProgress(sunrise?: string, sunset?: string): {
    state: "day" | "before" | "after" | "unknown"
    t: number
} {
    const rise = parseHhmmMinutes(sunrise)
    const set = parseHhmmMinutes(sunset)
    if (rise === null || set === null || set <= rise) {
        return { state: "unknown", t: 0.5 }
    }
    const now = new Date()
    const nowMin = now.getHours() * 60 + now.getMinutes()
    if (nowMin < rise) return { state: "before", t: 0 }
    if (nowMin > set) return { state: "after", t: 1 }
    return { state: "day", t: (nowMin - rise) / (set - rise) }
}

function SunStatusLabel({ sunrise, sunset }: { sunrise?: string; sunset?: string }) {
    const { state, t } = getSunProgress(sunrise, sunset)
    if (state === "unknown") return null
    const label =
        state === "before"
            ? "일출 전"
            : state === "after"
              ? "일몰 후"
              : `낮 진행 ${Math.round(t * 100)}%`
    return <span className="text-xs font-medium text-amber-200/85">{label}</span>
}

function SunArcSvg({ sunrise, sunset }: { sunrise?: string; sunset?: string }) {
    const { state, t } = getSunProgress(sunrise, sunset)
    const omt = 1 - t
    const sunX = omt * omt * 24 + 2 * omt * t * 120 + t * t * 216
    const sunY = omt * omt * 56 + 2 * omt * t * -12 + t * t * 56

    return (
        <svg viewBox="0 0 240 70" className="w-full h-16 overflow-visible">
            <line
                x1="10"
                y1="56"
                x2="230"
                y2="56"
                stroke="rgba(255,255,255,0.2)"
                strokeWidth="1.5"
            />
            <path
                d="M 24 56 Q 120 -12 216 56"
                fill="none"
                stroke={state === "day" ? "rgba(252,211,77,0.35)" : "#FCD34D"}
                strokeWidth="2.5"
                strokeLinecap="round"
            />
            {state === "day" && (
                <path
                    d="M 24 56 Q 120 -12 216 56"
                    fill="none"
                    stroke="#FCD34D"
                    strokeWidth="2.5"
                    strokeLinecap="round"
                    pathLength={100}
                    strokeDasharray={`${Math.max(1, t * 100)} 100`}
                />
            )}
            <circle cx="24" cy="56" r="3.5" fill="#FDE68A" />
            <circle cx="216" cy="56" r="3.5" fill="#FB923C" />
            {state === "day" ? (
                <g>
                    <circle cx={sunX} cy={sunY} r="10" fill="rgba(253, 224, 71, 0.28)" />
                    <circle
                        cx={sunX}
                        cy={sunY}
                        r="5.5"
                        fill="#FDE047"
                        stroke="#FFFFFF"
                        strokeWidth="1.5"
                    />
                </g>
            ) : state === "before" ? (
                <circle cx="24" cy="56" r="5" fill="#FDE68A" opacity="0.7" />
            ) : state === "after" ? (
                <circle cx="216" cy="56" r="5" fill="#FB923C" opacity="0.7" />
            ) : null}
        </svg>
    )
}

function MoonPhaseIcon({ phase }: { phase: number }) {
    const r = 24
    const cx = 28
    const cy = 28
    const isWaxing = phase <= 0.5
    const rx = Math.abs(Math.cos(phase * Math.PI * 2)) * r
    const sweepOuter = isWaxing ? 1 : 0
    const sweepInner = (phase < 0.25 || (phase >= 0.5 && phase < 0.75)) ? (isWaxing ? 0 : 1) : (isWaxing ? 1 : 0)
    const d = `M ${cx} ${cy - r} A ${r} ${r} 0 0 ${sweepOuter} ${cx} ${cy + r} A ${rx} ${r} 0 0 ${sweepInner} ${cx} ${cy - r} Z`

    return (
        <svg width="56" height="56" viewBox="0 0 56 56" className="shrink-0">
            <circle cx={cx} cy={cy} r={r} fill="rgba(15,23,42,0.55)" stroke="rgba(255,255,255,0.2)" />
            <path d={d} fill="#E2E8F0" />
        </svg>
    )
}

function hexToHsl(hex: string) {
    hex = hex.replace("#", "")
    if (hex.length === 3) {
        hex = hex
            .split("")
            .map((c) => c + c)
            .join("")
    }

    const r = parseInt(hex.slice(0, 2), 16) / 255
    const g = parseInt(hex.slice(2, 4), 16) / 255
    const b = parseInt(hex.slice(4, 6), 16) / 255

    const max = Math.max(r, g, b)
    const min = Math.min(r, g, b)
    const delta = max - min

    let h = 0
    let s = 0
    const l = (max + min) / 2

    if (delta !== 0) {
        s = delta / (1 - Math.abs(2 * l - 1))

        switch (max) {
            case r:
                h = ((g - b) / delta) % 6
                break
            case g:
                h = (b - r) / delta + 2
                break
            case b:
                h = (r - g) / delta + 4
                break
        }

        h *= 60
        if (h < 0) h += 360
    }

    return {
        h: Math.round(h),
        s: Math.round(s * 100),
        l: Math.round(l * 100),
    }
}

function hslToHex(h: number, s: number, l: number) {
    s /= 100
    l /= 100

    const c = (1 - Math.abs(2 * l - 1)) * s
    const x = c * (1 - Math.abs(((h / 60) % 2) - 1))
    const m = l - c / 2

    let r = 0,
        g = 0,
        b = 0

    if (h < 60) [r, g, b] = [c, x, 0]
    else if (h < 120) [r, g, b] = [x, c, 0]
    else if (h < 180) [r, g, b] = [0, c, x]
    else if (h < 240) [r, g, b] = [0, x, c]
    else if (h < 300) [r, g, b] = [x, 0, c]
    else [r, g, b] = [c, 0, x]

    const toHex = (n: number) =>
        Math.round((n + m) * 255)
            .toString(16)
            .padStart(2, "0")

    return `#${toHex(r)}${toHex(g)}${toHex(b)}`
}
// function getWeatherDescription({
//     condition,
//     temperature,
//     feelsLike,
//     minTemp,
//     maxTemp,
//     iconCode,
// }: {
//     condition: string
//     temperature: number
//     feelsLike: number
//     minTemp: number
//     maxTemp: number
//     iconCode?: string
// }): string {
//     // 시간대 판별 (오전/오후/밤)
//     const hour = new Date().getHours()
//     const isNight = iconCode?.endsWith("n") || hour < 6 || hour >= 20
//     // 온도 범주
//     let tempDesc = ""
//     if (feelsLike >= 28) tempDesc = "무더운"
//     else if (feelsLike >= 23) tempDesc = "따뜻한"
//     else if (feelsLike >= 17) tempDesc = "선선한"
//     else if (feelsLike >= 10) tempDesc = "쌀쌀한"
//     else tempDesc = "추운"

//     // 날씨별 문장
//     switch (condition) {
//         case "맑음":
//             return isNight
//                 ? `오늘 밤은 하늘이 맑고 ${tempDesc} 밤이에요.`
//                 : `오늘은 하늘이 맑고 ${tempDesc} 날씨예요.`
//         case "흐림":
//         case "구름 많음":
//         case "구름 약간":
//             return isNight
//                 ? `오늘 밤은 구름이 많고 ${tempDesc} 밤이에요.`
//                 : `오늘은 구름이 많고 ${tempDesc} 날씨예요.`
//         case "비":
//             return `오늘은 비가 내리니 우산을 챙기세요.`
//         case "눈":
//             return `오늘은 눈이 내려 길이 미끄러울 수 있어요.`
//         case "뇌우":
//             return `오늘은 천둥번개가 칠 수 있으니 실내 활동을 추천해요.`
//         case "안개":
//             return `오늘은 안개가 껴서 가시거리가 짧아요. 운전 시 주의하세요.`
//         default:
//             return `오늘의 날씨는 ${condition}입니다.`
//     }
// }
