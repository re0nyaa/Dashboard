import { useCallback, useEffect, useMemo, useState } from "react"
import { AnimatePresence, motion } from "framer-motion"
import { IoCheckmark, IoClose } from "react-icons/io5"
import type { GoogleTaskItem } from "../routes/api.google.tasks"
import {
    createGoogleEvent,
    deleteGoogleEvent,
    fetchGoogleAuthStatus,
    fetchGoogleCalendarData,
    type GoogleAuthStatus,
    type GoogleCalendarMeta,
    type ScheduleItem,
    updateGoogleEvent,
} from "../utils/schedule"
import { GoogleEventForm, type GoogleEventFormState } from "./CalendarWidget"
import { isLightClockAppearance, useClockAppearance } from "./Clock"

function weekdayKorean(d: Date) {
    return ["일", "월", "화", "수", "목", "금", "토"][d.getDay()] + "요일"
}

function pad2(n: number) {
    return String(n).padStart(2, "0")
}

function formatKoreanTime(d: Date) {
    return new Intl.DateTimeFormat("ko-KR", {
        hour: "numeric",
        minute: "2-digit",
        hour12: true,
    }).format(d)
}

function isSameDay(a: Date, b: Date) {
    return (
        a.getFullYear() === b.getFullYear() &&
        a.getMonth() === b.getMonth() &&
        a.getDate() === b.getDate()
    )
}

function eventTimeText(item: ScheduleItem) {
    const start = new Date(item.start)
    const end = item.end ? new Date(item.end) : undefined

    if (item.allDay) return "하루 종일"
    if (end) return `${formatKoreanTime(start)} - ${formatKoreanTime(end)}`
    return formatKoreanTime(start)
}

function markerColor(idx: number) {
    const colors = ["#6E8BFF", "#FF6B7A", "#7BE0B5", "#FFD166"]
    return colors[idx % colors.length]
}

function markerColorForItem(item: ScheduleItem, idx: number) {
    return item.color ?? markerColor(idx)
}

const SCHEDULE_CACHE_KEY = "dashboard.schedule.cache.v1"
const SCHEDULE_TASKS_CACHE_KEY = "dashboard.schedule.tasks.cache.v1"
let memoryScheduleCache: ScheduleItem[] | null = null
let memoryScheduleTasksCache: GoogleTaskItem[] | null = null

function loadCachedTasks(): GoogleTaskItem[] {
    if (memoryScheduleTasksCache) return memoryScheduleTasksCache
    if (typeof window === "undefined") return []
    try {
        const raw = localStorage.getItem(SCHEDULE_TASKS_CACHE_KEY)
        if (raw) {
            const parsed = JSON.parse(raw)
            if (Array.isArray(parsed)) {
                memoryScheduleTasksCache = parsed as GoogleTaskItem[]
                return memoryScheduleTasksCache
            }
        }
    } catch {
        // ignore
    }
    return []
}

function saveCachedTasks(items: GoogleTaskItem[]) {
    memoryScheduleTasksCache = items
    if (typeof window === "undefined") return
    try {
        localStorage.setItem(SCHEDULE_TASKS_CACHE_KEY, JSON.stringify(items))
    } catch {
        // ignore
    }
}

function loadCachedSchedule(): ScheduleItem[] {
    if (memoryScheduleCache) return memoryScheduleCache
    if (typeof window === "undefined") return []
    try {
        const raw = localStorage.getItem(SCHEDULE_CACHE_KEY)
        if (raw) {
            const parsed = JSON.parse(raw)
            if (Array.isArray(parsed)) {
                memoryScheduleCache = parsed
                return parsed
            }
        }
    } catch {
        // ignore storage errors
    }
    return []
}

function saveCachedSchedule(items: ScheduleItem[]) {
    memoryScheduleCache = items
    if (typeof window === "undefined") return
    try {
        localStorage.setItem(SCHEDULE_CACHE_KEY, JSON.stringify(items))
    } catch {
        // ignore storage errors
    }
}

const GOOGLE_AUTH_CACHE_KEY = "dashboard.gauth.cache.v1"
let memoryGoogleAuthCache: GoogleAuthStatus | null = null

