import { useCallback, useEffect, useRef, useState } from "react"
import { AnimatePresence, motion } from "framer-motion"
import {
    IoAdd,
    IoClose,
    IoRefresh,
    IoSearch,
    IoTrendingDown,
    IoTrendingUp,
} from "react-icons/io5"
import type {
    StockChartData,
    StockChartPoint,
    StockChartRange,
    StockQuoteItem,
    StockSearchResult,
} from "../routes/api.stocks"
import { isLightClockAppearance, useClockAppearance } from "./Clock"

const SYMBOLS_STORAGE_KEY = "dashboard.stocks.symbols.v2"
const QUOTES_CACHE_KEY = "dashboard.stocks.cache.v2"
let memoryQuotesCache: { quotes: StockQuoteItem[]; updatedAt: number | null } | null = null

const DEFAULT_SYMBOLS = ["JPYKRW=X"]

function loadSymbols(): string[] {
    if (typeof window === "undefined") return DEFAULT_SYMBOLS
    try {
        const raw = localStorage.getItem(SYMBOLS_STORAGE_KEY)
        if (raw) {
            const parsed = JSON.parse(raw)
            if (Array.isArray(parsed) && parsed.length > 0) {
                return parsed.filter((s): s is string => typeof s === "string" && s.trim().length > 0)
            }
        }
    } catch {
        // ignore
    }
    return DEFAULT_SYMBOLS
}

function loadCachedQuotes(): { quotes: StockQuoteItem[]; updatedAt: number | null } {
    if (memoryQuotesCache) return memoryQuotesCache
    if (typeof window === "undefined") return { quotes: [], updatedAt: null }
    try {
        const raw = localStorage.getItem(QUOTES_CACHE_KEY)
        if (raw) {
            const parsed = JSON.parse(raw)
            if (Array.isArray(parsed)) {
                memoryQuotesCache = { quotes: parsed as StockQuoteItem[], updatedAt: null }
                return memoryQuotesCache
            }
            if (parsed && Array.isArray(parsed.quotes)) {
                memoryQuotesCache = {
                    quotes: parsed.quotes as StockQuoteItem[],
                    updatedAt: typeof parsed.updatedAt === "number" ? parsed.updatedAt : null,
                }
                return memoryQuotesCache
            }
        }
    } catch {
        // ignore
    }
    return { quotes: [], updatedAt: null }
}

function formatPrice(price: number, currency: string, symbol: string): string {
    const isFx = symbol.endsWith("=X")
    const isKrw = currency === "KRW" || symbol.endsWith(".KS") || symbol.endsWith(".KQ")
    const isIndex = symbol.startsWith("^")
    const digits = isKrw && !isIndex && !isFx ? 0 : 2
    const formatted = price.toLocaleString("ko-KR", {
        minimumFractionDigits: digits,
        maximumFractionDigits: digits,
    })
    if (isFx && currency === "KRW") return `₩${formatted}`
    if (symbol === "KRW=X") return `₩${formatted}`
    if (isKrw && !isIndex) return `₩${formatted}`
    if (currency === "USD" && !isIndex) return `$${formatted}`
    return formatted
}

function MiniSparkline({
    points,
    positive,
}: {
    points: number[]
    positive: boolean
}) {
    if (points.length < 2) return <div className="h-12" />
    const min = Math.min(...points)
    const max = Math.max(...points)
    const span = max - min || 1
    const w = 120
    const h = 44
    const color = positive ? "#F43F5E" : "#38BDF8"
    const coords = points
        .map((p, i) => {
            const x = (i / (points.length - 1)) * w
            const y = h - ((p - min) / span) * (h - 6) - 3
            return `${x.toFixed(1)},${y.toFixed(1)}`
        })
        .join(" ")
    const areaPath = `M 0,${h} L ${points
        .map((p, i) => {
            const x = (i / (points.length - 1)) * w
            const y = h - ((p - min) / span) * (h - 6) - 3
            return `${x.toFixed(1)},${y.toFixed(1)}`
        })
        .join(" L ")} L ${w},${h} Z`

    return (
        <svg
            viewBox={`0 0 ${w} ${h}`}
            preserveAspectRatio="none"
            className="w-full h-12 block overflow-visible"
        >
            <path d={areaPath} fill={color} fillOpacity="0.12" />
            <polyline
                fill="none"
                stroke={color}
                strokeWidth="2"
                vectorEffect="non-scaling-stroke"
                strokeLinecap="round"
                strokeLinejoin="round"
                points={coords}
            />
        </svg>
    )
}

function formatVolume(vol: number): string {
    if (!Number.isFinite(vol) || vol <= 0) return "-"
    if (vol >= 1_000_000_000) return `${(vol / 1_000_000_000).toFixed(2)}B`
    if (vol >= 1_000_000) return `${(vol / 1_000_000).toFixed(2)}M`
    if (vol >= 1_000) return `${(vol / 1_000).toFixed(1)}K`
    return vol.toLocaleString("ko-KR")
}

