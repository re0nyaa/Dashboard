import { useEffect, useRef, useState } from "react"
import { AnimatePresence, motion } from "framer-motion"
import {
    IoFlagOutline,
    IoPause,
    IoPlay,
    IoRefresh,
    IoVolumeHighOutline,
    IoVolumeMuteOutline,
} from "react-icons/io5"
import { isLightClockAppearance, useClockAppearance } from "./Clock"

type TimerMode = "pomodoro" | "countdown" | "stopwatch"
type PomoStage = "focus" | "shortBreak" | "longBreak"

const POMO_DURATIONS: Record<PomoStage, { label: string; sec: number; accent: string }> = {
    focus: { label: "집중", sec: 25 * 60, accent: "#F97316" },
    shortBreak: { label: "짧은 휴식", sec: 5 * 60, accent: "#10B981" },
    longBreak: { label: "긴 휴식", sec: 15 * 60, accent: "#38BDF8" },
}

const COUNTDOWN_PRESETS = [1, 3, 5, 10, 15, 20, 30, 45, 60]

function formatClock(totalSec: number): string {
    const safe = Math.max(0, Math.floor(totalSec))
    const h = Math.floor(safe / 3600)
    const m = Math.floor((safe % 3600) / 60)
    const s = safe % 60
    const pad = (n: number) => String(n).padStart(2, "0")
    if (h > 0) return `${pad(h)}:${pad(m)}:${pad(s)}`
    return `${pad(m)}:${pad(s)}`
}

function formatStopwatch(ms: number): string {
    const totalCs = Math.floor(ms / 10)
    const cs = totalCs % 100
    const totalSec = Math.floor(totalCs / 100)
    const s = totalSec % 60
    const m = Math.floor(totalSec / 60)
    const pad = (n: number) => String(n).padStart(2, "0")
    return `${pad(m)}:${pad(s)}.${pad(cs)}`
}

function playChime() {
    try {
        const AudioCtx =
            window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext
        if (!AudioCtx) return
        const ctx = new AudioCtx()
        const notes = [523.25, 659.25, 783.99]
        notes.forEach((freq, idx) => {
            const osc = ctx.createOscillator()
            const gain = ctx.createGain()
            osc.type = "sine"
            osc.frequency.value = freq
            const start = ctx.currentTime + idx * 0.16
            gain.gain.setValueAtTime(0.001, start)
            gain.gain.exponentialRampToValueAtTime(0.16, start + 0.03)
            gain.gain.exponentialRampToValueAtTime(0.0001, start + 0.45)
            osc.connect(gain)
            gain.connect(ctx.destination)
            osc.start(start)
            osc.stop(start + 0.48)
        })
    } catch {
        // ignore audio errors
    }
}

