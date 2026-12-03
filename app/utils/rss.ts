import extraRssList from "../data/rss-list.json"

export interface NewsItem {
    title: string
    description: string
    link: string
    pubDate: string
    imageUrl?: string
}

export interface RssFeedPreset {
    id: string
    name: string
    url: string
    logo?: string
    isCustom?: boolean
}

export const DEFAULT_RSS_FEEDS: RssFeedPreset[] = Array.isArray(extraRssList)
    ? extraRssList
          .filter((item: any) => item?.provider && item?.rss)
          .map((item: any, idx: number) => ({
              id: `rss-${idx}-${String(item.provider)}`,
              name: String(item.provider),
              url: String(item.rss),
              logo: typeof item.logo === "string" && item.logo.trim() ? item.logo.trim() : undefined,
          }))
    : []

const ACTIVE_RSS_KEY = "dashboard.news.activeUrl.v1"
const CUSTOM_RSS_KEY = "dashboard.news.customFeeds.v1"
export const NEWS_FEED_CHANGE_EVENT = "dashboard:news-feed-change"

export function getCustomRssFeeds(): RssFeedPreset[] {
    if (typeof window === "undefined") return []
    try {
        const raw = localStorage.getItem(CUSTOM_RSS_KEY)
        if (!raw) return []
        const parsed = JSON.parse(raw)
        if (!Array.isArray(parsed)) return []
        return parsed
            .filter((f) => f && typeof f.url === "string" && typeof f.name === "string")
            .map((f) => ({
                id: String(f.id || f.url),
                name: String(f.name),
                url: String(f.url),
                isCustom: true,
            }))
    } catch {
        return []
    }
}

export function getAllRssFeeds(): RssFeedPreset[] {
    return [...DEFAULT_RSS_FEEDS, ...getCustomRssFeeds()]
}

export function getActiveNewsFeedUrl(): string {
    if (typeof window === "undefined") return DEFAULT_RSS_FEEDS[0].url
    try {
        const saved = localStorage.getItem(ACTIVE_RSS_KEY)
        if (saved && saved.trim()) return saved.trim()
    } catch {
        // ignore
    }
    return DEFAULT_RSS_FEEDS[0].url
}

export function getFaviconUrl(targetUrl?: string): string | undefined {
    if (!targetUrl) return undefined
    try {
        const host = new URL(targetUrl).hostname
        if (!host) return undefined
        return `https://www.google.com/s2/favicons?domain=${encodeURIComponent(host)}&sz=64`
    } catch {
        return undefined
    }
}

export function getActiveNewsFeed(): RssFeedPreset {
    const activeUrl = getActiveNewsFeedUrl()
    const matched = getAllRssFeeds().find((f) => f.url === activeUrl)
    if (matched) return matched
    return { id: "active", name: "뉴스", url: activeUrl }
}

export function setActiveNewsFeedUrl(url: string): void {
    if (typeof window === "undefined") return
    try {
        localStorage.setItem(ACTIVE_RSS_KEY, url.trim())
        window.dispatchEvent(new CustomEvent(NEWS_FEED_CHANGE_EVENT))
    } catch {
        // ignore
    }
}

export function addCustomRssFeed(name: string, url: string): RssFeedPreset[] {
    const cleanUrl = url.trim()
    const cleanName = name.trim() || cleanUrl
    const existing = getCustomRssFeeds()
    const next: RssFeedPreset[] = [
        ...existing.filter((f) => f.url !== cleanUrl),
        {
            id: `custom-${Date.now()}`,
            name: cleanName,
            url: cleanUrl,
            isCustom: true,
        },
    ]
    if (typeof window !== "undefined") {
        try {
            localStorage.setItem(CUSTOM_RSS_KEY, JSON.stringify(next))
        } catch {
            // ignore
        }
    }
    return next
}

export function removeCustomRssFeed(url: string): RssFeedPreset[] {
    const next = getCustomRssFeeds().filter((f) => f.url !== url)
    if (typeof window !== "undefined") {
        try {
            localStorage.setItem(CUSTOM_RSS_KEY, JSON.stringify(next))
            if (getActiveNewsFeedUrl() === url) {
                setActiveNewsFeedUrl(DEFAULT_RSS_FEEDS[0].url)
            }
        } catch {
            // ignore
        }
    }
    return next
}

export async function fetchNews(
    limit: number = 25,
    force = false,
    feedUrl?: string
): Promise<NewsItem[]> {
    try {
        const targetUrl = feedUrl ?? getActiveNewsFeedUrl()
        const params = new URLSearchParams({ limit: String(limit) })
        if (targetUrl) params.set("url", targetUrl)
        if (force) params.set("_t", String(Date.now()))
        const response = await fetch(`/api/news?${params.toString()}`, {
            cache: "no-store",
        })
        const items = (await response.json()) as NewsItem[]
        return Array.isArray(items) ? items : []
    } catch (error) {
        console.error("Error fetching news:", error)
        return []
    }
}
