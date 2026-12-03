import { getValidGoogleSession, googleTasksFetch } from "../utils/googleAuth.server"

export type GoogleTaskListMeta = {
    id: string
    title: string
}

export type GoogleTaskItem = {
    id: string
    listId: string
    title: string
    notes?: string
    status: "needsAction" | "completed"
    due?: string
    updated?: string
}

function buildJsonResponse(body: unknown, status: number, setCookies: string[]) {
    const headers = new Headers({
        "content-type": "application/json; charset=utf-8",
        "cache-control": "no-store",
    })
    for (const c of setCookies) {
        headers.append("Set-Cookie", c)
    }
    return new Response(JSON.stringify(body), { status, headers })
}

export async function loader({ request }: { request: Request }) {
    const session = await getValidGoogleSession(request)
    if (!session) {
        return buildJsonResponse(
            { connected: false, needsReauth: false, lists: [], tasks: [] },
            401,
            []
        )
    }

    const url = new URL(request.url)
    const requestedListId = url.searchParams.get("listId") || ""

    try {
        const listsRes = await googleTasksFetch(session.accessToken, "/users/@me/lists?maxResults=20")
        if (listsRes.status === 401 || listsRes.status === 403) {
            const errText = await listsRes.text().catch(() => "")
            const apiDisabled = errText.includes("SERVICE_DISABLED") || errText.includes("has not been used")
            return buildJsonResponse(
                {
                    connected: true,
                    needsReauth: !apiDisabled,
                    apiDisabled,
                    lists: [],
                    tasks: [],
                    error: apiDisabled
                        ? "Google Cloud Console에서 Google Tasks API를 활성화하세요."
                        : "Google Tasks 권한이 필요합니다. 다시 로그인해주세요.",
                },
                200,
                session.setCookies
            )
        }
        if (!listsRes.ok) {
            return buildJsonResponse(
                { connected: true, needsReauth: false, lists: [], tasks: [], error: `Tasks 목록 조회 실패 (${listsRes.status})` },
                502,
                session.setCookies
            )
        }

        const listsJson = (await listsRes.json()) as { items?: any[] }
        const lists: GoogleTaskListMeta[] = (listsJson.items ?? [])
            .filter((l) => l?.id && l?.title)
            .map((l) => ({ id: String(l.id), title: String(l.title) }))

        const targetListId =
            (requestedListId && lists.some((l) => l.id === requestedListId)
                ? requestedListId
                : lists[0]?.id) || "@default"

        const tasksRes = await googleTasksFetch(
            session.accessToken,
            `/lists/${encodeURIComponent(targetListId)}/tasks?showCompleted=true&showHidden=true&maxResults=100`
        )
        if (!tasksRes.ok) {
            return buildJsonResponse(
                { connected: true, needsReauth: false, lists, activeListId: targetListId, tasks: [] },
                200,
                session.setCookies
            )
        }

        const tasksJson = (await tasksRes.json()) as { items?: any[] }
        const tasks: GoogleTaskItem[] = (tasksJson.items ?? [])
            .filter((t) => t?.id && !t.deleted)
            .map((t) => ({
                id: String(t.id),
                listId: targetListId,
                title: String(t.title || "(제목 없음)"),
                notes: typeof t.notes === "string" ? t.notes : undefined,
                status: t.status === "completed" ? "completed" : "needsAction",
                due: typeof t.due === "string" ? t.due : undefined,
                updated: typeof t.updated === "string" ? t.updated : undefined,
            }))

        return buildJsonResponse(
            {
                connected: true,
                needsReauth: false,
                lists,
                activeListId: targetListId,
                tasks,
            },
            200,
            session.setCookies
        )
    } catch {
        return buildJsonResponse(
            { connected: true, needsReauth: false, lists: [], tasks: [], error: "Google Tasks 조회 중 오류가 발생했습니다." },
            500,
            session.setCookies
        )
    }
}

export async function action({ request }: { request: Request }) {
    const session = await getValidGoogleSession(request)
    if (!session) {
        return buildJsonResponse({ error: "Google 로그인이 필요합니다." }, 401, [])
    }

    const method = request.method.toUpperCase()
    try {
        if (method === "POST") {
            const body = (await request.json()) as {
                listId?: string
                title?: string
                notes?: string
                due?: string
            }
            const listId = body.listId || "@default"
            const title = (body.title || "").trim()
            if (!title) {
                return buildJsonResponse({ error: "할 일 제목을 입력하세요." }, 400, session.setCookies)
            }
            const payload: Record<string, unknown> = { title }
            if (body.notes?.trim()) payload.notes = body.notes.trim()
            if (body.due) payload.due = body.due

            const res = await googleTasksFetch(
                session.accessToken,
                `/lists/${encodeURIComponent(listId)}/tasks`,
                { method: "POST", body: JSON.stringify(payload) }
            )
            if (!res.ok) {
                return buildJsonResponse({ error: `할 일 추가 실패 (${res.status})` }, res.status, session.setCookies)
            }
            const created = (await res.json()) as any
            const task: GoogleTaskItem = {
                id: String(created.id),
                listId,
                title: String(created.title || title),
                notes: typeof created.notes === "string" ? created.notes : undefined,
                status: created.status === "completed" ? "completed" : "needsAction",
                due: typeof created.due === "string" ? created.due : undefined,
                updated: typeof created.updated === "string" ? created.updated : undefined,
            }
            return buildJsonResponse({ task }, 200, session.setCookies)
        }

        if (method === "PATCH") {
            const body = (await request.json()) as {
                listId?: string
                taskId?: string
                status?: "needsAction" | "completed"
                title?: string
                notes?: string
            }
            const listId = body.listId || "@default"
            if (!body.taskId) {
                return buildJsonResponse({ error: "taskId가 필요합니다." }, 400, session.setCookies)
            }
            const payload: Record<string, unknown> = {}
            if (body.status) {
                payload.status = body.status
                if (body.status === "needsAction") payload.completed = null
            }
            if (typeof body.title === "string") payload.title = body.title
            if (typeof body.notes === "string") payload.notes = body.notes

            const res = await googleTasksFetch(
                session.accessToken,
                `/lists/${encodeURIComponent(listId)}/tasks/${encodeURIComponent(body.taskId)}`,
                { method: "PATCH", body: JSON.stringify(payload) }
            )
            if (!res.ok) {
                return buildJsonResponse({ error: `할 일 수정 실패 (${res.status})` }, res.status, session.setCookies)
            }
            const updated = (await res.json()) as any
            return buildJsonResponse({ task: updated }, 200, session.setCookies)
        }

        if (method === "DELETE") {
            const body = (await request.json()) as { listId?: string; taskId?: string }
            const listId = body.listId || "@default"
            if (!body.taskId) {
                return buildJsonResponse({ error: "taskId가 필요합니다." }, 400, session.setCookies)
            }
            const res = await googleTasksFetch(
                session.accessToken,
                `/lists/${encodeURIComponent(listId)}/tasks/${encodeURIComponent(body.taskId)}`,
                { method: "DELETE" }
            )
            if (!res.ok && res.status !== 204) {
                return buildJsonResponse({ error: `할 일 삭제 실패 (${res.status})` }, res.status, session.setCookies)
            }
            return buildJsonResponse({ ok: true }, 200, session.setCookies)
        }

        return buildJsonResponse({ error: "Method not allowed" }, 405, session.setCookies)
    } catch {
        return buildJsonResponse({ error: "Google Tasks 처리 중 오류가 발생했습니다." }, 500, session.setCookies)
    }
}