export function TimerWidget() {
    const isLight = isLightClockAppearance(useClockAppearance())
    const [mode, setMode] = useState<TimerMode>("pomodoro")
    const [soundOn, setSoundOn] = useState(true)

    // 포모도로 상태
    const [pomoStage, setPomoStage] = useState<PomoStage>("focus")
    const [pomoLeft, setPomoLeft] = useState(POMO_DURATIONS.focus.sec)
    const [pomoRunning, setPomoRunning] = useState(false)
    const [pomoCompleted, setPomoCompleted] = useState(0)

    // 카운트다운 상태
    const [cdTotal, setCdTotal] = useState(10 * 60)
    const [cdLeft, setCdLeft] = useState(10 * 60)
    const [cdRunning, setCdRunning] = useState(false)

    // 스톱워치 상태
    const [swMs, setSwMs] = useState(0)
    const [swRunning, setSwRunning] = useState(false)
    const [swLaps, setSwLaps] = useState<number[]>([])
    const swLastTickRef = useRef<number | null>(null)

    useEffect(() => {
        if (!pomoRunning) return
        const id = window.setInterval(() => {
            setPomoLeft((prev) => {
                if (prev <= 1) {
                    setPomoRunning(false)
                    if (soundOn) playChime()
                    if (pomoStage === "focus") {
                        setPomoCompleted((c) => c + 1)
                    }
                    return 0
                }
                return prev - 1
            })
        }, 1000)
        return () => window.clearInterval(id)
    }, [pomoRunning, pomoStage, soundOn])

    useEffect(() => {
        if (!cdRunning) return
        const id = window.setInterval(() => {
            setCdLeft((prev) => {
                if (prev <= 1) {
                    setCdRunning(false)
                    if (soundOn) playChime()
                    return 0
                }
                return prev - 1
            })
        }, 1000)
        return () => window.clearInterval(id)
    }, [cdRunning, soundOn])

    useEffect(() => {
        if (!swRunning) {
            swLastTickRef.current = null
            return
        }
        swLastTickRef.current = performance.now()
        const id = window.setInterval(() => {
            const now = performance.now()
            const delta = now - (swLastTickRef.current ?? now)
            swLastTickRef.current = now
            setSwMs((prev) => prev + delta)
        }, 30)
        return () => window.clearInterval(id)
    }, [swRunning])

    const selectPomoStage = (stage: PomoStage) => {
        setPomoRunning(false)
        setPomoStage(stage)
        setPomoLeft(POMO_DURATIONS[stage].sec)
    }

    const selectCountdownMinutes = (mins: number) => {
        setCdRunning(false)
        const sec = mins * 60
        setCdTotal(sec)
        setCdLeft(sec)
    }

    const adjustCountdown = (deltaSec: number) => {
        setCdRunning(false)
        setCdLeft((prev) => {
            const next = Math.max(10, Math.min(3 * 3600, prev + deltaSec))
            setCdTotal(next)
            return next
        })
    }

    const isRunning =
        mode === "pomodoro" ? pomoRunning : mode === "countdown" ? cdRunning : swRunning

    const toggleRun = () => {
        if (mode === "pomodoro") {
            if (pomoLeft === 0) setPomoLeft(POMO_DURATIONS[pomoStage].sec)
            setPomoRunning((r) => !r)
        } else if (mode === "countdown") {
            if (cdLeft === 0) setCdLeft(cdTotal)
            setCdRunning((r) => !r)
        } else {
            setSwRunning((r) => !r)
        }
    }

    const handleReset = () => {
        if (mode === "pomodoro") {
            setPomoRunning(false)
            setPomoLeft(POMO_DURATIONS[pomoStage].sec)
        } else if (mode === "countdown") {
            setCdRunning(false)
            setCdLeft(cdTotal)
        } else {
            setSwRunning(false)
            setSwMs(0)
            setSwLaps([])
        }
    }

    const progress =
        mode === "pomodoro"
            ? pomoLeft / POMO_DURATIONS[pomoStage].sec
            : mode === "countdown"
              ? cdTotal > 0
                  ? cdLeft / cdTotal
                  : 0
              : ((swMs % 60_000) / 60_000)

    const accentColor =
        mode === "pomodoro"
            ? POMO_DURATIONS[pomoStage].accent
            : mode === "countdown"
              ? "#6366F1"
              : "#14B8A6"

    const radius = 152
    const circumference = 2 * Math.PI * radius
    const strokeOffset = circumference * (1 - Math.max(0, Math.min(1, progress)))

    const mainTimeText =
        mode === "pomodoro"
            ? formatClock(pomoLeft)
            : mode === "countdown"
              ? formatClock(cdLeft)
              : formatStopwatch(swMs)

    return (
        <div className="w-full h-full bg-transparent overflow-hidden relative">
            <div className="relative h-full w-full max-w-[1440px] mx-auto px-6 sm:px-14 lg:px-20 py-14 sm:py-16 flex flex-col lg:flex-row items-center gap-10 lg:gap-16">
                {/* 좌측 원형 타이머 */}
                <div
                    className="flex-1 flex flex-col items-center justify-center gap-6"
                    data-disable-widget-swipe="true"
                >
                    <div className="relative w-[340px] h-[340px] flex items-center justify-center">
                        <svg className="w-full h-full -rotate-90" viewBox="0 0 340 340">
                            <circle
                                cx="170"
                                cy="170"
                                r={radius}
                                fill="none"
                                stroke={isLight ? "rgba(0,0,0,0.08)" : "rgba(255,255,255,0.1)"}
                                strokeWidth="12"
                            />
                            <circle
                                cx="170"
                                cy="170"
                                r={radius}
                                fill="none"
                                stroke={accentColor}
                                strokeWidth="12"
                                strokeLinecap="round"
                                strokeDasharray={circumference}
                                strokeDashoffset={strokeOffset}
                                style={{ transition: "stroke-dashoffset 0.25s linear" }}
                            />
                        </svg>

                        <div className="absolute inset-0 flex flex-col items-center justify-center">
                            <span
                                className={`text-xs font-bold tracking-widest uppercase ${
                                    isLight ? "text-zinc-500" : "text-white/50"
                                }`}
                            >
                                {mode === "pomodoro"
                                    ? POMO_DURATIONS[pomoStage].label
                                    : mode === "countdown"
                                      ? "COUNTDOWN"
                                      : "STOPWATCH"}
                            </span>
                            <div
                                className={`mt-1 font-black tabular-nums tracking-tight ${
                                    mode === "stopwatch" ? "text-5xl" : "text-6xl"
                                } ${isLight ? "text-zinc-900" : "text-white"}`}
                            >
                                {mainTimeText}
                            </div>
                        </div>
                    </div>

                    {/* 컨트롤 버튼 */}
                    <div className="flex items-center gap-4">
                        <button
                            type="button"
                            onClick={handleReset}
                            className={`w-13 h-13 rounded-full flex items-center justify-center text-xl transition ${
                                isLight
                                    ? "bg-black/[0.07] text-zinc-700 hover:bg-black/12"
                                    : "bg-white/[0.1] text-white/80 hover:bg-white/18"
                            }`}
                            aria-label="초기화"
                        >
                            <IoRefresh />
                        </button>

                        <button
                            type="button"
                            onClick={toggleRun}
                            className="w-20 h-20 rounded-full flex items-center justify-center text-3xl text-white shadow-lg transition hover:scale-105 active:scale-95"
                            style={{ backgroundColor: accentColor }}
                            aria-label={isRunning ? "일시정지" : "시작"}
                        >
                            {isRunning ? <IoPause /> : <IoPlay className="ml-1" />}
                        </button>

                        {mode === "stopwatch" ? (
                            <button
                                type="button"
                                onClick={() => swMs > 0 && setSwLaps((prev) => [swMs, ...prev])}
                                disabled={!swRunning}
                                className={`w-13 h-13 rounded-full flex items-center justify-center text-xl transition disabled:opacity-35 ${
                                    isLight
                                        ? "bg-black/[0.07] text-zinc-700 hover:bg-black/12"
                                        : "bg-white/[0.1] text-white/80 hover:bg-white/18"
                                }`}
                                aria-label="랩 기록"
                            >
                                <IoFlagOutline />
                            </button>
                        ) : (
                            <button
                                type="button"
                                onClick={() => setSoundOn((s) => !s)}
                                className={`w-13 h-13 rounded-full flex items-center justify-center text-xl transition ${
                                    isLight
                                        ? "bg-black/[0.07] text-zinc-700 hover:bg-black/12"
                                        : "bg-white/[0.1] text-white/80 hover:bg-white/18"
                                }`}
                                aria-label="알림음 토글"
                            >
                                {soundOn ? <IoVolumeHighOutline /> : <IoVolumeMuteOutline />}
                            </button>
                        )}
                    </div>
                </div>

                {/* 우측 모드 선택 및 프리셋 */}
                <div
                    className="lg:w-[44%] w-full flex flex-col gap-6"
                    data-disable-widget-swipe="true"
                >
                    <div>
                        <div
                            className={`text-sm font-semibold tracking-wider uppercase ${
                                isLight ? "text-zinc-500" : "text-white/45"
                            }`}
                        >
                            FOCUS & TIME
                        </div>
                        <h2
                            className={`mt-1 text-4xl font-black tracking-tight ${
                                isLight ? "text-zinc-900" : "text-white"
                            }`}
                        >
                            타이머
                        </h2>
                    </div>

                    {/* 모드 탭 */}
                    <div
                        className={`grid grid-cols-3 p-1.5 rounded-2xl ${
                            isLight
                                ? "bg-black/[0.06] ring-1 ring-black/10"
                                : "bg-white/[0.07] ring-1 ring-white/10"
                        }`}
                    >
                        {(
                            [
                                { id: "pomodoro", label: "포모도로" },
                                { id: "countdown", label: "타이머" },
                                { id: "stopwatch", label: "스톱워치" },
                            ] as const
                        ).map((tab) => {
                            const active = mode === tab.id
                            return (
                                <button
                                    key={tab.id}
                                    type="button"
                                    onClick={() => setMode(tab.id)}
                                    className={`relative py-2.5 rounded-xl text-sm font-bold transition-colors ${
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
                                            layoutId="timer-mode-pill"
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
                                    <span className="relative z-10">{tab.label}</span>
                                </button>
                            )
                        })}
                    </div>

                    {/* 모드별 패널 */}
                    <AnimatePresence mode="wait">
                        <motion.div
                            key={mode}
                            initial={{ opacity: 0, y: 10 }}
                            animate={{ opacity: 1, y: 0 }}
                            exit={{ opacity: 0, y: -8 }}
                            transition={{ duration: 0.18, ease: "easeOut" }}
                        >
                    {mode === "pomodoro" && (
                        <div
                            className={`rounded-3xl p-6 space-y-5 ${
                                isLight
                                    ? "bg-white/75 ring-1 ring-black/10"
                                    : "bg-white/[0.07] ring-1 ring-white/12"
                            }`}
                        >
                            <div className="grid grid-cols-3 gap-2.5">
                                {(Object.keys(POMO_DURATIONS) as PomoStage[]).map((stage) => {
                                    const info = POMO_DURATIONS[stage]
                                    const active = pomoStage === stage
                                    return (
                                        <button
                                            key={stage}
                                            type="button"
                                            onClick={() => selectPomoStage(stage)}
                                            className={`relative py-4 px-3 rounded-2xl text-center transition-colors ${
                                                active
                                                    ? "text-white"
                                                    : isLight
                                                      ? "bg-black/[0.04] text-zinc-700 hover:bg-black/[0.08]"
                                                      : "bg-white/[0.06] text-white/75 hover:bg-white/[0.12]"
                                            }`}
                                        >
                                            {active && (
                                                <motion.span
                                                    layoutId="timer-pomo-stage-pill"
                                                    transition={{
                                                        type: "spring",
                                                        stiffness: 420,
                                                        damping: 32,
                                                    }}
                                                    className="absolute inset-0 rounded-2xl shadow-md"
                                                    style={{ backgroundColor: info.accent }}
                                                />
                                            )}
                                            <div className="relative z-10 text-sm font-bold">
                                                {info.label}
                                            </div>
                                            <div className="relative z-10 mt-1 text-xs opacity-80">
                                                {info.sec / 60}분
                                            </div>
                                        </button>
                                    )
                                })}
                            </div>
                            <div
                                className={`flex items-center justify-between pt-2 border-t ${
                                    isLight ? "border-black/10" : "border-white/10"
                                }`}
                            >
                                <span
                                    className={`text-sm font-medium ${
                                        isLight ? "text-zinc-600" : "text-white/65"
                                    }`}
                                >
                                    오늘 완료한 집중 세션
                                </span>
                                <span
                                    className={`text-xl font-black tabular-nums ${
                                        isLight ? "text-zinc-900" : "text-white"
                                    }`}
                                >
                                    {pomoCompleted}회
                                </span>
                            </div>
                        </div>
                    )}

                    {mode === "countdown" && (
                        <div
                            className={`rounded-3xl p-6 space-y-4 ${
                                isLight
                                    ? "bg-white/75 ring-1 ring-black/10"
                                    : "bg-white/[0.07] ring-1 ring-white/12"
                            }`}
                        >
                            <div className="grid grid-cols-3 gap-2.5">
                                {COUNTDOWN_PRESETS.map((m) => (
                                    <button
                                        key={m}
                                        type="button"
                                        onClick={() => selectCountdownMinutes(m)}
                                        className={`py-3 rounded-2xl text-sm font-bold transition ${
                                            cdTotal === m * 60
                                                ? "bg-indigo-500 text-white"
                                                : isLight
                                                  ? "bg-black/[0.05] text-zinc-800 hover:bg-black/10"
                                                  : "bg-white/[0.07] text-white/80 hover:bg-white/14"
                                        }`}
                                    >
                                        {m}분
                                    </button>
                                ))}
                            </div>
                            <div className="grid grid-cols-4 gap-2 pt-2">
                                {[
                                    { label: "-1분", sec: -60 },
                                    { label: "-10초", sec: -10 },
                                    { label: "+10초", sec: 10 },
                                    { label: "+1분", sec: 60 },
                                ].map((btn) => (
                                    <button
                                        key={btn.label}
                                        type="button"
                                        onClick={() => adjustCountdown(btn.sec)}
                                        className={`py-2 rounded-xl text-xs font-bold transition ${
                                            isLight
                                                ? "bg-black/[0.06] text-zinc-700 hover:bg-black/12"
                                                : "bg-white/[0.09] text-white/80 hover:bg-white/16"
                                        }`}
                                    >
                                        {btn.label}
                                    </button>
                                ))}
                            </div>
                        </div>
                    )}

                    {mode === "stopwatch" && (
                        <div
                            className={`rounded-3xl p-5 h-[260px] flex flex-col ${
                                isLight
                                    ? "bg-white/75 ring-1 ring-black/10"
                                    : "bg-white/[0.07] ring-1 ring-white/12"
                            }`}
                        >
                            <div
                                className={`text-xs font-bold uppercase tracking-wider mb-3 ${
                                    isLight ? "text-zinc-500" : "text-white/50"
                                }`}
                            >
                                랩 기록 ({swLaps.length})
                            </div>
                            <div className="flex-1 overflow-y-auto no-scrollbar space-y-2">
                                {swLaps.length === 0 ? (
                                    <div
                                        className={`h-full flex items-center justify-center text-sm ${
                                            isLight ? "text-zinc-400" : "text-white/35"
                                        }`}
                                    >
                                        실행 중 깃발 버튼을 눌러 랩을 기록하세요
                                    </div>
                                ) : (
                                    swLaps.map((lap, idx) => (
                                        <div
                                            key={`${lap}-${idx}`}
                                            className={`flex items-center justify-between px-4 py-2.5 rounded-xl text-sm font-semibold tabular-nums ${
                                                isLight
                                                    ? "bg-black/[0.04] text-zinc-800"
                                                    : "bg-white/[0.06] text-white/90"
                                            }`}
                                        >
                                            <span className="opacity-60">
                                                LAP {swLaps.length - idx}
                                            </span>
                                            <span>{formatStopwatch(lap)}</span>
                                        </div>
                                    ))
                                )}
                            </div>
                        </div>
                    )}
                        </motion.div>
                    </AnimatePresence>
                </div>
            </div>
        </div>
    )
}
