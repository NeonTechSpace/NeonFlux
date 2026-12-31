// What the page and the backend share: the frame format, the picture's sizes and the timing of a ride. Where the whirl goes stays in the backend
export const MOTION_CAPTCHA_GRID = 256
/** Positions are sent in quarters of a grid unit, so slow dots glide */
export const MOTION_CAPTCHA_STEPS = 4
export const MOTION_CAPTCHA_FPS = 30
/** The frames of the field that waits, which repeat without a seam */
export const MOTION_CAPTCHA_LOOP = 120
export const MOTION_CAPTCHA_COLORS = 4
export const MOTION_CAPTCHA_RGB = [
    [14, 18, 29],
    [134, 226, 241],
    [196, 204, 255],
    [146, 232, 190],
    [232, 196, 255],
] as const
/** The widest the field is shown, in CSS pixels */
export const MOTION_CAPTCHA_CANVAS = 400
/**
 * The width of a dot in device pixels, by device pixels for each grid unit. It is as large as the flash guard allows: Three grid units on
 * a plain screen, nine pixels on a sharp one, and less again on a strongly zoomed one, where the spark fills much of the view
 */
export const motionDotPixels = (scale: number) => Math.max(3, Math.floor(Math.min(2 + 2 * scale, 9, 14 - scale)))
/** The whirl waits here, so its place at the start is no secret */
export const SPARK_START = { x: 128, y: 128 },
    WHIRL_RADIUS = 34
/** The ring the spark's light has to fill */
export const SPARK_SIZE = 20
export const SPARK_FIRST_LIGHT = 0.25
/** A sample every 50 ms, and one check for every 400 ms ridden. The backend answers no faster, since each answer tells whether the spark was inside */
export const SPARK_SAMPLE_MS = 50,
    SPARK_CHECK_MS = 400,
    SPARK_MAX_SAMPLE_GAP = 250,
    SPARK_MAX_SAMPLES = 40
export const SPARK_RIDE_MS = 25000
/** Grid units per second: How fast the spark follows a pointer or the arrow keys, and what the backend accepts at most */
export const SPARK_PLAY_SPEED = 150,
    SPARK_KEY_SPEED = 64,
    SPARK_MAX_SPEED = 180
/** Sent by the page with a start, so a page from before the whirl is asked to reload instead of being shown a check it cannot draw */
export const MOTION_CAPTCHA_VERSION = 2
/** How long a started challenge stays open, which is enough for every try to ride to its end */
export const VERIFICATION_SOLVE_TTL = 120000
export const VERIFICATION_ATTEMPTS = 3
/** How long after the start of a check without a try left the member can get the next link */
export const VERIFICATION_RETRY_WAIT = 300000
export type SparkSample = { x: number; y: number; t: number }
export function isSparkPath(value: unknown): value is SparkSample[] {
    return (
        Array.isArray(value) &&
        value.length >= 1 &&
        value.length <= SPARK_MAX_SAMPLES &&
        value.every(
            (point, index) =>
                point !== null &&
                typeof point === "object" &&
                Object.keys(point).length === 3 &&
                Number.isFinite(point.x) &&
                point.x >= 0 &&
                point.x < MOTION_CAPTCHA_GRID &&
                Number.isFinite(point.y) &&
                point.y >= 0 &&
                point.y < MOTION_CAPTCHA_GRID &&
                Number.isInteger(point.t) &&
                point.t >= 0 &&
                point.t <= SPARK_RIDE_MS + SPARK_MAX_SAMPLE_GAP &&
                (index === 0 || point.t > value[index - 1].t),
        )
    )
}

export type MotionPoint = { x: number; y: number; color: number }
const SCALE = MOTION_CAPTCHA_GRID * MOTION_CAPTCHA_STEPS
/** Version 2: a version byte, then per frame a little-endian point count and three bytes a point with ten bits each for x and y and two for the color */
export function encodeMotionFrames(frames: readonly (readonly MotionPoint[])[]): string {
    const bytes = new Uint8Array(1 + frames.reduce((sum, frame) => sum + 2 + frame.length * 3, 0))
    bytes[0] = 2
    let offset = 1
    for (const frame of frames) {
        if (frame.length > 65535) throw new Error("Invalid motion point count")
        bytes[offset++] = frame.length & 255
        bytes[offset++] = frame.length >>> 8
        for (const point of frame) {
            const x = point.x * MOTION_CAPTCHA_STEPS,
                y = point.y * MOTION_CAPTCHA_STEPS,
                { color } = point
            if (
                ![x, y, color].every((value) => Number.isInteger(value) && value >= 0) ||
                x >= SCALE ||
                y >= SCALE ||
                color >= MOTION_CAPTCHA_COLORS
            )
                throw new Error("Invalid motion point")
            const packed = x | (y << 10) | (color << 20)
            bytes[offset++] = packed & 255
            bytes[offset++] = (packed >>> 8) & 255
            bytes[offset++] = packed >>> 16
        }
    }
    let binary = ""
    for (let index = 0; index < bytes.length; index += 8192)
        binary += String.fromCharCode(...bytes.subarray(index, index + 8192))
    return btoa(binary)
}
export function decodeMotionFrames(payload: string): MotionPoint[][] {
    const bytes = Uint8Array.from(atob(payload), (char) => char.charCodeAt(0)),
        frames: MotionPoint[][] = []
    if (bytes[0] !== 2) throw new Error("Invalid motion frames")
    let offset = 1
    while (offset < bytes.length) {
        const count = bytes[offset]! | ((bytes[offset + 1] ?? 0) << 8),
            frame: MotionPoint[] = []
        offset += 2
        if (offset + count * 3 > bytes.length) throw new Error("Invalid motion frames")
        for (let point = 0; point < count; point++, offset += 3) {
            const packed = bytes[offset]! | (bytes[offset + 1]! << 8) | (bytes[offset + 2]! << 16)
            if (packed >>> 22) throw new Error("Invalid motion frames")
            frame.push({
                x: (packed & 1023) / MOTION_CAPTCHA_STEPS,
                y: ((packed >>> 10) & 1023) / MOTION_CAPTCHA_STEPS,
                color: packed >>> 20,
            })
        }
        frames.push(frame)
    }
    return frames
}
