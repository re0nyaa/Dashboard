import type { LoaderFunctionArgs } from "react-router"

export type SubwayArrivalItem = {
    lineName: string
    direction: string
    trainLineNm: string
    arvlMsg2: string
    arvlMsg3: string
    barvlDt: number
    updnLine: string
    btrainSttus: string
}

export type BusArrivalItem = {
    routeNo: string
    routeType: string
    arrTimeSec: number
    arrPrevStationCnt: number
    vehicleType: string
}

export type BusStopSearchItem = {
    cityCode: string
    nodeId: string
    nodeName: string
    nodeNo: string
}

export type BusCityItem = {
    code: string
    label: string
}

export type BusRouteItem = {
    routeId: string
    routeNo: string
    routeType: string
    startNodeName: string
    endNodeName: string
}

export type BusRouteStationItem = {
    nodeId: string
    nodeName: string
    nodeNo: string
    nodeOrd: number
    updownCd: string
}

export type BusLocationItem = {
    nodeId: string
    nodeName: string
    nodeOrd: number
    vehicleNo: string
}

const CITY_CACHE_TTL_MS = 24 * 60 * 60 * 1000
const STOP_SEARCH_CACHE_TTL_MS = 60 * 60 * 1000
const STATION_ROUTES_CACHE_TTL_MS = 60 * 60 * 1000
let cachedCities: { expiresAt: number; cities: BusCityItem[] } | null = null
const stopSearchCache = new Map<string, { expiresAt: number; stops: BusStopSearchItem[] }>()
const stationRoutesCache = new Map<string, { expiresAt: number; routes: BusRouteItem[] }>()
const routeStationsCache = new Map<
    string,
    { expiresAt: number; stations: BusRouteStationItem[] }
>()
const routeIdCache = new Map<string, { expiresAt: number; routeId: string }>()

const SUBWAY_LINE_MAP: Record<string, string> = {
    "1001": "1호선",
    "1002": "2호선",
    "1003": "3호선",
    "1004": "4호선",
    "1005": "5호선",
    "1006": "6호선",
    "1007": "7호선",
    "1008": "8호선",
    "1009": "9호선",
    "1063": "경의중앙선",
    "1065": "공항철도",
    "1067": "경춘선",
    "1075": "수인분당선",
    "1077": "신분당선",
    "1092": "우이신설선",
    "1093": "서해선",
    "1081": "경강선",
    "1032": "GTX-A",
}

function getSubwayKey(): string {
    return (process.env.SEOUL_SUBWAY_API_KEY || "").trim()
}

function getTagoKey(): string {
    return (process.env.TAGO_API_KEY || process.env.DATA_GO_KR_API_KEY || "").trim()
}

function normalizeServiceKey(raw: string): string {
    try {
        return decodeURIComponent(raw)
    } catch {
        return raw
    }
}

async function fetchSubwayArrivals(station: string): Promise<{
    missingKey?: boolean
    items: SubwayArrivalItem[]
    error?: string
}> {
    const apiKey = getSubwayKey()
    if (!apiKey) {
        return { missingKey: true, items: [] }
    }

    const cleanStation = station.trim().replace(/역$/, "")
    if (!cleanStation) return { items: [] }

    const url = `http://swopenapi.seoul.go.kr/api/subway/${encodeURIComponent(apiKey)}/json/realtimeStationArrival/0/20/${encodeURIComponent(cleanStation)}`
    try {
        const res = await fetch(url, { signal: AbortSignal.timeout(7000) })
        if (!res.ok) {
            return { items: [], error: `지하철 API 오류 (${res.status})` }
        }
        const json = (await res.json()) as any
        const list: any[] = Array.isArray(json?.realtimeArrivalList)
            ? json.realtimeArrivalList
            : []

        const items: SubwayArrivalItem[] = list.map((row) => ({
            lineName: SUBWAY_LINE_MAP[String(row.subwayId)] || `${row.subwayId}호선`,
            direction: String(row.updnLine || ""),
            trainLineNm: String(row.trainLineNm || ""),
            arvlMsg2: String(row.arvlMsg2 || ""),
            arvlMsg3: String(row.arvlMsg3 || ""),
            barvlDt: Number(row.barvlDt || 0),
            updnLine: String(row.updnLine || ""),
            btrainSttus: String(row.btrainSttus || "일반"),
        }))

        return { items }
    } catch {
        return { items: [], error: "지하철 도착정보 조회에 실패했습니다." }
    }
}

