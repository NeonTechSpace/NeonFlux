// The Fluxerly conductor with the living face of Fluxerly's own site. One small WebGL2 picture stands in for the painted glass: the
// eyes look around and blink, the mouth lights up, and a black hole bends the light behind it over water that sways low in the glass.
// Now and then a spark in the color of one of the five areas leaves the mouth, spirals in and is gone, which runs out over the water as
// a ripple, and a tap drops one in from where it landed. The cap and the bow
// tie move as pictures of their own. Lengths are pixels of the painting's 2048 canvas, y going down, unless a comment says otherwise
//
// It moves only on screen. With animations off or without WebGL2 nothing is made, and mascot.webp shows the same face at rest

import { AREAS } from "../areas.js"

const ART = "/art/fluxerly/"

// Each part of the painted glass: its left, top, width and height
export const PARTS = {
    far: [537, 800, 992, 815],
    mist: [537, 682, 992, 992],
    flow: [595, 1369, 865, 192],
    violet: [595, 1369, 865, 192],
    eyes: [613, 894, 802, 337],
    brows: [640, 860, 750, 116],
    waves: [830, 1040, 366, 316],
    light: [830, 1040, 366, 316],
    crescents: [600, 1187, 848, 168],
    sheen: [537, 800, 992, 815],
    // The three waves of the water, one under the other, each repeating sideways. Its box is only its own size
    water: [0, 0, 1024, 576],
    glass: [537, 800, 992, 815],
}

// The pictures that move over the painted conductor
export const LAYERS = ["ending-fan", "ending-fold", "ending-seat", "bow", "bow-under"]

const TAU = Math.PI * 2
const HOLE = { x: 1050, y: 1466.5, radius: 82 }
// The end of the mouth, where a spark leaves it
export const MOUTH = { x: 1136, y: 1296 }
// The hole's own unit of length: its shadow is 2.6 of them wide and no matter circles closer than 3
const UNIT = HOLE.radius / 2.6
// The disk's plane, tilted as painted and seen nearly edge on
const TILT = 0.14
const FLAT = 0.25
const LEAN = Math.sqrt(1 - FLAT * FLAT)
// The far side of the disk rises over the hole, pressed together there so it keeps clear of the mouth
const PRESS = 2.3
// The specks that always fall in, and the lengths a spark is drawn in, which come after them
export const DUST = 10
export const FALLING = DUST + 12

const clamp = (x, from, to) => Math.min(to, Math.max(from, x))
const mix = (from, to, k) => from + (to - from) * k
const smoothstep = (from, to, x) => {
    const t = clamp((x - from) / (to - from), 0, 1)
    return t * t * (3 - 2 * t)
}
const fract = (x) => x - Math.floor(x)
const hash = (n) => fract(Math.sin(n * 12.9898) * 43758.5453)

const specks = Array.from({ length: DUST }, (_, i) => ({
    seed: hash(i + 1),
    speed: 0.07 + 0.05 * hash(i + 17),
    size: 3.4 + 1.6 * hash(i + 31),
    far: 8 + 3 * hash(i + 43),
    color: hash(i + 5) >= 0.6 ? [0.86, 0.78, 1] : [0.6, 0.95, 1],
}))

// Where the light of a point of the disk shows, by its distance from the hole in units and its angle, a quarter turn being the far
// side. The bend of light past a mass after Beloborodov, whose reverse the shader uses
function placeOnDisk(distance, angle) {
    const right = Math.cos(angle)
    const away = FLAT * Math.sin(angle)
    const flat = Math.hypot(right, away)
    const up = away / flat
    const cosine = 1 - (1 + LEAN * Math.sin(angle)) * (1 - 1 / distance)
    let from = (UNIT * distance * Math.sqrt(Math.max(0, 1 - cosine * cosine))) / Math.sqrt(1 - 1 / distance)
    if (up > 0 && from > HOLE.radius) from = HOLE.radius + (from - HOLE.radius) / (1 + PRESS * smoothstep(0, 0.6, up))
    const x = (right / flat) * from
    const y = -up * from
    return [HOLE.x + Math.cos(TILT) * x + Math.sin(TILT) * y, HOLE.y - Math.sin(TILT) * x + Math.cos(TILT) * y]
}

// The first specks are drops the hole tears off the water, from both sides in turn. A drop's way up from the surface beside the hole,
// round it and in, by how far it has come, 0 to 1
const DROPS = 4
function placeOnRise(seed, side, along) {
    const [x, y] = placeOnDisk(6.4 - 3.5 * along, (side < 0 ? Math.PI : 0) - 0.7 + 6.4 * along ** 1.2)
    const caught = smoothstep(0, 0.5, along)
    return [mix(HOLE.x + side * (150 + 110 * seed), x, caught), mix(1508 + 26 * seed - 60 * along, y, caught)]
}

// Seconds after a spark lit the mouth: when it sets off, when it is gone and when all is calm again
const SPARK_FROM = 0.2
const SPARK_GONE = 1.25
// How long he is happy about a tap, in seconds
const JOY = 1.1
export const SPARK_CALM = 3

// How the hole answers a spark of this age: how strongly the disk flares, how far its ring of light has gone out in units, how bright
// that ring is and how much the hole swells
export function gulp(age) {
    const since = age - SPARK_GONE
    if (since <= -0.12 || age >= SPARK_CALM) return [0, 0, 0, 0]
    return [
        smoothstep(-0.12, 0.05, since) * Math.exp(-Math.max(0, since) / 0.55) * smoothstep(SPARK_CALM, 2, age),
        3 + 9 * (1 - (1 - clamp(since / 0.95, 0, 1)) ** 1.7),
        smoothstep(0, 0.08, since) * smoothstep(0.95, 0.25, since),
        0.07 * smoothstep(-0.12, 0.08, since) * smoothstep(0.5, 0.08, since),
    ]
}

// Everything that falls in: where each piece is and was a moment before, which draws it out as it speeds up, and its color and size.
// What isn't there has no size and comes last, so the shader stops at the first of those
export function fallIn(time, age, spark, path, look) {
    specks.forEach(({ seed, speed, size, far, color }, i) => {
        const along = fract(time * speed + seed * 7)
        const at = (share) =>
            i < DROPS
                ? placeOnRise(seed, i % 2 ? 1 : -1, share)
                : placeOnDisk(mix(far, 2.9, share), seed * TAU + share * 7)
        const life = smoothstep(0, 0.15, along) * smoothstep(1, 0.95, along)
        path.set([...at(along ** 2.4), ...at(Math.max(0, along - 0.022) ** 2.4)], i * 4)
        look.set([...color.map((part) => part * life), size * (1 - 0.35 * along ** 2.4)], i * 4)
    })
    const drawnOut = 0.2
    // The further from the mouth it starts, the sooner it sets off and the longer it takes to reach its way round the hole
    const far = smoothstep(0, 500, Math.hypot(spark.x - MOUTH.x, spark.y - MOUTH.y))
    const sets = SPARK_FROM * (1 - far)
    const head = (age - sets) / (SPARK_GONE - sets)
    // From where it starts, round the hole and into it, by how far it has come
    const at = (share) => {
        const along = clamp(share, 0, 1)
        const [x, y] = placeOnDisk(8.6 - 7.2 * along, 0.9 + 9.8 * along ** 1.3)
        const caught = smoothstep(0, mix(0.26, 0.55, far), along)
        return [mix(spark.x, x, caught), mix(spark.y, y, caught)]
    }
    for (let i = DUST; i < FALLING; i++) {
        const tail = (i - DUST) / (FALLING - DUST)
        const near = head - drawnOut * tail
        const shown = near > 0 && head - drawnOut < 1
        const bright = shown ? 1.2 * (1 - tail) * smoothstep(1, 0.9, near) : 0
        path.set([...at(near), ...at(near - drawnOut / (FALLING - DUST))], i * 4)
        // Paler at its head than along its tail
        look.set(
            [
                ...spark.color.map((part) => mix(1, (part / 255) ** 1.5, 0.75 + 0.25 * tail) * bright),
                shown ? 10 - 6 * tail : 0,
            ],
            i * 4,
        )
    }
}

