import { lazy, Suspense, useEffect, useState } from "react"
import { createRootRoute, HeadContent, Outlet, Scripts } from "@tanstack/react-router"
import stylesheet from "../app.css?url"

const LazyAmbientLava = lazy(() => import("../ambient-lava").then((module) => ({ default: module.AmbientLava })))

export const Route = createRootRoute({
    head: () => ({
        meta: [
            { charSet: "utf-8" },
            { name: "viewport", content: "width=device-width, initial-scale=1" },
            { name: "robots", content: "noindex, nofollow" },
            { title: "NeonFlux dashboard" },
        ],
        links: [
            { rel: "icon", href: "/favicon.ico", sizes: "any" },
            { rel: "icon", href: "/favicon-48.png", type: "image/png", sizes: "48x48" },
            {
                rel: "preload",
                href: "/fonts/bricolage.woff2",
                as: "font",
                type: "font/woff2",
                crossOrigin: "anonymous",
            },
            { rel: "preload", href: "/fonts/atkinson.woff2", as: "font", type: "font/woff2", crossOrigin: "anonymous" },
            {
                rel: "preload",
                href: "/fonts/jetbrains-mono.woff2",
                as: "font",
                type: "font/woff2",
                crossOrigin: "anonymous",
            },
            { rel: "stylesheet", href: stylesheet },
            { rel: "preconnect", href: "https://fluxerusercontent.com", crossOrigin: "anonymous" },
        ],
    }),
    component: Root,
    notFoundComponent: () => (
        <main>
            <h1>Page not found</h1>
            <a href="/">Return to the dashboard</a>
        </main>
    ),
    errorComponent: () => (
        <main>
            <h1>Unable to load this page</h1>
            <p>Reload to try again</p>
            <a href="/">Return to the dashboard</a>
        </main>
    ),
})

const motionInitScript =
    '(()=>{try{var r=document.documentElement,s=localStorage.getItem("nf.motion"),still=s?s!=="on":matchMedia("(prefers-reduced-motion: reduce)").matches;r.toggleAttribute("data-still",still);r.dataset.motion=still?"off":"on";var c=localStorage.getItem("neonflux:sidebar-collapsed");if(c===null)c=localStorage.getItem("nf.sidebar");r.toggleAttribute("data-sidebar-collapsed",c==="1")}catch{}})()'

function Root() {
    const [mounted, setMounted] = useState(false)
    useEffect(() => {
        setMounted(true)
    }, [])
    return (
        <html lang="en" suppressHydrationWarning>
            <head>
                <HeadContent />
                <script suppressHydrationWarning dangerouslySetInnerHTML={{ __html: motionInitScript }} />
            </head>
            <body>
                {mounted ? (
                    <Suspense fallback={null}>
                        <LazyAmbientLava />
                    </Suspense>
                ) : null}
                <Outlet />
                <Scripts />
            </body>
        </html>
    )
}