async function fetchBusCities(): Promise<{
    missingKey?: boolean
    cities: BusCityItem[]
}> {
    const now = Date.now()
    if (cachedCities && cachedCities.expiresAt > now) {
        return { cities: cachedCities.cities }
    }

    const rawKey = getTagoKey()
    if (!rawKey) {
        return { missingKey: true, cities: [] }
    }

    const params = new URLSearchParams({
        serviceKey: normalizeServiceKey(rawKey),
        _type: "json",
    })
    const url = `https://apis.data.go.kr/1613000/BusSttnInfoInqireService/getCtyCodeList?${params.toString()}`
    try {
        const res = await fetch(url, { signal: AbortSignal.timeout(8000) })
        if (!res.ok) return { cities: [] }
        const json = (await res.json()) as any
        const rawItems = json?.response?.body?.items?.item
        const arr = Array.isArray(rawItems) ? rawItems : rawItems ? [rawItems] : []
        const cities: BusCityItem[] = arr
            .filter((item: any) => item?.citycode != null && item?.cityname)
            .map((item: any) => ({
                code: String(item.citycode),
                label: String(item.cityname),
            }))
        if (cities.length > 0) {
            cachedCities = { expiresAt: now + CITY_CACHE_TTL_MS, cities }
        }
        return { cities }
    } catch {
        return { cities: [] }
    }
}

async function searchBusStops(
    cityCode: string,
    query: string
): Promise<{
    missingKey?: boolean
    stops: BusStopSearchItem[]
    error?: string
}> {
    const rawKey = getTagoKey()
    if (!rawKey) {
        return { missingKey: true, stops: [] }
    }

    const q = query.trim()
    if (!q) return { stops: [] }

    const cacheKey = `${cityCode}:${q}`
    const now = Date.now()
    const cached = stopSearchCache.get(cacheKey)
    if (cached && cached.expiresAt > now) {
        return { stops: cached.stops }
    }

    const isNumericQuery = /^\d+$/.test(q)
    const params = new URLSearchParams({
        serviceKey: normalizeServiceKey(rawKey),
        _type: "json",
        numOfRows: "12",
        pageNo: "1",
        cityCode,
        ...(isNumericQuery ? { nodeNo: q } : { nodeNm: q }),
    })

    const url = `https://apis.data.go.kr/1613000/BusSttnInfoInqireService/getSttnNoList?${params.toString()}`
    try {
        const res = await fetch(url, { signal: AbortSignal.timeout(5000) })
        if (!res.ok) return { stops: [], error: `버스 정류소 검색 오류 (${res.status})` }
        const json = (await res.json()) as any
        const rawItems = json?.response?.body?.items?.item
        const arr = Array.isArray(rawItems) ? rawItems : rawItems ? [rawItems] : []
        const stops: BusStopSearchItem[] = arr
            .filter((item: any) => item?.nodeid && item?.nodenm)
            .map((item: any) => ({
                cityCode,
                nodeId: String(item.nodeid),
                nodeName: String(item.nodenm),
                nodeNo: String(item.nodeno ?? ""),
            }))
        stopSearchCache.set(cacheKey, { expiresAt: now + STOP_SEARCH_CACHE_TTL_MS, stops })
        return { stops }
    } catch {
        return { stops: [], error: "정류소 검색 응답이 지연되고 있습니다." }
    }
}

async function fetchStationRoutes(
    cityCode: string,
    nodeId: string
): Promise<{
    missingKey?: boolean
    routes: BusRouteItem[]
    error?: string
}> {
    const rawKey = getTagoKey()
    if (!rawKey) {
        return { missingKey: true, routes: [] }
    }
    if (!nodeId) return { routes: [] }

    const cacheKey = `${cityCode}:${nodeId}`
    const now = Date.now()
    const cached = stationRoutesCache.get(cacheKey)
    if (cached && cached.expiresAt > now) {
        return { routes: cached.routes }
    }

    const params = new URLSearchParams({
        serviceKey: normalizeServiceKey(rawKey),
        _type: "json",
        numOfRows: "50",
        pageNo: "1",
        cityCode,
        nodeid: nodeId,
    })

    const url = `https://apis.data.go.kr/1613000/BusSttnInfoInqireService/getSttnThrghRouteList?${params.toString()}`
    try {
        const res = await fetch(url, { signal: AbortSignal.timeout(6000) })
        if (!res.ok) return { routes: [], error: `경유 노선 조회 오류 (${res.status})` }
        const json = (await res.json()) as any
        const rawItems = json?.response?.body?.items?.item
        const arr = Array.isArray(rawItems) ? rawItems : rawItems ? [rawItems] : []
        const routes: BusRouteItem[] = arr
            .filter((item: any) => item?.routeid && item?.routeno != null)
            .map((item: any) => ({
                routeId: String(item.routeid),
                routeNo: String(item.routeno),
                routeType: String(item.routetp ?? ""),
                startNodeName: String(item.startnodenm ?? ""),
                endNodeName: String(item.endnodenm ?? ""),
            }))
        stationRoutesCache.set(cacheKey, {
            expiresAt: now + STATION_ROUTES_CACHE_TTL_MS,
            routes,
        })
        return { routes }
    } catch {
        return { routes: [], error: "경유 노선 조회에 실패했습니다." }
    }
}

