import { useCallback, useEffect, useMemo, useRef, useState } from "react"
import { AnimatePresence, Reorder, motion, useDragControls } from "framer-motion"
import {
    IoAdd,
    IoBus,
    IoBusOutline,
    IoChevronDown,
    IoClose,
    IoKeyOutline,
    IoRefresh,
    IoSearch,
    IoTrainOutline,
} from "react-icons/io5"
import { LuGripVertical } from "react-icons/lu"
import type {
    BusArrivalItem,
    BusCityItem,
    BusLocationItem,
    BusRouteItem,
    BusRouteStationItem,
    BusStopSearchItem,
    SubwayArrivalItem,
} from "../routes/api.transit"
import { isLightClockAppearance, useClockAppearance } from "./Clock"

type SavedBusStop = {
    cityCode: string
    cityLabel: string
    nodeId: string
    nodeName: string
    nodeNo: string
    watchedRoutes?: string[]
    routeTypes?: Record<string, string>
}

const SUBWAY_FAV_KEY = "dashboard.transit.subway.v1"
const BUS_FAV_KEY = "dashboard.transit.bus.v1"
const RECENT_ROUTES_KEY = "dashboard.transit.recentRoutes.v1"
const TRANSIT_CACHE_KEY = "dashboard.transit.cache.v1"
const ROUTE_MAP_CACHE_KEY = "dashboard.transit.routeMap.v1"
const ROUTE_MAP_TTL_MS = 7 * 24 * 60 * 60 * 1000

type CachedRouteMapEntry = {
    routeId: string
    stations: BusRouteStationItem[]
    ts: number
}

const memoryRouteMapCache = new Map<string, CachedRouteMapEntry>()

function loadRouteMapFromCache(
    cityCode: string,
    routeNo: string
): CachedRouteMapEntry | null {
    const key = `${cityCode}:${routeNo.trim().toUpperCase()}`
    const now = Date.now()
    const mem = memoryRouteMapCache.get(key)
    if (mem && now - mem.ts < ROUTE_MAP_TTL_MS && mem.stations.length > 0) {
        return mem
    }
    if (typeof window === "undefined") return null
    try {
        const raw = localStorage.getItem(ROUTE_MAP_CACHE_KEY)
        if (!raw) return null
        const all = JSON.parse(raw) as Record<string, CachedRouteMapEntry>
        const entry = all?.[key]
        if (
            entry &&
            now - entry.ts < ROUTE_MAP_TTL_MS &&
            Array.isArray(entry.stations) &&
            entry.stations.length > 0
        ) {
            memoryRouteMapCache.set(key, entry)
            return entry
        }
    } catch {
        // ignore
    }
    return null
}

function saveRouteMapToCache(
    cityCode: string,
    routeNo: string,
    routeId: string,
    stations: BusRouteStationItem[]
) {
    if (stations.length === 0) return
    const key = `${cityCode}:${routeNo.trim().toUpperCase()}`
    const entry: CachedRouteMapEntry = { routeId, stations, ts: Date.now() }
    memoryRouteMapCache.set(key, entry)
    if (typeof window === "undefined") return
    try {
        const raw = localStorage.getItem(ROUTE_MAP_CACHE_KEY)
        const all: Record<string, CachedRouteMapEntry> = raw ? JSON.parse(raw) : {}
        all[key] = entry
        const entries = Object.entries(all)
            .sort((a, b) => b[1].ts - a[1].ts)
            .slice(0, 20)
        localStorage.setItem(ROUTE_MAP_CACHE_KEY, JSON.stringify(Object.fromEntries(entries)))
    } catch {
        // ignore
    }
}

type TransitCache = {
    tab: "subway" | "bus"
    selectedStation: string
    subwayItems: SubwayArrivalItem[]
    subwayMissingKey: boolean
    busArrivalsByNode: Record<string, BusArrivalItem[]>
    busMissingKey: boolean
    updatedAt: number | null
}

let memoryTransitCache: TransitCache | null = null

function loadTransitCache(): TransitCache | null {
    if (memoryTransitCache) return memoryTransitCache
    if (typeof window === "undefined") return null
    try {
        const raw = localStorage.getItem(TRANSIT_CACHE_KEY)
        if (raw) {
            memoryTransitCache = JSON.parse(raw) as TransitCache
            return memoryTransitCache
        }
    } catch {
        // ignore
    }
    return null
}

function saveTransitCache(next: TransitCache) {
    memoryTransitCache = next
    if (typeof window === "undefined") return
    try {
        localStorage.setItem(TRANSIT_CACHE_KEY, JSON.stringify(next))
    } catch {
        // ignore
    }
}

const DEFAULT_STATIONS = ["강남", "홍대입구", "서울역"]

const BUS_CITIES_CACHE_KEY = "dashboard.transit.busCities.v1"

const FALLBACK_TAGO_CITIES: BusCityItem[] = [
    { code: "25", label: "대전광역시/계룡시" },
    { code: "21", label: "부산광역시" },
    { code: "22", label: "대구광역시" },
    { code: "23", label: "인천광역시" },
    { code: "24", label: "광주광역시" },
    { code: "26", label: "울산광역시" },
    { code: "12", label: "세종특별시" },
    { code: "31010", label: "수원시" },
    { code: "31020", label: "성남시" },
    { code: "31100", label: "고양시" },
    { code: "31190", label: "용인시" },
    { code: "39", label: "제주도" },
]

let memoryBusCities: BusCityItem[] | null = null
const clientStopSearchCache = new Map<string, BusStopSearchItem[]>()

function loadCachedBusCities(): BusCityItem[] {
    if (memoryBusCities) return memoryBusCities
    if (typeof window !== "undefined") {
        try {
            const raw = localStorage.getItem(BUS_CITIES_CACHE_KEY)
            if (raw) {
                const parsed = JSON.parse(raw)
                if (Array.isArray(parsed) && parsed.length > 0) {
                    memoryBusCities = parsed as BusCityItem[]
                    return memoryBusCities
                }
            }
        } catch {
            // ignore
        }
    }
    return FALLBACK_TAGO_CITIES
}

const LINE_COLORS: Record<string, string> = {
    "1호선": "#0052A4",
    "2호선": "#00A84D",
    "3호선": "#EF7C1C",
    "4호선": "#00A5DE",
    "5호선": "#996CAC",
    "6호선": "#CD7C2F",
    "7호선": "#747F00",
    "8호선": "#E6186C",
    "9호선": "#BDB092",
    경의중앙선: "#77C4A3",
    공항철도: "#0090D2",
    수인분당선: "#F5A200",
    신분당선: "#D4003B",
    "GTX-A": "#9A6292",
}

function loadStations(): string[] {
    if (typeof window === "undefined") return DEFAULT_STATIONS
    try {
        const raw = localStorage.getItem(SUBWAY_FAV_KEY)
        if (raw) {
            const parsed = JSON.parse(raw)
            if (Array.isArray(parsed) && parsed.length > 0) return parsed
        }
    } catch {
        // ignore
    }
    return DEFAULT_STATIONS
}

function loadBusStops(): SavedBusStop[] {
    if (typeof window === "undefined") return []
    try {
        const raw = localStorage.getItem(BUS_FAV_KEY)
        if (raw) {
            const parsed = JSON.parse(raw)
            if (Array.isArray(parsed)) return parsed as SavedBusStop[]
        }
    } catch {
        // ignore
    }
    return []
}

function loadRecentRoutes(): string[] {
    if (typeof window === "undefined") return []
    try {
        const raw = localStorage.getItem(RECENT_ROUTES_KEY)
        if (raw) {
            const parsed = JSON.parse(raw)
            if (Array.isArray(parsed)) return parsed.filter((s) => typeof s === "string")
        }
    } catch {
        // ignore
    }
    return []
}

function formatBusTime(sec: number): string {
    if (sec <= 60) return "곧 도착"
    const mins = Math.round(sec / 60)
    return `${mins}분 후`
}