const VERTEX = `#version 300 es
out vec2 vUv;
void main() {
    vec2 corner = vec2(gl_VertexID & 1, gl_VertexID >> 1) * 2.0;
    vUv = vec2(corner.x, 1.0 - corner.y);
    gl_Position = vec4(corner * 2.0 - 1.0, 0.0, 1.0);
}`

const FRAGMENT = `#version 300 es
precision highp float;
${Object.entries(PARTS)
    .map(([name, box]) => `uniform sampler2D ${name}Map;\nconst vec4 ${name}Box = vec4(${box.join()});`)
    .join("\n")}
uniform float uTime, uGlow, uBlink;
uniform vec2 uGaze, uView, uCharge;
uniform vec3 uSpark;
// Each eye's place and size, and each brow's and crescent's place and turn
uniform vec4 uEyes[2], uBrows[2], uCheeks[2];
uniform vec4 uPath[${FALLING}], uLook[${FALLING}], uGulp;
// How far each wave of the water has drifted, and how far the water leans
uniform vec4 uTide;
uniform float uChop;
// How many pixels of the canvas one drawn pixel covers
uniform float uGrain;
in vec2 vUv;
out vec4 shown;

const vec2 hole = vec2(${HOLE.x}, ${HOLE.y});
const float horizon = float(${HOLE.radius});
const mat2 upright = mat2(${Math.cos(TILT)}, ${Math.sin(TILT)}, ${-Math.sin(TILT)}, ${Math.cos(TILT)});
// Where the parts hinge, left and right, and where the picture of a pair splits
const vec2 eyeMiddle[2] = vec2[2](vec2(761.5, 1080.5), vec2(1268.5, 1056.5));
const vec2 browMiddle[2] = vec2[2](vec2(761, 930), vec2(1269, 909));
const vec2 cheekMiddle[2] = vec2[2](vec2(684, 1271), vec2(1364, 1271));
const vec3 cyan = vec3(0.36, 0.92, 1.0);
const vec3 violet = vec3(0.62, 0.42, 1.0);
// The hole's low light on the water, and the shadow the cap and the bow tie throw on the glass
const vec3 sun = vec3(1.0, 0.77, 0.42);
const vec3 shadowTone = vec3(0.031, 0.02, 0.141);
const float tau = ${TAU};

mat2 turn(vec2 way) {
    return mat2(way.x, -way.y, way.y, way.x);
}
mat2 turn(float angle) {
    return turn(vec2(cos(angle), sin(angle)));
}
float wave(float x) {
    return 0.5 + 0.5 * sin(x);
}
vec4 over(vec4 under, vec4 top) {
    return top + under * (1.0 - top.a);
}

vec4 part(sampler2D map, vec4 box, vec2 at, float bias) {
    vec2 uv = (at - box.xy) / box.zw;
    vec2 inside = step(vec2(0.0), uv) * step(uv, vec2(1.0));
    return texture(map, uv, bias) * inside.x * inside.y;
}
// A little room around the box keeps the neighbors' texture steps whole along its edge
bool near(vec4 box, vec2 at) {
    vec2 room = box.zw * 0.5;
    return all(lessThan(abs(at - box.xy - room), room + 6.0));
}
// One of a pair that shares a picture
vec4 oneOf(sampler2D map, vec4 box, vec2 at, float split, float side) {
    return near(box, at) ? part(map, box, at, -0.25) * step(0.0, (at.x - split) * side) : vec4(0.0);
}

// One wave of the water: its row in the picture, where that row starts on the canvas and how far it has drifted. Above it is nothing,
// and below what is painted its last line goes on. It never reads close to another row, which would show in it
vec4 water(vec2 at, float row, float top, float drift) {
    float down = at.y - top;
    return texture(waterMap, vec2((at.x - drift) / 1024.0, (row * 192.0 + clamp(down, 10.0, 176.0)) / 576.0), -0.25) * smoothstep(8.0, 14.0, down);
}

vec3 falling(vec2 p, int from, int to, float fade) {
    vec3 light = vec3(0.0);
    for (int i = from; i < to && uLook[i].w > 0.0; i++) {
        vec2 back = uPath[i].zw - uPath[i].xy;
        vec2 apart = p - uPath[i].xy;
        float along = clamp(dot(apart, back) / max(dot(back, back), 0.01), 0.0, 1.0);
        float size = uLook[i].w;
        light = max(light, uLook[i].rgb * smoothstep(size, size * 0.2, length(apart - back * along)) * (1.0 - fade * along));
    }
    return light * 1.1;
}

float hash(float n) {
    return fract(sin(n * 12.9898) * 43758.5453);
}

// What the hole holds, as its big painting shows it: a night, a crescent of light on the wall toward the disk's bright side, arcs of
// light that wind in and get smaller as they fall, and stars that go round with them. At counts from its middle in radii, y down.
// A small face would turn fine strokes into noise, so the fewer pixels it has, the fewer and the bolder they are
vec3 within(vec2 at, float t, float flare) {
    float fine = 0.5 * uGrain / horizon;
    float small = smoothstep(0.014, 0.034, fine);
    vec3 night = mix(vec3(0.045, 0.045, 0.16), vec3(0.062, 0.062, 0.2), smoothstep(0.2, 1.0, length(at)));
    // Each band of the crescent ends at a circle through the top and the bottom, which lies further to the right
    vec3 ends = vec3(0.15, 0.29, 0.49) + 0.03 * sin(t * vec3(0.7, 0.55, 0.43) + vec3(0.0, 1.1, 2.3));
    vec3 apart = vec3(length(at - vec2(ends.x, 0.0)), length(at - vec2(ends.y, 0.0)), length(at - vec2(ends.z, 0.0))) - sqrt(1.0 + ends * ends);
    vec3 band = smoothstep(-fine, fine, apart);
    night = mix(night, vec3(0.095, 0.15, 0.43), band.z);
    night = mix(night, vec3(0.16, 0.4, 0.8), band.y);
    night = mix(night, vec3(0.66, 0.98, 0.97), band.x);

    // The plane the arcs lie in, seen at a slant
    vec2 flat_ = turn(0.24) * (at - vec2(0.07, 0.0));
    flat_.y /= 0.74;
    float away = length(flat_);
    float angle = atan(flat_.y, flat_.x);
    for (int i = 0; i < 4; i++) {
        float seed = float(i);
        float fall = fract(t / 15.0 + seed * 0.25);
        float reach = mix(0.88, 0.2, pow(fall, 0.85));
        // How far along the arc this direction is, which goes round faster the deeper it has fallen
        float along = fract((angle + seed * 2.4 + t * 0.22 + 5.5 * fall * fall) / tau) / 0.86;
        float shape = along < 1.0 ? sin(3.14159 * pow(along, 0.8)) : 0.0;
        float thick = (0.046 + 0.034 * small) * shape * (0.5 + 0.5 * reach);
        float stroke = smoothstep(thick + fine, thick - fine, abs(away - reach * (1.08 - 0.16 * along))) * smoothstep(0.0, 0.1, shape) * (1.0 - small * mod(seed, 2.0));
        vec3 tone = i == 0 ? vec3(0.27, 0.68, 0.9) : i == 1 ? vec3(0.22, 0.42, 0.84) : i == 2 ? vec3(0.36, 0.74, 0.84) : vec3(0.36, 0.4, 0.86);
        night = mix(night, tone * (1.0 + 0.9 * flare), stroke * smoothstep(0.0, 0.14, fall) * smoothstep(1.0, 0.82, fall) * 0.92);
    }
    // A small face shows five of the stars, a large one all ten
    for (int i = 0; i < 10; i++) {
        float seed = float(i);
        float own = hash(seed + 3.0);
        vec4 odds = fract(own * vec4(7.31, 13.7, 23.9, 41.3));
        float fall = fract(t * (0.022 + 0.02 * own) + odds.x);
        float far = mix(0.84, 0.05, pow(fall, 1.25));
        float way = -(odds.y * tau + t * 0.16 + 4.5 * fall * fall);
        vec2 star = flat_ - far * vec2(cos(way), sin(way));
        star.y *= 0.74;
        float big = (0.026 + 0.022 * odds.z) * (1.0 + 0.9 * small);
        float shine = smoothstep(big + fine, big - fine, length(star)) * smoothstep(0.0, 0.1, fall) * smoothstep(1.0, 0.85, fall) * (1.0 - small * step(4.5, seed));
        night = mix(night, mix(vec3(0.72, 0.72, 0.9), vec3(1.0), step(0.45, odds.w)), shine * (0.78 + 0.22 * sin(t * 1.7 + seed * 2.1)));
    }
    return night;
}

void main() {
    vec4 cover = texture(glassMap, vUv);
    float glass = cover.a;
    if (glass <= 0.0) {
        shown = vec4(0.0);
        return;
    }
    vec2 p = glassBox.xy + vUv * glassBox.zw;
    float t = uTime;
    vec2 fromHole = p - hole;
    float radius = max(length(fromHole), 1.0);
    vec2 outward = fromHole / radius;

    // Space falls in: the sky near the hole streams toward it and winds around it, as two copies half a cycle apart, each fading out
    // before it would have come too far. Its light bends round the mass, which draws the stars beside the hole out into arcs. The
    // viewer's place moves the depths against each other, far space the most
    float pull = smoothstep(330.0, 95.0, radius);
    vec2 window = uView * vec2(-13.0, -9.0);
    vec2 bend = -outward * pull * 7000.0 / max(radius, horizon);
    vec2 cycle = fract(t / 7.0 + vec2(0.0, 0.5)) - 0.5;
    vec2 farA = hole + turn(cycle.x * 0.95 * pull) * (fromHole + outward * 74.0 * pull * cycle.x) + bend + window;
    vec2 farB = hole + turn(cycle.y * 0.95 * pull) * (fromHole + outward * 74.0 * pull * cycle.y) + bend + window;
    vec4 color = part(farMap, farBox, farA, -0.25);
    if (pull > 0.0) color = mix(color, part(farMap, farBox, farB, -0.25), abs(2.0 * cycle.x));

    // Stars breathe: what stands out from its surroundings gets brighter and dimmer on its own beat
    vec3 around = part(farMap, farBox, p + bend + window, 3.5).rgb;
    float star = smoothstep(0.08, 0.34, max(max(color.r, color.g), color.b) - max(max(around.r, around.g), around.b));
    float beat = fract(sin(dot(floor(p / 40.0), vec2(7.0, 113.0)) * 12.9898) * 43758.5453);
    color.rgb *= mix(1.0, 0.82 + 0.5 * sin(t * (0.8 + 1.8 * beat) + beat * tau), star);

    // The galaxy's soft light turns slowly around the middle of the glass
    vec2 middle = mistBox.xy + mistBox.zw * 0.5;
    vec2 mistAt = turn(t * tau / 90.0) * (p + bend * 0.6 + uView * vec2(-7.0, -5.0) - middle) + middle;
    color = over(color, part(mistMap, mistBox, mistAt, 0.0) * 0.5);

    // Upright with the disk's plane, and swelling a little as the hole swallows
    vec2 level = upright * fromHole;
    float from = radius / (1.0 + uGulp.w);
    float up = -level.y / radius;

    // The black hole and all its light lie below this line, so most of the glass skips it
    if (p.y > 1310.0) {
        // The water behind the hole. It leans around the middle of the glass, and the ripple of a swallowed spark lifts it
        vec2 afloat = p;
        afloat.y -= (p.x - 1033.0) * uTide.w + (1.7 + 7.0 * uChop) * sin(p.x * 0.017 + t * 1.1) + 1.2 * sin(t * 0.8);
        float rippleAt = abs(fromHole.x) - uGulp.y * ${UNIT};
        afloat.y -= 6.0 * uGulp.z * cos(rippleAt * 0.055) * exp(-rippleAt * rippleAt / 7000.0);
        // The hole pulls at it: Its surface climbs into the hole from both sides and winds around it on the way, ripples run inward, and
        // its light bends around the hole as the sky's does
        float away = fromHole.x / 135.0;
        float climb = exp(-away * away);
        float drawnIn = exp(-0.45 * away * away);
        float inward = drawnIn * (3.4 * sin(abs(fromHole.x) * 0.075 + t * 3.1) + 1.6 * sin(abs(fromHole.x) * 0.14 + t * 4.7));
        vec2 behind = hole + turn(-0.3 * climb * smoothstep(300.0, 90.0, radius)) * fromHole + (afloat - p) + bend * vec2(0.55, 0.12);
        behind.y += climb * 74.0 + inward;
        color = over(color, water(behind - uView * vec2(8.0, 4.0), 0.0, 1462.0, uTide.x));
        color = over(color, water(behind - uView * vec2(4.0, 2.0), 1.0, 1493.0, uTide.y));

        // Looking in: what is deep inside moves less than the edge does. It starts as the still picture shows it, nine seconds in
        if (from < horizon + 3.0) {
            vec3 depth = within((fromHole / (1.0 + uGulp.w) - uView * vec2(9.0, 6.0)) / horizon, t + 9.0, uGulp.x);
            color.rgb = mix(color.rgb, depth, smoothstep(horizon + 2.0, horizon - 2.0, from));
        }

        // The painted arms run into the disk. Their free ends ripple, and light runs along them toward the hole
        float x = fromHole.x;
        vec2 flowAt = p + vec2(0.0, smoothstep(120.0, 400.0, -x) * (9.0 * sin(x * 0.017 + t * 1.25) + 3.2 * sin(x * 0.043 + t * 2.1)));
        if (near(flowBox, flowAt)) {
            float joined = max(smoothstep(245.0, 190.0, length(level * vec2(1.0, 3.0))), smoothstep(118.0, 88.0, radius));
            vec4 flow = part(flowMap, flowBox, flowAt, -0.25) * (1.0 - joined);
            float run = wave(x * 0.021 - t * 2.1 + 1.8 * sin(fromHole.y * 0.024 + t * 0.47));
            flow.rgb *= 0.74 + 0.6 * run * run;
            flow.rgb += flow.a * vec3(0.5, 0.9, 1.0) * pow(run, 6.0) * 0.32;
            color = over(color, flow);
        }
        vec2 violetAt = p + vec2(0.0, smoothstep(150.0, 400.0, x) * (6.0 * sin(x * 0.021 + t * 1.5) + 2.4 * sin(x * 0.05 + t * 2.4)));
        if (near(violetBox, violetAt)) {
            vec4 arm = part(violetMap, violetBox, violetAt, -0.25) * (1.0 - smoothstep(205.0, 145.0, radius));
            float run = wave(x * 0.034 + t * 3.1 + 2.0 * sin(fromHole.y * 0.05 + t * 0.6));
            arm.rgb *= 0.8 + 0.42 * run;
            arm.rgb += arm.a * vec3(0.8, 0.66, 1.0) * pow(run, 4.0) * 0.2;
            color = over(color, arm);
        }

        float nearby = 1.0 - length(level / vec2(400.0, 140.0));
        if (nearby > 0.0) {
            // Where on the disk the light at this pixel comes from: its distance from the hole in units and its direction. The far side's
            // light is bent up and over the hole, after Beloborodov, and pressed together there to stay clear of the mouth
            float under = max(-up, 0.0);
            float light = (from + max(from - horizon, 0.0) * ${PRESS} * smoothstep(0.0, 0.6, up)) / ${UNIT};
            float lean = ${LEAN / FLAT} * up;
            float across = 1.0 / sqrt(1.0 + lean * lean);
            float behind = lean * across;
            float bent = 0.5 * (1.0 + behind) / max(1.0 - behind, 0.001);
            float orbit = sqrt(bent * bent + light * light / (across * across)) - bent;
            vec2 facing = across * vec2(level.x / radius, up / ${FLAT});
            float angle = atan(facing.y, facing.x);

            // The side coming toward the viewer burns brighter, as on every disk that turns
            float toward = 0.5 - 0.5 * facing.x;
            float beam = 0.68 + 0.8 * toward * toward;

            // Two arms of matter winding in, grooves between its lanes, and one hot clump on its way round with a tail behind it
            float wound = angle - 2.6 * log(max(orbit, 1.0)) - t * 1.5;
            float arms = wave(2.0 * wound);
            float lanes = wave(orbit * 5.2 + 0.8 * sin(3.0 * wound));
            float lap = fract((angle - t * 1.9) / tau);
            float clump = pow(lap, 6.0) * smoothstep(1.0, 0.86, lap) * smoothstep(1.3, 0.2, abs(orbit - 3.9));
            float body = smoothstep(2.75, 3.25, orbit) * smoothstep(8.4, 3.2, orbit);
            float disk = body * (0.16 + 0.62 * arms * arms + 0.5 * lanes * lanes) * beam + clump * (0.35 + 0.75 * toward);
            disk *= 1.0 + 0.7 * uGulp.x;
            vec3 hot = mix(vec3(0.86, 0.95, 1.0), vec3(1.0, 0.84, 0.52), 0.45 + 0.55 * uGulp.x);
            vec3 tone = mix(violet, cyan, smoothstep(0.2, 0.75, toward));
            tone = mix(tone, hot, smoothstep(4.6, 3.0, orbit) * (0.55 + 0.45 * uGulp.x));
            vec3 shine = tone * disk * (1.3 + 0.8 * under);

            // The ring of light a spark leaves goes out over the disk's plane, and over the hole as the disk's light does
            float ripple = (orbit - uGulp.y) / 0.75;
            shine += mix(vec3(0.66, 0.92, 1.0), uSpark, 0.6) * exp(-ripple * ripple) * uGulp.z * 0.8;

            // The photon ring: light that went round the hole before it left. It is gold where it stands against the evening and covers what
            // is behind it, since light added to a bright sky would only turn white. Around it all is a soft breath of light
            float evening = smoothstep(-0.45, 0.35, up);
            vec3 rim = mix(mix(vec3(0.62, 0.5, 1.0), vec3(0.6, 0.95, 1.0), toward), sun, evening);
            // The gold is a brush stroke, widest over the top and thin at both ends, with a line of cream along it
            float stroke = mix(0.6, 6.6, smoothstep(-0.3, 0.75, up));
            float band = abs(from - horizon - stroke * 0.8);
            float soft = max(0.9, 0.6 * uGrain);
            float ring = max(smoothstep(8.0, 0.0, abs(from - horizon - 2.0)) * (0.3 + 0.55 * toward) * (1.0 - evening), smoothstep(stroke + soft, stroke - soft, band) * smoothstep(-0.42, -0.1, up));
            ring += 0.3 * uGulp.x * smoothstep(8.0, 0.0, abs(from - horizon - 3.0));
            rim = mix(mix(mix(vec3(0.62, 0.5, 1.0), vec3(0.6, 0.95, 1.0), toward), vec3(1.0, 0.64, 0.31), evening), vec3(1.0, 0.94, 0.74), evening * smoothstep(0.42, 0.2, band / stroke));
            float breath = exp(-max(from - horizon, 0.0) / 26.0) * smoothstep(0.0, 0.25, nearby) * step(horizon, from);
            shine += mix(mix(violet, cyan, toward), sun, 0.6 * evening) * breath * (0.09 + 0.03 * sin(t * 0.9) + 0.2 * uGulp.x);

            shine += falling(p, 0, ${DUST}, 0.8) * max(step(up, 0.0), smoothstep(horizon - 4.0, horizon + 2.0, from));
            // The disk is dark matter between its lights, so it stands out against the evening and the water
            float outside = max(step(up, 0.0), smoothstep(horizon - 6.0, horizon + 4.0, from));
            color.rgb = mix(color.rgb, vec3(0.055, 0.06, 0.26), min(1.0, body * 1.6) * 0.66 * outside);
            // Its near side hides what it crosses
            color.rgb = color.rgb * (1.0 - 0.85 * min(1.0, 1.3 * disk)) + shine;
            color.rgb = mix(color.rgb, rim, min(1.0, ring));
        }

        // The nearest wave passes in front of it, and its light glitters there as a low sun's does
        // It is drawn up toward the hole and closer together there
        vec2 drawn = afloat + vec2(uView.x * 3.0 + x * 0.35 * climb, climb * (27.0 + 4.0 * sin(t * 1.7)) + 0.6 * inward);
        vec4 nearest = water(drawn, 2.0, 1544.0, uTide.z);
        color = over(color, nearest);
        float glitter = sin(p.y * 0.52 + 2.4 * sin(p.x * 0.031 + t * 0.8) - t * 1.3) * sin(p.x * 0.043 - t * 0.9 + 1.7 * sin(p.y * 0.21 + t * 0.6));
        float path = exp(-x * x / (2600.0 + 190.0 * max(p.y - 1540.0, 0.0)));
        color.rgb += sun * nearest.a * path * smoothstep(0.25, 0.95, glitter) * (0.55 + 0.6 * uGulp.x);
    }

    // The eyes, the brows and the crescents, left and right
    vec2 cloud = vec2(1.6 * sin(p.y * 0.09 + t * 0.8), 2.3 * sin(p.x * 0.05 + t * 1.05));
    vec2 tilt = vec2(0.9989, 0.0473);
    ${[0, 1]
        .map(
            // Written out twice, since some drivers read pictures badly inside a loop
            (i) => `{
        const int i = ${i};
        float right = float(i);
        float side = right * 2.0 - 1.0;

        vec2 local = turn(vec2(tilt.x, -tilt.y)) * (p - eyeMiddle[i] - uEyes[i].xy);
        vec2 at = eyeMiddle[i] + turn(tilt) * ((local - vec2(0.0, uBlink * 14.0)) / uEyes[i].zw);
        if (near(eyesBox, at)) {
            vec4 eye = oneOf(eyesMap, eyesBox, at, 1014.0, side);
            vec2 glint = eyeMiddle[i] + vec2(-24.0, -34.0) + uGaze * vec2(26.0, 20.0);
            eye.rgb += eye.a * smoothstep(40.0, 6.0, length(at - glint)) * 0.2;
            // Two curved lids close over it, and the last sliver goes dark
            float bow = clamp(local.x / 72.0, -1.6, 1.6);
            bow *= bow;
            float upper = mix(-185.0, 50.0, uBlink) + 22.0 * bow * (0.3 + 0.7 * uBlink);
            float lower = mix(165.0, 50.0, pow(uBlink, 1.4)) - 10.0 * bow * uBlink;
            float soft = mix(18.0, 8.0, uBlink);
            float open = smoothstep(upper - soft, upper + soft, local.y) * smoothstep(lower + soft, lower - soft, local.y);
            color = over(color, eye * mix(1.0, open * smoothstep(1.0, 0.86, uBlink), smoothstep(0.0, 0.08, uBlink)));
        }

        // The brows are clouds, whose edges drift
        at = browMiddle[i] + turn(uBrows[i].zw) * (p - browMiddle[i] - uBrows[i].xy) + cloud;
        color = over(color, oneOf(browsMap, browsBox, at, 1014.0, side));

        // The crescents rock as small moons, and a glint crosses their facets now and then
        at = cheekMiddle[i] + turn(uCheeks[i].zw) * (p - cheekMiddle[i] - uCheeks[i].xy);
        vec4 cheek = oneOf(crescentsMap, crescentsBox, at, 1024.0, side);
        float glare = dot(at - cheekMiddle[i], vec2(-0.7 * side, 0.7)) / 56.0 - fract(t / (6.5 + 1.6 * right) + 0.4 * right) * 9.0 + 3.0;
        color = over(color, vec4(cheek.rgb * (1.0 + 0.8 * exp(-glare * glare * 5.0)), cheek.a));
    }`,
        )
        .join("\n    ")}

    // The mouth: light strikes, runs through its two strokes from left to right, the lower one a moment later, holds and sinks back
    if (near(wavesBox, p)) {
        float late = smoothstep(1187.0, 1207.0, p.y);
        float front = (p.x - 878.0) / 270.0 - (uCharge.x - 0.05 * late) * 1.32 + 0.04;
        float strike = 1.0 - smoothstep(0.0, 0.62, uCharge.x);
        float edge = exp(-front * front / 0.02) * (1.0 - smoothstep(0.82, 1.0, uCharge.x));
        float lit = max(smoothstep(0.18, -0.14, front), strike * (0.42 - 0.08 * late));
        float halo = part(lightMap, lightBox, p, 0.0).a * smoothstep(1.0, 0.55, length((p - vec2(1013.0, 1198.0)) / vec2(180.0, 155.0)));
        color.rgb += mix(cyan, vec3(0.72, 0.98, 1.0), strike * 0.38 * uCharge.y) * halo *
            (uGlow * 0.65 + 0.07 + 0.04 * sin(t * 0.85) + (lit * 1.08 + edge * 0.55) * uCharge.y);
        vec4 stroke = part(wavesMap, wavesBox, p, -0.25);
        stroke.rgb *= 1.0 + lit * uCharge.y * (0.95 + 1.25 * smoothstep(0.5, 0.92, stroke.r / max(stroke.a, 0.01)));
        stroke.rgb += mix(vec3(0.52, 0.94, 1.0), vec3(0.84, 0.99, 1.0), strike * 0.55) * stroke.a * (edge * 0.62 + strike * 0.24) * uCharge.y;
        color = over(color, stroke);
    }

    // A spark crosses in front of the face, and behind the hole
    color.rgb += falling(p, ${DUST}, ${FALLING}, 0.0) * max(step(up, 0.0), smoothstep(horizon - 4.0, horizon + 2.0, from));

    // The light on the glass moves against everything behind it, and a gleam crosses it now and then
    vec4 sheen = part(sheenMap, sheenBox, p + uView * vec2(7.0, 5.0), 0.0);
    float gleam = dot(vUv - 0.5, vec2(0.74, 0.5)) - fract(t / 11.0) * 3.4 + 2.2;
    color.rgb += sheen.rgb * (1.0 + 1.5 * exp(-gleam * gleam * 40.0)) * (1.0 - color.rgb);
    color.rgb = mix(color.rgb, shadowTone, cover.r / glass);
    shown = color * glass;
}`

