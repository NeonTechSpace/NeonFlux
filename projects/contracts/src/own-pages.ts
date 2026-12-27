/** The pages everyone has for themselves on the website, by the member feature behind them. Those who manage the server use the same ones */
export const ownPages = {
    rolepicker: "roles",
    profile: "profile",
    showcase: "showcases",
    voice: "voice",
    private: "cases",
} as const
export type OwnFeature = keyof typeof ownPages
/** Where an own page stands below a server's address */
export const ownPath = (feature: OwnFeature) => `me/${ownPages[feature]}` as const
/** The member feature behind the last part of an own page's address */
export const ownFeature = (page: unknown): OwnFeature | undefined =>
    (Object.keys(ownPages) as OwnFeature[]).find((feature) => ownPages[feature] === page)
