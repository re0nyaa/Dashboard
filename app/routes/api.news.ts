import type { NewsItem } from "../utils/rss"
import { XMLParser } from "fast-xml-parser"
import he from "he"

export function stripHtml(input: string): string {
    return he
        .decode(input)
        .replace(/<!\[CDATA\[/gi, "")
        .replace(/\]\]>/g, "")
        .replace(/<[^>]*>/g, " ")
        .replace(/<[^>]*$/g, " ")
        .replace(/\uFFFD/g, "")
        .replace(/\s+/g, " ")
        .trim()
}

function toArray<T>(value: T | T[] | undefined | null): T[] {
    if (!value) return []
    return Array.isArray(value) ? value : [value]
}

function isAllowedRssUrl(raw: string): boolean {
    try {
        const parsed = new URL(raw)
        if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return false
        const host = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, "")
        if (!host) return false
        if (
            host === "localhost" ||
            host === "::1" ||
            host === "::" ||
            host.startsWith("fc") ||
            host.startsWith("fd") ||
            host.startsWith("fe80:") ||
            host.endsWith(".local") ||
            host.endsWith(".internal") ||
            /^\d+$/.test(host) ||
            /^0\d*\./.test(host)
        ) {
            return false
        }
        const ipv4 = host.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/)
        if (ipv4) {
            const [, a, b] = ipv4.map(Number)
            if (
                a === 127 ||
                a === 10 ||
                a === 0 ||
                (a === 169 && b === 254) ||
                (a === 172 && b >= 16 && b <= 31) ||
                (a === 192 && b === 168) ||
                (a === 100 && b >= 64 && b <= 127)
            ) {
                return false
            }
        }
        return true
    } catch {
        return false
    }
}

async function fetchSafeRss(
    initialUrl: string,
    signal: AbortSignal
): Promise<Response | null> {
    let current = initialUrl
    for (let hop = 0; hop < 4; hop++) {
        if (!isAllowedRssUrl(current)) return null
        const res = await fetch(current, {
            signal,
            redirect: "manual",
            headers: {
                accept: "application/rss+xml, application/xml;q=0.9, text/xml;q=0.8, */*;q=0.1",
                "user-agent": "Mozilla/5.0 (compatible; 29inch-dashboard/1.0; +https://localhost)",
            },
        })
        if (res.status >= 300 && res.status < 400) {
            const loc = res.headers.get("location")
            if (!loc) return null
            current = new URL(loc, current).toString()
            continue
        }
        return res
    }
    return null
}

const lastGoodNewsCache = new Map<string, NewsItem[]>()

