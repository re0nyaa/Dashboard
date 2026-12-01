const MB_BASE = "https://musicbrainz.org/ws/2"
const MB_HEADERS = {
    "User-Agent": "DashboardApp/1.0 (https://github.com/local)",
    Accept: "application/json",
}

const CREDITS_CACHE_TTL_MS = 24 * 60 * 60 * 1000
const creditsCache = new Map<string, { expiresAt: number; payload: MusicCreditsPayload }>()

export type MusicCreditItem = {
    role: string
    names: string[]
}

export type MusicCreditsPayload = {
    mbid?: string
    title?: string
    artist?: string
    releaseDate?: string
    credits: MusicCreditItem[]
}

let mbQueue: Promise<void> = Promise.resolve()
let lastMbCallMs = 0

function scheduleMbFetch(
    url: string,
    clientSignal?: AbortSignal,
    timeoutMs = 10000
): Promise<Response> {
    const run = async () => {
        if (clientSignal?.aborted) {
            throw new DOMException("Aborted", "AbortError")
        }
        const waitMs = Math.max(0, 1050 - (Date.now() - lastMbCallMs))
        if (waitMs > 0) {
            await new Promise<void>((resolve, reject) => {
                const t = setTimeout(resolve, waitMs)
                clientSignal?.addEventListener(
                    "abort",
                    () => {
                        clearTimeout(t)
                        reject(new DOMException("Aborted", "AbortError"))
                    },
                    { once: true }
                )
            })
        }
        lastMbCallMs = Date.now()
        const controller = new AbortController()
        const onClientAbort = () => controller.abort()
        clientSignal?.addEventListener("abort", onClientAbort, { once: true })
        const timer = setTimeout(() => controller.abort(), timeoutMs)
        try {
            const res = await fetch(url, { headers: MB_HEADERS, signal: controller.signal })
            if (res.status === 503 || res.status === 429) {
                await new Promise<void>((r) => setTimeout(r, 1100))
                lastMbCallMs = Date.now()
                return await fetch(url, { headers: MB_HEADERS, signal: controller.signal })
            }
            return res
        } finally {
            clearTimeout(timer)
            clientSignal?.removeEventListener("abort", onClientAbort)
        }
    }
    const next = mbQueue.then(run, run)
    mbQueue = next.then(
        () => undefined,
        () => undefined
    )
    return next
}

function cleanTitle(title: string): string {
    return title
        .replace(
            /\s*[\(\[]\s*(?:feat\.|ft\.|with|remaster|live|ver\.|version|inst|instrumental)[^\)\]]*[\)\]]/gi,
            ""
        )
        .replace(/\s*-\s*(?:remaster|live|single|radio edit|acoustic).*$/gi, "")
        .trim()
}