function LargeStockChart({
    points,
    basePrice,
    positive,
    currency,
    symbol,
    range,
    chartType,
    isLight,
    onHoverPoint,
}: {
    points: StockChartPoint[]
    basePrice: number
    positive: boolean
    currency: string
    symbol: string
    range: StockChartRange
    chartType: "line" | "candle"
    isLight: boolean
    onHoverPoint: (pt: StockChartPoint | null) => void
}) {
    const containerRef = useRef<HTMLDivElement | null>(null)
    const [size, setSize] = useState({ width: 960, height: 420 })
    const [hoverIdx, setHoverIdx] = useState<number | null>(null)
    const [viewWindow, setViewWindow] = useState<{ start: number; end: number }>({
        start: 0,
        end: Math.max(0, points.length - 1),
    })
    const panRef = useRef<{
        active: boolean
        startX: number
        origStart: number
        origEnd: number
    } | null>(null)
    const minimapDragRef = useRef(false)

    // 데이터/기간 변경 시 한 화면에 다 뭉개지지 않도록 기본 확대 구간 설정
    useEffect(() => {
        if (points.length <= 1) {
            setViewWindow({ start: 0, end: 0 })
            return
        }
        const defaultCount = points.length > 55 ? 48 : points.length
        setViewWindow({
            start: Math.max(0, points.length - defaultCount),
            end: points.length - 1,
        })
        setHoverIdx(null)
    }, [points, range, symbol])

    useEffect(() => {
        const el = containerRef.current
        if (!el) return
        const update = () => {
            const r = el.getBoundingClientRect()
            if (r.width > 50 && r.height > 50) {
                setSize({ width: Math.round(r.width), height: Math.round(r.height) })
            }
        }
        update()
        const ro = new ResizeObserver(update)
        ro.observe(el)
        return () => ro.disconnect()
    }, [])

    if (points.length < 2) {
        return (
            <div
                ref={containerRef}
                className="w-full h-full flex items-center justify-center text-sm opacity-50"
            >
                차트 데이터가 부족합니다.
            </div>
        )
    }

    const safeStart = Math.max(0, Math.min(viewWindow.start, points.length - 2))
    const safeEnd = Math.max(safeStart + 1, Math.min(viewWindow.end, points.length - 1))
    const visiblePoints = points.slice(safeStart, safeEnd + 1)
    const visibleCount = visiblePoints.length

    const W = size.width
    const H = size.height
    const padL = 14
    const padR = 96
    const padT = 16
    const miniMapH = 38
    const miniGap = 14
    const padB = 24 + miniMapH + miniGap
    const plotW = Math.max(100, W - padL - padR)
    const totalPlotH = Math.max(120, H - padT - padB)
    const hasVolume = visiblePoints.some((p) => p.volume > 0)
    const priceH = hasVolume ? totalPlotH * 0.76 : totalPlotH
    const volGap = hasVolume ? 14 : 0
    const volTop = padT + priceH + volGap
    const volH = hasVolume ? totalPlotH - priceH - volGap : 0

    const allHighs = visiblePoints.map((p) => (chartType === "candle" ? p.high : p.close))
    const allLows = visiblePoints.map((p) => (chartType === "candle" ? p.low : p.close))
    const rawMin = Math.min(...allLows)
    const rawMax = Math.max(...allHighs)
    const rawSpan = rawMax - rawMin || rawMax * 0.01 || 1
    const min = rawMin - rawSpan * 0.08
    const max = rawMax + rawSpan * 0.08
    const span = max - min

    const maxVol = hasVolume ? Math.max(...visiblePoints.map((p) => p.volume), 1) : 1

    const getX = (i: number) => padL + ((i + 0.5) / visibleCount) * plotW
    const getY = (val: number) => padT + priceH - ((val - min) / span) * priceH

    const strokeColor = positive ? "#F43F5E" : "#38BDF8"
    const upColor = "#F43F5E"
    const downColor = "#38BDF8"
    const gradId = `stock-grad-${symbol.replace(/[^a-zA-Z0-9]/g, "")}`

    const lineCoords = visiblePoints
        .map((p, i) => `${getX(i).toFixed(1)},${getY(p.close).toFixed(1)}`)
        .join(" ")

    const areaPath = `M ${getX(0).toFixed(1)},${(padT + priceH).toFixed(1)} L ${visiblePoints
        .map((p, i) => `${getX(i).toFixed(1)},${getY(p.close).toFixed(1)}`)
        .join(" L ")} L ${getX(visibleCount - 1).toFixed(1)},${(padT + priceH).toFixed(1)} Z`

    const yTicks = [0, 0.25, 0.5, 0.75, 1].map((t) => ({
        y: padT + priceH - t * priceH,
        val: min + t * span,
    }))

    const xCount = Math.min(6, visibleCount)
    const xTickIndices = Array.from({ length: xCount }, (_, k) =>
        Math.round((k / Math.max(1, xCount - 1)) * (visibleCount - 1))
    )

    const formatTickTime = (ts: number) => {
        const d = new Date(ts)
        if (range === "1d") {
            return new Intl.DateTimeFormat("ko-KR", {
                hour: "2-digit",
                minute: "2-digit",
                hour12: false,
            }).format(d)
        }
        if (range === "5d" || range === "1mo" || range === "3mo") {
            return new Intl.DateTimeFormat("ko-KR", {
                month: "numeric",
                day: "numeric",
            }).format(d)
        }
        return new Intl.DateTimeFormat("ko-KR", {
            year: "2-digit",
            month: "numeric",
        }).format(d)
    }

    const applyZoom = (delta: number, centerRatio = 0.5) => {
        const curLen = safeEnd - safeStart + 1
        const minLen = Math.min(12, points.length)
        const nextLen = Math.max(
            minLen,
            Math.min(points.length, Math.round(curLen * (delta > 0 ? 1.18 : 0.84)))
        )
        if (nextLen === curLen) return
        const anchor = safeStart + centerRatio * (curLen - 1)
        let nextStart = Math.round(anchor - centerRatio * (nextLen - 1))
        let nextEnd = nextStart + nextLen - 1
        if (nextStart < 0) {
            nextStart = 0
            nextEnd = nextLen - 1
        }
        if (nextEnd >= points.length) {
            nextEnd = points.length - 1
            nextStart = Math.max(0, nextEnd - nextLen + 1)
        }
        setViewWindow({ start: nextStart, end: nextEnd })
    }

    const handleWheel = (e: React.WheelEvent<SVGSVGElement>) => {
        e.preventDefault()
        const rect = e.currentTarget.getBoundingClientRect()
        const centerRatio = Math.max(
            0,
            Math.min(1, (e.clientX - rect.left - padL) / plotW)
        )
        applyZoom(e.deltaY, centerRatio)
    }

    const handlePointerDown = (e: React.PointerEvent<SVGSVGElement>) => {
        e.stopPropagation()
        e.currentTarget.setPointerCapture(e.pointerId)
        panRef.current = {
            active: true,
            startX: e.clientX,
            origStart: safeStart,
            origEnd: safeEnd,
        }
    }

    const handlePointerMove = (e: React.PointerEvent<SVGSVGElement>) => {
        const rect = e.currentTarget.getBoundingClientRect()
        if (panRef.current?.active) {
            const dx = e.clientX - panRef.current.startX
            const curLen = panRef.current.origEnd - panRef.current.origStart + 1
            const pxPerPoint = plotW / curLen
            const shift = Math.round(-dx / Math.max(4, pxPerPoint))
            let nextStart = panRef.current.origStart + shift
            let nextEnd = panRef.current.origEnd + shift
            if (nextStart < 0) {
                nextStart = 0
                nextEnd = curLen - 1
            }
            if (nextEnd >= points.length) {
                nextEnd = points.length - 1
                nextStart = Math.max(0, nextEnd - curLen + 1)
            }
            setViewWindow({ start: nextStart, end: nextEnd })
            setHoverIdx(null)
            onHoverPoint(null)
            return
        }

        const relX = e.clientX - rect.left
        const ratio = Math.max(0, Math.min(0.9999, (relX - padL) / plotW))
        const idx = Math.max(0, Math.min(visibleCount - 1, Math.floor(ratio * visibleCount)))
        setHoverIdx(idx)
        onHoverPoint(visiblePoints[idx] ?? null)
    }

    const handlePointerUp = () => {
        panRef.current = null
    }

    const handlePointerLeave = () => {
        panRef.current = null
        setHoverIdx(null)
        onHoverPoint(null)
    }

    // 하단 미니맵 클릭/드래그로 구간 이동
    const moveWindowToClientX = (clientX: number, el: HTMLDivElement) => {
        const rect = el.getBoundingClientRect()
        const ratio = Math.max(0, Math.min(1, (clientX - rect.left) / rect.width))
        const curLen = safeEnd - safeStart + 1
        const center = Math.round(ratio * (points.length - 1))
        let nextStart = Math.round(center - curLen / 2)
        let nextEnd = nextStart + curLen - 1
        if (nextStart < 0) {
            nextStart = 0
            nextEnd = curLen - 1
        }
        if (nextEnd >= points.length) {
            nextEnd = points.length - 1
            nextStart = Math.max(0, nextEnd - curLen + 1)
        }
        setViewWindow({ start: nextStart, end: nextEnd })
    }

    const activePt = hoverIdx !== null ? visiblePoints[hoverIdx] : null
    const latestPt = visiblePoints[visibleCount - 1]
    const latestY = getY(latestPt.close)
    const baseY = basePrice > 0 ? getY(basePrice) : null
    const candleSlotW = plotW / visibleCount
    const candleW = Math.max(2, Math.min(18, candleSlotW * 0.64))

    // 미니맵 전체 데이터 계산
    const allMin = Math.min(...points.map((p) => p.close))
    const allMax = Math.max(...points.map((p) => p.close))
    const allSpan = allMax - allMin || 1
    const miniW = Math.max(100, plotW)
    const miniCoords = points
        .map((p, i) => {
            const x = (i / (points.length - 1)) * miniW
            const y = miniMapH - 4 - ((p.close - allMin) / allSpan) * (miniMapH - 8)
            return `${x.toFixed(1)},${y.toFixed(1)}`
        })
        .join(" ")
    const selLeftPct = (safeStart / (points.length - 1)) * 100
    const selWidthPct = Math.max(3, ((safeEnd - safeStart) / (points.length - 1)) * 100)

    return (
        <div ref={containerRef} className="relative w-full h-full flex flex-col">
            {/* 상단 우측 줌 컨트롤 */}
            <div className="absolute top-2 right-28 z-20 flex items-center gap-1">
                <button
                    type="button"
                    onClick={() => applyZoom(-1)}
                    className={`px-2 py-1 rounded-lg text-xs font-bold transition ${
                        isLight
                            ? "bg-black/[0.06] hover:bg-black/12 text-zinc-700"
                            : "bg-white/[0.08] hover:bg-white/16 text-white/80"
                    }`}
                    title="확대"
                >
                    +
                </button>
                <button
                    type="button"
                    onClick={() => applyZoom(1)}
                    className={`px-2 py-1 rounded-lg text-xs font-bold transition ${
                        isLight
                            ? "bg-black/[0.06] hover:bg-black/12 text-zinc-700"
                            : "bg-white/[0.08] hover:bg-white/16 text-white/80"
                    }`}
                    title="축소"
                >
                    −
                </button>
                {(safeStart > 0 || safeEnd < points.length - 1) && (
                    <button
                        type="button"
                        onClick={() =>
                            setViewWindow({ start: 0, end: points.length - 1 })
                        }
                        className={`px-2 py-1 rounded-lg text-[11px] font-bold transition ${
                            isLight
                                ? "bg-black/[0.06] hover:bg-black/12 text-zinc-700"
                                : "bg-white/[0.08] hover:bg-white/16 text-white/80"
                        }`}
                    >
                        전체
                    </button>
                )}
            </div>

            <svg
                width={W}
                height={H - miniMapH - miniGap}
                viewBox={`0 0 ${W} ${H - miniMapH - miniGap}`}
                onWheel={handleWheel}
                onPointerDown={handlePointerDown}
                onPointerMove={handlePointerMove}
                onPointerUp={handlePointerUp}
                onPointerCancel={handlePointerUp}
                onPointerLeave={handlePointerLeave}
                className="block w-full flex-1 select-none touch-none cursor-grab active:cursor-grabbing"
            >
                <defs>
                    <linearGradient id={gradId} x1="0" y1="0" x2="0" y2="1">
                        <stop offset="0%" stopColor={strokeColor} stopOpacity="0.28" />
                        <stop offset="100%" stopColor={strokeColor} stopOpacity="0.01" />
                    </linearGradient>
                </defs>

                {yTicks.map((tick, idx) => (
                    <g key={idx}>
                        <line
                            x1={padL}
                            x2={padL + plotW}
                            y1={tick.y}
                            y2={tick.y}
                            stroke={isLight ? "rgba(0,0,0,0.06)" : "rgba(255,255,255,0.07)"}
                            strokeDasharray="3 4"
                        />
                        <text
                            x={padL + plotW + 10}
                            y={tick.y + 4}
                            fontSize="11"
                            fontWeight="600"
                            fill={isLight ? "rgba(24,24,27,0.5)" : "rgba(255,255,255,0.45)"}
                        >
                            {formatPrice(tick.val, currency, symbol)}
                        </text>
                    </g>
                ))}

                {baseY !== null && baseY >= padT && baseY <= padT + priceH && (
                    <line
                        x1={padL}
                        x2={padL + plotW}
                        y1={baseY}
                        y2={baseY}
                        stroke={isLight ? "rgba(24,24,27,0.28)" : "rgba(255,255,255,0.28)"}
                        strokeWidth="1.2"
                        strokeDasharray="5 5"
                    />
                )}

                {xTickIndices.map((ptIdx, i) => (
                    <text
                        key={`${ptIdx}-${i}`}
                        x={getX(ptIdx)}
                        y={padT + totalPlotH + 18}
                        textAnchor={
                            i === 0 ? "start" : i === xTickIndices.length - 1 ? "end" : "middle"
                        }
                        fontSize="11"
                        fontWeight="600"
                        fill={isLight ? "rgba(24,24,27,0.48)" : "rgba(255,255,255,0.45)"}
                    >
                        {formatTickTime(visiblePoints[ptIdx].ts)}
                    </text>
                ))}

                {hasVolume &&
                    visiblePoints.map((p, i) => {
                        if (p.volume <= 0) return null
                        const barH = Math.max(1.5, (p.volume / maxVol) * volH)
                        const barUp = p.close >= p.open
                        return (
                            <rect
                                key={`v-${i}`}
                                x={getX(i) - candleW / 2}
                                y={volTop + volH - barH}
                                width={candleW}
                                height={barH}
                                rx="1"
                                fill={barUp ? upColor : downColor}
                                fillOpacity={hoverIdx === i ? 0.75 : 0.28}
                            />
                        )
                    })}

                {chartType === "line" ? (
                    <>
                        <path d={areaPath} fill={`url(#${gradId})`} />
                        <polyline
                            fill="none"
                            stroke={strokeColor}
                            strokeWidth="2.4"
                            strokeLinecap="round"
                            strokeLinejoin="round"
                            points={lineCoords}
                        />
                        <circle
                            cx={getX(visibleCount - 1)}
                            cy={latestY}
                            r="4.5"
                            fill={strokeColor}
                            stroke={isLight ? "#FFFFFF" : "#18181B"}
                            strokeWidth="2"
                        />
                    </>
                ) : (
                    visiblePoints.map((p, i) => {
                        const x = getX(i)
                        const cUp = p.close >= p.open
                        const color = cUp ? upColor : downColor
                        const yHigh = getY(p.high)
                        const yLow = getY(p.low)
                        const yOpen = getY(p.open)
                        const yClose = getY(p.close)
                        const bodyTop = Math.min(yOpen, yClose)
                        const bodyH = Math.max(1.5, Math.abs(yClose - yOpen))
                        return (
                            <g key={`c-${i}`}>
                                <line
                                    x1={x}
                                    x2={x}
                                    y1={yHigh}
                                    y2={yLow}
                                    stroke={color}
                                    strokeWidth="1.3"
                                />
                                <rect
                                    x={x - candleW / 2}
                                    y={bodyTop}
                                    width={candleW}
                                    height={bodyH}
                                    rx="1"
                                    fill={color}
                                />
                            </g>
                        )
                    })
                )}

                <g
                    transform={`translate(${padL + plotW + 4}, ${
                        Math.max(padT + 10, Math.min(padT + priceH - 10, latestY)) - 10
                    })`}
                >
                    <rect width={padR - 8} height={20} rx="6" fill={strokeColor} />
                    <text
                        x={(padR - 8) / 2}
                        y={14}
                        textAnchor="middle"
                        fontSize="10.5"
                        fontWeight="800"
                        fill="#FFFFFF"
                    >
                        {formatPrice(latestPt.close, currency, symbol)}
                    </text>
                </g>

                {activePt && hoverIdx !== null && (
                    <g>
                        <line
                            x1={getX(hoverIdx)}
                            x2={getX(hoverIdx)}
                            y1={padT}
                            y2={padT + totalPlotH}
                            stroke={isLight ? "rgba(24,24,27,0.3)" : "rgba(255,255,255,0.3)"}
                            strokeWidth="1"
                            strokeDasharray="3 3"
                        />
                        <line
                            x1={padL}
                            x2={padL + plotW}
                            y1={getY(activePt.close)}
                            y2={getY(activePt.close)}
                            stroke={isLight ? "rgba(24,24,27,0.3)" : "rgba(255,255,255,0.3)"}
                            strokeWidth="1"
                            strokeDasharray="3 3"
                        />
                        <circle
                            cx={getX(hoverIdx)}
                            cy={getY(activePt.close)}
                            r="5.5"
                            fill={strokeColor}
                            stroke={isLight ? "#FFFFFF" : "#18181B"}
                            strokeWidth="2.2"
                        />
                    </g>
                )}
            </svg>

            {/* 하단 미니맵 스크롤러 (드래그/클릭으로 구간 이동) */}
            <div
                style={{ marginLeft: padL, marginRight: padR, height: miniMapH }}
                onPointerDown={(e) => {
                    e.stopPropagation()
                    minimapDragRef.current = true
                    e.currentTarget.setPointerCapture(e.pointerId)
                    moveWindowToClientX(e.clientX, e.currentTarget)
                }}
                onPointerMove={(e) => {
                    if (minimapDragRef.current) {
                        moveWindowToClientX(e.clientX, e.currentTarget)
                    }
                }}
                onPointerUp={() => {
                    minimapDragRef.current = false
                }}
                onPointerCancel={() => {
                    minimapDragRef.current = false
                }}
                className={`relative shrink-0 rounded-xl overflow-hidden cursor-ew-resize touch-none ring-1 ${
                    isLight
                        ? "bg-black/[0.03] ring-black/8"
                        : "bg-white/[0.03] ring-white/10"
                }`}
            >
                <svg
                    viewBox={`0 0 ${miniW} ${miniMapH}`}
                    preserveAspectRatio="none"
                    className="w-full h-full pointer-events-none"
                >
                    <polyline
                        fill="none"
                        stroke={isLight ? "rgba(24,24,27,0.28)" : "rgba(255,255,255,0.28)"}
                        strokeWidth="1.4"
                        points={miniCoords}
                    />
                </svg>
                <div
                    style={{ left: `${selLeftPct}%`, width: `${selWidthPct}%` }}
                    className={`absolute inset-y-0 pointer-events-none border-x-2 ${
                        isLight
                            ? "bg-zinc-900/12 border-zinc-900/45"
                            : "bg-white/14 border-white/50"
                    }`}
                />
            </div>

            {activePt && hoverIdx !== null && (
                <div
                    className={`pointer-events-none absolute top-3 z-20 rounded-2xl px-3.5 py-2.5 text-xs shadow-xl backdrop-blur-md ring-1 ${
                        hoverIdx > visibleCount * 0.65 ? "left-4" : "right-28"
                    } ${
                        isLight
                            ? "bg-white/92 ring-black/10 text-zinc-900"
                            : "bg-zinc-900/92 ring-white/15 text-white"
                    }`}
                >
                    <div className="font-bold opacity-60 mb-1">
                        {new Intl.DateTimeFormat("ko-KR", {
                            year: "numeric",
                            month: "short",
                            day: "numeric",
                            hour: range === "1d" || range === "5d" ? "2-digit" : undefined,
                            minute: range === "1d" || range === "5d" ? "2-digit" : undefined,
                        }).format(new Date(activePt.ts))}
                    </div>
                    <div className="grid grid-cols-2 gap-x-4 gap-y-0.5 tabular-nums">
                        <span className="opacity-55">시가</span>
                        <span className="font-bold text-right">
                            {formatPrice(activePt.open, currency, symbol)}
                        </span>
                        <span className="opacity-55">고가</span>
                        <span className="font-bold text-right text-rose-400">
                            {formatPrice(activePt.high, currency, symbol)}
                        </span>
                        <span className="opacity-55">저가</span>
                        <span className="font-bold text-right text-sky-400">
                            {formatPrice(activePt.low, currency, symbol)}
                        </span>
                        <span className="opacity-55">종가</span>
                        <span className="font-extrabold text-right">
                            {formatPrice(activePt.close, currency, symbol)}
                        </span>
                        {activePt.volume > 0 && (
                            <>
                                <span className="opacity-55">거래량</span>
                                <span className="font-bold text-right">
                                    {formatVolume(activePt.volume)}
                                </span>
                            </>
                        )}
                    </div>
                </div>
            )}
        </div>
    )
}

