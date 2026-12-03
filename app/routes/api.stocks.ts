import type { LoaderFunctionArgs } from "react-router"

export type StockQuoteItem = {
    symbol: string
    name: string
    currency: string
    price: number
    previousClose: number
    change: number
    changePercent: number
    marketState: string
    sparkline: number[]
    updatedAt: number
}

export type StockSearchResult = {
    symbol: string
    name: string
    exchange: string
    type: string
}

export type StockChartRange = "1d" | "5d" | "1mo" | "3mo" | "1y" | "5y"

export type StockChartPoint = {
    ts: number
    open: number
    high: number
    low: number
    close: number
    volume: number
}

export type StockChartData = {
    symbol: string
    name: string
    currency: string
    price: number
    previousClose: number
    change: number
    changePercent: number
    dayHigh?: number
    dayLow?: number
    fiftyTwoWeekHigh?: number
    fiftyTwoWeekLow?: number
    range: StockChartRange
    points: StockChartPoint[]
    updatedAt: number
}

const QUOTE_TTL_MS = 60_000
const quoteCache = new Map<string, { expiresAt: number; data: StockQuoteItem }>()
const chartCache = new Map<string, { expiresAt: number; data: StockChartData }>()

const RANGE_INTERVAL_MAP: Record<StockChartRange, string> = {
    "1d": "5m",
    "5d": "15m",
    "1mo": "1d",
    "3mo": "1d",
    "1y": "1wk",
    "5y": "1mo",
}

const DISPLAY_NAME_OVERRIDES: Record<string, string> = {
    "^KS11": "코스피",
    "^KQ11": "코스닥",
    "KRW=X": "원/달러 환율",
    "^IXIC": "나스닥",
    "^GSPC": "S&P 500",
    "005930.KS": "삼성전자",
    "000660.KS": "SK하이닉스",
    "035420.KS": "NAVER",
    "035720.KS": "카카오",
    AAPL: "Apple",
    NVDA: "NVIDIA",
    TSLA: "Tesla",
    MSFT: "Microsoft",
    GOOGL: "Alphabet",
    "BTC-USD": "Bitcoin",
}

const UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36"

const YAHOO_HOSTS = [
    "https://query2.finance.yahoo.com",
    "https://query1.finance.yahoo.com",
]

async function fetchFromYahoo(path: string, timeoutMs = 6000): Promise<Response | null> {
    for (const host of YAHOO_HOSTS) {
        try {
            const res = await fetch(`${host}${path}`, {
                headers: { "User-Agent": UA, Accept: "application/json" },
                signal: AbortSignal.timeout(timeoutMs),
            })
            if (res.ok) return res
        } catch {
            // try next host
        }
    }
    return null
}

async function fetchYahooQuote(symbol: string): Promise<StockQuoteItem | null> {
    const clean = symbol.trim().toUpperCase()
    if (!clean) return null

    const now = Date.now()
    const cached = quoteCache.get(clean)
    if (cached && cached.expiresAt > now) {
        return cached.data
    }

    const path = `/v8/finance/chart/${encodeURIComponent(clean)}?interval=15m&range=1d`
    try {
        const res = await fetchFromYahoo(path, 6000)
        if (!res) return null
        const json = (await res.json()) as any
        const result = json?.chart?.result?.[0]
        if (!result?.meta) return null

        const meta = result.meta
        const price = Number(meta.regularMarketPrice)
        const prevClose = Number(meta.chartPreviousClose ?? meta.previousClose ?? price)
        if (!Number.isFinite(price)) return null

        const change = price - prevClose
        const changePercent = prevClose > 0 ? (change / prevClose) * 100 : 0

        const closesRaw: unknown[] = result?.indicators?.quote?.[0]?.close ?? []
        const sparkline = closesRaw
            .map((v) => Number(v))
            .filter((v) => Number.isFinite(v))
            .slice(-32)

        const item: StockQuoteItem = {
            symbol: clean,
            name:
                DISPLAY_NAME_OVERRIDES[clean] ||
                meta.shortName ||
                meta.longName ||
                clean,
            currency: String(meta.currency || "USD"),
            price,
            previousClose: prevClose,
            change,
            changePercent,
            marketState: String(meta.marketState || "REGULAR"),
            sparkline,
            updatedAt: now,
        }

        quoteCache.set(clean, { expiresAt: now + QUOTE_TTL_MS, data: item })
        return item
    } catch {
        return null
    }
}

async function searchYahooSymbols(query: string): Promise<StockSearchResult[]> {
    const q = query.trim()
    if (!q) return []
    const path = `/v1/finance/search?q=${encodeURIComponent(q)}&quotesCount=8&newsCount=0`
    try {
        const res = await fetchFromYahoo(path, 5000)
        if (!res) return []
        const json = (await res.json()) as any
        const quotes: any[] = Array.isArray(json?.quotes) ? json.quotes : []
        return quotes
            .filter((item) => item?.symbol && (item.shortname || item.longname))
            .map((item) => ({
                symbol: String(item.symbol),
                name: String(item.shortname || item.longname || item.symbol),
                exchange: String(item.exchDisp || item.exchange || ""),
                type: String(item.quoteType || ""),
            }))
    } catch {
        return []
    }
}