const nextFrame = () => new Promise((resolve) => requestAnimationFrame(resolve))

// The glass as a WebGL2 picture in its slot, or null without WebGL2. load() rejects if anything is missing or it was released
function createFace(slot, onLost) {
    const canvas = document.createElement("canvas")
    const gl = canvas.getContext("webgl2", { antialias: false, depth: false })
    if (!gl) return null
    canvas.style.cssText = "display:block;width:100%;height:100%"
    canvas.addEventListener("webglcontextlost", onLost)
    const program = gl.createProgram()
    const uniforms = {}
    let size = [1, 1]
    let finest = 2
    const watching = new ResizeObserver(([{ contentRect }]) => (size = [contentRect.width, contentRect.height]))
    watching.observe(slot)

    return {
        canvas,
        async load() {
            const pictures = Object.keys(PARTS).map(async (name) => {
                const file = await fetch(`${ART}face/${name}.${name === "glass" ? "webp" : "avif"}`)
                return createImageBitmap(await file.blob(), {
                    premultiplyAlpha: "premultiply",
                    colorSpaceConversion: "none",
                })
            })
            for (const [type, source] of [
                [gl.VERTEX_SHADER, VERTEX],
                [gl.FRAGMENT_SHADER, FRAGMENT],
            ]) {
                const shader = gl.createShader(type)
                gl.shaderSource(shader, source)
                gl.compileShader(shader)
                gl.attachShader(program, shader)
            }
            gl.linkProgram(program)
            const bitmaps = await Promise.all(pictures)
            // Asking for the program before the driver has built it would hold the page up
            const parallel = gl.getExtension("KHR_parallel_shader_compile")
            while (parallel && !gl.getProgramParameter(program, parallel.COMPLETION_STATUS_KHR)) await nextFrame()
            if (!gl.getProgramParameter(program, gl.LINK_STATUS))
                throw new Error(
                    `The face did not build: ${gl
                        .getAttachedShaders(program)
                        .map((one) => gl.getShaderInfoLog(one))
                        .join(" ")}`,
                )
            gl.useProgram(program)
            for (const [unit, name] of Object.keys(PARTS).entries()) {
                gl.activeTexture(gl.TEXTURE0 + unit)
                gl.bindTexture(gl.TEXTURE_2D, gl.createTexture())
                gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, bitmaps[unit])
                gl.generateMipmap(gl.TEXTURE_2D)
                gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR)
                gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, name === "water" ? gl.REPEAT : gl.CLAMP_TO_EDGE)
                gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE)
                gl.uniform1i(gl.getUniformLocation(program, `${name}Map`), unit)
                bitmaps[unit].close()
                await nextFrame()
            }
            const setters = {
                [gl.FLOAT]: "uniform1fv",
                [gl.FLOAT_VEC2]: "uniform2fv",
                [gl.FLOAT_VEC3]: "uniform3fv",
                [gl.FLOAT_VEC4]: "uniform4fv",
            }
            for (let i = 0; i < gl.getProgramParameter(program, gl.ACTIVE_UNIFORMS); i++) {
                const { name, type } = gl.getActiveUniform(program, i)
                const place = gl.getUniformLocation(program, name)
                if (setters[type]) uniforms[name.replace("[0]", "")] = (values) => gl[setters[type]](place, values)
            }
        },
        // A machine that can't keep up draws a quarter of the pixels
        coarser: () => (finest = 1),
        draw(values) {
            const [width, height] = size.map((length) => Math.max(1, Math.round(length * finest)))
            if (canvas.width !== width || canvas.height !== height) Object.assign(canvas, { width, height })
            gl.viewport(0, 0, width, height)
            uniforms.uGrain([PARTS.glass[2] / width])
            for (const name in values) uniforms[name](values[name])
            gl.drawArrays(gl.TRIANGLES, 0, 3)
        },
        release() {
            watching.disconnect()
            canvas.removeEventListener("webglcontextlost", onLost)
            canvas.remove()
            gl.getExtension("WEBGL_lose_context")?.loseContext()
        },
    }
}

