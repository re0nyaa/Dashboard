import { useCallback, useEffect, useMemo, useRef, useState } from "react"
import { AnimatePresence, motion } from "framer-motion"
import { FaGoogle } from "react-icons/fa6"
import {
    IoAdd,
    IoCheckmark,
    IoCheckmarkCircleOutline,
    IoChevronDown,
    IoDocumentTextOutline,
    IoRefresh,
} from "react-icons/io5"
import { LuPin, LuTrash2 } from "react-icons/lu"
import type { GoogleTaskItem, GoogleTaskListMeta } from "../routes/api.google.tasks"
import { isLightClockAppearance, useClockAppearance } from "./Clock"

type LocalMemoItem = {
    id: string
    kind: "note" | "todo"
    text: string
    done: boolean
    pinned: boolean
    color: string
    createdAt: number
}

const MEMO_STORAGE_KEY = "dashboard.memo.items.v1"
const GT_CACHE_KEY = "dashboard.googleTasks.cache.v1"

type GoogleTasksCache = {
    connected: boolean
    needsReauth: boolean
    lists: GoogleTaskListMeta[]
    activeListId: string
    tasks: GoogleTaskItem[]
    error: string | null
}

let memoryGtCache: GoogleTasksCache | null = null

function loadGoogleTasksCache(): GoogleTasksCache {
    if (memoryGtCache) return memoryGtCache
    if (typeof window !== "undefined") {
        try {
            const raw = localStorage.getItem(GT_CACHE_KEY)
            if (raw) {
                const parsed = JSON.parse(raw) as Partial<GoogleTasksCache>
                if (typeof parsed?.connected === "boolean") {
                    memoryGtCache = {
                        connected: parsed.connected,
                        needsReauth: Boolean(parsed.needsReauth),
                        lists: Array.isArray(parsed.lists) ? parsed.lists : [],
                        activeListId: typeof parsed.activeListId === "string" ? parsed.activeListId : "",
                        tasks: Array.isArray(parsed.tasks) ? parsed.tasks : [],
                        error: typeof parsed.error === "string" ? parsed.error : null,
                    }
                    return memoryGtCache
                }
            }
        } catch {
            // ignore
        }
    }
    return {
        connected: false,
        needsReauth: false,
        lists: [],
        activeListId: "",
        tasks: [],
        error: null,
    }
}

function saveGoogleTasksCache(next: GoogleTasksCache) {
    memoryGtCache = next
    if (typeof window === "undefined") return
    try {
        localStorage.setItem(GT_CACHE_KEY, JSON.stringify(next))
    } catch {
        // ignore
    }
}

const COLOR_PALETTE = [
    { id: "amber", dot: "#F59E0B", bgDark: "bg-amber-400/12 ring-amber-400/25", bgLight: "bg-amber-500/10 ring-amber-500/25" },
    { id: "sky", dot: "#38BDF8", bgDark: "bg-sky-400/12 ring-sky-400/25", bgLight: "bg-sky-500/10 ring-sky-500/25" },
    { id: "emerald", dot: "#34D399", bgDark: "bg-emerald-400/12 ring-emerald-400/25", bgLight: "bg-emerald-500/10 ring-emerald-500/25" },
    { id: "rose", dot: "#FB7185", bgDark: "bg-rose-400/12 ring-rose-400/25", bgLight: "bg-rose-500/10 ring-rose-500/25" },
    { id: "violet", dot: "#A78BFA", bgDark: "bg-violet-400/12 ring-violet-400/25", bgLight: "bg-violet-500/10 ring-violet-500/25" },
]

function loadLocalMemos(): LocalMemoItem[] {
    if (typeof window === "undefined") return []
    try {
        const raw = localStorage.getItem(MEMO_STORAGE_KEY)
        if (!raw) return []
        const parsed = JSON.parse(raw)
        if (Array.isArray(parsed)) return parsed as LocalMemoItem[]
    } catch {
        // ignore storage errors
    }
    return []
}