async function fetchRouteMapAndLocations(
    cityCode: string,
    routeNo: string,
    routeIdParam?: string,
    skipStations = false
): Promise<{
    missingKey?: boolean
    locationNeedsApproval?: boolean
    routeId: string
    stations: BusRouteStationItem[]
    locations: BusLocationItem[]
    error?: string
}> {
    const rawKey = getTagoKey()
    if (!rawKey) {
        return { missingKey: true, routeId: "", stations: [], locations: [] }
    }
    const serviceKey = normalizeServiceKey(rawKey)
    let routeId = (routeIdParam || "").trim()
    const now = Date.now()

    try {
        if (!routeId && routeNo.trim()) {
            const idKey = `${cityCode}:${routeNo.trim().toUpperCase()}`
            const cachedId = routeIdCache.get(idKey)
            if (cachedId && cachedId.expiresAt > now) {
                routeId = cachedId.routeId
            } else {
                const p = new URLSearchParams({
                    serviceKey,
                    _type: "json",
                    numOfRows: "20",
                    pageNo: "1",
                    cityCode,
                    routeNo: routeNo.trim(),
                })
                const r = await fetch(
                    `https://apis.data.go.kr/1613000/BusRouteInfoInqireService/getRouteNoList?${p.toString()}`,
                    { signal: AbortSignal.timeout(6000) }
                )
                if (r.ok) {
                    const j = (await r.json()) as any
                    const raw = j?.response?.body?.items?.item
                    const arr = Array.isArray(raw) ? raw : raw ? [raw] : []
                    const exact =
                        arr.find(
                            (it: any) =>
                                String(it?.routeno ?? "").toUpperCase() ===
                                routeNo.trim().toUpperCase()
                        ) || arr[0]
                    if (exact?.routeid) {
                        routeId = String(exact.routeid)
                        routeIdCache.set(idKey, {
                            expiresAt: now + CITY_CACHE_TTL_MS,
                            routeId,
                        })
                    }
                }
            }
        }

        if (!routeId) {
            return {
                routeId: "",
                stations: [],
                locations: [],
                error: "노선 ID를 찾을 수 없습니다.",
            }
        }

        const cacheKey = `${cityCode}:${routeId}`
        const cachedStations = routeStationsCache.get(cacheKey)

        const stationsPromise: Promise<BusRouteStationItem[]> = skipStations
            ? Promise.resolve([])
            : cachedStations && cachedStations.expiresAt > now
              ? Promise.resolve(cachedStations.stations)
              : (async () => {
                      const p = new URLSearchParams({
                          serviceKey,
                          _type: "json",
                          numOfRows: "200",
                          pageNo: "1",
                          cityCode,
                          routeId,
                      })
                      const res = await fetch(
                          `https://apis.data.go.kr/1613000/BusRouteInfoInqireService/getRouteAcctoThrghSttnList?${p.toString()}`,
                          { signal: AbortSignal.timeout(7000) }
                      )
                      if (!res.ok) return []
                      const json = (await res.json()) as any
                      const raw = json?.response?.body?.items?.item
                      const arr = Array.isArray(raw) ? raw : raw ? [raw] : []
                      const list: BusRouteStationItem[] = arr
                          .filter((it: any) => it?.nodeid && it?.nodenm)
                          .map((it: any) => ({
                              nodeId: String(it.nodeid),
                              nodeName: String(it.nodenm),
                              nodeNo: String(it.nodeno ?? ""),
                              nodeOrd: Number(it.nodeord ?? 0),
                              updownCd: String(it.updowncd ?? ""),
                          }))
                          .sort((a: BusRouteStationItem, b: BusRouteStationItem) => a.nodeOrd - b.nodeOrd)
                      if (list.length > 0) {
                          routeStationsCache.set(cacheKey, {
                              expiresAt: now + STATION_ROUTES_CACHE_TTL_MS,
                              stations: list,
                          })
                      }
                      return list
                  })()

        const locationsPromise: Promise<{
            locations: BusLocationItem[]
            needsApproval: boolean
        }> = (async () => {
            const p = new URLSearchParams({
                serviceKey,
                _type: "json",
                numOfRows: "50",
                pageNo: "1",
                cityCode,
                routeId,
            })
            const res = await fetch(
                `https://apis.data.go.kr/1613000/BusLcInfoInqireService/getRouteAcctoBusLcList?${p.toString()}`,
                { signal: AbortSignal.timeout(6000) }
            )
            if (res.status === 401 || res.status === 403) {
                return { locations: [], needsApproval: true }
            }
            if (!res.ok) return { locations: [], needsApproval: false }
            const text = await res.text()
            if (text.includes("SERVICE_KEY_IS_NOT_REGISTERED_ERROR")) {
                return { locations: [], needsApproval: true }
            }
            const json = JSON.parse(text) as any
            const raw = json?.response?.body?.items?.item
            const arr = Array.isArray(raw) ? raw : raw ? [raw] : []
            const locs: BusLocationItem[] = arr
                .filter((it: any) => it?.nodeid || it?.nodeord != null)
                .map((it: any) => ({
                    nodeId: String(it.nodeid ?? ""),
                    nodeName: String(it.nodenm ?? ""),
                    nodeOrd: Number(it.nodeord ?? 0),
                    vehicleNo: String(it.vehicleno ?? ""),
                }))
            return { locations: locs, needsApproval: false }
        })()

        const [stations, locResult] = await Promise.all([stationsPromise, locationsPromise])
        return {
            routeId,
            stations,
            locations: locResult.locations,
            locationNeedsApproval: locResult.needsApproval,
        }
    } catch {
        return {
            routeId,
            stations: [],
            locations: [],
            error: "노선도 정보를 불러오지 못했습니다.",
        }
    }
}

