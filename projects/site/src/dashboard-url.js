// The dashboard runs on its own address. PUBLIC_DASHBOARD_URL points the site at another one, such as a local dashboard
export const dashboardUrl =
    import.meta.env.PUBLIC_DASHBOARD_URL?.trim() || "https://dashboard.neonflux.neontechspace.com"