function loadCachedGoogleAuth(): GoogleAuthStatus {
    if (memoryGoogleAuthCache) return memoryGoogleAuthCache
    if (typeof window !== "undefined") {
        try {
            const raw = localStorage.getItem(GOOGLE_AUTH_CACHE_KEY)
            if (raw) {
                const parsed = JSON.parse(raw) as GoogleAuthStatus
                if (typeof parsed?.connected === "boolean") {
                    memoryGoogleAuthCache = parsed
                    return parsed
                }
            }
        } catch {
            // ignore storage errors
        }
    }
    return { connected: false, user: null }
}

function saveCachedGoogleAuth(auth: GoogleAuthStatus) {
    memoryGoogleAuthCache = auth
    if (typeof window === "undefined") return
    try {
        localStorage.setItem(GOOGLE_AUTH_CACHE_KEY, JSON.stringify(auth))
    } catch {
        // ignore storage errors
    }
}

function toDateInputValue(d: Date) {
    return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`
}

function toTimeInputValue(d: Date) {
    return `${pad2(d.getHours())}:${pad2(d.getMinutes())}`
}

export function ScheduleWidget() {
    const [now, setNow] = useState(() => new Date())
    const [items, setItems] = useState<ScheduleItem[]>(() => loadCachedSchedule())
    const [tasks, setTasks] = useState<GoogleTaskItem[]>(() => loadCachedTasks())
    const [, setGoogleAuth] = useState<GoogleAuthStatus>(() => loadCachedGoogleAuth())
    const [calendars, setCalendars] = useState<GoogleCalendarMeta[]>([])
    const [modal, setModal] = useState<GoogleEventFormState | null>(null)
    const [submitting, setSubmitting] = useState(false)

    // OAuth 에러 쿼리 처리
    useEffect(() => {
        if (typeof window === "undefined") return
        const url = new URL(window.location.href)
        const gcalError = url.searchParams.get("gcal_error")
        if (gcalError) {
            console.error(`Google 로그인 오류: ${gcalError}`)
            url.searchParams.delete("gcal_error")
            window.history.replaceState({}, document.title, url.toString())
        }
    }, [])

    // 현재 시각 갱신
    useEffect(() => {
        const t = window.setInterval(() => setNow(new Date()), 60 * 1000)
        return () => window.clearInterval(t)
    }, [])

    const loadAll = useCallback(async () => {
        const auth = await fetchGoogleAuthStatus()
        setGoogleAuth((prev) => {
            if (JSON.stringify(prev) === JSON.stringify(auth)) return prev
            saveCachedGoogleAuth(auth)
            return auth
        })

        let next: ScheduleItem[] = []
        if (auth.connected) {
            const [gcal, tasksRes] = await Promise.all([
                fetchGoogleCalendarData(),
                fetch("/api/google/tasks", { cache: "no-store" })
                    .then((r) => (r.ok ? r.json() : null))
                    .catch(() => null),
            ])
            setCalendars((prev) =>
                JSON.stringify(prev) === JSON.stringify(gcal.calendars) ? prev : gcal.calendars
            )
            next = [...gcal.events].sort(
                (a, b) => new Date(a.start).getTime() - new Date(b.start).getTime()
            )
            if (tasksRes && Array.isArray((tasksRes as { tasks?: GoogleTaskItem[] }).tasks)) {
                const nextTasks = (tasksRes as { tasks: GoogleTaskItem[] }).tasks
                setTasks((prev) => {
                    if (JSON.stringify(prev) === JSON.stringify(nextTasks)) return prev
                    saveCachedTasks(nextTasks)
                    return nextTasks
                })
            }
        } else {
            setCalendars((prev) => (prev.length === 0 ? prev : []))
            setTasks((prev) => {
                if (prev.length === 0) return prev
                saveCachedTasks([])
                return []
            })
        }

        setItems((prev) => {
            if (JSON.stringify(prev) === JSON.stringify(next)) return prev
            saveCachedSchedule(next)
            return next
        })
    }, [])

    // 일정 로드 (캐시 비교 후 변경 시에만 갱신)
    useEffect(() => {
        void loadAll()
        const interval = window.setInterval(() => {
            void loadAll()
        }, 60 * 1000)
        return () => window.clearInterval(interval)
    }, [loadAll])

    const writableCalendars = useMemo(
        () => calendars.filter((c) => c.accessRole === "owner" || c.accessRole === "writer"),
        [calendars]
    )

    const openEditModal = (item: ScheduleItem) => {
        if (item.source !== "google" || !item.id) return
        const start = new Date(item.start)
        const end = item.end ? new Date(item.end) : new Date(start.getTime() + 60 * 60 * 1000)
        setModal({
            mode: "edit",
            eventId: item.id,
            calendarId: item.calendarId || "primary",
            title: item.title === "(제목 없음)" ? "" : item.title,
            startDate: toDateInputValue(start),
            endDate: toDateInputValue(end),
            startTime: toTimeInputValue(start),
            endTime: toTimeInputValue(end),
            allDay: Boolean(item.allDay),
            location: item.location || "",
            description: item.description || "",
            attendees: item.attendees ?? [],
            attendeeInput: "",
            addGoogleMeet: false,
            hangoutLink: item.hangoutLink,
            recurrence: "",
            reminderMinutes: 30,
            editingTime: false,
        })
    }

    const handleSaveModal = async (e: React.FormEvent) => {
        e.preventDefault()
        if (!modal || !modal.title.trim()) {
            return
        }
        const pendingAttendee = modal.attendeeInput.trim()
        const finalAttendees =
            pendingAttendee && pendingAttendee.includes("@")
                ? Array.from(new Set([...modal.attendees, pendingAttendee]))
                : modal.attendees

        setSubmitting(true)
        try {
            const payload = {
                calendarId: modal.calendarId,
                title: modal.title.trim(),
                startDate: modal.startDate,
                endDate: modal.endDate,
                startTime: modal.startTime,
                endTime: modal.endTime,
                allDay: modal.allDay,
                location: modal.location.trim() || undefined,
                description: modal.description.trim() || undefined,
                attendees: finalAttendees.length > 0 ? finalAttendees : undefined,
                addGoogleMeet: modal.addGoogleMeet || undefined,
                recurrence: modal.recurrence || undefined,
                reminderMinutes: modal.reminderMinutes,
            }
            if (modal.mode === "create") {
                await createGoogleEvent(payload)
            } else if (modal.eventId) {
                await updateGoogleEvent({ ...payload, eventId: modal.eventId })
            }
            setModal(null)
            await loadAll()
        } catch (err) {
            console.error(err)
        } finally {
            setSubmitting(false)
        }
    }

    const handleDeleteModal = async () => {
        if (!modal || modal.mode !== "edit" || !modal.eventId) return
        setSubmitting(true)
        try {
            await deleteGoogleEvent(modal.calendarId, modal.eventId)
            setModal(null)
            await loadAll()
        } catch (err) {
            console.error(err)
        } finally {
            setSubmitting(false)
        }
    }

    // 오늘 일정만 (여러 날에 걸친 일정 포함)
    const todayKey = toDateInputValue(now)
    const upcoming = useMemo(() => {
        const todayStart = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime()
        const todayEnd = new Date(
            now.getFullYear(),
            now.getMonth(),
            now.getDate(),
            23,
            59,
            59,
            999
        ).getTime()

        return items
            .filter((e) => {
                const startDateObj = new Date(e.start)
                if (!Number.isFinite(startDateObj.getTime())) return false

                if (e.allDay) {
                    const startDate = toDateInputValue(startDateObj)
                    const endDateObj = e.end ? new Date(e.end) : null
                    const endDate =
                        endDateObj && Number.isFinite(endDateObj.getTime())
                            ? toDateInputValue(endDateObj)
                            : startDate
                    return todayKey >= startDate && todayKey <= endDate
                }

                const start = startDateObj.getTime()
                const end = e.end ? new Date(e.end).getTime() : NaN
                if (Number.isFinite(end) && end > start) {
                    return start <= todayEnd && end > todayStart
                }
                return start >= todayStart && start <= todayEnd
            })
            .sort((a, b) => new Date(a.start).getTime() - new Date(b.start).getTime())
    }, [items, now, todayKey])

    const todayTasks = useMemo(() => {
        return tasks.filter((t) => t.due && t.due.slice(0, 10) === todayKey)
    }, [tasks, todayKey])

    const toggleTodayTask = async (task: GoogleTaskItem) => {
        const nextStatus: "completed" | "needsAction" =
            task.status === "completed" ? "needsAction" : "completed"
        setTasks((prev) =>
            prev.map((t) => (t.id === task.id ? { ...t, status: nextStatus } : t))
        )
        const res = await fetch("/api/google/tasks", {
            method: "PATCH",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({
                listId: task.listId,
                taskId: task.id,
                status: nextStatus,
            }),
        })
        if (!res.ok) void loadAll()
    }

    const day = pad2(now.getDate())
    const weekday = weekdayKorean(now)

    const year = now.getFullYear()
    const month = pad2(now.getMonth() + 1)
    const isLight = isLightClockAppearance(useClockAppearance())

    return (
        <div className="w-full h-full bg-transparent overflow-hidden relative">
            <div className="relative h-full w-full max-w-[1440px] mx-auto px-6 sm:px-14 lg:px-20 py-14 sm:py-16 flex flex-col lg:flex-row gap-8 lg:gap-16">
                {/* 좌측 날짜 헤더 */}
                <div className="lg:w-[32%] shrink-0 flex flex-row lg:flex-col items-baseline lg:items-start justify-between lg:justify-center gap-3">
                    <div>
                        <div
                            className={`text-[clamp(1rem,1.6vw,1.35rem)] font-semibold tracking-tight ${
                                isLight ? "text-zinc-500" : "text-white/45"
                            }`}
                        >
                            {year}. {month}
                        </div>
                        <div className="flex items-baseline gap-3 lg:block">
                            <div
                                className={`text-[clamp(3.25rem,8vw,7rem)] font-black leading-none tracking-tight ${
                                    isLight ? "text-zinc-900" : "text-white"
                                }`}
                            >
                                {day}
                            </div>
                            <div
                                className={`text-[clamp(1.5rem,2.8vw,2.5rem)] font-bold lg:mt-2 ${
                                    isLight ? "text-zinc-800" : "text-white/90"
                                }`}
                            >
                                {weekday}
                            </div>
                        </div>
                    </div>
                    <div
                        className={`inline-flex items-center px-3.5 py-1.5 rounded-xl text-xs sm:text-sm font-medium lg:mt-6 ${
                            isLight
                                ? "bg-black/[0.06] ring-1 ring-black/10 text-zinc-700"
                                : "bg-white/[0.08] ring-1 ring-white/10 text-white/75"
                        }`}
                    >
                        오늘 일정 {upcoming.length}건
                        {todayTasks.length > 0 ? ` · 할 일 ${todayTasks.length}건` : ""}
                    </div>
                </div>

                {/* 우측 일정 리스트 */}
                <div
                    className="flex-1 min-h-0 overflow-y-auto overflow-x-hidden px-5 no-scrollbar touch-pan-y select-none overscroll-x-none flex flex-col"
                    data-disable-widget-swipe="true"
                    style={{
                        WebkitOverflowScrolling: "touch",
                        touchAction: "pan-y",
                        maskImage:
                            "linear-gradient(to bottom, transparent 0px, black 24px, black calc(100% - 24px), transparent 100%)",
                        WebkitMaskImage:
                            "linear-gradient(to bottom, transparent 0px, black 24px, black calc(100% - 24px), transparent 100%)",
                    }}
                >
                    {upcoming.length === 0 && todayTasks.length === 0 ? (
                        <div
                            className={`w-full my-auto rounded-3xl py-16 px-8 text-center backdrop-blur-md ${
                                isLight
                                    ? "bg-white/55 ring-1 ring-black/8 shadow-[0_4px_14px_rgba(0,0,0,0.04)]"
                                    : "bg-white/[0.04] ring-1 ring-white/10"
                            }`}
                        >
                            <div
                                className={`text-lg sm:text-2xl font-semibold ${
                                    isLight ? "text-black/55" : "text-white/60"
                                }`}
                            >
                                오늘 예정된 일정이 없어요. 좋은 하루 보내세요!
                            </div>
                        </div>
                    ) : (
                        <div className="flex flex-col gap-3.5 sm:gap-4 my-auto py-6">
                            {upcoming.map((e, idx) => {
                                const editable = e.source === "google" && Boolean(e.id)
                                return (
                                    <div
                                        key={`${e.id ?? e.start}-${idx}`}
                                        onClick={() => editable && openEditModal(e)}
                                        className={`flex items-center justify-between gap-4 sm:gap-6 rounded-2xl sm:rounded-3xl px-5 sm:px-7 py-4 sm:py-5 backdrop-blur-md ${
                                            isLight
                                                ? "bg-white/55 ring-1 ring-black/8 shadow-[0_4px_14px_rgba(0,0,0,0.04)]"
                                                : "bg-white/[0.06] ring-1 ring-white/10"
                                        } ${
                                            editable
                                                ? isLight
                                                    ? "cursor-pointer hover:bg-white/75 transition"
                                                    : "cursor-pointer hover:bg-white/[0.1] transition"
                                                : ""
                                        }`}
                                    >
                                        <div className="flex items-center gap-4 min-w-0">
                                            <div
                                                className="w-1.5 sm:w-2 h-9 sm:h-11 rounded-full shrink-0"
                                                style={{
                                                    backgroundColor: markerColorForItem(e, idx),
                                                }}
                                            />
                                            <div className="min-w-0">
                                                <div
                                                    className={`text-[clamp(1.1rem,2vw,1.75rem)] font-bold leading-snug truncate ${
                                                        isLight ? "text-zinc-900" : "text-white"
                                                    }`}
                                                >
                                                    {e.title}
                                                </div>
                                                {e.location ? (
                                                    <div
                                                        className={`text-xs sm:text-sm truncate mt-0.5 ${
                                                            isLight
                                                                ? "text-zinc-400"
                                                                : "text-white/45"
                                                        }`}
                                                    >
                                                        {e.location}
                                                    </div>
                                                ) : null}
                                            </div>
                                        </div>

                                        <div
                                            className={`text-[clamp(0.85rem,1.2vw,1.1rem)] font-semibold whitespace-nowrap ${
                                                isLight ? "text-zinc-500" : "text-white/55"
                                            }`}
                                        >
                                            {eventTimeText(e)}
                                        </div>
                                    </div>
                                )
                            })}
                            {todayTasks.map((task) => {
                                const done = task.status === "completed"
                                return (
                                    <div
                                        key={`task-${task.id}`}
                                        onClick={() => void toggleTodayTask(task)}
                                        className={`flex items-center justify-between gap-4 sm:gap-6 rounded-2xl sm:rounded-3xl px-5 sm:px-7 py-4 sm:py-5 backdrop-blur-md cursor-pointer transition ${
                                            isLight
                                                ? "bg-sky-500/8 ring-1 ring-sky-500/20 hover:bg-sky-500/12"
                                                : "bg-sky-400/10 ring-1 ring-sky-400/20 hover:bg-sky-400/15"
                                        } ${done ? "opacity-55" : ""}`}
                                    >
                                        <div className="flex items-center gap-4 min-w-0">
                                            <motion.div
                                                whileTap={{ scale: 0.82 }}
                                                className={`w-6 h-6 rounded-full shrink-0 flex items-center justify-center transition-colors duration-200 ${
                                                    done
                                                        ? "bg-sky-500 text-white"
                                                        : isLight
                                                          ? "ring-2 ring-sky-500/70"
                                                          : "ring-2 ring-sky-300/70"
                                                }`}
                                            >
                                                <motion.span
                                                    initial={false}
                                                    animate={{
                                                        scale: done ? 1 : 0,
                                                        opacity: done ? 1 : 0,
                                                    }}
                                                    transition={{
                                                        type: "spring",
                                                        stiffness: 520,
                                                        damping: 26,
                                                    }}
                                                    className="flex items-center justify-center"
                                                >
                                                    <IoCheckmark className="text-sm" />
                                                </motion.span>
                                            </motion.div>
                                            <div className="min-w-0">
                                                <div
                                                    className={`text-[clamp(1.05rem,1.9vw,1.65rem)] font-bold leading-snug truncate ${
                                                        isLight ? "text-zinc-900" : "text-white"
                                                    }`}
                                                >
                                                    <span className="relative inline-block max-w-full align-bottom">
                                                        {task.title}
                                                        <motion.span
                                                            initial={false}
                                                            animate={{
                                                                scaleX: done ? 1 : 0,
                                                                opacity: done ? 0.85 : 0,
                                                            }}
                                                            transition={{
                                                                duration: 0.28,
                                                                ease: [0.22, 1, 0.36, 1],
                                                            }}
                                                            style={{ originX: 0 }}
                                                            className={`pointer-events-none absolute left-0 right-0 top-1/2 -translate-y-1/2 h-[2px] rounded-full ${
                                                                isLight
                                                                    ? "bg-zinc-700"
                                                                    : "bg-white/85"
                                                            }`}
                                                        />
                                                    </span>
                                                </div>
                                                {task.notes ? (
                                                    <div
                                                        className={`text-xs sm:text-sm truncate mt-0.5 ${
                                                            isLight
                                                                ? "text-zinc-500"
                                                                : "text-white/50"
                                                        }`}
                                                    >
                                                        {task.notes}
                                                    </div>
                                                ) : null}
                                            </div>
                                        </div>
                                        <div
                                            className={`text-xs sm:text-sm font-bold whitespace-nowrap ${
                                                isLight ? "text-sky-600" : "text-sky-300"
                                            }`}
                                        >
                                            Tasks
                                        </div>
                                    </div>
                                )
                            })}
                        </div>
                    )}
                </div>
            </div>

            <AnimatePresence>
                {modal ? (
                    <>
                        <motion.div
                            initial={{ opacity: 0 }}
                            animate={{ opacity: 1 }}
                            exit={{ opacity: 0 }}
                            transition={{ duration: 0.18 }}
                            onClick={() => !submitting && setModal(null)}
                            data-disable-widget-swipe="true"
                            className={`absolute inset-0 z-40 backdrop-blur-sm ${
                                isLight ? "bg-black/25" : "bg-black/50"
                            }`}
                        />
                        <motion.aside
                            initial={{ x: "100%" }}
                            animate={{ x: 0 }}
                            exit={{ x: "100%" }}
                            transition={{ duration: 0.24, ease: [0.22, 1, 0.36, 1] }}
                            data-disable-widget-swipe="true"
                            className={`absolute top-0 right-0 bottom-0 z-50 w-[340px] max-w-[90%] shadow-2xl flex flex-col p-5 ${
                                isLight
                                    ? "bg-white border-l border-black/10 text-zinc-900"
                                    : "bg-neutral-950 border-l border-white/15 text-white"
                            }`}
                        >
                            <div
                                className={`flex items-center justify-between pb-3 border-b shrink-0 ${
                                    isLight ? "border-black/10" : "border-white/10"
                                }`}
                            >
                                <div>
                                    <div className="text-sm font-bold">
                                        {modal.mode === "create" ? "새 일정" : "일정 수정"}
                                    </div>
                                    <div
                                        className={`text-xs ${
                                            isLight ? "text-zinc-500" : "text-white/45"
                                        }`}
                                    >
                                        {modal.startDate}
                                    </div>
                                </div>
                                <button
                                    type="button"
                                    onClick={() => !submitting && setModal(null)}
                                    className={`p-1.5 rounded-lg cursor-pointer ${
                                        isLight
                                            ? "hover:bg-black/5 text-zinc-500"
                                            : "hover:bg-white/10 text-white/60"
                                    }`}
                                >
                                    <IoClose className="w-4 h-4" />
                                </button>
                            </div>

                            <GoogleEventForm
                                form={modal}
                                setForm={setModal}
                                calendars={calendars}
                                writableCalendars={writableCalendars}
                                submitting={submitting}
                                onSubmit={handleSaveModal}
                                onDelete={handleDeleteModal}
                                isLight={isLight}
                            />
                        </motion.aside>
                    </>
                ) : null}
            </AnimatePresence>
        </div>
    )
}
