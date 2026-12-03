import { type RouteConfig, index, route } from "@react-router/dev/routes"

export default [
    route("api/holidays", "routes/api.holidays.ts"),
    route("api/news", "routes/api.news.ts"),
    route("api/safety-alert", "routes/api.safety-alert.ts"),
    route("api/weather", "routes/api.weather.ts"),
    route("api/lyrics-translate", "routes/api.lyrics-translate.ts"),
    route("api/music-credits", "routes/api.music-credits.ts"),
    route("api/stocks", "routes/api.stocks.ts"),
    route("api/transit", "routes/api.transit.ts"),
    route("api/google/auth", "routes/api.google.auth.ts"),
    route("api/google/events", "routes/api.google.events.ts"),
    route("api/google/tasks", "routes/api.google.tasks.ts"),
    route("auth/google", "routes/auth.google.ts"),
    route("auth/google/callback", "routes/auth.google.callback.tsx"),
    route("callback", "routes/callback.tsx"),
    index("routes/home.tsx"),
] satisfies RouteConfig