const between = (from, to) => mix(from, to, Math.random())

// What the face, the cap and the bow tie do by themselves: blinks, glances, a brow lifted now and then, crescents that rock, a cap
// that fills with the breath and a bow tie that wiggles. Shares are of a picture's size, turns are radians, times are seconds
function createLife() {
    let last = 0
    let blinkAt = -9
    let twice = false
    let nextBlink = between(3.4, 7.5)
    let bowAt = -9
    let nextBow = between(4.3, 5.9)
    let browAt = -9
    let lifting = 0
    let nextBrow = 4
    let nextLook = 1.5
    let wander = [0, 0]
    const speed = [0, 0]
    const air = { breath: 0, charge: 0, fold: 0, fan: 0 }
    const pose = {
        eyes: new Float32Array(8),
        brows: new Float32Array(8),
        cheeks: new Float32Array(8),
        gaze: [0, 0],
        blink: 0,
        cap: [1, 1, 0],
        fold: [1, 1, 0],
        fan: [1, 1, 0],
        bow: [1, 1, 0],
    }
    // How open the eyes are, 0 to 1: they close quickly and open a little slower
    const lids = (age) => {
        if (age <= 0 || age >= 0.28) return 1
        return age < 0.12 ? 1 - Math.min(1, age / 0.07) ** 2 : 1 - (1 - (age - 0.12) / 0.16) ** 2
    }
    const blink = (at) => {
        // A quick second tap doesn't tear the lids open again
        if (at - blinkAt < 0.28) return
        blinkAt = at
        twice = false
    }

    return {
        pose,
        blink,
        // gaze is where it looks, each from -1 to 1, or null to look around by itself. The rest go from 0 to 1, but the spark's age
        update(t, { gaze, attention, joy, breath, charge, sparkAge }) {
            const step = t - last
            last = t

            // Nothing else starts while a spark strikes
            const quiet = sparkAge > 0.6
            if (t >= nextBlink && quiet) {
                blink(t)
                twice = Math.random() < 0.22
                nextBlink = t + between(3.4, 7.5)
            }
            if (t >= nextBow && quiet) {
                bowAt = t
                nextBow = t + between(4.3, 5.9)
            }
            if (t >= nextBrow) {
                browAt = t
                lifting = Math.floor(Math.random() * 3)
                nextBrow = t + between(5, 11)
            }
            // Mostly near the middle, sometimes well to one side, which often brings a blink
            if (t >= nextLook) {
                const far = Math.random() < 0.3
                const reach = far ? 1 : 0.6
                wander = [between(-reach, reach), between(-reach, reach) * 0.7]
                nextLook = t + between(1.1, 4.2)
                if (far && Math.random() < 0.4 && t - blinkAt > 1) blink(t)
            }
            const age = t - blinkAt
            const dip = 1 - (twice ? Math.min(lids(age), lids(age - 0.34)) : lids(age))
            pose.blink = dip

            // The exact step of a spring that settles in about a third of a second, so a long frame lands where many short ones would
            const decay = Math.exp(-step * 13)
            const target = gaze ?? wander
            for (const i of [0, 1]) {
                const away = pose.gaze[i] - target[i]
                const pull = (speed[i] + 13 * away) * step
                pose.gaze[i] = target[i] + (away + pull) * decay
                speed[i] = (speed[i] - 13 * pull) * decay
            }
            const [x, y] = pose.gaze

            const since = (t - browAt) / 1.1
            const lifted = since < 1 ? Math.sin(Math.PI * Math.min(1, since * 1.15)) ** 2 : 0
            const squash = smoothstep(0, 0.85, dip)
            for (const i of [0, 1]) {
                const side = i ? -1 : 1
                const swell = 0.012 * Math.sin((TAU * t) / (6.1 + i * 1.3) + i * 2)
                const wide = 1 + swell + 0.035 * attention - 0.02 * x * Math.abs(x) * side
                const tall = 1 - swell * 0.6 + 0.04 * attention - 0.2 * joy
                pose.eyes.set([x * 22, y * 15.8, wide * (1 + 0.055 * squash), tall * (1 - 0.28 * squash)], i * 4)

                const sway = Math.sin((TAU * t) / (7.3 + i * 2.1) + i * 1.7)
                const alone = lifting === 2 || lifting === i ? lifted : 0
                const drift = 1.8 * Math.sin((TAU * t) / (5.3 + i))
                const browTurn = alone * 0.075 * side + sway * 0.018 + x * 0.016
                const browY = -alone * 15 - attention * 8 - joy * 6 + dip * 7 + y * 3 + drift
                pose.brows.set([x * 5 + sway * 3, browY, Math.cos(browTurn), -Math.sin(browTurn)], i * 4)

                const rock = 0.07 * Math.sin((TAU * t) / (8.7 + i * 2.3) + i * 3)
                const cheekX = Math.cos((TAU * t) / (11 + i * 3)) * 3 * side + x * 3
                const cheekY = Math.sin((TAU * t) / (6.7 + i * 1.4) + i) * 4 - attention * 3 - joy * 10 + y * 2
                pose.cheeks.set([cheekX, cheekY, Math.cos(rock), -Math.sin(rock)], i * 4)
            }

            // The cap fills after the breath and the mouth's light, and its fold and fan after the cap. It only ever grows, so the
            // painted cap never shows behind it
            const follow = (name, to, lag) => (air[name] += (to - air[name]) * (1 - Math.exp(-step / lag)))
            follow("breath", breath, 0.4)
            follow("charge", charge, 0.4)
            const filled = Math.max(air.breath, air.charge)
            follow("fold", filled, 0.6)
            follow("fan", filled, 0.9)
            pose.cap = [
                1 + 0.007 * air.breath + 0.005 * air.charge,
                1 + 0.018 * air.breath + 0.014 * air.charge,
                x * 0.004,
            ]
            pose.fold = [1 + 0.006 * air.fold, 1 + 0.018 * air.fold, 0]
            pose.fan = [1 + 0.012 * air.fan, 1 + 0.04 * air.fan, 0]

            // A few small swings from its knot that start softly and die away
            const swung = clamp((t - bowAt) / 1.6, 0, 1)
            const swing = Math.sin((TAU * swung * 1.6) / 0.5) * smoothstep(0, 0.25, swung * 1.6) * (1 - swung) ** 2
            const grown = 1 + 0.015 * Math.sin(Math.PI * swung) ** 2
            pose.bow = [grown, grown, 0.065 * swing]
        },
    }
}

