import { GoogleGenAI, Type } from "@google/genai"

const TRANSLATE_CACHE_TTL_MS = 24 * 60 * 60 * 1000
const translateCache = new Map<string, { expiresAt: number; translations: string[] }>()

function isMostlyKorean(lines: string[]): boolean {
    const joined = lines.join("")
    const letters = joined.replace(/[\s\d\p{P}\p{S}♪]/gu, "")
    if (!letters) return true
    const ko = letters.match(/[가-힣]/g)?.length ?? 0
    return ko / letters.length >= 0.45
}

export async function action({ request }: { request: Request }) {
    if (request.method !== "POST") {
        return new Response("Method Not Allowed", { status: 405 })
    }

    const apiKey = process.env.GEMINI_API_KEY?.trim()
    if (!apiKey) {
        return Response.json({ error: "Missing GEMINI_API_KEY" }, { status: 500 })
    }

    let body: { trackKey?: string; title?: string; artist?: string; lines?: unknown }
    try {
        body = (await request.json()) as typeof body
    } catch {
        return Response.json({ error: "Invalid JSON body" }, { status: 400 })
    }

    const lines = Array.isArray(body.lines)
        ? body.lines.map((l) => (typeof l === "string" ? l.trim() : ""))
        : []

    if (lines.length === 0) {
        return Response.json({ translations: [], skipped: true })
    }

    if (isMostlyKorean(lines)) {
        return Response.json({ translations: lines.map(() => ""), skipped: true })
    }

    const model = (process.env.GEMINI_TRANSLATE_MODEL ?? "gemini-3.5-flash-lite").trim()
    const cacheKey = `v3::${model}::${body.trackKey ?? ""}::${lines.length}::${lines[0] ?? ""}`
    const cached = translateCache.get(cacheKey)
    if (cached && cached.expiresAt > Date.now()) {
        return Response.json({ translations: cached.translations, cached: true, model })
    }

    // 빈 줄·기호 줄 제외 및 중복 줄 제거로 토큰/지연/잘림 방지
    const uniqueLines: string[] = []
    const uniqueIndexByText = new Map<string, number>()
    const lineToUniqueIdx: number[] = lines.map((line) => {
        if (!line || /^[♪♫\s\p{P}\p{S}]+$/u.test(line)) return -1
        const existing = uniqueIndexByText.get(line)
        if (existing !== undefined) return existing
        const idx = uniqueLines.length
        uniqueIndexByText.set(line, idx)
        uniqueLines.push(line)
        return idx
    })

    if (uniqueLines.length === 0) {
        return Response.json({ translations: lines.map(() => ""), skipped: true })
    }

    const prompt = [
        "당신은 전문 노래 가사 번역가입니다. 아래 외국어 노래 가사 배열을 한국 노래 가사처럼 자연스럽게 번역해 주세요.",
        "규칙:",
        `1. 반드시 입력과 정확히 동일한 길이(${uniqueLines.length}개)의 JSON 문자열 배열(["...", ...])만 출력하세요.`,
        "2. 딱딱한 문어체·서술체(~한다, ~이다, ~했다, ~됩니다, ~습니다)를 쓰지 말고, 실제 한국 노래 가사 같은 자연스러운 구어체·시적 어투(~해, ~야, ~네, ~거야, ~잖아, ~지 등)로 번역하세요.",
        "3. 곡의 감정선, 화자의 말투, 리듬감을 살려 자연스럽게 의역하세요.",
        "4. 감탄사·추임새·의성어(Yeah, Oh, La la 등)는 어색하게 직역하지 말고 자연스럽게 살리거나 그대로 표기하세요.",
        "5. 이미 한국어인 줄은 빈 문자열(\"\")로 유지하세요.",
        "6. 원문 줄 순서를 절대 합치거나 나누지 말고 1:1로 대응시키세요.",
        body.title ? `곡 정보: ${body.title}${body.artist ? ` - ${body.artist}` : ""}` : "",
        `입력 배열:\n${JSON.stringify(uniqueLines)}`,
    ]
        .filter(Boolean)
        .join("\n")

    const ai = new GoogleGenAI({ apiKey })

    const callGemini = async (targetModel: string): Promise<string[] | { error: string }> => {
        try {
            const response = await ai.models.generateContent({
                model: targetModel,
                contents: prompt,
                config: {
                    temperature: 0.4,
                    responseMimeType: "application/json",
                    responseSchema: {
                        type: Type.ARRAY,
                        items: { type: Type.STRING },
                    },
                },
            })

            const rawText = (response.text ?? "").trim()
            const cleaned = rawText
                .replace(/^```(?:json)?\s*/i, "")
                .replace(/\s*```$/i, "")
                .trim()

            let parsed: unknown
            try {
                parsed = JSON.parse(cleaned)
            } catch {
                return { error: "Failed to parse translation JSON" }
            }

            if (
                parsed &&
                !Array.isArray(parsed) &&
                typeof parsed === "object" &&
                Array.isArray((parsed as { translations?: unknown }).translations)
            ) {
                parsed = (parsed as { translations: unknown[] }).translations
            }

            if (!Array.isArray(parsed)) {
                return { error: "Translation response is not an array" }
            }

            return parsed.map((v) => (typeof v === "string" ? v.trim() : ""))
        } catch (err) {
            return {
                error: err instanceof Error ? err.message : "Translation request failed",
            }
        }
    }

    let result = await callGemini(model)
    if (!Array.isArray(result)) {
        result = await callGemini(model)
    }

    if (!Array.isArray(result)) {
        return Response.json({ error: result.error }, { status: 502 })
    }

    const translations = lines.map((orig, i) => {
        const uIdx = lineToUniqueIdx[i]
        if (uIdx < 0) return ""
        const val = result[uIdx] ?? ""
        return val === orig ? "" : val
    })

    translateCache.set(cacheKey, {
        expiresAt: Date.now() + TRANSLATE_CACHE_TTL_MS,
        translations,
    })

    return Response.json({ translations, model })
}
