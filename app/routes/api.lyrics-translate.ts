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

function postProcessTranslation(orig: string, translated: string): string {
    if (!translated || translated === orig) return ""

    let res = translated
        .trim()
        .replace(/볼사나우/g, "꼴사나우")
        .replace(/볼사납/g, "꼴사납")

    const pairs: [string, string][] = [
        ["「", "」"],
        ["『", "』"],
        ["（", "）"],
        ["(", ")"],
        ["[", "]"],
    ]

    const trimmedOrig = orig.trim()
    for (const [open, close] of pairs) {
        if (trimmedOrig.startsWith(open) && trimmedOrig.endsWith(close)) {
            if (!res.startsWith(open)) res = open + res
            if (!res.endsWith(close)) res = res + close
        }
    }

    return res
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
    const cacheKey = `v8::${model}::${body.trackKey ?? ""}::${lines.length}::${lines[0] ?? ""}`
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
        "당신은 원어의 은유, 슬랭, 문화적 맥락과 운율까지 살려내는 전문 작사가 겸 가사 번역가입니다.",
        "아래 외국어 노래 가사 배열을 읽고, 곡 전체의 서사와 화자의 어조를 파악한 뒤 한국 노래 가사처럼 자연스럽게 번역해 주세요.",
        "",
        "규칙:",
        `1. 반드시 입력과 정확히 동일한 길이(${uniqueLines.length}개)의 JSON 문자열 배열(["...", ...])만 출력하세요. 마크다운 코드 블록이나 부가 설명은 절대 포함하지 마세요.`,
        "2. 출력은 1:1 줄 단위 배열이지만, 번역할 때는 반드시 **앞뒤 줄과 전체 가사의 문맥**을 연결해서 해석하세요. 한 문장이 여러 줄에 나뉘어 있더라도 각 줄의 한국어 어순, 조사, 능동/수동 의미가 원문과 정확히 일치하고 자연스럽게 이어져야 합니다.",
        "3. 직역을 피하고 관용구·고사성어·은유·슬랭의 **실제 속뜻**을 살려 의역하세요. (예: 일본어 '片腹痛い'는 '옆구리가 아프다'가 아니라 '어이없어 웃음이 나온다'로, 영어 'go love yourself'는 '꺼져라/네 잘난 맛에 살아라'처럼 맥락에 맞게 번역)",
        "4. 원문에 동음이의어, 말장난(라임), 혹은 발음은 같지만 한자가 다른 표현(예: 嫌嫌/厭厭/否否, 生きる/死ぬ/逝く 등)이 있다면 각 한자가 가진 미묘한 뜻의 차이를 구분해 한국어에 반영하세요.",
        "5. 곡의 제목이나 후렴구에서 **반복되는 핵심 구절·슬로건은 모든 줄에서 동일한 한국어 표현으로 일관되게 통일**하세요.",
        "6. 딱딱한 문어체(~한다, ~이다, ~했다, ~습니다)를 금지하고, 곡의 분위기에 맞는 구어체·시적 어투(~해, ~야, ~네, ~거야, ~잖아, ~지 등)를 사용하세요. 출력 전 맞춤법과 오타(존재하지 않는 단어 조합 등)가 없는지 반드시 검수하세요.",
        "7. 추임새·의성어(Yeah, Oh, Ah, La la, bluh bluh 등)와 영단어(Love, OK, POP, BAD 등)를 포함해 모든 외국어는 알파벳을 남기지 말고 반드시 자연스러운 한글 음차 또는 한국어로 번역하세요. (예: Love, bluh bluh → 러브, 블라 블라)",
        "7. 단순 추임새·의성어(Yeah, Oh, Ah, La la, bluh bluh 등)만 자연스러운 한글 음차로 옮기고, 의미가 있는 영어·일본어 가타카나 외래어·문장은 절대 소리 나는 대로 한글 음차하지 말고(예: エビデイ エビナイト → 에브리데이 에브리나이트 금지) 반드시 의미를 한국어로 번역하세요. 알파벳은 남기지 마세요.",
        "8. [기호 보존 필수] 원문에 포함된 모든 괄호, 전각 괄호, 낫표, 따옴표(( ), （ ）, [ ], { }, < >, 「 」, 『 』, “ ”, ‘ ’, ..., !, ?, ~ 등)는 절대 삭제하거나 반각으로 바꾸지 말고 원문 위치 그대로 유지한 채 그 안의 텍스트만 번역하세요. (예: 「いついつ出やるの？」 → 「언제쯤 나오려니?」, （連れて行かれる） → （끌려가게 돼）)",
        "9. 입력 배열에서 빈 문자열(\"\")이거나 이미 한국어로만 이루어진 줄은 빈 문자열(\"\")로 출력하세요.",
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
                    temperature: 0.1,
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
        return postProcessTranslation(orig, val)
    })

    translateCache.set(cacheKey, {
        expiresAt: Date.now() + TRANSLATE_CACHE_TTL_MS,
        translations,
    })


    return Response.json({ translations, model })
}