const picture = async (name) => {
    const image = new Image()
    image.src = `${ART}${name}.avif`
    await image.decode()
    return image
}

// Lays a picture of the conductor's own size over it, in the page's order or above its glass, whose box may have a level of its own.
// One that grows and turns does so around its origin
const lay = (element, zIndex = "auto", origin) => {
    element.ariaHidden = "true"
    element.style.cssText = `position:absolute;inset:0;width:100%;height:100%;max-width:none;pointer-events:none;z-index:${zIndex}`
    if (origin) Object.assign(element.style, { transformOrigin: origin, willChange: "transform" })
    return element
}
const move = (element, [x, y, turn]) => (element.style.transform = `scale(${x}, ${y}) rotate(${turn}rad)`)

// Brings the conductor to life over its painted picture, or gives null without WebGL2. ready resolves once it shows. Only somebody who is already
// there when it does sees its face come over the painted one
function createLiving(conductor, mascot, slot, onLost, isSeen) {
    const face = createFace(slot, onLost)
    if (!face) return null
    const cap = lay(document.createElement("div"), 3, "49.7% 45%")
    const body = lay(document.createElement("canvas"))
    body.dataset.fxBowBody = ""
    let cloth = null
    let released = false

    const load = async () => {
        const [fan, fold, seat, bow, under] = await Promise.all([...LAYERS.map(picture), mascot.decode(), face.load()])
        if (released) return
        // A turned bow tie would show the painted one behind it, so a copy of the conductor without its bow tie takes over
        Object.assign(body, { width: bow.naturalWidth, height: bow.naturalHeight })
        const pen = body.getContext("2d")
        pen.drawImage(mascot, 0, 0, body.width, body.height)
        pen.globalCompositeOperation = "destination-out"
        pen.drawImage(bow, 0, 0)
        pen.globalCompositeOperation = "source-over"
        pen.drawImage(under, 0, 0)
        mascot.after(body)
        mascot.style.visibility = "hidden"
        cap.append(...[fan, fold].map((part) => lay(part, "auto", "49.7% 33.5%")), lay(seat))
        conductor.append(cap, lay(bow, 4, "49.23% 94.51%"))
        conductor.style.willChange = "transform"
        slot.append(face.canvas)
        if (isSeen()) face.canvas.animate([{ opacity: 0 }, { opacity: 1 }], 600)
        cloth = { fan, fold, bow }
    }

    return {
        face,
        ready: load(),
        get shown() {
            return cloth !== null
        },
        render(pose, values) {
            const { eyes: uEyes, brows: uBrows, cheeks: uCheeks, gaze: uGaze } = pose
            face.draw({ uEyes, uBrows, uCheeks, uGaze, uBlink: [pose.blink], ...values })
            move(cap, pose.cap)
            for (const name in cloth) move(cloth[name], pose[name])
        },
        release() {
            released = true
            face.release()
            for (const layer of [cap, body, cloth?.bow]) layer?.remove()
            mascot.style.visibility = conductor.style.transform = conductor.style.willChange = ""
        },
    }
}