function saveLocalMemos(items: LocalMemoItem[]) {
    if (typeof window === "undefined") return
    try {
        localStorage.setItem(MEMO_STORAGE_KEY, JSON.stringify(items))
    } catch {
        // ignore storage errors
    }
}

export function MemoWidget() {
    const isLight = isLightClockAppearance(useClockAppearance())
    const [localItems, setLocalItems] = useState<LocalMemoItem[]>(() => loadLocalMemos())
    const [filter, setFilter] = useState<"all" | "todo" | "note">("all")
    const [draftKind, setDraftKind] = useState<"todo" | "note">("todo")
    const [draftText, setDraftText] = useState("")
    const [draftDue, setDraftDue] = useState("")
    const [draftColor, setDraftColor] = useState("amber")

    // Google Tasks 상태 (캐시에서 즉시 복원해 탭 전환 시 깜박임 방지)
    const initialGt = useMemo(() => loadGoogleTasksCache(), [])
    const [gtConnected, setGtConnected] = useState(initialGt.connected)
    const [gtNeedsReauth, setGtNeedsReauth] = useState(initialGt.needsReauth)
    const [gtError, setGtError] = useState<string | null>(initialGt.error)
    const [gtLists, setGtLists] = useState<GoogleTaskListMeta[]>(initialGt.lists)
    const [activeListId, setActiveListId] = useState<string>(initialGt.activeListId)
    const [gtTasks, setGtTasks] = useState<GoogleTaskItem[]>(initialGt.tasks)
    const [gtLoading, setGtLoading] = useState(false)
    const [submitting, setSubmitting] = useState(false)
    const [listPickerOpen, setListPickerOpen] = useState(false)
    const listPickerRef = useRef<HTMLDivElement | null>(null)

    useEffect(() => {
        if (!listPickerOpen) return
        const handleOutside = (e: MouseEvent) => {
            if (listPickerRef.current && !listPickerRef.current.contains(e.target as Node)) {
                setListPickerOpen(false)
            }
        }
        document.addEventListener("mousedown", handleOutside)
        return () => document.removeEventListener("mousedown", handleOutside)
    }, [listPickerOpen])

    useEffect(() => {
        saveGoogleTasksCache({
            connected: gtConnected,
            needsReauth: gtNeedsReauth,
            lists: gtLists,
            activeListId,
            tasks: gtTasks,
            error: gtError,
        })
    }, [gtConnected, gtNeedsReauth, gtLists, activeListId, gtTasks, gtError])

    useEffect(() => {
        saveLocalMemos(localItems)
    }, [localItems])

    const loadGoogleTasks = useCallback(async (listId?: string) => {
        setGtLoading(true)
        try {
            const qs = listId ? `?listId=${encodeURIComponent(listId)}` : ""
            const res = await fetch(`/api/google/tasks${qs}`, { cache: "no-store" })
            const data = (await res.json()) as {
                connected?: boolean
                needsReauth?: boolean
                lists?: GoogleTaskListMeta[]
                activeListId?: string
                tasks?: GoogleTaskItem[]
                error?: string
            }
            if (res.status === 401 || !data.connected) {
                setGtConnected(false)
                setGtNeedsReauth(false)
                setGtLists([])
                setGtTasks([])
                setGtError(null)
                return
            }
            setGtConnected(true)
            setGtNeedsReauth(Boolean(data.needsReauth))
            setGtError(data.error ?? null)
            const nextLists = Array.isArray(data.lists) ? data.lists : []
            setGtLists((prev) =>
                JSON.stringify(prev) === JSON.stringify(nextLists) ? prev : nextLists
            )
            if (data.activeListId) {
                setActiveListId((prev) => (prev === data.activeListId ? prev : data.activeListId!))
            }
            const nextTasks = Array.isArray(data.tasks) ? data.tasks : []
            setGtTasks((prev) =>
                JSON.stringify(prev) === JSON.stringify(nextTasks) ? prev : nextTasks
            )
        } catch {
            setGtError("Google Tasks 동기화에 실패했습니다.")
        } finally {
            setGtLoading(false)
        }
    }, [])

    useEffect(() => {
        void loadGoogleTasks(activeListId || undefined)
        const id = window.setInterval(() => {
            void loadGoogleTasks(activeListId || undefined)
        }, 60_000)
        return () => window.clearInterval(id)
    }, [loadGoogleTasks, activeListId])

    const googleTasksReady = gtConnected && !gtNeedsReauth && !gtError

    const handleAdd = async () => {
        const text = draftText.trim()
        if (!text || submitting) return

        if (draftKind === "todo" && googleTasksReady) {
            setSubmitting(true)
            try {
                const dueIso = draftDue ? `${draftDue}T00:00:00.000Z` : undefined
                const res = await fetch("/api/google/tasks", {
                    method: "POST",
                    headers: { "content-type": "application/json" },
                    body: JSON.stringify({
                        listId: activeListId || "@default",
                        title: text,
                        due: dueIso,
                    }),
                })
                if (res.ok) {
                    const data = (await res.json()) as { task?: GoogleTaskItem }
                    if (data.task) {
                        setGtTasks((prev) => [data.task!, ...prev])
                    } else {
                        void loadGoogleTasks(activeListId || undefined)
                    }
                    setDraftText("")
                    setDraftDue("")
                }
            } finally {
                setSubmitting(false)
            }
            return
        }

        const next: LocalMemoItem = {
            id: `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
            kind: draftKind,
            text,
            done: false,
            pinned: false,
            color: draftColor,
            createdAt: Date.now(),
        }
        setLocalItems((prev) => [next, ...prev])
        setDraftText("")
    }

    const toggleGoogleTask = async (task: GoogleTaskItem) => {
        const nextStatus: "completed" | "needsAction" =
            task.status === "completed" ? "needsAction" : "completed"
        setGtTasks((prev) =>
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
        if (!res.ok) {
            void loadGoogleTasks(activeListId || undefined)
        }
    }

    const deleteGoogleTask = async (task: GoogleTaskItem) => {
        setGtTasks((prev) => prev.filter((t) => t.id !== task.id))
        const res = await fetch("/api/google/tasks", {
            method: "DELETE",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ listId: task.listId, taskId: task.id }),
        })
        if (!res.ok) {
            void loadGoogleTasks(activeListId || undefined)
        }
    }

    const toggleLocalDone = (id: string) => {
        setLocalItems((prev) =>
            prev.map((item) => (item.id === id ? { ...item, done: !item.done } : item))
        )
    }

    const toggleLocalPin = (id: string) => {
        setLocalItems((prev) =>
            prev.map((item) => (item.id === id ? { ...item, pinned: !item.pinned } : item))
        )
    }

    const removeLocalItem = (id: string) => {
        setLocalItems((prev) => prev.filter((item) => item.id !== id))
    }

    const sortedGoogleTasks = useMemo(() => {
        return [...gtTasks].sort((a, b) => {
            if (a.status !== b.status) return a.status === "completed" ? 1 : -1
            if (a.due && b.due) return a.due.localeCompare(b.due)
            if (a.due) return -1
            if (b.due) return 1
            return (b.updated || "").localeCompare(a.updated || "")
        })
    }, [gtTasks])

    const visibleLocalItems = useMemo(() => {
        const filtered = localItems.filter((item) => {
            if (googleTasksReady && item.kind === "todo") return false
            if (filter === "all") return true
            return item.kind === filter
        })
        return [...filtered].sort((a, b) => {
            if (a.pinned !== b.pinned) return a.pinned ? -1 : 1
            if (a.kind === "todo" && b.kind === "todo" && a.done !== b.done) {
                return a.done ? 1 : -1
            }
            return b.createdAt - a.createdAt
        })
    }, [localItems, filter, googleTasksReady])

    const showGoogleTasks = googleTasksReady && (filter === "all" || filter === "todo")

    const todoStats = useMemo(() => {
        if (googleTasksReady) {
            const doneCount = gtTasks.filter((t) => t.status === "completed").length
            return { total: gtTasks.length, done: doneCount }
        }
        const todos = localItems.filter((i) => i.kind === "todo")
        return { total: todos.length, done: todos.filter((i) => i.done).length }
    }, [googleTasksReady, gtTasks, localItems])

    return (
        <div className="w-full h-full bg-transparent overflow-hidden relative">
            <div className="relative h-full w-full max-w-[1440px] mx-auto px-6 sm:px-14 lg:px-20 py-14 sm:py-16 flex flex-col lg:flex-row gap-8 lg:gap-12">
                {/* 좌측 헤더 & 빠른 입력 */}
                <div
                    className="lg:w-[35%] shrink-0 flex flex-col justify-between gap-5"
                    data-disable-widget-swipe="true"
                >
                    <div>
                        <h2
                            className={`mt-1 text-4xl sm:text-5xl font-black tracking-tight ${
                                isLight ? "text-zinc-900" : "text-white"
                            }`}
                        >
                            메모 · 할 일
                        </h2>

                        <div className="mt-3.5 flex flex-wrap items-center gap-2">
                            {!googleTasksReady && (
                                <a
                                    href="/auth/google"
                                    className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-xs font-semibold transition ${
                                        isLight
                                            ? "bg-zinc-900 text-white hover:bg-zinc-800"
                                            : "bg-white text-zinc-950 hover:bg-white/90"
                                    }`}
                                >
                                    <FaGoogle className="text-[11px]" />
                                    {gtNeedsReauth
                                        ? "Google Tasks 권한 갱신"
                                        : "Google Tasks 연동"}
                                </a>
                            )}

                            {todoStats.total > 0 && (
                                <span
                                    className={`inline-flex items-center px-3 py-1.5 rounded-xl text-xs font-semibold ${
                                        isLight
                                            ? "bg-black/[0.06] ring-1 ring-black/10 text-zinc-700"
                                            : "bg-white/[0.08] ring-1 ring-white/10 text-white/75"
                                    }`}
                                >
                                    할 일 {todoStats.done}/{todoStats.total} 완료
                                </span>
                            )}
                        </div>

                        {gtError && (
                            <p className="mt-2.5 text-xs text-amber-400 font-medium">{gtError}</p>
                        )}
                    </div>

                    {/* 빠른 입력 카드 */}
                    <div
                        className={`rounded-3xl p-5 flex flex-col gap-3.5 ${
                            isLight
                                ? "bg-white/75 ring-1 ring-black/10 shadow-sm"
                                : "bg-white/[0.07] ring-1 ring-white/12"
                        }`}
                    >
                        <div className="flex items-center justify-between gap-2">
                            <div
                                className={`inline-flex p-1 rounded-xl ${
                                    isLight ? "bg-black/[0.06]" : "bg-white/[0.08]"
                                }`}
                            >
                                {(
                                    [
                                        {
                                            id: "todo",
                                            label: googleTasksReady ? "Tasks" : "할 일",
                                            Icon: IoCheckmarkCircleOutline,
                                        },
                                        {
                                            id: "note",
                                            label: "메모",
                                            Icon: IoDocumentTextOutline,
                                        },
                                    ] as const
                                ).map(({ id, label, Icon }) => {
                                    const active = draftKind === id
                                    return (
                                        <button
                                            key={id}
                                            type="button"
                                            onClick={() => setDraftKind(id)}
                                            className={`relative px-3 py-1.5 rounded-lg text-xs font-semibold transition-colors flex items-center gap-1.5 ${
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
                                                    layoutId="memo-draft-kind-pill"
                                                    transition={{
                                                        type: "spring",
                                                        stiffness: 420,
                                                        damping: 32,
                                                    }}
                                                    className={`absolute inset-0 rounded-lg ${
                                                        isLight ? "bg-zinc-900" : "bg-white"
                                                    }`}
                                                />
                                            )}
                                            <Icon className="relative z-10 text-sm" />
                                            <span className="relative z-10">{label}</span>
                                        </button>
                                    )
                                })}
                            </div>

                            {draftKind === "note" || !googleTasksReady ? (
                                <div className="flex items-center gap-1.5">
                                    {COLOR_PALETTE.map((c) => (
                                        <button
                                            key={c.id}
                                            type="button"
                                            onClick={() => setDraftColor(c.id)}
                                            aria-label={c.id}
                                            className={`w-5 h-5 rounded-full transition-transform ${
                                                draftColor === c.id
                                                    ? "scale-125 ring-2 ring-offset-1 ring-white/80"
                                                    : "opacity-65 hover:opacity-100"
                                            }`}
                                            style={{ backgroundColor: c.dot }}
                                        />
                                    ))}
                                </div>
                            ) : (
                                <input
                                    type="date"
                                    value={draftDue}
                                    onChange={(e) => setDraftDue(e.target.value)}
                                    className={`px-2.5 py-1 rounded-lg text-xs outline-none ${
                                        isLight
                                            ? "bg-black/[0.06] text-zinc-800"
                                            : "bg-black/30 text-white/85"
                                    }`}
                                    aria-label="마감일"
                                />
                            )}
                        </div>

                        <textarea
                            rows={3}
                            value={draftText}
                            onChange={(e) => setDraftText(e.target.value)}
                            onKeyDown={(e) => {
                                if (e.key === "Enter" && !e.shiftKey) {
                                    e.preventDefault()
                                    void handleAdd()
                                }
                            }}
                            placeholder={
                                draftKind === "todo"
                                    ? googleTasksReady
                                        ? "Google Tasks에 할 일 추가..."
                                        : "할 일을 입력하고 Enter..."
                                    : "빠른 로컬 메모를 입력하세요..."
                            }
                            className={`w-full resize-none rounded-2xl px-4 py-3 text-sm outline-none transition ${
                                isLight
                                    ? "bg-black/[0.04] text-zinc-900 placeholder:text-zinc-400 focus:bg-black/[0.06]"
                                    : "bg-black/25 text-white placeholder:text-white/35 focus:bg-black/35"
                            }`}
                        />

                        <button
                            type="button"
                            onClick={() => void handleAdd()}
                            disabled={!draftText.trim() || submitting}
                            className={`w-full py-2.5 rounded-2xl text-sm font-bold flex items-center justify-center gap-1.5 transition disabled:opacity-40 ${
                                isLight
                                    ? "bg-zinc-900 text-white hover:bg-zinc-800"
                                    : "bg-white text-zinc-950 hover:bg-white/90"
                            }`}
                        >
                            <IoAdd className="text-lg" />
                            {submitting ? "저장 중..." : "추가하기"}
                        </button>
                    </div>
                </div>

                {/* 우측 목록 */}
                <div
                    className="flex-1 min-h-0 flex flex-col gap-4"
                    data-disable-widget-swipe="true"
                >
                    <div className="flex flex-wrap items-center justify-between gap-3">
                        <div
                            className={`inline-flex p-1 rounded-2xl ${
                                isLight
                                    ? "bg-black/[0.06] ring-1 ring-black/10"
                                    : "bg-white/[0.07] ring-1 ring-white/10"
                            }`}
                        >
                            {(
                                [
                                    { id: "all", label: "전체" },
                                    { id: "todo", label: googleTasksReady ? "Tasks" : "할 일" },
                                    { id: "note", label: "메모" },
                                ] as const
                            ).map((tab) => {
                                const active = filter === tab.id
                                return (
                                    <button
                                        key={tab.id}
                                        type="button"
                                        onClick={() => setFilter(tab.id)}
                                        className={`relative px-4 py-1.5 rounded-xl text-xs font-semibold transition-colors ${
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
                                                layoutId="memo-filter-pill"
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

                        {googleTasksReady && gtLists.length > 1 && (
                            <div ref={listPickerRef} className="relative">
                                <button
                                    type="button"
                                    onClick={() => setListPickerOpen((o) => !o)}
                                    className={`px-3.5 py-2 rounded-2xl text-xs font-bold flex items-center gap-2 transition ${
                                        isLight
                                            ? "bg-black/[0.06] ring-1 ring-black/10 text-zinc-800 hover:bg-black/10"
                                            : "bg-white/[0.08] ring-1 ring-white/10 text-white hover:bg-white/14"
                                    }`}
                                >
                                    <span className="truncate max-w-[140px]">
                                        {gtLists.find((l) => l.id === activeListId)?.title ||
                                            "목록 선택"}
                                    </span>
                                    <IoChevronDown
                                        className={`text-sm opacity-65 transition-transform ${
                                            listPickerOpen ? "rotate-180" : ""
                                        }`}
                                    />
                                </button>

                                <AnimatePresence>
                                    {listPickerOpen && (
                                        <motion.div
                                            initial={{ opacity: 0, y: 6, scale: 0.97 }}
                                            animate={{ opacity: 1, y: 0, scale: 1 }}
                                            exit={{ opacity: 0, y: 4, scale: 0.97 }}
                                            transition={{ duration: 0.14 }}
                                            className={`absolute right-0 top-full mt-2 z-30 min-w-[180px] rounded-2xl p-1.5 shadow-2xl backdrop-blur-xl ring-1 space-y-0.5 ${
                                                isLight
                                                    ? "bg-white/95 ring-black/10 text-zinc-900"
                                                    : "bg-zinc-900/95 ring-white/15 text-white"
                                            }`}
                                        >
                                            {gtLists.map((list) => {
                                                const selected = list.id === activeListId
                                                return (
                                                    <button
                                                        key={list.id}
                                                        type="button"
                                                        onClick={() => {
                                                            setActiveListId(list.id)
                                                            setListPickerOpen(false)
                                                        }}
                                                        className={`w-full text-left px-3 py-2 rounded-xl text-xs font-semibold flex items-center justify-between gap-2 transition ${
                                                            selected
                                                                ? isLight
                                                                    ? "bg-zinc-900 text-white"
                                                                    : "bg-white text-zinc-950"
                                                                : isLight
                                                                  ? "hover:bg-black/[0.06]"
                                                                  : "hover:bg-white/[0.09]"
                                                        }`}
                                                    >
                                                        <span className="truncate">
                                                            {list.title}
                                                        </span>
                                                        {selected && (
                                                            <IoCheckmark className="text-sm shrink-0" />
                                                        )}
                                                    </button>
                                                )
                                            })}
                                        </motion.div>
                                    )}
                                </AnimatePresence>
                            </div>
                        )}
                    </div>

                    <div
                        className="flex-1 min-h-0 overflow-y-auto p-1 no-scrollbar"
                        style={{ touchAction: "pan-y" }}
                    >
                        <AnimatePresence mode="wait">
                            <motion.div
                                key={filter}
                                initial={{ opacity: 0, y: 8 }}
                                animate={{ opacity: 1, y: 0 }}
                                exit={{ opacity: 0, y: -6 }}
                                transition={{ duration: 0.16, ease: "easeOut" }}
                                className="space-y-3"
                            >
                        {(!showGoogleTasks || sortedGoogleTasks.length === 0) &&
                        visibleLocalItems.length === 0 ? (
                            <div
                                className={`h-full min-h-[260px] rounded-3xl flex flex-col items-center justify-center gap-2 ${
                                    isLight
                                        ? "bg-black/[0.03] ring-1 ring-black/10 text-zinc-400"
                                        : "bg-white/[0.04] ring-1 ring-white/10 text-white/35"
                                }`}
                            >
                                <IoDocumentTextOutline className="text-4xl opacity-60" />
                                <p className="text-sm font-medium">
                                    등록된 메모나 할 일이 없습니다
                                </p>
                            </div>
                        ) : (
                            <>
                                {showGoogleTasks &&
                                    sortedGoogleTasks.map((task) => {
                                        const done = task.status === "completed"
                                        return (
                                            <motion.div
                                                layout
                                                transition={{
                                                    layout: {
                                                        type: "spring",
                                                        stiffness: 420,
                                                        damping: 34,
                                                    },
                                                }}
                                                key={`gt-${task.id}`}
                                                className={`rounded-2xl px-5 py-4 ring-1 transition-opacity duration-300 flex items-start gap-3.5 ${
                                                    isLight
                                                        ? "bg-white/75 ring-black/10"
                                                        : "bg-white/[0.07] ring-white/12"
                                                } ${done ? "opacity-55" : ""}`}
                                            >
                                                <motion.button
                                                    type="button"
                                                    whileTap={{ scale: 0.82 }}
                                                    onClick={() => void toggleGoogleTask(task)}
                                                    className={`mt-0.5 w-6 h-6 rounded-full shrink-0 flex items-center justify-center transition-colors duration-200 ${
                                                        done
                                                            ? isLight
                                                                ? "bg-zinc-900 text-white"
                                                                : "bg-white text-zinc-950"
                                                            : isLight
                                                              ? "ring-2 ring-zinc-400 hover:ring-zinc-700"
                                                              : "ring-2 ring-white/40 hover:ring-white"
                                                    }`}
                                                    aria-label="완료 토글"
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
                                                </motion.button>

                                                <div className="flex-1 min-w-0">
                                                    <p
                                                        className={`text-base font-medium break-words leading-relaxed ${
                                                            isLight ? "text-zinc-900" : "text-white"
                                                        }`}
                                                    >
                                                        <span className="relative inline-block max-w-full">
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
                                                                className={`pointer-events-none absolute left-0 right-0 top-1/2 -translate-y-1/2 h-[1.8px] rounded-full ${
                                                                    isLight
                                                                        ? "bg-zinc-700"
                                                                        : "bg-white/85"
                                                                }`}
                                                            />
                                                        </span>
                                                    </p>
                                                    {task.notes && (
                                                        <p
                                                            className={`mt-0.5 text-xs whitespace-pre-wrap ${
                                                                isLight
                                                                    ? "text-zinc-600"
                                                                    : "text-white/60"
                                                            }`}
                                                        >
                                                            {task.notes}
                                                        </p>
                                                    )}
                                                    <div
                                                        className={`mt-1.5 text-[11px] font-medium flex items-center gap-1.5 ${
                                                            isLight
                                                                ? "text-zinc-500"
                                                                : "text-white/45"
                                                        }`}
                                                    >
                                                        <FaGoogle className="text-[10px]" />
                                                        <span>Google Tasks</span>
                                                        {task.due && (
                                                            <span>
                                                                · 마감 {task.due.slice(0, 10)}
                                                            </span>
                                                        )}
                                                    </div>
                                                </div>

                                                <button
                                                    type="button"
                                                    onClick={() => void deleteGoogleTask(task)}
                                                    className={`p-2 rounded-xl transition shrink-0 ${
                                                        isLight
                                                            ? "text-zinc-400 hover:text-rose-600 hover:bg-rose-500/10"
                                                            : "text-white/35 hover:text-rose-400 hover:bg-rose-400/10"
                                                    }`}
                                                    aria-label="삭제"
                                                >
                                                    <LuTrash2 className="w-[17px] h-[17px]" />
                                                </button>
                                            </motion.div>
                                        )
                                    })}

                                {visibleLocalItems.map((item) => {
                                    const palette =
                                        COLOR_PALETTE.find((c) => c.id === item.color) ||
                                        COLOR_PALETTE[0]
                                    return (
                                        <motion.div
                                            layout
                                            transition={{
                                                layout: {
                                                    type: "spring",
                                                    stiffness: 420,
                                                    damping: 34,
                                                },
                                            }}
                                            key={item.id}
                                            className={`rounded-2xl px-5 py-4 ring-1 transition-opacity duration-300 flex items-start gap-3.5 ${
                                                isLight ? palette.bgLight : palette.bgDark
                                            } ${item.done ? "opacity-55" : ""}`}
                                        >
                                            {item.kind === "todo" ? (
                                                <motion.button
                                                    type="button"
                                                    whileTap={{ scale: 0.82 }}
                                                    onClick={() => toggleLocalDone(item.id)}
                                                    className={`mt-0.5 w-6 h-6 rounded-full shrink-0 flex items-center justify-center transition-colors duration-200 ${
                                                        item.done
                                                            ? isLight
                                                                ? "bg-zinc-900 text-white"
                                                                : "bg-white text-zinc-950"
                                                            : isLight
                                                              ? "ring-2 ring-zinc-400 hover:ring-zinc-700"
                                                              : "ring-2 ring-white/40 hover:ring-white"
                                                    }`}
                                                    aria-label="완료 토글"
                                                >
                                                    <motion.span
                                                        initial={false}
                                                        animate={{
                                                            scale: item.done ? 1 : 0,
                                                            opacity: item.done ? 1 : 0,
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
                                                </motion.button>
                                            ) : (
                                                <span
                                                    className="mt-2 w-2.5 h-2.5 rounded-full shrink-0"
                                                    style={{ backgroundColor: palette.dot }}
                                                />
                                            )}

                                            <div className="flex-1 min-w-0">
                                                <p
                                                    className={`text-base font-medium whitespace-pre-wrap break-words leading-relaxed ${
                                                        isLight ? "text-zinc-900" : "text-white"
                                                    }`}
                                                >
                                                    <span className="relative inline-block max-w-full">
                                                        {item.text}
                                                        {item.kind === "todo" && (
                                                            <motion.span
                                                                initial={false}
                                                                animate={{
                                                                    scaleX: item.done ? 1 : 0,
                                                                    opacity: item.done ? 0.85 : 0,
                                                                }}
                                                                transition={{
                                                                    duration: 0.28,
                                                                    ease: [0.22, 1, 0.36, 1],
                                                                }}
                                                                style={{ originX: 0 }}
                                                                className={`pointer-events-none absolute left-0 right-0 top-1/2 -translate-y-1/2 h-[1.8px] rounded-full ${
                                                                    isLight
                                                                        ? "bg-zinc-700"
                                                                        : "bg-white/85"
                                                                }`}
                                                            />
                                                        )}
                                                    </span>
                                                </p>
                                                <div
                                                    className={`mt-1.5 text-[11px] font-medium ${
                                                        isLight
                                                            ? "text-zinc-500"
                                                            : "text-white/45"
                                                    }`}
                                                >
                                                    {item.kind === "todo" ? "로컬 할 일" : "메모"} ·{" "}
                                                    {new Intl.DateTimeFormat("ko-KR", {
                                                        month: "short",
                                                        day: "numeric",
                                                        hour: "2-digit",
                                                        minute: "2-digit",
                                                    }).format(new Date(item.createdAt))}
                                                </div>
                                            </div>

                                            <div className="flex items-center gap-1 shrink-0">
                                                <button
                                                    type="button"
                                                    onClick={() => toggleLocalPin(item.id)}
                                                    className={`p-2 rounded-xl transition ${
                                                        item.pinned
                                                            ? isLight
                                                                ? "text-zinc-900 bg-black/10"
                                                                : "text-white bg-white/15"
                                                            : isLight
                                                              ? "text-zinc-400 hover:text-zinc-700 hover:bg-black/5"
                                                              : "text-white/35 hover:text-white hover:bg-white/10"
                                                    }`}
                                                    aria-label="고정"
                                                >
                                                    <LuPin
                                                        className={`w-[17px] h-[17px] ${
                                                            item.pinned ? "fill-current" : ""
                                                        }`}
                                                    />
                                                </button>
                                                <button
                                                    type="button"
                                                    onClick={() => removeLocalItem(item.id)}
                                                    className={`p-2 rounded-xl transition ${
                                                        isLight
                                                            ? "text-zinc-400 hover:text-rose-600 hover:bg-rose-500/10"
                                                            : "text-white/35 hover:text-rose-400 hover:bg-rose-400/10"
                                                    }`}
                                                    aria-label="삭제"
                                                >
                                                    <LuTrash2 className="w-[17px] h-[17px]" />
                                                </button>
                                            </div>
                                        </motion.div>
                                    )
                                })}
                            </>
                        )}
                            </motion.div>
                        </AnimatePresence>
                    </div>
                </div>
            </div>
        </div>
    )
}