const CHART_RANGES: { id: StockChartRange; label: string }[] = [
    { id: "1d", label: "1일" },
    { id: "5d", label: "1주" },
    { id: "1mo", label: "1개월" },
    { id: "3mo", label: "3개월" },
    { id: "1y", label: "1년" },
    { id: "5y", label: "5년" },
]

export function StockWidget() {
    const isLight = isLightClockAppearance(useClockAppearance())
    const initialQuoteCache = loadCachedQuotes()
    const [symbols, setSymbols] = useState<string[]>(() => loadSymbols())
    const [quotes, setQuotes] = useState<StockQuoteItem[]>(initialQuoteCache.quotes)
    const [loading, setLoading] = useState(false)
    const [updatedAt, setUpdatedAt] = useState<number | null>(initialQuoteCache.updatedAt)
    const [editOpen, setEditOpen] = useState(false)
    const [searchQuery, setSearchQuery] = useState("")
    const [searchResults, setSearchResults] = useState<StockSearchResult[]>([])
    const [searching, setSearching] = useState(false)

    // 상세 차트 팝업 상태
    const [chartModal, setChartModal] = useState<{
        symbol: string
        name: string
        currency: string
    } | null>(null)
    const [chartRange, setChartRange] = useState<StockChartRange>("1mo")
    const [chartType, setChartType] = useState<"line" | "candle">("line")
    const [chartData, setChartData] = useState<StockChartData | null>(null)
    const [chartLoading, setChartLoading] = useState(false)
    const [hoverPoint, setHoverPoint] = useState<StockChartPoint | null>(null)

    const loadChart = useCallback(async (symbol: string, range: StockChartRange) => {
        setChartLoading(true)
        try {
            const res = await fetch(
                `/api/stocks?chart=${encodeURIComponent(symbol)}&range=${encodeURIComponent(range)}`
            )
            if (!res.ok) return
            const json = (await res.json()) as { chart?: StockChartData | null }
            if (json.chart) {
                setChartData(json.chart)
            }
        } catch {
            // ignore
        } finally {
            setChartLoading(false)
        }
    }, [])

    useEffect(() => {
        if (!chartModal) return
        setHoverPoint(null)
        void loadChart(chartModal.symbol, chartRange)
    }, [chartModal, chartRange, loadChart])

    useEffect(() => {
        try {
            localStorage.setItem(SYMBOLS_STORAGE_KEY, JSON.stringify(symbols))
        } catch {
            // ignore
        }
    }, [symbols])

    const fetchQuotes = useCallback(async (targetSymbols: string[]) => {
        if (targetSymbols.length === 0) {
            setQuotes([])
            return
        }
        setLoading(true)
        try {
            const res = await fetch(
                `/api/stocks?symbols=${encodeURIComponent(targetSymbols.join(","))}`
            )
            if (!res.ok) return
            const data = (await res.json()) as {
                quotes?: StockQuoteItem[]
                updatedAt?: number
            }
            if (Array.isArray(data.quotes)) {
                const ts = data.updatedAt ?? Date.now()
                memoryQuotesCache = { quotes: data.quotes, updatedAt: ts }
                setQuotes((prev) =>
                    JSON.stringify(prev) === JSON.stringify(data.quotes) ? prev : data.quotes!
                )
                setUpdatedAt(ts)
                try {
                    localStorage.setItem(
                        QUOTES_CACHE_KEY,
                        JSON.stringify({ quotes: data.quotes, updatedAt: ts })
                    )
                } catch {
                    // ignore
                }
            }
        } catch {
            // ignore network error
        } finally {
            setLoading(false)
        }
    }, [])

    useEffect(() => {
        void fetchQuotes(symbols)
        const id = window.setInterval(() => {
            void fetchQuotes(symbols)
        }, 60_000)
        return () => window.clearInterval(id)
    }, [symbols, fetchQuotes])

    useEffect(() => {
        const q = searchQuery.trim()
        if (!q) {
            setSearchResults([])
            return
        }
        let active = true
        setSearching(true)
        const t = window.setTimeout(async () => {
            try {
                const res = await fetch(`/api/stocks?q=${encodeURIComponent(q)}`)
                if (!res.ok) return
                const json = (await res.json()) as { results?: StockSearchResult[] }
                if (active && Array.isArray(json.results)) {
                    setSearchResults(json.results)
                }
            } catch {
                // ignore
            } finally {
                if (active) setSearching(false)
            }
        }, 350)
        return () => {
            active = false
            window.clearTimeout(t)
        }
    }, [searchQuery])

    const addSymbol = (sym: string) => {
        const clean = sym.trim().toUpperCase()
        if (!clean || symbols.includes(clean)) return
        setSymbols((prev) => [...prev, clean].slice(0, 12))
        setSearchQuery("")
        setSearchResults([])
    }

    const removeSymbol = (sym: string) => {
        setSymbols((prev) => prev.filter((s) => s !== sym))
    }

    const quoteMap = new Map(quotes.map((q) => [q.symbol, q]))

    return (
        <div className="w-full h-full bg-transparent overflow-hidden relative">
            <div className="relative h-full w-full max-w-[1440px] mx-auto px-6 sm:px-14 lg:px-20 py-12 sm:py-14 flex flex-col gap-6">
                {/* 헤더 */}
                <div
                    className="flex items-end justify-between gap-4 shrink-0"
                    data-disable-widget-swipe="true"
                >
                    <div>
                      
                        <h2
                            className={`mt-1 text-4xl font-black tracking-tight ${
                                isLight ? "text-zinc-900" : "text-white"
                            }`}
                        >
                            주식 시세
                        </h2>
                    </div>

                    <div className="flex items-center gap-2.5">
                        {updatedAt && (
                            <span
                                className={`text-xs font-medium hidden sm:inline ${
                                    isLight ? "text-zinc-500" : "text-white/45"
                                }`}
                            >
                                {new Intl.DateTimeFormat("ko-KR", {
                                    hour: "2-digit",
                                    minute: "2-digit",
                                }).format(new Date(updatedAt))}{" "}
                                기준
                            </span>
                        )}
                        <button
                            type="button"
                            onClick={() => void fetchQuotes(symbols)}
                            disabled={loading}
                            className={`px-3.5 py-2 rounded-xl text-xs font-semibold flex items-center gap-1.5 transition ${
                                isLight
                                    ? "bg-black/[0.06] text-zinc-700 hover:bg-black/10"
                                    : "bg-white/[0.08] text-white/80 hover:bg-white/15"
                            }`}
                        >
                            <IoRefresh className={loading ? "animate-spin" : ""} />
                            새로고침
                        </button>
                        <button
                            type="button"
                            onClick={() => setEditOpen((v) => !v)}
                            className={`px-3.5 py-2 rounded-xl text-xs font-bold flex items-center gap-1 transition ${
                                editOpen
                                    ? "bg-sky-500 text-white"
                                    : isLight
                                      ? "bg-zinc-900 text-white hover:bg-zinc-800"
                                      : "bg-white text-zinc-950 hover:bg-white/90"
                            }`}
                        >
                            {editOpen ? <IoClose /> : <IoAdd />}
                            {editOpen ? "닫기" : "종목 관리"}
                        </button>
                    </div>
                </div>

                {/* 종목 검색 바 */}
                {editOpen && (
                    <div
                        className={`rounded-2xl p-4 space-y-3 shrink-0 ${
                            isLight
                                ? "bg-white/85 ring-1 ring-black/10"
                                : "bg-white/[0.08] ring-1 ring-white/15"
                        }`}
                        data-disable-widget-swipe="true"
                    >
                        <div className="relative flex items-center">
                            <IoSearch
                                className={`absolute left-3.5 text-base ${
                                    isLight ? "text-zinc-400" : "text-white/40"
                                }`}
                            />
                            <input
                                type="text"
                                value={searchQuery}
                                onChange={(e) => setSearchQuery(e.target.value)}
                                placeholder="티커 또는 영문 종목명 검색 (예: TSLA, 000660.KS, BTC-USD)"
                                className={`w-full pl-10 pr-4 py-2.5 rounded-xl text-sm outline-none ${
                                    isLight
                                        ? "bg-black/[0.05] text-zinc-900 placeholder:text-zinc-400"
                                        : "bg-black/30 text-white placeholder:text-white/35"
                                }`}
                            />
                        </div>
                        {searching && (
                            <div
                                className={`text-xs ${
                                    isLight ? "text-zinc-500" : "text-white/50"
                                }`}
                            >
                                검색 중...
                            </div>
                        )}
                        {searchResults.length > 0 && (
                            <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
                                {searchResults.map((r) => {
                                    const added = symbols.includes(r.symbol.toUpperCase())
                                    return (
                                        <button
                                            key={r.symbol}
                                            type="button"
                                            disabled={added}
                                            onClick={() => addSymbol(r.symbol)}
                                            className={`px-3 py-2 rounded-xl text-left transition disabled:opacity-45 ${
                                                isLight
                                                    ? "bg-black/[0.04] hover:bg-black/[0.08]"
                                                    : "bg-white/[0.07] hover:bg-white/[0.14]"
                                            }`}
                                        >
                                            <div
                                                className={`text-xs font-bold truncate ${
                                                    isLight ? "text-zinc-900" : "text-white"
                                                }`}
                                            >
                                                {r.symbol}
                                            </div>
                                            <div
                                                className={`text-[11px] truncate ${
                                                    isLight ? "text-zinc-500" : "text-white/55"
                                                }`}
                                            >
                                                {r.name}
                                            </div>
                                        </button>
                                    )
                                })}
                            </div>
                        )}
                    </div>
                )}

                {/* 시세 카드 그리드 */}
                <div
                    className="flex-1 min-h-0 overflow-y-auto no-scrollbar p-1"
                    data-disable-widget-swipe="true"
                    style={{ touchAction: "pan-y" }}
                >
                    <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
                        {symbols.map((sym) => {
                            const q = quoteMap.get(sym)
                            const up = (q?.change ?? 0) >= 0
                            return (
                                <div
                                    key={sym}
                                    onClick={() => {
                                        if (editOpen || !q) return
                                        setChartData(null)
                                        setChartModal({
                                            symbol: sym,
                                            name: q.name || sym,
                                            currency: q.currency,
                                        })
                                    }}
                                    className={`relative rounded-3xl p-5 flex flex-col justify-between gap-3 transition ${
                                        !editOpen && q
                                            ? isLight
                                                ? "cursor-pointer hover:bg-white/95"
                                                : "cursor-pointer hover:bg-white/[0.11]"
                                            : ""
                                    } ${
                                        isLight
                                            ? "bg-white/75 ring-1 ring-black/10"
                                            : "bg-white/[0.07] ring-1 ring-white/12"
                                    }`}
                                >
                                    {editOpen && (
                                        <button
                                            type="button"
                                            onClick={(e) => {
                                                e.stopPropagation()
                                                removeSymbol(sym)
                                            }}
                                            aria-label={`${sym} 제거`}
                                            className="absolute top-3 right-3 w-6 h-6 rounded-full bg-rose-500/85 text-white flex items-center justify-center text-xs hover:bg-rose-500"
                                        >
                                            <IoClose />
                                        </button>
                                    )}

                                    <div className="min-w-0">
                                        <div
                                            className={`text-base font-bold truncate ${
                                                isLight ? "text-zinc-900" : "text-white"
                                            }`}
                                        >
                                            {q?.name || sym}
                                        </div>
                                        <div
                                            className={`text-[11px] font-semibold tracking-wide ${
                                                isLight ? "text-zinc-400" : "text-white/40"
                                            }`}
                                        >
                                            {sym}
                                        </div>
                                    </div>

                                    {q ? (
                                        <>
                                            <MiniSparkline points={q.sparkline} positive={up} />
                                            <div>
                                                <div
                                                    className={`text-2xl font-black tabular-nums tracking-tight ${
                                                        isLight ? "text-zinc-900" : "text-white"
                                                    }`}
                                                >
                                                    {formatPrice(q.price, q.currency, q.symbol)}
                                                </div>
                                                <div
                                                    className={`mt-1 inline-flex items-center gap-1 text-xs font-bold tabular-nums ${
                                                        up
                                                            ? isLight
                                                                ? "text-rose-600"
                                                                : "text-rose-400"
                                                            : isLight
                                                              ? "text-sky-600"
                                                              : "text-sky-400"
                                                    }`}
                                                >
                                                    {up ? <IoTrendingUp /> : <IoTrendingDown />}
                                                    <span>
                                                        {up ? "+" : ""}
                                                        {q.changePercent.toFixed(2)}%
                                                    </span>
                                                </div>
                                            </div>
                                        </>
                                    ) : (
                                        <div
                                            className={`h-24 flex items-center text-xs ${
                                                isLight ? "text-zinc-400" : "text-white/35"
                                            }`}
                                        >
                                            {loading ? "불러오는 중..." : "시세 정보 없음"}
                                        </div>
                                    )}
                                </div>
                            )
                        })}
                    </div>
                </div>
            </div>

            {/* 주식 상세 차트 팝업 (95% 대화면) */}
            <AnimatePresence>
                {chartModal && (() => {
                    const fallbackQuote = quoteMap.get(chartModal.symbol)
                    const displayPrice =
                        hoverPoint?.close ?? chartData?.price ?? fallbackQuote?.price ?? 0
                    const basePrice =
                        chartData?.previousClose ?? fallbackQuote?.previousClose ?? displayPrice
                    const diff = displayPrice - basePrice
                    const diffPct = basePrice > 0 ? (diff / basePrice) * 100 : 0
                    const isUp = diff >= 0
                    const points = chartData?.points ?? []
                    const periodValues = points.map((p) => p.close)
                    const periodHigh =
                        periodValues.length > 0 ? Math.max(...periodValues) : chartData?.dayHigh
                    const periodLow =
                        periodValues.length > 0 ? Math.min(...periodValues) : chartData?.dayLow

                    return (
                        <motion.div
                            initial={{ opacity: 0 }}
                            animate={{ opacity: 1 }}
                            exit={{ opacity: 0 }}
                            transition={{ duration: 0.16 }}
                            onClick={() => setChartModal(null)}
                            onPointerDown={(e) => e.stopPropagation()}
                            onPointerMove={(e) => e.stopPropagation()}
                            onPointerUp={(e) => e.stopPropagation()}
                            onTouchStart={(e) => e.stopPropagation()}
                            onTouchMove={(e) => e.stopPropagation()}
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
                                {/* 헤더 */}
                                <div
                                    className={`px-7 py-5 flex flex-wrap items-center justify-between gap-4 border-b shrink-0 ${
                                        isLight ? "border-black/8" : "border-white/10"
                                    }`}
                                >
                                    <div className="min-w-0">
                                        <div className="flex items-baseline gap-2.5">
                                            <h3 className="text-2xl font-black tracking-tight truncate">
                                                {chartData?.name || chartModal.name}
                                            </h3>
                                            <span
                                                className={`text-xs font-bold ${
                                                    isLight ? "text-zinc-400" : "text-white/45"
                                                }`}
                                            >
                                                {chartModal.symbol}
                                            </span>
                                        </div>

                                        <div className="mt-1.5 flex items-baseline gap-3">
                                            <span className="text-3xl font-black tabular-nums tracking-tight">
                                                {formatPrice(
                                                    displayPrice,
                                                    chartModal.currency,
                                                    chartModal.symbol
                                                )}
                                            </span>
                                            <span
                                                className={`inline-flex items-center gap-1 text-sm font-bold tabular-nums ${
                                                    isUp
                                                        ? isLight
                                                            ? "text-rose-600"
                                                            : "text-rose-400"
                                                        : isLight
                                                          ? "text-sky-600"
                                                          : "text-sky-400"
                                                }`}
                                            >
                                                {isUp ? <IoTrendingUp /> : <IoTrendingDown />}
                                                {isUp ? "+" : ""}
                                                {diffPct.toFixed(2)}%
                                            </span>
                                            {hoverPoint && (
                                                <span
                                                    className={`text-xs font-medium ${
                                                        isLight ? "text-zinc-500" : "text-white/50"
                                                    }`}
                                                >
                                                    {new Intl.DateTimeFormat("ko-KR", {
                                                        year: "numeric",
                                                        month: "short",
                                                        day: "numeric",
                                                        hour:
                                                            chartRange === "1d" ||
                                                            chartRange === "5d"
                                                                ? "2-digit"
                                                                : undefined,
                                                        minute:
                                                            chartRange === "1d" ||
                                                            chartRange === "5d"
                                                                ? "2-digit"
                                                                : undefined,
                                                    }).format(new Date(hoverPoint.ts))}
                                                </span>
                                            )}
                                        </div>
                                    </div>

                                    {/* 차트 유형 & 기간 선택 & 닫기 */}
                                    <div className="flex flex-wrap items-center gap-2.5 shrink-0">
                                        <div
                                            className={`inline-flex p-1 rounded-2xl ${
                                                isLight
                                                    ? "bg-black/[0.06] ring-1 ring-black/8"
                                                    : "bg-white/[0.08] ring-1 ring-white/10"
                                            }`}
                                        >
                                            {(
                                                [
                                                    { id: "line", label: "라인" },
                                                    { id: "candle", label: "캔들" },
                                                ] as const
                                            ).map((t) => {
                                                const active = chartType === t.id
                                                return (
                                                    <button
                                                        key={t.id}
                                                        type="button"
                                                        onClick={() => setChartType(t.id)}
                                                        className={`relative px-3 py-1.5 rounded-xl text-xs font-bold transition-colors ${
                                                            active
                                                                ? isLight
                                                                    ? "text-white"
                                                                    : "text-zinc-950"
                                                                : isLight
                                                                  ? "text-zinc-600 hover:text-zinc-900"
                                                                  : "text-white/65 hover:text-white"
                                                        }`}
                                                    >
                                                        {active && (
                                                            <motion.span
                                                                layoutId="stock-chart-type-pill"
                                                                transition={{
                                                                    type: "spring",
                                                                    stiffness: 420,
                                                                    damping: 32,
                                                                }}
                                                                className={`absolute inset-0 rounded-xl ${
                                                                    isLight
                                                                        ? "bg-zinc-900"
                                                                        : "bg-white"
                                                                }`}
                                                            />
                                                        )}
                                                        <span className="relative z-10">
                                                            {t.label}
                                                        </span>
                                                    </button>
                                                )
                                            })}
                                        </div>

                                        <div
                                            className={`inline-flex p-1 rounded-2xl ${
                                                isLight
                                                    ? "bg-black/[0.06] ring-1 ring-black/8"
                                                    : "bg-white/[0.08] ring-1 ring-white/10"
                                            }`}
                                        >
                                            {CHART_RANGES.map((r) => {
                                                const active = chartRange === r.id
                                                return (
                                                    <button
                                                        key={r.id}
                                                        type="button"
                                                        onClick={() => setChartRange(r.id)}
                                                        className={`relative px-3.5 py-1.5 rounded-xl text-xs font-bold transition-colors ${
                                                            active
                                                                ? isLight
                                                                    ? "text-white"
                                                                    : "text-zinc-950"
                                                                : isLight
                                                                  ? "text-zinc-600 hover:text-zinc-900"
                                                                  : "text-white/65 hover:text-white"
                                                        }`}
                                                    >
                                                        {active && (
                                                            <motion.span
                                                                layoutId="stock-chart-range-pill"
                                                                transition={{
                                                                    type: "spring",
                                                                    stiffness: 420,
                                                                    damping: 32,
                                                                }}
                                                                className={`absolute inset-0 rounded-xl ${
                                                                    isLight
                                                                        ? "bg-zinc-900"
                                                                        : "bg-white"
                                                                }`}
                                                            />
                                                        )}
                                                        <span className="relative z-10">
                                                            {r.label}
                                                        </span>
                                                    </button>
                                                )
                                            })}
                                        </div>

                                        <button
                                            type="button"
                                            onClick={() => setChartModal(null)}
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

                                {/* 차트 본문 */}
                                <div className="flex-1 min-h-0 px-7 py-5 flex flex-col">
                                    {chartLoading && points.length === 0 ? (
                                        <div className="flex-1 flex items-center justify-center text-sm opacity-55">
                                            차트 불러오는 중...
                                        </div>
                                    ) : (
                                        <div className="flex-1 min-h-0">
                                            <LargeStockChart
                                                points={points}
                                                basePrice={basePrice}
                                                positive={isUp}
                                                currency={chartModal.currency}
                                                symbol={chartModal.symbol}
                                                range={chartRange}
                                                chartType={chartType}
                                                isLight={isLight}
                                                onHoverPoint={setHoverPoint}
                                            />
                                        </div>
                                    )}
                                </div>

                                {/* 하단 핵심 지표 바 */}
                                <div
                                    className={`px-7 py-3.5 border-t grid grid-cols-2 sm:grid-cols-4 gap-4 shrink-0 ${
                                        isLight
                                            ? "border-black/8 bg-black/[0.02]"
                                            : "border-white/10 bg-white/[0.02]"
                                    }`}
                                >
                                    {[
                                        {
                                            label:
                                                chartRange === "1d" ? "전일 종가" : "기간 시작가",
                                            value: basePrice
                                                ? formatPrice(
                                                      basePrice,
                                                      chartModal.currency,
                                                      chartModal.symbol
                                                  )
                                                : "-",
                                        },
                                        {
                                            label: "기간 최고",
                                            value: periodHigh
                                                ? formatPrice(
                                                      periodHigh,
                                                      chartModal.currency,
                                                      chartModal.symbol
                                                  )
                                                : "-",
                                        },
                                        {
                                            label: "기간 최저",
                                            value: periodLow
                                                ? formatPrice(
                                                      periodLow,
                                                      chartModal.currency,
                                                      chartModal.symbol
                                                  )
                                                : "-",
                                        },
                                        {
                                            label: "52주 최고 / 최저",
                                            value:
                                                chartData?.fiftyTwoWeekHigh &&
                                                chartData?.fiftyTwoWeekLow
                                                    ? `${formatPrice(
                                                          chartData.fiftyTwoWeekHigh,
                                                          chartModal.currency,
                                                          chartModal.symbol
                                                      )} / ${formatPrice(
                                                          chartData.fiftyTwoWeekLow,
                                                          chartModal.currency,
                                                          chartModal.symbol
                                                      )}`
                                                    : "-",
                                        },
                                    ].map((stat) => (
                                        <div key={stat.label}>
                                            <div
                                                className={`text-[11px] font-semibold ${
                                                    isLight ? "text-zinc-500" : "text-white/45"
                                                }`}
                                            >
                                                {stat.label}
                                            </div>
                                            <div className="mt-0.5 text-sm font-bold tabular-nums truncate">
                                                {stat.value}
                                            </div>
                                        </div>
                                    ))}
                                </div>
                            </motion.div>
                        </motion.div>
                    )
                })()}
            </AnimatePresence>
        </div>
    )
}
