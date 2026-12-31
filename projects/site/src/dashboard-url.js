// Self-hosted installations can link to their own control panel. The public site explains how to set one up.
const configured = import.meta.env.PUBLIC_DASHBOARD_URL?.trim()
export const dashboardUrl = configured || "/docs/self-hosting/dashboard/"
/** Where staff set tickets up. The mark lets that page light up once, see arrival.ts of the dashboard */
export const ticketSettings = configured
    ? new URL("/tickets#ticket", configured).href
    : "/docs/features/tickets/#set-it-up"
export const dashboardLabel = configured ? "Dashboard" : "Dashboard setup"
export const dashboardAction = configured ? "Open dashboard" : "Set up dashboard"