function getBusBadgeStyle(
    routeNo: string,
    routeType?: string
): { backgroundColor: string; color: string } {
    const t = (routeType || "").trim()
    const no = routeNo.trim().toUpperCase()

    // 경기도/서울시 숫자 코드 대응
    if (t === "11" || t === "14" || t === "16" || t === "6") {
        return { backgroundColor: "#E60012", color: "#FFFFFF" }
    }
    if (t === "12" || t === "3") {
        return { backgroundColor: "#0068B7", color: "#FFFFFF" }
    }
    if (t === "13" || t === "2" || t === "4") {
        return { backgroundColor: "#53B332", color: "#FFFFFF" }
    }
    if (t === "30" || t === "5") {
        return { backgroundColor: "#F2B705", color: "#18181B" }
    }
    if (t === "41" || t === "42" || t === "43") {
        return { backgroundColor: "#8B50A4", color: "#FFFFFF" }
    }
    if (t === "51" || t === "52" || t === "53" || t === "1") {
        return { backgroundColor: "#009B9E", color: "#FFFFFF" }
    }

    // 국토교통부 TAGO routetp 한글 문자열 기준
    if (t.includes("공항")) {
        return { backgroundColor: "#009B9E", color: "#FFFFFF" }
    }
    if (t.includes("시외")) {
        return { backgroundColor: "#8B50A4", color: "#FFFFFF" }
    }
    if (
        no.startsWith("M") ||
        t.includes("광역") ||
        t.includes("직행") ||
        t.includes("급행") ||
        t.includes("경기순환")
    ) {
        return { backgroundColor: "#E60012", color: "#FFFFFF" }
    }
    if (t.includes("간선") || t.includes("좌석")) {
        return { backgroundColor: "#0068B7", color: "#FFFFFF" }
    }
    if (t.includes("순환") || t.includes("마을")) {
        return { backgroundColor: "#F2B705", color: "#18181B" }
    }
    if (t.includes("지선") || t.includes("일반") || t.includes("시내") || t.includes("농어촌")) {
        return { backgroundColor: "#53B332", color: "#FFFFFF" }
    }
    if (no.startsWith("N") || t.includes("심야")) {
        return { backgroundColor: "#334155", color: "#FFFFFF" }
    }
    return { backgroundColor: "#64748B", color: "#FFFFFF" }
}

function ReorderStopItem<T>({
    value,
    className = "",
    children,
}: {
    value: T
    className?: string
    children: (opts: {
        isDragging: boolean
        startDrag: (e: React.PointerEvent<HTMLElement>) => void
    }) => React.ReactNode
}) {
    const dragControls = useDragControls()
    const [dragging, setDragging] = useState(false)

    const startDrag = (e: React.PointerEvent<HTMLElement>) => {
        e.stopPropagation()
        setDragging(true)
        dragControls.start(e)
    }

    return (
        <Reorder.Item
            as="div"
            value={value}
            dragListener={false}
            dragControls={dragControls}
            onPointerUp={() => setDragging(false)}
            onPointerCancel={() => setDragging(false)}
            onDragEnd={() => setDragging(false)}
            style={{ zIndex: dragging ? 50 : 0 }}
            transition={{ type: "spring", stiffness: 420, damping: 32 }}
            className={`relative select-none ${dragging ? "z-50 cursor-grabbing" : "z-0"} ${className}`}
        >
            {children({ isDragging: dragging, startDrag })}
        </Reorder.Item>
    )
}