async function fetchBusArrivals(
    cityCode: string,
    nodeId: string
): Promise<{
    missingKey?: boolean
    items: BusArrivalItem[]
    error?: string
}> {
    const rawKey = getTagoKey()
    if (!rawKey) {
        return { missingKey: true, items: [] }
    }

    const params = new URLSearchParams({
        serviceKey: normalizeServiceKey(rawKey),
        _type: "json",
        numOfRows: "20",
        pageNo: "1",
        cityCode,
        nodeId,
    })

    const url = `https://apis.data.go.kr/1613000/ArvlInfoInqireService/getSttnAcctoArvlPrearngeInfoList?${params.toString()}`
    try {
        const res = await fetch(url, { signal: AbortSignal.timeout(8000) })
        if (!res.ok) return { items: [], error: `버스 도착정보 오류 (${res.status})` }
        const json = (await res.json()) as any
        const rawItems = json?.response?.body?.items?.item
        const arr = Array.isArray(rawItems) ? rawItems : rawItems ? [rawItems] : []
        const items: BusArrivalItem[] = arr
            .map((row: any) => ({
                routeNo: String(row.routeno ?? ""),
                routeType: String(row.routetp ?? ""),
                arrTimeSec: Number(row.arrtime ?? 0),
                arrPrevStationCnt: Number(row.arrprevstationcnt ?? 0),
                vehicleType: String(row.vehicletp ?? ""),
            }))
            .sort((a: BusArrivalItem, b: BusArrivalItem) => a.arrTimeSec - b.arrTimeSec)
        return { items }
    } catch {
        return { items: [], error: "버스 도착정보 조회에 실패했습니다." }
    }
}

export async function loader({ request }: LoaderFunctionArgs) {
    const url = new URL(request.url)
    const mode = url.searchParams.get("mode") || "status"

    if (mode === "status") {
        return Response.json({
            hasSubwayKey: Boolean(getSubwayKey()),
            hasBusKey: Boolean(getTagoKey()),
        })
    }

    if (mode === "subway") {
        const station = url.searchParams.get("station") || ""
        const result = await fetchSubwayArrivals(station)
        return Response.json({ ...result, updatedAt: Date.now() })
    }

    if (mode === "bus-cities") {
        const result = await fetchBusCities()
        return Response.json(result)
    }

    if (mode === "bus-search") {
        const cityCode = url.searchParams.get("cityCode") || "25"
        const q = url.searchParams.get("q") || ""
        const result = await searchBusStops(cityCode, q)
        return Response.json(result)
    }

    if (mode === "bus-routes") {
        const cityCode = url.searchParams.get("cityCode") || "25"
        const nodeId = url.searchParams.get("nodeId") || ""
        const result = await fetchStationRoutes(cityCode, nodeId)
        return Response.json(result)
    }

    if (mode === "bus-route-map") {
        const cityCode = url.searchParams.get("cityCode") || "25"
        const routeNo = url.searchParams.get("routeNo") || ""
        const routeId = url.searchParams.get("routeId") || ""
        const skipStations = url.searchParams.get("skipStations") === "1"
        const result = await fetchRouteMapAndLocations(
            cityCode,
            routeNo,
            routeId,
            skipStations
        )
        return Response.json({ ...result, updatedAt: Date.now() })
    }

    if (mode === "bus") {
        const cityCode = url.searchParams.get("cityCode") || "25"
        const nodeId = url.searchParams.get("nodeId") || ""
        const result = await fetchBusArrivals(cityCode, nodeId)
        return Response.json({ ...result, updatedAt: Date.now() })
    }

    return Response.json({ error: "Invalid mode" }, { status: 400 })
}
