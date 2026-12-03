export type ScheduleItem = {
    id?: string
    calendarId?: string
    title: string
    start: string
    end?: string
    allDay?: boolean
    description?: string
    location?: string
    attendees?: string[]
    hangoutLink?: string
    sourceId?: string
    color?: string
    source?: "google"
}

export type GoogleCalendarMeta = {
    id: string
    summary: string
    primary?: boolean
    backgroundColor: string
    accessRole: string
}

export type GoogleAuthStatus = {
    connected: boolean
    user: {
        email: string
        name?: string
        picture?: string
    } | null
}

export type GoogleEventInput = {
    calendarId?: string
    eventId?: string
    title: string
    startDate: string
    endDate?: string
    startTime?: string
    endTime?: string
    allDay?: boolean
    description?: string
    location?: string
    attendees?: string[]
    addGoogleMeet?: boolean
    recurrence?: "" | "DAILY" | "WEEKLY" | "MONTHLY" | "YEARLY"
    reminderMinutes?: number | null
}

export async function fetchGoogleAuthStatus(): Promise<GoogleAuthStatus> {
    try {
        const res = await fetch("/api/google/auth", { cache: "no-store" })
        if (!res.ok) return { connected: false, user: null }
        return (await res.json()) as GoogleAuthStatus
    } catch {
        return { connected: false, user: null }
    }
}

export async function logoutGoogle(): Promise<void> {
    await fetch("/api/google/auth", { method: "DELETE" })
}

export async function fetchGoogleCalendarData(options?: {
    timeMin?: string
    timeMax?: string
}): Promise<{
    connected: boolean
    calendars: GoogleCalendarMeta[]
    events: ScheduleItem[]
}> {
    try {
        const url = new URL("/api/google/events", window.location.origin)
        if (options?.timeMin) url.searchParams.set("timeMin", options.timeMin)
        if (options?.timeMax) url.searchParams.set("timeMax", options.timeMax)
        const res = await fetch(url.toString(), { cache: "no-store" })
        if (!res.ok) return { connected: false, calendars: [], events: [] }
        return (await res.json()) as {
            connected: boolean
            calendars: GoogleCalendarMeta[]
            events: ScheduleItem[]
        }
    } catch {
        return { connected: false, calendars: [], events: [] }
    }
}

export async function createGoogleEvent(input: GoogleEventInput): Promise<void> {
    const res = await fetch("/api/google/events", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(input),
    })
    if (!res.ok) {
        const data = await res.json().catch(() => ({}))
        throw new Error(data.error || "일정 생성에 실패했습니다.")
    }
}

export async function updateGoogleEvent(input: GoogleEventInput): Promise<void> {
    const res = await fetch("/api/google/events", {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(input),
    })
    if (!res.ok) {
        const data = await res.json().catch(() => ({}))
        throw new Error(data.error || "일정 수정에 실패했습니다.")
    }
}

export async function deleteGoogleEvent(calendarId: string, eventId: string): Promise<void> {
    const res = await fetch("/api/google/events", {
        method: "DELETE",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ calendarId, eventId }),
    })
    if (!res.ok) {
        const data = await res.json().catch(() => ({}))
        throw new Error(data.error || "일정 삭제에 실패했습니다.")
    }
}
