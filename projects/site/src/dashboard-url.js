// Self-hosted installations can link to their own control panel. The public site explains how to set one up.
const configured = import.meta.env.PUBLIC_DASHBOARD_URL?.trim()
export const dashboardUrl = configured || "/docs/self-hosting/dashboard/"
export const dashboardLabel = configured ? "Dashboard" : "Dashboard setup"
export const dashboardAction = configured ? "Open dashboard" : "Set up dashboard"