/**
 * Where the water in the glass is: how far each wave has drifted, how far it leans and how rough it is. Its waves drift past each other,
 * the middle one the other way. The glass tilts and the water does not: it runs to the low side, piles up there, swings past level and
 * settles, as in a glass that is carried
 */
function createTide() {
    // More than the tilt itself, which is small, so the water can be seen to answer it
    const gain = 2.2
    const pull = TAU / 1.9
    let lean = 0
    let speed = 0
    return (time, step, tilt) => {
        // In short steps, so a slow frame can't throw the water out of the glass
        const parts = Math.ceil(step * 60)
        for (let i = 0; i < parts; i++) {
            speed += ((-Math.tan(tilt) * gain - lean) * pull ** 2 - 0.34 * pull * speed) * (step / parts)
            lean += speed * (step / parts)
        }
        // The nearest wave runs the furthest
        const drift = (seconds, run) => ((time / seconds) % 1) * 1024 - lean * run
        return {
            waves: [drift(34, 700), drift(-23, 1000), drift(16, 1700), lean + 0.005 * Math.sin(time * 0.62)],
            chop: Math.min(1, Math.abs(speed) * 9),
        }
    }
}

/**
 * Lets the conductor inside `section` live: `[data-fx-conductor]` holds the picture `[data-fx-mascot]` and the box of its glass,
 * `[data-fx-face]`. It follows the Animations switch by itself, moves only while it is on screen, and carries on where it stopped
 */