function escapeLucene(s: string): string {
    return s.replace(/([+\-&|!(){}[\]^"~*?:\\/])/g, "\\$1")
}

const ROLE_LABEL_MAP: Record<string, string> = {
    composer: "작곡",
    lyricist: "작사",
    writer: "작사·작곡",
    librettist: "작사",
    arranger: "편곡",
    orchestrator: "오케스트레이션",
    producer: "프로듀서",
    "co-producer": "공동 프로듀서",
    "executive producer": "총괄 프로듀서",
    mix: "믹싱",
    "recording engineer": "레코딩",
    recording: "레코딩",
    engineer: "엔지니어",
    mastering: "마스터링",
    programming: "프로그래밍",
    vocal: "보컬",
    instrument: "연주",
    performer: "퍼포먼스",
    conductor: "지휘",
    remixer: "리믹스",
    editor: "편집",
    "instrument arranger": "악기 편곡",
    "instrument technician": "악기 테크니션",
    misc: "기타",
}

function mapRoleLabel(rawType: string): string {
    const key = rawType.trim().toLowerCase()
    return ROLE_LABEL_MAP[key] ?? rawType
}

const ROLE_PRIORITY = [
    "아티스트",
    "작사·작곡",
    "작사",
    "작곡",
    "편곡",
    "프로듀서",
    "공동 프로듀서",
    "총괄 프로듀서",
    "보컬",
    "연주",
    "프로그래밍",
    "레코딩",
    "믹싱",
    "마스터링",
    "엔지니어",
    "레이블",
]

type MbRelation = {
    type?: string
    "target-type"?: string
    artist?: { name?: string }
    work?: {
        relations?: MbRelation[]
    }
}

type MbRecordingDetail = {
    id?: string
    title?: string
    length?: number
    "first-release-date"?: string
    "artist-credit"?: Array<{ name?: string; artist?: { name?: string } }>
    releases?: Array<{
        date?: string
        "label-info"?: Array<{ label?: { name?: string } }>
    }>
    relations?: MbRelation[]
}

export async function loader({ request }: { request: Request }) {
    const url = new URL(request.url)
    const title = url.searchParams.get("title")?.trim() ?? ""
    const artist = url.searchParams.get("artist")?.trim() ?? ""
    const isrc = url.searchParams.get("isrc")?.trim() ?? ""
    const album = url.searchParams.get("album")?.trim() ?? ""
    const durationMs = Number(url.searchParams.get("duration") ?? "0")

    if (!title && !isrc) {
        return Response.json({ credits: [] } satisfies MusicCreditsPayload)
    }

    const primaryArtist = artist.split(",")[0]?.trim() ?? ""
    const cleanedTitle = cleanTitle(title)
    const cleanedAlbum = album && album !== "-" ? cleanTitle(album) : ""
    const cacheKey = `v3::${isrc}::${cleanedTitle.toLowerCase()}::${primaryArtist.toLowerCase()}::${cleanedAlbum.toLowerCase()}::${Math.round(durationMs / 1000)}`
    const cached = creditsCache.get(cacheKey)
    if (cached && cached.expiresAt > Date.now()) {
        return Response.json(cached.payload, {
            headers: { "cache-control": "public, max-age=86400" },
        })
    }

    let detail: MbRecordingDetail | undefined

    // 1) ISRC 직접 조회 (가장 정확, 1회 요청으로 완료)
    if (isrc) {
        try {
            const isrcRes = await scheduleMbFetch(
                `${MB_BASE}/isrc/${encodeURIComponent(isrc)}?inc=artist-rels+work-rels+work-level-rels+artist-credits+releases&fmt=json`,
                request.signal
            )
            if (isrcRes.ok) {
                const isrcJson = (await isrcRes.json()) as { recordings?: MbRecordingDetail[] }
                const recs = Array.isArray(isrcJson.recordings) ? isrcJson.recordings : []
                if (recs.length > 0) {
                    recs.sort((a, b) => {
                        const relDiff = (b.relations?.length ?? 0) - (a.relations?.length ?? 0)
                        if (relDiff !== 0) return relDiff
                        return (a.id ?? "").localeCompare(b.id ?? "")
                    })
                    detail = recs[0]
                }
            }
        } catch {
            // fallback to search
        }
    }

    // 2) ISRC 미매칭 시 통합 Lucene 검색 (제목+아티스트 OR 제목+앨범을 1회 요청으로 처리)
    if (!detail && cleanedTitle) {
        const queries: Array<{ q: string; strictArtistOrRelease: boolean }> = []
        const orClauses: string[] = []
        if (primaryArtist) {
            orClauses.push(
                `(recording:"${escapeLucene(cleanedTitle)}" AND artist:"${escapeLucene(primaryArtist)}")`
            )
        }
        if (cleanedAlbum) {
            orClauses.push(
                `(recording:"${escapeLucene(cleanedTitle)}" AND release:"${escapeLucene(cleanedAlbum)}")`
            )
        }
        if (orClauses.length > 0) {
            queries.push({ q: orClauses.join(" OR "), strictArtistOrRelease: false })
        } else {
            queries.push({
                q: `recording:"${escapeLucene(cleanedTitle)}"`,
                strictArtistOrRelease: true,
            })
        }

        type MbSearchRec = {
            id?: string
            title?: string
            length?: number
            score?: number
            "artist-credit"?: Array<{ name?: string; artist?: { name?: string } }>
            releases?: Array<{ title?: string }>
        }

        let pickedId: string | undefined
        for (const { q, strictArtistOrRelease } of queries) {
            try {
                const res = await scheduleMbFetch(
                    `${MB_BASE}/recording?query=${encodeURIComponent(q)}&fmt=json&limit=10`,
                    request.signal
                )
                if (!res.ok) continue
                const json = (await res.json()) as { recordings?: MbSearchRec[] }
                const list = Array.isArray(json.recordings) ? json.recordings : []
                if (list.length === 0) continue

                const filtered = strictArtistOrRelease
                    ? list.filter((rec) => {
                          const recArtist = (rec["artist-credit"] ?? [])
                              .map((c) => `${c.name ?? ""} ${c.artist?.name ?? ""}`)
                              .join(" ")
                              .toLowerCase()
                          const artistOk =
                              primaryArtist && recArtist.includes(primaryArtist.toLowerCase())
                          const releaseOk =
                              cleanedAlbum &&
                              (rec.releases ?? []).some((r) =>
                                  (r.title ?? "").toLowerCase().includes(cleanedAlbum.toLowerCase())
                              )
                          const durationOk =
                              durationMs > 0 &&
                              rec.length !== undefined &&
                              Math.abs(rec.length - durationMs) <= 4000
                          return Boolean(artistOk || releaseOk || durationOk)
                      })
                    : list

                if (filtered.length === 0) continue

                const ranked = [...filtered].sort((a, b) => {
                    const aArtist = (a["artist-credit"] ?? [])
                        .map((c) => `${c.name ?? ""} ${c.artist?.name ?? ""}`)
                        .join(" ")
                        .toLowerCase()
                    const bArtist = (b["artist-credit"] ?? [])
                        .map((c) => `${c.name ?? ""} ${c.artist?.name ?? ""}`)
                        .join(" ")
                        .toLowerCase()
                    const aMatch =
                        primaryArtist && aArtist.includes(primaryArtist.toLowerCase()) ? 0 : 1
                    const bMatch =
                        primaryArtist && bArtist.includes(primaryArtist.toLowerCase()) ? 0 : 1
                    if (aMatch !== bMatch) return aMatch - bMatch

                    if (durationMs > 0) {
                        const aDiff = a.length ? Math.abs(a.length - durationMs) : 999999
                        const bDiff = b.length ? Math.abs(b.length - durationMs) : 999999
                        if (Math.abs(aDiff - bDiff) > 3000) return aDiff - bDiff
                    }
                    const scoreDiff = (b.score ?? 0) - (a.score ?? 0)
                    if (scoreDiff !== 0) return scoreDiff
                    return (a.id ?? "").localeCompare(b.id ?? "")
                })

                pickedId = ranked[0]?.id
                if (pickedId) break
            } catch {
                // try next query
            }
        }

        // 통합 검색 실패 시에만 아티스트 별칭(arid) → 녹음 1회 폴백
        if (!pickedId && primaryArtist) {
            try {
                const aRes = await scheduleMbFetch(
                    `${MB_BASE}/artist?query=${encodeURIComponent(`alias:"${escapeLucene(primaryArtist)}" OR artist:"${escapeLucene(primaryArtist)}"`)}&fmt=json&limit=2`,
                    request.signal
                )
                if (aRes.ok) {
                    const aJson = (await aRes.json()) as {
                        artists?: Array<{ id?: string }>
                    }
                    const arid = aJson.artists?.[0]?.id
                    if (arid) {
                        const rRes = await scheduleMbFetch(
                            `${MB_BASE}/recording?query=${encodeURIComponent(`recording:"${escapeLucene(cleanedTitle)}" AND arid:${arid}`)}&fmt=json&limit=5`,
                            request.signal
                        )
                        if (rRes.ok) {
                            const rJson = (await rRes.json()) as { recordings?: MbSearchRec[] }
                            pickedId = rJson.recordings?.[0]?.id
                        }
                    }
                }
            } catch {
                // ignore
            }
        }

        if (pickedId) {
            try {
                const detailRes = await scheduleMbFetch(
                    `${MB_BASE}/recording/${pickedId}?inc=artist-rels+work-rels+work-level-rels+artist-credits+releases&fmt=json`,
                    request.signal
                )
                if (detailRes.ok) {
                    detail = (await detailRes.json()) as MbRecordingDetail
                }
            } catch {
                // ignore
            }
        }
    }

    if (!detail) {
        const fallbackCredits: MusicCreditItem[] = []
        if (artist) fallbackCredits.push({ role: "아티스트", names: [artist] })
        if (album) fallbackCredits.push({ role: "앨범", names: [album] })
        return Response.json(
            { credits: fallbackCredits } satisfies MusicCreditsPayload,
            { headers: { "cache-control": "no-store" } }
        )
    }

    const roleMap = new Map<string, Set<string>>()
    const addCredit = (rawRole: string | undefined, name: string | undefined) => {
        const cleanName = (name ?? "").trim()
        if (!rawRole || !cleanName) return
        const label = mapRoleLabel(rawRole)
        let set = roleMap.get(label)
        if (!set) {
            set = new Set<string>()
            roleMap.set(label, set)
        }
        set.add(cleanName)
    }

    const artistCreditNames = (detail["artist-credit"] ?? [])
        .map((c) => (c.name ?? c.artist?.name ?? "").trim())
        .filter(Boolean)
    for (const n of artistCreditNames) {
        addCredit("아티스트", n)
    }

    for (const rel of detail.relations ?? []) {
        if (rel["target-type"] === "artist" && rel.artist?.name) {
            addCredit(rel.type, rel.artist.name)
        } else if (rel["target-type"] === "work" && rel.work?.relations) {
            for (const wRel of rel.work.relations) {
                if (wRel["target-type"] === "artist" && wRel.artist?.name) {
                    addCredit(wRel.type, wRel.artist.name)
                }
            }
        }
    }

    // Recording에 관계가 전혀 없을 때만 Work 검색으로 작사/작곡 보완 (속도 우선)
    const hasWorkCredits =
        roleMap.has("작곡") || roleMap.has("작사") || roleMap.has("작사·작곡")
    const workArtist = artistCreditNames[0] || primaryArtist
    if (!hasWorkCredits && (detail.relations?.length ?? 0) === 0 && cleanedTitle) {
        try {
            const wq = workArtist
                ? `work:"${escapeLucene(cleanedTitle)}" AND artist:"${escapeLucene(workArtist)}"`
                : `work:"${escapeLucene(cleanedTitle)}"`
            const wRes = await scheduleMbFetch(
                `${MB_BASE}/work?query=${encodeURIComponent(wq)}&fmt=json&limit=3`,
                request.signal
            )
            if (wRes.ok) {
                const wJson = (await wRes.json()) as {
                    works?: Array<{ relations?: MbRelation[] }>
                }
                const firstWork = wJson.works?.[0]
                for (const wRel of firstWork?.relations ?? []) {
                    if (wRel["target-type"] === "artist" && wRel.artist?.name) {
                        addCredit(wRel.type, wRel.artist.name)
                    }
                }
            }
        } catch {
            // ignore
        }
    }

    for (const rel of detail.releases ?? []) {
        for (const li of rel["label-info"] ?? []) {
            if (li.label?.name) {
                addCredit("레이블", li.label.name)
            }
        }
    }

    const credits: MusicCreditItem[] = Array.from(roleMap.entries())
        .map(([role, names]) => ({ role, names: Array.from(names) }))
        .sort((a, b) => {
            const ia = ROLE_PRIORITY.indexOf(a.role)
            const ib = ROLE_PRIORITY.indexOf(b.role)
            if (ia !== -1 && ib !== -1) return ia - ib
            if (ia !== -1) return -1
            if (ib !== -1) return 1
            return a.role.localeCompare(b.role, "ko")
        })

    const releaseDate =
        detail["first-release-date"] ||
        (detail.releases ?? [])
            .map((r) => r.date)
            .filter((d): d is string => Boolean(d))
            .sort()[0]

    const payload: MusicCreditsPayload = {
        mbid: detail.id,
        title: detail.title,
        artist: artistCreditNames.join(", "),
        releaseDate,
        credits,
    }

    creditsCache.set(cacheKey, {
        expiresAt: Date.now() + CREDITS_CACHE_TTL_MS,
        payload,
    })

    return Response.json(payload, {
        headers: { "cache-control": "public, max-age=86400" },
    })
}