export function TransitWidget() {
    const isLight = isLightClockAppearance(useClockAppearance())
    const initialCache = loadTransitCache()
    const [tab, setTab] = useState<"subway" | "bus">(initialCache?.tab ?? "bus")

    // 지하철 상태
    const [stations, setStations] = useState<string[]>(() => loadStations())
    const [selectedStation, setSelectedStation] = useState<string>(
        () => initialCache?.selectedStation || loadStations()[0] || "강남"
    )
    const [stationInput, setStationInput] = useState("")
    const [subwayItems, setSubwayItems] = useState<SubwayArrivalItem[]>(
        initialCache?.subwayItems ?? []
    )
    const [subwayMissingKey, setSubwayMissingKey] = useState(
        initialCache?.subwayMissingKey ?? false
    )
    const [subwayError, setSubwayError] = useState<string | null>(null)

    // 버스 상태
    const [busStops, setBusStops] = useState<SavedBusStop[]>(() => loadBusStops())
    const [recentRoutes, setRecentRoutes] = useState<string[]>(() => loadRecentRoutes())
    const [busCities, setBusCities] = useState<BusCityItem[]>(() => loadCachedBusCities())
    const [cityCode, setCityCode] = useState("25")
    const [cityPickerOpen, setCityPickerOpen] = useState(false)
    const [cityQuery, setCityQuery] = useState("")
    const cityPickerRef = useRef<HTMLDivElement | null>(null)

    useEffect(() => {
        if (!cityPickerOpen) return
        const handleOutside = (e: MouseEvent) => {
            if (cityPickerRef.current && !cityPickerRef.current.contains(e.target as Node)) {
                setCityPickerOpen(false)
            }
        }
        document.addEventListener("mousedown", handleOutside)
        return () => document.removeEventListener("mousedown", handleOutside)
    }, [cityPickerOpen])

    const filteredCities = useMemo(() => {
        const q = cityQuery.trim().toLowerCase()
        if (!q) return busCities
        return busCities.filter(
            (c) => c.label.toLowerCase().includes(q) || c.code.includes(q)
        )
    }, [busCities, cityQuery])

    const selectedCityLabel = useMemo(() => {
        return busCities.find((c) => c.code === cityCode)?.label || "지역 선택"
    }, [busCities, cityCode])
    const [busSearchQuery, setBusSearchQuery] = useState("")
    const [busSearchResults, setBusSearchResults] = useState<BusStopSearchItem[]>([])
    const [busSearching, setBusSearching] = useState(false)
    const [busSearchDone, setBusSearchDone] = useState(false)
    const [busArrivalsByNode, setBusArrivalsByNode] = useState<
        Record<string, BusArrivalItem[]>
    >(initialCache?.busArrivalsByNode ?? {})
    const [busMissingKey, setBusMissingKey] = useState(initialCache?.busMissingKey ?? false)
    const [busError, setBusError] = useState<string | null>(null)
    const [routePickerNodeId, setRoutePickerNodeId] = useState<string | null>(null)
    const [stationRoutesMap, setStationRoutesMap] = useState<Record<string, BusRouteItem[]>>({})
    const [routesLoadingNodeId, setRoutesLoadingNodeId] = useState<string | null>(null)
    const [manualRouteInput, setManualRouteInput] = useState("")

    // 노선도 팝업 상태
    const [routeMapModal, setRouteMapModal] = useState<{
        cityCode: string
        routeNo: string
        routeId?: string
        routeType?: string
        myNodeId: string
        myNodeName: string
    } | null>(null)
    const [routeMapStations, setRouteMapStations] = useState<BusRouteStationItem[]>([])
    const [routeMapLocations, setRouteMapLocations] = useState<BusLocationItem[]>([])
    const [routeMapLoading, setRouteMapLoading] = useState(false)
    const [routeMapLocNeedsApproval, setRouteMapLocNeedsApproval] = useState(false)
    const [routeMapError, setRouteMapError] = useState<string | null>(null)
    const myStationRef = useRef<HTMLDivElement | null>(null)

    const [loading, setLoading] = useState(false)
    const [updatedAt, setUpdatedAt] = useState<number | null>(initialCache?.updatedAt ?? null)

    useEffect(() => {
        saveTransitCache({
            tab,
            selectedStation,
            subwayItems,
            subwayMissingKey,
            busArrivalsByNode,
            busMissingKey,
            updatedAt,
        })
    }, [tab, selectedStation, subwayItems, subwayMissingKey, busArrivalsByNode, busMissingKey, updatedAt])

    useEffect(() => {
        try {
            localStorage.setItem(RECENT_ROUTES_KEY, JSON.stringify(recentRoutes))
        } catch {
            // ignore
        }
    }, [recentRoutes])

    useEffect(() => {
        try {
            localStorage.setItem(SUBWAY_FAV_KEY, JSON.stringify(stations))
        } catch {
            // ignore
        }
    }, [stations])

    useEffect(() => {
        try {
            localStorage.setItem(BUS_FAV_KEY, JSON.stringify(busStops))
        } catch {
            // ignore
        }
    }, [busStops])

    const loadSubway = useCallback(async (station: string) => {
        if (!station) return
        setLoading(true)
        setSubwayError(null)
        try {
            const res = await fetch(
                `/api/transit?mode=subway&station=${encodeURIComponent(station)}`
            )
            const data = (await res.json()) as {
                missingKey?: boolean
                items?: SubwayArrivalItem[]
                error?: string
                updatedAt?: number
            }
            setSubwayMissingKey(Boolean(data.missingKey))
            setSubwayItems(Array.isArray(data.items) ? data.items : [])
            setSubwayError(data.error ?? null)
            setUpdatedAt(data.updatedAt ?? Date.now())
        } catch {
            setSubwayError("지하철 정보를 불러오지 못했습니다.")
        } finally {
            setLoading(false)
        }
    }, [])

    const loadAllBusStops = useCallback(async (stops: SavedBusStop[]) => {
        if (stops.length === 0) {
            setBusArrivalsByNode({})
            return
        }
        setLoading(true)
        setBusError(null)
        try {
            const results = await Promise.all(
                stops.map(async (stop) => {
                    const res = await fetch(
                        `/api/transit?mode=bus&cityCode=${encodeURIComponent(stop.cityCode)}&nodeId=${encodeURIComponent(stop.nodeId)}`
                    )
                    const data = (await res.json()) as {
                        missingKey?: boolean
                        items?: BusArrivalItem[]
                        error?: string
                    }
                    return { nodeId: stop.nodeId, data }
                })
            )
            const nextMap: Record<string, BusArrivalItem[]> = {}
            let missing = false
            let firstError: string | null = null
            for (const r of results) {
                if (r.data.missingKey) missing = true
                if (r.data.error && !firstError) firstError = r.data.error
                nextMap[r.nodeId] = Array.isArray(r.data.items) ? r.data.items : []
            }
            setBusMissingKey(missing)
            setBusError(firstError)
            setBusArrivalsByNode(nextMap)
            setUpdatedAt(Date.now())
        } catch {
            setBusError("버스 정보를 불러오지 못했습니다.")
        } finally {
            setLoading(false)
        }
    }, [])

    useEffect(() => {
        let active = true
        void fetch("/api/transit?mode=bus-cities")
            .then((r) => (r.ok ? r.json() : null))
            .then((data: { cities?: BusCityItem[] } | null) => {
                if (!active || !data?.cities || data.cities.length === 0) return
                memoryBusCities = data.cities
                setBusCities((prev) =>
                    JSON.stringify(prev) === JSON.stringify(data.cities) ? prev : data.cities!
                )
                try {
                    localStorage.setItem(BUS_CITIES_CACHE_KEY, JSON.stringify(data.cities))
                } catch {
                    // ignore
                }
            })
            .catch(() => {})
        return () => {
            active = false
        }
    }, [])

    useEffect(() => {
        if (tab === "subway") {
            void loadSubway(selectedStation)
            const id = window.setInterval(() => void loadSubway(selectedStation), 30_000)
            return () => window.clearInterval(id)
        } else {
            void loadAllBusStops(busStops)
            const id = window.setInterval(() => void loadAllBusStops(busStops), 30_000)
            return () => window.clearInterval(id)
        }
    }, [tab, selectedStation, busStops, loadSubway, loadAllBusStops])

    const handleAddStation = () => {
        const clean = stationInput.trim().replace(/역$/, "")
        if (!clean) return
        if (!stations.includes(clean)) {
            setStations((prev) => [...prev, clean].slice(0, 8))
        }
        setSelectedStation(clean)
        setStationInput("")
    }

    const handleRemoveStation = (st: string) => {
        setStations((prev) => {
            const next = prev.filter((s) => s !== st)
            if (selectedStation === st) {
                setSelectedStation(next[0] || "")
            }
            return next
        })
    }

    const handleSearchBusStops = useCallback(
        async (targetCity = cityCode, targetQuery = busSearchQuery, signal?: AbortSignal) => {
            const q = targetQuery.trim()
            if (!q) {
                setBusSearchResults([])
                setBusSearchDone(false)
                return
            }
            const cacheKey = `${targetCity}:${q}`
            const cached = clientStopSearchCache.get(cacheKey)
            if (cached) {
                setBusSearchResults(cached)
                setBusSearchDone(true)
                return
            }

            setBusSearching(true)
            setBusError(null)
            try {
                const res = await fetch(
                    `/api/transit?mode=bus-search&cityCode=${encodeURIComponent(targetCity)}&q=${encodeURIComponent(q)}`,
                    { signal }
                )
                const data = (await res.json()) as {
                    missingKey?: boolean
                    stops?: BusStopSearchItem[]
                    error?: string
                }
                if (signal?.aborted) return
                const stops = Array.isArray(data.stops) ? data.stops : []
                clientStopSearchCache.set(cacheKey, stops)
                setBusMissingKey(Boolean(data.missingKey))
                setBusSearchResults(stops)
                setBusSearchDone(true)
                setBusError(data.error ?? null)
            } catch (err) {
                if ((err as Error)?.name === "AbortError") return
                setBusError("정류소 검색에 실패했습니다.")
            } finally {
                if (!signal?.aborted) setBusSearching(false)
            }
        },
        [cityCode, busSearchQuery]
    )

    useEffect(() => {
        if (tab !== "bus") return
        const q = busSearchQuery.trim()
        if (q.length < 2) {
            if (!q) {
                setBusSearchResults([])
                setBusSearchDone(false)
            }
            return
        }
        const controller = new AbortController()
        const timer = window.setTimeout(() => {
            void handleSearchBusStops(cityCode, q, controller.signal)
        }, 280)
        return () => {
            controller.abort()
            window.clearTimeout(timer)
        }
    }, [tab, cityCode, busSearchQuery, handleSearchBusStops])

    const handleAddBusStop = (stop: BusStopSearchItem) => {
        const cityLabel =
            busCities.find((c) => c.code === stop.cityCode)?.label || stop.cityCode
        const entry: SavedBusStop = { ...stop, cityLabel, watchedRoutes: [] }
        setBusStops((prev) => {
            if (prev.some((s) => s.nodeId === entry.nodeId)) return prev
            return [entry, ...prev].slice(0, 8)
        })
        setBusSearchResults([])
        setBusSearchQuery("")
        setBusSearchDone(false)
    }

    const handleRemoveBusStop = (nodeId: string) => {
        setBusStops((prev) => prev.filter((s) => s.nodeId !== nodeId))
        if (routePickerNodeId === nodeId) setRoutePickerNodeId(null)
    }

    const toggleRouteOnStop = (nodeId: string, routeNo: string, routeType?: string) => {
        const clean = routeNo.trim()
        if (!clean) return
        setBusStops((prev) =>
            prev.map((stop) => {
                if (stop.nodeId !== nodeId) return stop
                const cur = stop.watchedRoutes ?? []
                const exists = cur.includes(clean)
                const next = exists ? cur.filter((r) => r !== clean) : [...cur, clean]
                const nextTypes = { ...(stop.routeTypes ?? {}) }
                if (!exists && routeType) {
                    nextTypes[clean] = routeType
                }
                return { ...stop, watchedRoutes: next, routeTypes: nextTypes }
            })
        )
        setRecentRoutes((prev) => {
            const next = [clean, ...prev.filter((r) => r !== clean)]
            return next.slice(0, 6)
        })
    }

    const loadRouteMap = useCallback(
        async (target: {
            cityCode: string
            routeNo: string
            routeId?: string
        }) => {
            const cached = loadRouteMapFromCache(target.cityCode, target.routeNo)
            const hasCachedStations = Boolean(cached && cached.stations.length > 0)
            if (cached) {
                setRouteMapStations((prev) =>
                    prev.length > 0 ? prev : cached.stations
                )
            }

            setRouteMapLoading(true)
            setRouteMapError(null)
            try {
                const params = new URLSearchParams({
                    mode: "bus-route-map",
                    cityCode: target.cityCode,
                    routeNo: target.routeNo,
                })
                const effectiveRouteId = target.routeId || cached?.routeId
                if (effectiveRouteId) params.set("routeId", effectiveRouteId)
                if (hasCachedStations) params.set("skipStations", "1")

                const res = await fetch(`/api/transit?${params.toString()}`)
                const data = (await res.json()) as {
                    routeId?: string
                    stations?: BusRouteStationItem[]
                    locations?: BusLocationItem[]
                    locationNeedsApproval?: boolean
                    error?: string
                }
                if (!hasCachedStations && Array.isArray(data.stations)) {
                    setRouteMapStations(data.stations)
                    if (data.stations.length > 0) {
                        saveRouteMapToCache(
                            target.cityCode,
                            target.routeNo,
                            data.routeId || effectiveRouteId || "",
                            data.stations
                        )
                    }
                }
                setRouteMapLocations(Array.isArray(data.locations) ? data.locations : [])
                setRouteMapLocNeedsApproval(Boolean(data.locationNeedsApproval))
                setRouteMapError(data.error ?? null)
            } catch {
                if (!hasCachedStations) {
                    setRouteMapError("노선도를 불러오지 못했습니다.")
                }
            } finally {
                setRouteMapLoading(false)
            }
        },
        []
    )

    useEffect(() => {
        if (!routeMapModal) return
        void loadRouteMap(routeMapModal)
        const id = window.setInterval(() => void loadRouteMap(routeMapModal), 20_000)
        return () => window.clearInterval(id)
    }, [routeMapModal, loadRouteMap])

    useEffect(() => {
        if (!routeMapModal || routeMapStations.length === 0) return
        const t = window.setTimeout(() => {
            myStationRef.current?.scrollIntoView({ block: "center", behavior: "smooth" })
        }, 120)
        return () => window.clearTimeout(t)
    }, [routeMapModal, routeMapStations.length])

    const openRoutePicker = async (stop: SavedBusStop) => {
        if (routePickerNodeId === stop.nodeId) {
            setRoutePickerNodeId(null)
            return
        }
        setRoutePickerNodeId(stop.nodeId)
        setManualRouteInput("")
        if (stationRoutesMap[stop.nodeId]) return

        setRoutesLoadingNodeId(stop.nodeId)
        try {
            const res = await fetch(
                `/api/transit?mode=bus-routes&cityCode=${encodeURIComponent(stop.cityCode)}&nodeId=${encodeURIComponent(stop.nodeId)}`
            )
            const data = (await res.json()) as { routes?: BusRouteItem[] }
            if (Array.isArray(data.routes)) {
                setStationRoutesMap((prev) => ({ ...prev, [stop.nodeId]: data.routes! }))
            }
        } catch {
            // ignore
        } finally {
            setRoutesLoadingNodeId((cur) => (cur === stop.nodeId ? null : cur))
        }
    }

    return (
        <div className="w-full h-full bg-transparent overflow-hidden relative">
            <div className="relative h-full w-full max-w-[1440px] mx-auto px-6 sm:px-14 lg:px-20 py-14 sm:py-16 flex flex-col lg:flex-row gap-8 lg:gap-12">
                {/* 좌측 탭 & 즐겨찾기 관리 */}
                <div
                    className="lg:w-[36%] shrink-0 flex flex-col gap-5"
                    data-disable-widget-swipe="true"
                >
                    <div>
                  
                        <h2
                            className={`mt-1 text-4xl font-black tracking-tight ${
                                isLight ? "text-zinc-900" : "text-white"
                            }`}
                        >
                            대중교통
                        </h2>
                    </div>

                    {/* 지하철 / 버스 전환 */}
                    <div
                        className={`grid grid-cols-2 p-1 rounded-2xl ${
                            isLight
                                ? "bg-black/[0.06] ring-1 ring-black/10"
                                : "bg-white/[0.08] ring-1 ring-white/10"
                        }`}
                    >
                        {(
                            [
                                { id: "bus", label: "버스", Icon: IoBusOutline },
                                { id: "subway", label: "지하철", Icon: IoTrainOutline },
                            ] as const
                        ).map(({ id, label, Icon }) => {
                            const active = tab === id
                            return (
                                <button
                                    key={id}
                                    type="button"
                                    onClick={() => setTab(id)}
                                    className={`relative py-2.5 rounded-xl text-sm font-bold flex items-center justify-center gap-1.5 transition-colors ${
                                        active
                                            ? isLight
                                                ? "text-white"
                                                : "text-zinc-950"
                                            : isLight
                                              ? "text-zinc-600"
                                              : "text-white/65"
                                    }`}
                                >
                                    {active && (
                                        <motion.span
                                            layoutId="transit-tab-pill"
                                            transition={{
                                                type: "spring",
                                                stiffness: 420,
                                                damping: 32,
                                            }}
                                            className={`absolute inset-0 rounded-xl ${
                                                isLight ? "bg-zinc-900" : "bg-white"
                                            }`}
                                        />
                                    )}
                                    <Icon className="relative z-10" />
                                    <span className="relative z-10">{label}</span>
                                </button>
                            )
                        })}
                    </div>

                    {tab === "subway" ? (
                        <div
                            className={`rounded-3xl p-5 space-y-4 ${
                                isLight
                                    ? "bg-white/75 ring-1 ring-black/10"
                                    : "bg-white/[0.07] ring-1 ring-white/12"
                            }`}
                        >
                            <div className="flex gap-2">
                                <input
                                    type="text"
                                    value={stationInput}
                                    onChange={(e) => setStationInput(e.target.value)}
                                    onKeyDown={(e) => e.key === "Enter" && handleAddStation()}
                                    placeholder="지하철역 추가 (예: 선릉)"
                                    className={`flex-1 px-3.5 py-2 rounded-xl text-sm outline-none ${
                                        isLight
                                            ? "bg-black/[0.05] text-zinc-900 placeholder:text-zinc-400"
                                            : "bg-black/30 text-white placeholder:text-white/35"
                                    }`}
                                />
                                <button
                                    type="button"
                                    onClick={handleAddStation}
                                    className={`px-3.5 py-2 rounded-xl text-sm font-bold flex items-center ${
                                        isLight
                                            ? "bg-zinc-900 text-white"
                                            : "bg-white text-zinc-950"
                                    }`}
                                >
                                    <IoAdd className="text-lg" />
                                </button>
                            </div>

                            <div className="flex flex-wrap gap-2">
                                {stations.map((st) => {
                                    const active = selectedStation === st
                                    return (
                                        <div
                                            key={st}
                                            className={`inline-flex items-center gap-1.5 pl-3.5 pr-2 py-1.5 rounded-full text-sm font-semibold transition ${
                                                active
                                                    ? "bg-sky-500 text-white"
                                                    : isLight
                                                      ? "bg-black/[0.06] text-zinc-700"
                                                      : "bg-white/[0.09] text-white/80"
                                            }`}
                                        >
                                            <button
                                                type="button"
                                                onClick={() => setSelectedStation(st)}
                                            >
                                                {st}역
                                            </button>
                                            {stations.length > 1 && (
                                                <button
                                                    type="button"
                                                    onClick={() => handleRemoveStation(st)}
                                                    className="p-0.5 opacity-70 hover:opacity-100"
                                                    aria-label={`${st} 삭제`}
                                                >
                                                    <IoClose className="text-xs" />
                                                </button>
                                            )}
                                        </div>
                                    )
                                })}
                            </div>
                        </div>
                    ) : (
                        <div
                            className={`rounded-3xl p-5 space-y-3.5 ${
                                isLight
                                    ? "bg-white/75 ring-1 ring-black/10"
                                    : "bg-white/[0.07] ring-1 ring-white/12"
                            }`}
                        >
                            <div className="flex gap-2">
                                <div ref={cityPickerRef} className="relative">
                                    <button
                                        type="button"
                                        onClick={() => setCityPickerOpen((o) => !o)}
                                        className={`h-full px-3 py-2 rounded-xl text-xs font-bold flex items-center gap-1.5 max-w-[130px] transition ${
                                            isLight
                                                ? "bg-black/[0.06] text-zinc-900 hover:bg-black/10"
                                                : "bg-black/35 text-white hover:bg-black/45"
                                        }`}
                                    >
                                        <span className="truncate">{selectedCityLabel}</span>
                                        <IoChevronDown
                                            className={`shrink-0 transition-transform ${
                                                cityPickerOpen ? "rotate-180" : ""
                                            }`}
                                        />
                                    </button>

                                    <AnimatePresence>
                                        {cityPickerOpen && (
                                            <motion.div
                                                initial={{ opacity: 0, y: 6, scale: 0.98 }}
                                                animate={{ opacity: 1, y: 0, scale: 1 }}
                                                exit={{ opacity: 0, y: 4, scale: 0.98 }}
                                                transition={{ duration: 0.14 }}
                                                className={`absolute left-0 top-full mt-2 z-30 w-60 rounded-2xl p-2 shadow-2xl backdrop-blur-xl ring-1 ${
                                                    isLight
                                                        ? "bg-white/95 ring-black/10 text-zinc-900"
                                                        : "bg-zinc-900/95 ring-white/15 text-white"
                                                }`}
                                            >
                                                <div className="relative flex items-center mb-1.5">
                                                    <IoSearch className="absolute left-2.5 text-xs opacity-45" />
                                                    <input
                                                        type="text"
                                                        autoFocus
                                                        value={cityQuery}
                                                        onChange={(e) => setCityQuery(e.target.value)}
                                                        placeholder="지역 검색 (예: 수원, 천안)"
                                                        className={`w-full pl-7 pr-2.5 py-1.5 rounded-xl text-xs outline-none ${
                                                            isLight
                                                                ? "bg-black/[0.05] text-zinc-900 placeholder:text-zinc-400"
                                                                : "bg-white/[0.08] text-white placeholder:text-white/40"
                                                        }`}
                                                    />
                                                </div>
                                                <div className="max-h-52 overflow-y-auto no-scrollbar space-y-0.5">
                                                    {filteredCities.length === 0 ? (
                                                        <div className="py-4 text-center text-xs opacity-50">
                                                            검색 결과 없음
                                                        </div>
                                                    ) : (
                                                        filteredCities.map((c) => {
                                                            const active = c.code === cityCode
                                                            return (
                                                                <button
                                                                    key={c.code}
                                                                    type="button"
                                                                    onClick={() => {
                                                                        setCityCode(c.code)
                                                                        setCityPickerOpen(false)
                                                                        setCityQuery("")
                                                                    }}
                                                                    className={`w-full text-left px-3 py-1.5 rounded-xl text-xs font-medium transition ${
                                                                        active
                                                                            ? isLight
                                                                                ? "bg-zinc-900 text-white"
                                                                                : "bg-white text-zinc-950 font-bold"
                                                                            : isLight
                                                                              ? "hover:bg-black/[0.06]"
                                                                              : "hover:bg-white/[0.09]"
                                                                    }`}
                                                                >
                                                                    {c.label}
                                                                </button>
                                                            )
                                                        })
                                                    )}
                                                </div>
                                            </motion.div>
                                        )}
                                    </AnimatePresence>
                                </div>
                                <input
                                    type="text"
                                    value={busSearchQuery}
                                    onChange={(e) => setBusSearchQuery(e.target.value)}
                                    onKeyDown={(e) =>
                                        e.key === "Enter" && void handleSearchBusStops()
                                    }
                                    placeholder="정류소 이름 검색"
                                    className={`flex-1 min-w-0 px-3 py-2 rounded-xl text-sm outline-none ${
                                        isLight
                                            ? "bg-black/[0.05] text-zinc-900 placeholder:text-zinc-400"
                                            : "bg-black/30 text-white placeholder:text-white/35"
                                    }`}
                                />
                                <button
                                    type="button"
                                    onClick={() => void handleSearchBusStops()}
                                    disabled={busSearching}
                                    className={`px-3 py-2 rounded-xl text-sm font-bold flex items-center justify-center ${
                                        isLight
                                            ? "bg-zinc-900 text-white"
                                            : "bg-white text-zinc-950"
                                    }`}
                                >
                                    {busSearching ? (
                                        <IoRefresh className="animate-spin" />
                                    ) : (
                                        <IoSearch />
                                    )}
                                </button>
                            </div>

                            {busSearching && busSearchResults.length === 0 ? (
                                <div className="text-xs opacity-55 px-1">정류소 검색 중...</div>
                            ) : busSearchResults.length > 0 ? (
                                <div className="max-h-36 overflow-y-auto no-scrollbar space-y-1.5">
                                    {busSearchResults.map((s) => (
                                        <button
                                            key={s.nodeId}
                                            type="button"
                                            onClick={() => handleAddBusStop(s)}
                                            className={`w-full text-left px-3 py-2 rounded-xl text-xs font-medium flex items-center justify-between ${
                                                isLight
                                                    ? "bg-black/[0.04] hover:bg-black/[0.09] text-zinc-800"
                                                    : "bg-white/[0.07] hover:bg-white/[0.14] text-white"
                                            }`}
                                        >
                                            <span className="truncate">{s.nodeName}</span>
                                            <span className="opacity-50 shrink-0 ml-2">
                                                {s.nodeNo}
                                            </span>
                                        </button>
                                    ))}
                                </div>
                            ) : busSearchDone && busSearchQuery.trim() ? (
                                <div className="text-xs opacity-50 px-1">
                                    일치하는 정류소가 없습니다.
                                </div>
                            ) : null}
                        </div>
                    )}
                </div>

                {/* 우측 실시간 도착 정보 */}
                <div
                    className="flex-1 min-h-0 flex flex-col gap-4"
                    data-disable-widget-swipe="true"
                >
                    <div className="flex items-center justify-between">
                        <div
                            className={`text-lg font-bold ${
                                isLight ? "text-zinc-900" : "text-white"
                            }`}
                        >
                            {tab === "subway"
                                ? `${selectedStation}역 실시간 도착`
                                : busStops.length > 0
                                  ? `내 정류소 · 버스 (${busStops.length})`
                                  : "정류소를 검색해 추가하세요"}
                        </div>
                        <div className="flex items-center gap-2.5">
                            {updatedAt && (
                                <span
                                    className={`text-xs ${
                                        isLight ? "text-zinc-500" : "text-white/45"
                                    }`}
                                >
                                    {new Intl.DateTimeFormat("ko-KR", {
                                        hour: "2-digit",
                                        minute: "2-digit",
                                        second: "2-digit",
                                    }).format(new Date(updatedAt))}
                                </span>
                            )}
                            <button
                                type="button"
                                onClick={() =>
                                    tab === "subway"
                                        ? void loadSubway(selectedStation)
                                        : void loadAllBusStops(busStops)
                                }
                                disabled={loading}
                                className={`px-3 py-1.5 rounded-xl text-xs font-semibold flex items-center gap-1.5 ${
                                    isLight
                                        ? "bg-black/[0.06] text-zinc-700 hover:bg-black/10"
                                        : "bg-white/[0.08] text-white/80 hover:bg-white/15"
                                }`}
                            >
                                <IoRefresh className={loading ? "animate-spin" : ""} />
                                갱신
                            </button>
                        </div>
                    </div>

                    <div
                        className="flex-1 min-h-0 overflow-y-auto no-scrollbar p-2"
                        style={{ touchAction: "pan-y" }}
                    >
                        <AnimatePresence mode="wait">
                            <motion.div
                                key={`${tab}-${tab === "subway" ? selectedStation : "bus-home"}`}
                                initial={{ opacity: 0, y: 8 }}
                                animate={{ opacity: 1, y: 0 }}
                                exit={{ opacity: 0, y: -6 }}
                                transition={{ duration: 0.16, ease: "easeOut" }}
                                className="space-y-2.5"
                            >
                        {tab === "subway" && subwayMissingKey ? (
                            <div
                                className={`rounded-3xl p-10 flex flex-col items-center justify-center text-center gap-3 ${
                                    isLight
                                        ? "bg-white/75 ring-1 ring-black/10 text-zinc-700"
                                        : "bg-white/[0.06] ring-1 ring-white/12 text-white/80"
                                }`}
                            >
                                <IoTrainOutline className="text-4xl opacity-60" />
                                <div className="text-base font-bold">
                                    지하철 도착 정보는 제공 예정입니다
                                </div>
                                <p className="text-xs opacity-60">
                                    추후 업데이트를 통해 실시간 지하철 도착 정보를 제공할 예정입니다.
                                </p>
                            </div>
                        ) : tab === "bus" && busMissingKey ? (
                            <div
                                className={`rounded-3xl p-8 flex flex-col items-center justify-center text-center gap-3 ${
                                    isLight
                                        ? "bg-white/75 ring-1 ring-black/10 text-zinc-700"
                                        : "bg-white/[0.06] ring-1 ring-white/12 text-white/80"
                                }`}
                            >
                                <IoKeyOutline className="text-4xl text-amber-400" />
                                <div className="text-base font-bold">
                                    버스 API 키 설정이 필요합니다
                                </div>
                                <p className="text-xs opacity-70 max-w-md leading-relaxed">
                                    공공데이터포털(data.go.kr)에서{" "}
                                    <span className="font-semibold">
                                        국토교통부_(TAGO)_버스정류소정보 / 버스도착정보
                                    </span>{" "}
                                    활용 신청 후 <code>.env</code> 파일에{" "}
                                    <code>TAGO_API_KEY</code>(또는{" "}
                                    <code>DATA_GO_KR_API_KEY</code>)를 추가하세요.
                                </p>
                            </div>
                        ) : tab === "subway" ? (
                            subwayError ? (
                                <div className="text-sm text-rose-400 p-4">{subwayError}</div>
                            ) : subwayItems.length === 0 ? (
                                <div
                                    className={`rounded-3xl p-10 text-center text-sm ${
                                        isLight
                                            ? "bg-black/[0.03] text-zinc-500"
                                            : "bg-white/[0.04] text-white/45"
                                    }`}
                                >
                                    {loading
                                        ? "실시간 도착 정보를 불러오는 중..."
                                        : "도착 예정 열차가 없습니다."}
                                </div>
                            ) : (
                                subwayItems.map((item, idx) => (
                                    <div
                                        key={`${item.lineName}-${item.trainLineNm}-${idx}`}
                                        className={`rounded-2xl px-5 py-4 flex items-center justify-between gap-4 ${
                                            isLight
                                                ? "bg-white/75 ring-1 ring-black/10"
                                                : "bg-white/[0.07] ring-1 ring-white/10"
                                        }`}
                                    >
                                        <div className="flex items-center gap-3.5 min-w-0">
                                            <span
                                                className="px-2.5 py-1 rounded-lg text-xs font-extrabold text-white shrink-0"
                                                style={{
                                                    backgroundColor:
                                                        LINE_COLORS[item.lineName] || "#64748B",
                                                }}
                                            >
                                                {item.lineName}
                                            </span>
                                            <div className="min-w-0">
                                                <div
                                                    className={`text-sm font-bold truncate ${
                                                        isLight ? "text-zinc-900" : "text-white"
                                                    }`}
                                                >
                                                    {item.trainLineNm}
                                                </div>
                                                <div
                                                    className={`text-xs truncate ${
                                                        isLight ? "text-zinc-500" : "text-white/50"
                                                    }`}
                                                >
                                                    {item.updnLine} · 현재 {item.arvlMsg3}
                                                    {item.btrainSttus &&
                                                    item.btrainSttus !== "일반"
                                                        ? ` · ${item.btrainSttus}`
                                                        : ""}
                                                </div>
                                            </div>
                                        </div>
                                        <div
                                            className={`text-sm font-black shrink-0 ${
                                                isLight ? "text-sky-600" : "text-sky-300"
                                            }`}
                                        >
                                            {item.arvlMsg2}
                                        </div>
                                    </div>
                                ))
                            )
                        ) : busError && busStops.length === 0 ? (
                            <div className="text-sm text-rose-400 p-4">{busError}</div>
                        ) : busStops.length === 0 ? (
                            <div
                                className={`rounded-3xl p-10 text-center text-sm ${
                                    isLight
                                        ? "bg-black/[0.03] text-zinc-500"
                                        : "bg-white/[0.04] text-white/45"
                                }`}
                            >
                                좌측에서 지역을 선택하고 정류소 이름이나 번호로 검색해 추가하세요.
                            </div>
                        ) : (
                            <Reorder.Group
                                as="div"
                                axis="y"
                                values={busStops}
                                onReorder={setBusStops}
                                className="space-y-3"
                            >
                                {busStops.map((stop) => {
                                    const watched = stop.watchedRoutes ?? []
                                    const arrivals = busArrivalsByNode[stop.nodeId] ?? []
                                    const pickerOpen = routePickerNodeId === stop.nodeId
                                    const stopRoutes = stationRoutesMap[stop.nodeId] ?? []
                                    const loadingRoutes = routesLoadingNodeId === stop.nodeId

                                    return (
                                        <ReorderStopItem key={stop.nodeId} value={stop}>
                                            {({ isDragging: stopDragging, startDrag: startStopDrag }) => (
                                                <div
                                                    className={`rounded-3xl p-5 space-y-3.5 transition-shadow ${
                                                        stopDragging
                                                            ? isLight
                                                                ? "bg-white ring-2 ring-zinc-900/25 shadow-xl"
                                                                : "bg-zinc-900 ring-2 ring-white/35 shadow-xl"
                                                            : isLight
                                                              ? "bg-white/75 ring-1 ring-black/10"
                                                              : "bg-white/[0.07] ring-1 ring-white/12"
                                                    }`}
                                                >
                                        <div className="flex items-start justify-between gap-3">
                                            <div className="flex items-start gap-2 min-w-0">
                                                <div
                                                    data-drag-handle="true"
                                                    onPointerDown={startStopDrag}
                                                    style={{ touchAction: "none" }}
                                                    aria-label="정류소 순서 이동"
                                                    className={`mt-0.5 p-1 -ml-1 rounded-lg cursor-grab active:cursor-grabbing shrink-0 ${
                                                        isLight
                                                            ? "text-zinc-400 hover:text-zinc-700"
                                                            : "text-white/35 hover:text-white/80"
                                                    }`}
                                                >
                                                    <LuGripVertical className="w-4 h-4" />
                                                </div>
                                                <div className="min-w-0">
                                                    <div
                                                        className={`text-base font-extrabold truncate ${
                                                            isLight ? "text-zinc-900" : "text-white"
                                                        }`}
                                                    >
                                                        {stop.nodeName}
                                                    </div>
                                                    <div
                                                        className={`text-xs mt-0.5 ${
                                                            isLight ? "text-zinc-500" : "text-white/45"
                                                        }`}
                                                    >
                                                        {stop.cityLabel}
                                                        {stop.nodeNo ? ` · ${stop.nodeNo}` : ""}
                                                    </div>
                                                </div>
                                            </div>

                                            <div className="flex items-center gap-1.5 shrink-0">
                                                <button
                                                    type="button"
                                                    onClick={() => void openRoutePicker(stop)}
                                                    className={`px-3 py-1.5 rounded-xl text-xs font-bold transition ${
                                                        pickerOpen
                                                            ? isLight
                                                                ? "bg-zinc-900 text-white"
                                                                : "bg-white text-zinc-950"
                                                            : isLight
                                                              ? "bg-black/[0.06] text-zinc-800 hover:bg-black/10"
                                                              : "bg-white/[0.1] text-white/85 hover:bg-white/18"
                                                    }`}
                                                >
                                                    {pickerOpen ? "닫기" : "버스추가"}
                                                </button>
                                                <button
                                                    type="button"
                                                    onClick={() => handleRemoveBusStop(stop.nodeId)}
                                                    className={`p-1.5 rounded-xl transition ${
                                                        isLight
                                                            ? "text-zinc-400 hover:text-rose-600 hover:bg-rose-500/10"
                                                            : "text-white/35 hover:text-rose-400 hover:bg-rose-400/10"
                                                    }`}
                                                    aria-label="정류소 삭제"
                                                >
                                                    <IoClose />
                                                </button>
                                            </div>
                                        </div>

                                        {pickerOpen && (
                                            <div
                                                className={`rounded-2xl p-3.5 space-y-2.5 ${
                                                    isLight
                                                        ? "bg-black/[0.04]"
                                                        : "bg-black/25"
                                                }`}
                                            >
                                                <div className="flex gap-2">
                                                    <input
                                                        type="text"
                                                        value={manualRouteInput}
                                                        onChange={(e) =>
                                                            setManualRouteInput(e.target.value)
                                                        }
                                                        onKeyDown={(e) => {
                                                            if (
                                                                e.key === "Enter" &&
                                                                manualRouteInput.trim()
                                                            ) {
                                                                toggleRouteOnStop(
                                                                    stop.nodeId,
                                                                    manualRouteInput
                                                                )
                                                                setManualRouteInput("")
                                                            }
                                                        }}
                                                        placeholder="버스 번호 직접 추가 (예: 101)"
                                                        className={`flex-1 min-w-0 px-3 py-1.5 rounded-xl text-xs outline-none ${
                                                            isLight
                                                                ? "bg-white text-zinc-900 placeholder:text-zinc-400"
                                                                : "bg-white/[0.08] text-white placeholder:text-white/35"
                                                        }`}
                                                    />
                                                    <button
                                                        type="button"
                                                        onClick={() => {
                                                            if (!manualRouteInput.trim()) return
                                                            toggleRouteOnStop(
                                                                stop.nodeId,
                                                                manualRouteInput
                                                            )
                                                            setManualRouteInput("")
                                                        }}
                                                        className={`px-3 py-1.5 rounded-xl text-xs font-bold ${
                                                            isLight
                                                                ? "bg-zinc-900 text-white"
                                                                : "bg-white text-zinc-950"
                                                        }`}
                                                    >
                                                        추가
                                                    </button>
                                                </div>

                                                {loadingRoutes ? (
                                                    <div className="text-xs opacity-55">
                                                        경유 노선 불러오는 중...
                                                    </div>
                                                ) : stopRoutes.length > 0 ? (
                                                    <div className="flex flex-wrap gap-1.5 max-h-32 overflow-y-auto no-scrollbar">
                                                        {stopRoutes.map((route) => {
                                                            const selected = watched.includes(
                                                                route.routeNo
                                                            )
                                                            return (
                                                                <button
                                                                    key={route.routeId}
                                                                    type="button"
                                                                    onClick={() =>
                                                                        toggleRouteOnStop(
                                                                            stop.nodeId,
                                                                            route.routeNo,
                                                                            route.routeType
                                                                        )
                                                                    }
                                                                    style={
                                                                        selected
                                                                            ? getBusBadgeStyle(
                                                                                  route.routeNo,
                                                                                  route.routeType
                                                                              )
                                                                            : undefined
                                                                    }
                                                                    className={`px-2.5 py-1 rounded-lg text-xs font-bold transition ${
                                                                        selected
                                                                            ? ""
                                                                            : isLight
                                                                              ? "bg-white text-zinc-800 hover:bg-black/10"
                                                                              : "bg-white/[0.09] text-white/85 hover:bg-white/18"
                                                                    }`}
                                                                >
                                                                    {route.routeNo}
                                                                </button>
                                                            )
                                                        })}
                                                    </div>
                                                ) : (
                                                    <div className="text-xs opacity-50">
                                                        경유 노선 정보가 없습니다. 위에서 번호를
                                                        직접 추가하세요.
                                                    </div>
                                                )}
                                            </div>
                                        )}

                                        {watched.length === 0 ? (
                                            <div className="space-y-2.5 pt-1">
                                                <div
                                                    className={`text-xs ${
                                                        isLight ? "text-zinc-500" : "text-white/50"
                                                    }`}
                                                >
                                                    우측 상단 <strong>버스추가</strong>를 눌러
                                                    모니터링할 버스 번호를 추가하세요.
                                                </div>
                                                {recentRoutes.length > 0 && (
                                                    <div className="flex flex-wrap items-center gap-1.5">
                                                        <span
                                                            className={`px-2 py-0.5 rounded-md text-[11px] font-bold ${
                                                                isLight
                                                                    ? "bg-sky-500/12 text-sky-700"
                                                                    : "bg-sky-400/15 text-sky-300"
                                                            }`}
                                                        >
                                                            최근에 본
                                                        </span>
                                                        {recentRoutes.map((rNo) => (
                                                            <button
                                                                key={rNo}
                                                                type="button"
                                                                onClick={() =>
                                                                    toggleRouteOnStop(
                                                                        stop.nodeId,
                                                                        rNo
                                                                    )
                                                                }
                                                                className={`px-2.5 py-1 rounded-lg text-xs font-bold transition ${
                                                                    isLight
                                                                        ? "bg-black/[0.05] text-zinc-800 hover:bg-black/10"
                                                                        : "bg-white/[0.08] text-white/85 hover:bg-white/16"
                                                                }`}
                                                            >
                                                                + {rNo}
                                                            </button>
                                                        ))}
                                                    </div>
                                                )}
                                            </div>
                                        ) : (
                                            <div
                                                className={`divide-y ${
                                                    isLight
                                                        ? "divide-black/8"
                                                        : "divide-white/10"
                                                }`}
                                            >
                                                {watched.map((routeNo) => {
                                                    const matching = arrivals.filter(
                                                        (a) =>
                                                            a.routeNo.toUpperCase() ===
                                                            routeNo.toUpperCase()
                                                    )
                                                    const matchingRouteObj = stopRoutes.find(
                                                        (r) =>
                                                            r.routeNo.toUpperCase() ===
                                                            routeNo.toUpperCase()
                                                    )
                                                    const resolvedType =
                                                        matching[0]?.routeType ||
                                                        stop.routeTypes?.[routeNo] ||
                                                        matchingRouteObj?.routeType
                                                    const badgeStyle = getBusBadgeStyle(
                                                        routeNo,
                                                        resolvedType
                                                    )
                                                    return (
                                                        <div
                                                            key={routeNo}
                                                            className="py-2.5 first:pt-1 last:pb-0 flex items-center justify-between gap-3"
                                                        >
                                                            <div className="flex items-center gap-3 min-w-0">
                                                                <button
                                                                    type="button"
                                                                    onClick={() => {
                                                                        const cached =
                                                                            loadRouteMapFromCache(
                                                                                stop.cityCode,
                                                                                routeNo
                                                                            )
                                                                        setRouteMapStations(
                                                                            cached?.stations ?? []
                                                                        )
                                                                        setRouteMapLocations([])
                                                                        setRouteMapModal({
                                                                            cityCode: stop.cityCode,
                                                                            routeNo,
                                                                            routeId:
                                                                                matchingRouteObj?.routeId ||
                                                                                cached?.routeId,
                                                                            routeType: resolvedType,
                                                                            myNodeId: stop.nodeId,
                                                                            myNodeName:
                                                                                stop.nodeName,
                                                                        })
                                                                    }}
                                                                    style={badgeStyle}
                                                                    className="min-w-[54px] text-center px-2.5 py-1 rounded-lg text-sm font-black shrink-0 cursor-pointer transition hover:brightness-110 active:scale-95"
                                                                    title="클릭하여 노선도 및 버스 위치 보기"
                                                                >
                                                                    {routeNo}
                                                                </button>
                                                                <div className="min-w-0 space-y-0.5">
                                                                    {matching.length === 0 ? (
                                                                        <div
                                                                            className={`text-xs font-medium ${
                                                                                isLight
                                                                                    ? "text-zinc-400"
                                                                                    : "text-white/40"
                                                                            }`}
                                                                        >
                                                                            도착정보 없음
                                                                        </div>
                                                                    ) : (
                                                                        matching
                                                                            .slice(0, 2)
                                                                            .map((m, i) => (
                                                                                <div
                                                                                    key={i}
                                                                                    className="flex items-center gap-2 text-xs"
                                                                                >
                                                                                    <span
                                                                                        className={`font-extrabold ${
                                                                                            m.arrTimeSec <=
                                                                                            120
                                                                                                ? "text-rose-400"
                                                                                                : isLight
                                                                                                  ? "text-zinc-900"
                                                                                                  : "text-white"
                                                                                        }`}
                                                                                    >
                                                                                        {formatBusTime(
                                                                                            m.arrTimeSec
                                                                                        )}
                                                                                    </span>
                                                                                    <span
                                                                                        className={`px-1.5 py-0.5 rounded text-[11px] font-medium ${
                                                                                            isLight
                                                                                                ? "bg-black/[0.05] text-zinc-600"
                                                                                                : "bg-white/[0.08] text-white/65"
                                                                                        }`}
                                                                                    >
                                                                                        {
                                                                                            m.arrPrevStationCnt
                                                                                        }
                                                                                        번째 전
                                                                                        {m.vehicleType
                                                                                            ? ` · ${m.vehicleType}`
                                                                                            : ""}
                                                                                    </span>
                                                                                </div>
                                                                            ))
                                                                    )}
                                                                </div>
                                                            </div>

                                                            <button
                                                                type="button"
                                                                onClick={() =>
                                                                    toggleRouteOnStop(
                                                                        stop.nodeId,
                                                                        routeNo
                                                                    )
                                                                }
                                                                className={`p-1.5 rounded-lg text-xs transition shrink-0 ${
                                                                    isLight
                                                                        ? "text-zinc-400 hover:text-zinc-700 hover:bg-black/5"
                                                                        : "text-white/35 hover:text-white hover:bg-white/10"
                                                                }`}
                                                                aria-label={`${routeNo} 제거`}
                                                            >
                                                                <IoClose />
                                                            </button>
                                                        </div>
                                                    )
                                                })}
                                            </div>
                                        )}
                                                </div>
                                            )}
                                        </ReorderStopItem>
                                    )
                                })}
                            </Reorder.Group>
                        )}
                            </motion.div>
                        </AnimatePresence>
                    </div>
                </div>
            </div>

            {/* 버스 노선도 + 실시간 위치 팝업 */}
            <AnimatePresence>
                {routeMapModal && (() => {
                    const hasUpDown =
                        routeMapStations.some((s) => s.updownCd === "0") &&
                        routeMapStations.some((s) => s.updownCd === "1")
                    const columns: { title: string; list: BusRouteStationItem[] }[] = hasUpDown
                        ? [
                              {
                                  title: "상행 / 기점 방면",
                                  list: routeMapStations.filter((s) => s.updownCd === "0"),
                              },
                              {
                                  title: "하행 / 종점 방면",
                                  list: routeMapStations.filter((s) => s.updownCd === "1"),
                              },
                          ]
                        : routeMapStations.length > 12
                          ? (() => {
                                const chunk = Math.ceil(routeMapStations.length / 3)
                                return [
                                    {
                                        title: `구간 1 (1 ~ ${chunk})`,
                                        list: routeMapStations.slice(0, chunk),
                                    },
                                    {
                                        title: `구간 2 (${chunk + 1} ~ ${Math.min(chunk * 2, routeMapStations.length)})`,
                                        list: routeMapStations.slice(chunk, chunk * 2),
                                    },
                                    ...(routeMapStations.length > chunk * 2
                                        ? [
                                              {
                                                  title: `구간 3 (${chunk * 2 + 1} ~ ${routeMapStations.length})`,
                                                  list: routeMapStations.slice(chunk * 2),
                                              },
                                          ]
                                        : []),
                                ]
                            })()
                          : [{ title: "전체 노선", list: routeMapStations }]

                    return (
                        <motion.div
                            initial={{ opacity: 0 }}
                            animate={{ opacity: 1 }}
                            exit={{ opacity: 0 }}
                            transition={{ duration: 0.16 }}
                            onClick={() => setRouteMapModal(null)}
                            data-disable-widget-swipe="true"
                            className="absolute inset-0 z-50 bg-black/55 backdrop-blur-sm flex items-center justify-center p-2"
                        >
                            <motion.div
                                initial={{ opacity: 0, scale: 0.98, y: 8 }}
                                animate={{ opacity: 1, scale: 1, y: 0 }}
                                exit={{ opacity: 0, scale: 0.98, y: 6 }}
                                transition={{ duration: 0.18, ease: "easeOut" }}
                                onClick={(e) => e.stopPropagation()}
                                className={`w-[95%] h-[95%] rounded-3xl shadow-2xl flex flex-col overflow-hidden ring-1 ${
                                    isLight
                                        ? "bg-white/95 ring-black/10 text-zinc-900"
                                        : "bg-zinc-900/95 ring-white/15 text-white"
                                }`}
                            >
                                {/* 팝업 헤더 */}
                                <div
                                    className={`px-7 py-4 flex items-center justify-between gap-4 border-b shrink-0 ${
                                        isLight ? "border-black/8" : "border-white/10"
                                    }`}
                                >
                                    <div className="flex items-center gap-3.5 min-w-0">
                                        <span
                                            style={getBusBadgeStyle(
                                                routeMapModal.routeNo,
                                                routeMapModal.routeType
                                            )}
                                            className="px-3.5 py-1.5 rounded-xl text-lg font-black shrink-0"
                                        >
                                            {routeMapModal.routeNo}
                                        </span>
                                        <div className="min-w-0">
                                            <div className="text-base font-extrabold truncate">
                                                노선도 · {routeMapModal.myNodeName}
                                            </div>
                                            <div
                                                className={`text-xs ${
                                                    isLight ? "text-zinc-500" : "text-white/50"
                                                }`}
                                            >
                                                {routeMapModal.routeType || "버스"} · 총{" "}
                                                {routeMapStations.length}개 정류소 · 운행 중{" "}
                                                {routeMapLocations.length}대
                                            </div>
                                        </div>
                                    </div>

                                    <div className="flex items-center gap-2 shrink-0">
                                        <button
                                            type="button"
                                            onClick={() => void loadRouteMap(routeMapModal)}
                                            disabled={routeMapLoading}
                                            className={`px-3 py-2 rounded-xl text-xs font-semibold flex items-center gap-1.5 transition ${
                                                isLight
                                                    ? "bg-black/[0.05] hover:bg-black/10 text-zinc-700"
                                                    : "bg-white/[0.08] hover:bg-white/15 text-white/80"
                                            }`}
                                        >
                                            <IoRefresh
                                                className={routeMapLoading ? "animate-spin" : ""}
                                            />
                                            새로고침
                                        </button>
                                        <button
                                            type="button"
                                            onClick={() => setRouteMapModal(null)}
                                            className={`p-2 rounded-xl transition ${
                                                isLight
                                                    ? "hover:bg-black/5 text-zinc-600"
                                                    : "hover:bg-white/10 text-white/75"
                                            }`}
                                            aria-label="닫기"
                                        >
                                            <IoClose className="text-xl" />
                                        </button>
                                    </div>
                                </div>

                                {routeMapLocNeedsApproval && (
                                    <div
                                        className={`px-7 py-2.5 text-xs font-medium border-b shrink-0 ${
                                            isLight
                                                ? "bg-amber-50 text-amber-800 border-amber-200/70"
                                                : "bg-amber-500/15 text-amber-200 border-amber-400/20"
                                        }`}
                                    >
                                        실시간 버스 위치 표시를 위해 공공데이터포털에서{" "}
                                        <strong>국토교통부_(TAGO)_버스위치정보</strong> 활용 신청이
                                        필요합니다. (노선도는 정상 표시됨)
                                    </div>
                                )}

                                {/* 노선도 본문 (2단 분할) */}
                                <div
                                    className="flex-1 min-h-0 overflow-y-auto no-scrollbar px-7 py-5"
                                    style={{ touchAction: "pan-y" }}
                                >
                                    {routeMapLoading && routeMapStations.length === 0 ? (
                                        <div className="h-full flex items-center justify-center text-sm opacity-55">
                                            노선도 및 버스 위치를 불러오는 중...
                                        </div>
                                    ) : routeMapError ? (
                                        <div className="h-full flex items-center justify-center text-sm text-rose-400">
                                            {routeMapError}
                                        </div>
                                    ) : routeMapStations.length === 0 ? (
                                        <div className="h-full flex items-center justify-center text-sm opacity-50">
                                            노선 경유 정류소 정보가 없습니다.
                                        </div>
                                    ) : (
                                        <div
                                            className={`grid gap-4 ${
                                                columns.length === 3
                                                    ? "grid-cols-1 lg:grid-cols-3"
                                                    : columns.length === 2
                                                      ? "grid-cols-1 lg:grid-cols-2"
                                                      : "grid-cols-1"
                                            }`}
                                        >
                                            {columns.map((col) => (
                                                <div
                                                    key={col.title}
                                                    className={`rounded-2xl p-4 ${
                                                        isLight
                                                            ? "bg-black/[0.025] ring-1 ring-black/6"
                                                            : "bg-white/[0.03] ring-1 ring-white/8"
                                                    }`}
                                                >
                                                    <div
                                                        className={`text-xs font-bold uppercase tracking-wider px-2 pb-2.5 mb-1 border-b ${
                                                            isLight
                                                                ? "text-zinc-500 border-black/8"
                                                                : "text-white/50 border-white/10"
                                                        }`}
                                                    >
                                                        {col.title} ({col.list.length})
                                                    </div>

                                                    <div className="relative">
                                                        {col.list.map((st, idx) => {
                                                            const isMine =
                                                                st.nodeId ===
                                                                routeMapModal.myNodeId
                                                            const busesHere =
                                                                routeMapLocations.filter(
                                                                    (loc) =>
                                                                        loc.nodeId === st.nodeId ||
                                                                        (loc.nodeOrd > 0 &&
                                                                            loc.nodeOrd ===
                                                                                st.nodeOrd)
                                                                )
                                                            const isFirst = idx === 0
                                                            const isLast =
                                                                idx === col.list.length - 1

                                                            return (
                                                                <div
                                                                    key={`${st.nodeId}-${st.nodeOrd}`}
                                                                    ref={
                                                                        isMine
                                                                            ? myStationRef
                                                                            : undefined
                                                                    }
                                                                    className={`relative flex items-stretch gap-3 rounded-xl px-2 transition-colors ${
                                                                        isMine
                                                                            ? isLight
                                                                                ? "bg-black/[0.06]"
                                                                                : "bg-white/[0.11]"
                                                                            : ""
                                                                    }`}
                                                                >
                                                                    {/* 세로 노선 타임라인 */}
                                                                    <div className="relative w-6 shrink-0 flex flex-col items-center">
                                                                        <div
                                                                            className={`w-[2.5px] flex-1 ${
                                                                                isFirst
                                                                                    ? "bg-transparent"
                                                                                    : isLight
                                                                                      ? "bg-zinc-300"
                                                                                      : "bg-white/20"
                                                                            }`}
                                                                        />
                                                                        {busesHere.length > 0 ? (
                                                                            <span
                                                                                style={getBusBadgeStyle(
                                                                                    routeMapModal.routeNo,
                                                                                    routeMapModal.routeType
                                                                                )}
                                                                                className="z-10 w-6 h-6 rounded-full flex items-center justify-center shadow-md shrink-0"
                                                                            >
                                                                                <IoBus className="text-xs" />
                                                                            </span>
                                                                        ) : (
                                                                            <span
                                                                                className={`z-10 rounded-full shrink-0 ${
                                                                                    isMine
                                                                                        ? isLight
                                                                                            ? "w-3.5 h-3.5 bg-zinc-900 ring-4 ring-zinc-900/15"
                                                                                            : "w-3.5 h-3.5 bg-white ring-4 ring-white/20"
                                                                                        : isLight
                                                                                          ? "w-2 h-2 bg-white ring-2 ring-zinc-400"
                                                                                          : "w-2 h-2 bg-zinc-800 ring-2 ring-white/40"
                                                                                }`}
                                                                            />
                                                                        )}
                                                                        <div
                                                                            className={`w-[2.5px] flex-1 ${
                                                                                isLast
                                                                                    ? "bg-transparent"
                                                                                    : isLight
                                                                                      ? "bg-zinc-300"
                                                                                      : "bg-white/20"
                                                                            }`}
                                                                        />
                                                                    </div>

                                                                    {/* 정류소 이름 & 버스 차량번호 */}
                                                                    <div className="flex-1 min-w-0 py-2 flex items-center justify-between gap-2">
                                                                        <div className="min-w-0 flex items-baseline gap-2">
                                                                            <span
                                                                                className={`text-sm truncate ${
                                                                                    isMine
                                                                                        ? "font-extrabold"
                                                                                        : "font-medium"
                                                                                }`}
                                                                            >
                                                                                {st.nodeName}
                                                                            </span>
                                                                            <span
                                                                                className={`text-[11px] shrink-0 ${
                                                                                    isLight
                                                                                        ? "text-zinc-400"
                                                                                        : "text-white/40"
                                                                                }`}
                                                                            >
                                                                                {st.nodeNo ||
                                                                                    st.nodeOrd}
                                                                                {isMine
                                                                                    ? " · 내 정류소"
                                                                                    : ""}
                                                                            </span>
                                                                        </div>

                                                                        {busesHere.length > 0 && (
                                                                            <div className="flex flex-wrap justify-end gap-1 shrink-0">
                                                                                {busesHere.map(
                                                                                    (b, bi) => (
                                                                                        <span
                                                                                            key={`${b.vehicleNo}-${bi}`}
                                                                                            className={`px-2 py-0.5 rounded-md text-[11px] font-bold ${
                                                                                                isLight
                                                                                                    ? "bg-zinc-900 text-white"
                                                                                                    : "bg-white text-zinc-950"
                                                                                            }`}
                                                                                        >
                                                                                            {b.vehicleNo ||
                                                                                                "운행중"}
                                                                                        </span>
                                                                                    )
                                                                                )}
                                                                            </div>
                                                                        )}
                                                                    </div>
                                                                </div>
                                                            )
                                                        })}
                                                    </div>
                                                </div>
                                            ))}
                                        </div>
                                    )}
                                </div>
                            </motion.div>
                        </motion.div>
                    )
                })()}
            </AnimatePresence>
        </div>
    )
}