function decodeRssBuffer(buf: ArrayBuffer, contentType: string | null): string {
    const bytes = new Uint8Array(buf)
    const ctMatch = contentType?.match(/charset=([^;\s]+)/i)
    let charset = ctMatch?.[1]?.replace(/["']/g, "").toLowerCase()

    if (!charset) {
        const headAscii = new TextDecoder("ascii", { fatal: false }).decode(bytes.slice(0, 256))
        const xmlEnc = headAscii.match(/encoding=["']([^"']+)["']/i)
        if (xmlEnc?.[1]) charset = xmlEnc[1].toLowerCase()
    }

    if (charset === "euc-kr" || charset === "ks_c_5601-1987" || charset === "cp949") {
        try {
            return new TextDecoder("euc-kr").decode(bytes)
        } catch {
            // fallback to utf-8
        }
    }

    const utf8Text = new TextDecoder("utf-8", { fatal: false }).decode(bytes)
    // UTF-8 디코딩 시 대체 문자()가 다수 발생하면 EUC-KR로 재디코딩
    const replacementCount = (utf8Text.match(/\uFFFD/g) || []).length
    if (replacementCount >= 3) {
        try {
            return new TextDecoder("euc-kr").decode(bytes)
        } catch {
            // ignore
        }
    }
    return utf8Text
}

function sanitizeXmlText(raw: string): string {
    const startIdx = raw.search(/<(?:rss|feed|\?xml)\b/i)
    const trimmed = startIdx > 0 ? raw.slice(startIdx) : raw
    const cleaned = trimmed
        .replace(/^\uFEFF/, "")
        .replace(/<!DOCTYPE\b[\s\S]*?(?:\]\s*>|>)/gi, "")
        .replace(/[\x00-\x08\x0B\x0C\x0E-\x1F]/g, "")
        .replace(/&#x0*[0-8bBcCeEfF];/gi, "")
        .replace(/&#0*(?:[0-8]|1[124-9]|2[0-9]|3[01]);/g, "")

    // CDATA 내부는 원문 보존하고 CDATA 바깥의 미이스케이프 '&'만 '&amp;'로 보정
    return cleaned
        .split(/(<!\[CDATA\[[\s\S]*?\]\]>)/gi)
        .map((part, idx) =>
            idx % 2 === 1
                ? part
                : part.replace(/&(?!(?:amp|lt|gt|quot|apos|#\d+|#x[0-9a-fA-F]+);)/g, "&amp;")
        )
        .join("")
}

function isValidHttpUrl(raw: string): boolean {
    try {
        const u = new URL(raw.trim())
        return (u.protocol === "http:" || u.protocol === "https:") && u.hostname.includes(".")
    } catch {
        return false
    }
}

function extractTagContent(block: string, tag: string): string {
    const closed = block.match(new RegExp(`<${tag}(?:\\s[^>]*)?>([\\s\\S]*?)<\\/${tag}>`, "i"))
    const m =
        closed ??
        block.match(
            new RegExp(
                `<${tag}(?:\\s[^>]*)?>([\\s\\S]*?)(?=<(?:title|link|description|content|summary|pubDate|published|updated|guid|\\/items?|\\/entry)\\b|$)`,
                "i"
            )
        )
    if (!m?.[1]) return ""
    return m[1]
        .replace(/^\s*<!\[CDATA\[/i, "")
        .replace(/\]\]>\s*$/i, "")
        .trim()
}

function fallbackRegexParseRss(xmlText: string, limit: number): NewsItem[] {
    const blocks =
        xmlText.match(/<item\b[\s\S]*?(?:<\/items?>|(?=<item\b|<\/channel>|<\/rss>|$))/gi) ??
        xmlText.match(/<entry\b[\s\S]*?(?:<\/entry>|(?=<entry\b|<\/feed>|$))/gi) ??
        []
    return blocks.slice(0, limit).flatMap((block) => {
        const title = stripHtml(extractTagContent(block, "title"))
        const linkTag = extractTagContent(block, "link")
        const linkAttr = block.match(/<link[^>]+href=["']([^"']+)["']/i)?.[1] ?? ""
        const guidTag = extractTagContent(block, "guid")
        const rawLink = (linkTag || linkAttr).trim()
        const link = isValidHttpUrl(rawLink)
            ? rawLink
            : isValidHttpUrl(guidTag)
              ? guidTag.trim()
              : ""
        if (!title || !link) return []
        const rawDesc =
            extractTagContent(block, "description") ||
            extractTagContent(block, "content") ||
            extractTagContent(block, "summary")
        const pubDate =
            extractTagContent(block, "pubDate") ||
            extractTagContent(block, "published") ||
            extractTagContent(block, "updated")
        const imgMatch = rawDesc.match(/<img[^>]+src=["']([^"']+)["']/i)
        return [
            {
                title,
                description: stripHtml(rawDesc),
                link,
                pubDate: stripHtml(pubDate),
                imageUrl: imgMatch?.[1] || undefined,
            },
        ]
    })
}

export async function loader({ request }: { request: Request }) {
    const url = new URL(request.url)
    const limitParam = url.searchParams.get("limit")
    const limit = Math.min(
        100,
        Math.max(1, Number.isFinite(Number(limitParam)) ? Number(limitParam) : 25)
    )
    const customUrl = url.searchParams.get("url")?.trim() || ""

    const controller = new AbortController()
    const timeout = setTimeout(() => controller.abort(), 8000)
    const uri =
        customUrl && isAllowedRssUrl(customUrl)
            ? customUrl
            : (process.env.NEWS_RSS_URI ?? "https://www.yna.co.kr/rss/news.xml")
    try {
        const response = await fetchSafeRss(uri, controller.signal)

        if (!response || !response.ok) {
            const fallback = lastGoodNewsCache.get(uri) ?? []
            return new Response(JSON.stringify(fallback satisfies NewsItem[]), {
                status: 200,
                headers: {
                    "content-type": "application/json; charset=utf-8",
                },
            })
        }

        const rawBuffer = await response.arrayBuffer()
        const rawText = decodeRssBuffer(rawBuffer, response.headers.get("content-type"))
        const xmlText = sanitizeXmlText(rawText)

        let items: NewsItem[] = []
        try {
            const parser = new XMLParser({
                ignoreAttributes: false,
                processEntities: false,
            })

            const parsed = parser.parse(xmlText) as any
            const channel = parsed?.rss?.channel
            const rssItems = toArray(channel?.item)
            const atomEntries = toArray(parsed?.feed?.entry)

            items =
                rssItems.length > 0
                    ? rssItems.slice(0, Math.min(5, limit)).map((item: any) => {
                          const rawTitle =
                              typeof item?.title === "object"
                                  ? item.title?.["#text"] ?? ""
                                  : item?.title ?? ""
                          const title = stripHtml(String(rawTitle))
                          const link = String(item?.link ?? "").trim()
                          const pubDate = String(item?.pubDate ?? "").trim()

                          const descriptionRaw = String(
                              typeof item?.description === "object"
                                  ? item.description?.["#text"] ?? ""
                                  : item?.description ?? ""
                          )
                          const description = stripHtml(descriptionRaw)

                          const mediaContent = item?.["media:content"]
                          const enclosure = item?.enclosure
                          const imgMatch = descriptionRaw.match(/<img[^>]+src=["']([^"']+)["']/i)
                          const imageUrl =
                              (mediaContent &&
                                  (Array.isArray(mediaContent)
                                      ? mediaContent[0]?.["@_url"]
                                      : mediaContent?.["@_url"])) ||
                              (enclosure &&
                                  (Array.isArray(enclosure)
                                      ? enclosure[0]?.["@_url"]
                                      : enclosure?.["@_url"])) ||
                              imgMatch?.[1] ||
                              undefined

                          return {
                              title,
                              description,
                              link,
                              pubDate,
                              imageUrl,
                          }
                      })
                    : atomEntries.slice(0, Math.min(5, limit)).map((entry: any) => {
                          const rawTitle =
                              typeof entry?.title === "object"
                                  ? entry.title?.["#text"] ?? ""
                                  : entry?.title ?? ""
                          const title = stripHtml(String(rawTitle))
                          const rawLink = Array.isArray(entry?.link)
                              ? entry.link[0]?.["@_href"] ?? ""
                              : entry?.link?.["@_href"] ?? entry?.link ?? ""
                          const link = String(rawLink).trim()
                          const pubDate = String(
                              entry?.published ?? entry?.updated ?? ""
                          ).trim()
                          const rawBody =
                              typeof entry?.content === "object"
                                  ? entry.content?.["#text"] ?? ""
                                  : entry?.content ??
                                    (typeof entry?.summary === "object"
                                        ? entry.summary?.["#text"] ?? ""
                                        : entry?.summary ?? "")
                          const description = stripHtml(String(rawBody))
                          const imgMatch = String(rawBody).match(/<img[^>]+src=["']([^"']+)["']/i)

                          return {
                              title,
                              description,
                              link,
                              pubDate,
                              imageUrl: imgMatch?.[1] || undefined,
                          }
                      })
        } catch {
            items = []
        }

        let validItems = items.filter((it) => it.title && isValidHttpUrl(it.link))
        if (validItems.length === 0) {
            const fallbackItems = fallbackRegexParseRss(xmlText, Math.min(5, limit))
            validItems = fallbackItems.filter((it) => it.title && isValidHttpUrl(it.link))
        }
        if (validItems.length > 0) {
            lastGoodNewsCache.set(uri, validItems)
        }
        const finalItems = validItems.length > 0 ? validItems : (lastGoodNewsCache.get(uri) ?? [])

        return new Response(JSON.stringify(finalItems), {
            status: 200,
            headers: {
                "content-type": "application/json; charset=utf-8",
                "cache-control": "public, max-age=120",
            },
        })
    } catch (error) {
        console.error("Error fetching news (server):", error)
        const fallback = lastGoodNewsCache.get(uri) ?? []
        return new Response(JSON.stringify(fallback satisfies NewsItem[]), {
            status: 200,
            headers: {
                "content-type": "application/json; charset=utf-8",
            },
        })
    } finally {
        clearTimeout(timeout)
    }
}