export function mountFluxerlyMascot(section) {
    const [conductor, mascot, slot] = ["conductor", "mascot", "face"].map((name) =>
        section.querySelector(`[data-fx-${name}]`),
    )
    if (!conductor || !mascot || !slot) return
    const colors = AREAS.map(({ rgb }) => rgb.split(" ").map(Number))
    const minding = [conductor, ...section.querySelectorAll(".fx-visit")]
    const page = document.documentElement

    let onScreen = false
    let living = null
    let failed = false
    const life = createLife()
    const tide = createTide()
    let frame = 0
    let before = 0
    // Its own clock runs only while it moves, so it carries on where it stopped
    let time = 0
    let pace = 0
    // The latest spark, the last one the hole took in, whose flare goes on until the next is there, and a tap that waits its turn
    let spark = { ...MOUTH, at: -9, color: colors[0] }
    let taken = spark
    let waiting = null
    let nextSpark = 4
    let sparks = 0
    let joyAt = -9
    let glow = 0
    let gaze = [0, 0]
    let gazeAt = -9
    let pointer = [0, 0]
    const view = [0, 0]
    const path = new Float32Array(FALLING * 4)
    const look = new Float32Array(FALLING * 4)

    const drop = (from) => {
        // One on its way in finishes first, its tail too
        const busy = time - spark.at < SPARK_GONE + 0.2
        waiting = busy ? from : null
        if (busy) return
        spark = { ...from, at: time, color: colors[sparks++ % colors.length] }
        nextSpark = time + between(6.4, 8.6)
    }
    // How bright the mouth is after a spark struck: it lights at once, holds and sinks back
    const charged = (age) => (1 - (1 - Math.min(1, age / 0.075)) ** 2) * (1 - smoothstep(0.97, 3.02, age))

    const draw = (now) => {
        const step = before ? Math.min(0.1, (now - before) / 1000) : 0
        before = now
        time += step
        pace += (step - pace) * 0.1
        if (pace > 0.04) living.face.coarser()
        if (waiting) drop(waiting)
        else if (time >= nextSpark) drop(MOUTH)
        const sparkAge = time - spark.at
        if (sparkAge > SPARK_GONE - 0.12) taken = spark
        const takenAge = time - taken.at

        // Eye contact while the pointer moves and a moment longer. Then it looks around by itself
        const contact = time - gazeAt < 3.5
        const attention = minding.some((part) => part.matches(":focus-visible") || (contact && part.matches(":hover")))
        glow += ((attention ? 1 : 0) - glow) * (1 - Math.exp(-step * (attention ? 5 : 3)))
        for (const i of [0, 1])
            view[i] += ((contact ? pointer[i] : 0) - view[i]) * (1 - Math.exp(-step * (contact ? 7.5 : 2.6)))

        const charge = Math.max(charged(sparkAge), charged(takenAge))
        const run = 1 - (1 - Math.min(1, sparkAge / 0.42)) ** 2.2
        const joy = Math.exp(-(time - joyAt) / 0.45)
        const breath = 0.5 - 0.5 * Math.cos((TAU * time) / 7.5)
        life.update(time, { gaze: contact ? gaze : null, attention: glow, joy, breath, charge, sparkAge })

        const lean = 0.9 * Math.sin((TAU * time) / 13) + 1.4 * view[0]
        const water = tide(time, step, (lean * TAU) / 360)

        fallIn(time, sparkAge, spark, path, look)
        living.render(life.pose, {
            uTime: [time],
            uGlow: [Math.max(glow, joy * 0.9)],
            uView: view,
            uCharge: [run, charge],
            uSpark: taken.color.map((part) => part / 255),
            uPath: path,
            uLook: look,
            uGulp: gulp(takenAge),
            uTide: water.waves,
            uChop: [water.chop],
        })
        // It floats, breathes, sways and leans toward the pointer
        const bob = -0.55 * (1 - Math.cos((TAU * time) / 6.5))
        conductor.style.transform = `translate(${-1.2 * view[0]}%, ${bob}%) rotate(${lean}deg) scale(${1 + 0.0035 * breath})`
    }
    const tick = (now) => {
        frame = requestAnimationFrame(tick)
        draw(now)
    }

    const rest = () => {
        living?.release()
        living = null
    }
    // The picture stays for good
    const fail = () => {
        failed = true
        rest()
        follow()
    }
    // Makes, moves or rests it, whichever fits what is on screen now
    const follow = () => {
        if (page.hasAttribute("data-still")) rest()
        else if (!living && !failed) {
            const made = (living = createLiving(conductor, mascot, slot, fail, () => onScreen))
            failed = !made
            made?.ready.then(
                () => {
                    if (living !== made) return
                    // Out of sight nothing moves, and its first picture is there before anybody is
                    if (!frame) draw(performance.now())
                    follow()
                },
                (error) => {
                    if (living !== made) return
                    console.warn("The conductor stays a picture", error)
                    fail()
                },
            )
        }
        const moves = Boolean(onScreen && !document.hidden && living?.shown)
        if (moves === Boolean(frame)) return
        cancelAnimationFrame(frame)
        frame = moves ? requestAnimationFrame(tick) : 0
        before = 0
    }
    new IntersectionObserver((entries) => {
        onScreen = entries.at(-1).isIntersecting
        follow()
    }).observe(conductor)
    new MutationObserver(follow).observe(page, { attributeFilter: ["data-still"] })
    document.addEventListener("visibilitychange", follow)

    const watch = ({ clientX, clientY }) => {
        if (!frame) return
        const box = conductor.getBoundingClientRect()
        const away = [clientX - box.left - box.width * 0.4837, clientY - box.top - box.height * 0.5791]
        // All the way to one side once the pointer is a head's width away
        const reach = Math.max(box.width, Math.hypot(...away))
        gaze = away.map((length) => length / reach)
        gazeAt = time
        pointer = [(clientX / innerWidth) * 2 - 1, (clientY / innerHeight) * 2 - 1]
    }
    addEventListener("pointermove", watch, { passive: true })
    conductor.addEventListener("click", (event) => {
        // One joy at a time. Quick taps do not start it over
        if (!frame || time - joyAt < JOY) return
        joyAt = time
        life.blink(time)
        // A key press has no place, and a spark from inside the hole would be odd, so those leave the mouth
        const box = slot.getBoundingClientRect()
        const [left, top, width, height] = PARTS.glass
        const from = {
            x: clamp(left + ((event.clientX - box.left) / box.width) * width, left + 60, left + width - 60),
            y: clamp(top + ((event.clientY - box.top) / box.height) * height, top + 60, top + height - 60),
        }
        const placed = event.detail > 0 && Math.hypot(from.x - HOLE.x, from.y - HOLE.y) > 200
        if (placed) watch(event)
        drop(placed ? from : MOUTH)
    })
}