async function fetchYahooChart(
    symbol: string,
    range: StockChartRange
): Promise<StockChartData | null> {
    const clean = symbol.trim().toUpperCase()
    if (!clean) return null

    const cacheKey = `${clean}:${range}`
    const now = Date.now()
    const cached = chartCache.get(cacheKey)
    if (cached && cached.expiresAt > now) {
        return cached.data
    }

    const interval = RANGE_INTERVAL_MAP[range] || "1d"
    const path = `/v8/finance/chart/${encodeURIComponent(clean)}?interval=${interval}&range=${range}`
    try {
        const res = await fetchFromYahoo(path, 7000)
        if (!res) return null
        const json = (await res.json()) as any
        const result = json?.chart?.result?.[0]
        if (!result?.meta) return null

        const meta = result.meta
        const price = Number(meta.regularMarketPrice)
        const timestamps: unknown[] = Array.isArray(result?.timestamp) ? result.timestamp : []
        const quoteObj = result?.indicators?.quote?.[0] ?? {}
        const opensRaw: unknown[] = quoteObj.open ?? []
        const highsRaw: unknown[] = quoteObj.high ?? []
        const lowsRaw: unknown[] = quoteObj.low ?? []
        const closesRaw: unknown[] = quoteObj.close ?? []
        const volsRaw: unknown[] = quoteObj.volume ?? []

        const points: StockChartPoint[] = []
        for (let i = 0; i < timestamps.length; i++) {
            const ts = Number(timestamps[i])
            const close = Number(closesRaw[i])
            if (!Number.isFinite(ts) || !Number.isFinite(close)) continue
            const open = Number.isFinite(Number(opensRaw[i])) ? Number(opensRaw[i]) : close
            const high = Number.isFinite(Number(highsRaw[i]))
                ? Number(highsRaw[i])
                : Math.max(open, close)
            const low = Number.isFinite(Number(lowsRaw[i]))
                ? Number(lowsRaw[i])
                : Math.min(open, close)
            const volume = Number.isFinite(Number(volsRaw[i])) ? Number(volsRaw[i]) : 0
            points.push({ ts: ts * 1000, open, high, low, close, volume })
        }

        const baseRef =
            range === "1d"
                ? Number(meta.chartPreviousClose ?? meta.previousClose ?? price)
                : points[0]?.close ?? Number(meta.chartPreviousClose ?? price)
        const change = price - baseRef
        const changePercent = baseRef > 0 ? (change / baseRef) * 100 : 0

        const data: StockChartData = {
            symbol: clean,
            name:
                DISPLAY_NAME_OVERRIDES[clean] ||
                meta.shortName ||
                meta.longName ||
                clean,
            currency: String(meta.currency || "USD"),
            price: Number.isFinite(price) ? price : points[points.length - 1]?.close ?? 0,
            previousClose: baseRef,
            change,
            changePercent,
            dayHigh: Number.isFinite(Number(meta.regularMarketDayHigh))
                ? Number(meta.regularMarketDayHigh)
                : undefined,
            dayLow: Number.isFinite(Number(meta.regularMarketDayLow))
                ? Number(meta.regularMarketDayLow)
                : undefined,
            fiftyTwoWeekHigh: Number.isFinite(Number(meta.fiftyTwoWeekHigh))
                ? Number(meta.fiftyTwoWeekHigh)
                : undefined,
            fiftyTwoWeekLow: Number.isFinite(Number(meta.fiftyTwoWeekLow))
                ? Number(meta.fiftyTwoWeekLow)
                : undefined,
            range,
            points,
            updatedAt: now,
        }

        chartCache.set(cacheKey, { expiresAt: now + QUOTE_TTL_MS, data })
        return data
    } catch {
        return null
    }
}

export async function loader({ request }: LoaderFunctionArgs) {
    const url = new URL(request.url)
    const searchQuery = url.searchParams.get("q")

    if (searchQuery !== null) {
        const results = await searchYahooSymbols(searchQuery)
        return Response.json({ results })
    }

    const chartSymbol = url.searchParams.get("chart")
    if (chartSymbol) {
        const rawRange = url.searchParams.get("range") || "1mo"
        const validRanges: StockChartRange[] = ["1d", "5d", "1mo", "3mo", "1y", "5y"]
        const range: StockChartRange = validRanges.includes(rawRange as StockChartRange)
            ? (rawRange as StockChartRange)
            : "1mo"
        const chart = await fetchYahooChart(chartSymbol, range)
        return Response.json({ chart })
    }

    const symbolsParam = url.searchParams.get("symbols") || ""
    const symbols = Array.from(
        new Set(
            symbolsParam
                .split(",")
                .map((s) => s.trim())
                .filter(Boolean)
        )
    ).slice(0, 16)

    if (symbols.length === 0) {
        return Response.json({ quotes: [], updatedAt: Date.now() })
    }

    const settled = await Promise.all(symbols.map((sym) => fetchYahooQuote(sym)))
    const quotes = settled.filter((q): q is StockQuoteItem => q !== null)

    return Response.json({
        quotes,
        updatedAt: Date.now(),
    })
}
