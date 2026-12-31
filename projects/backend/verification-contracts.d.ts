import type { api } from "./convex/_generated/api.js"
import type { Doc } from "./convex/_generated/dataModel.js"
/** The verification functions the website server calls, typed by their own definitions */
export type VerificationApi = typeof api.verification
export type VerificationStatus = Doc<"verificationLinks">["status"]
export interface VerificationView {
    challengeId: string
    serverId: string
    panelName: string
    prefix?: string
    status: VerificationStatus
    linkExpiresAt: number
    expiresAt: number
    attemptsRemaining: number
    /** When the member can get a new link, once no try is left */
    retryAt?: number
    /** The field that waits for the member, while the check is started. The way of the whirl is handed out only during a ride */
    motion?: string
    /** Whether Cloudflare Turnstile has to pass before the start */
    turnstile?: true
    deliveryExpired?: true
    deliveryOutcome?: "succeeded" | "failed"
}
/** What the page learns from one check of a ride */
export interface VerificationRide {
    /** Names the ride in its later checks */
    ride?: number
    /** From 0 to 1. It grows while the spark is in the whirl and drains outside, and is all the page learns while riding */
    light: number
    /** The next frames, up to a moment past this check */
    motion?: string
    /** Where the whirl was when the ride ended */
    whirl?: { x: number; y: number }
    /** Present once the ride ended */
    view?: VerificationView
}
