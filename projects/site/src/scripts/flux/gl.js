// The few WebGL2 helpers the current, the box and the things around it share

/** Fixed for the lifetime of the canvas by the first getContext call */
export const contextOptions = {
    alpha: false,
    antialias: false,
    depth: false,
    stencil: false,
    powerPreference: "low-power",
}

export const FULL_VS = `#version 300 es
void main(){vec2 p=vec2((gl_VertexID<<1)&2,gl_VertexID&2);gl_Position=vec4(p*2.-1.,0,1);}`

const shader = (gl, type, source) => {
    const made = gl.createShader(type)
    gl.shaderSource(made, source)
    gl.compileShader(made)
    return made
}

/**
 * Starts the programs and resolves when every one is linked, without blocking the page where the browser can say so. Resolves to
 * null when the canvas is lost before that. Each result is `{ use, u }`, with the uniform locations by name. Reading those waits for the graphics
 * driver, so it is put off while `busy` says so
 */
export async function programs(gl, sources, busy) {
    const parallel = gl.getExtension("KHR_parallel_shader_compile")
    const jobs = Object.entries(sources).map(([name, [vs, fs]]) => {
        const program = gl.createProgram(),
            parts = [shader(gl, gl.VERTEX_SHADER, vs), shader(gl, gl.FRAGMENT_SHADER, fs)]
        for (const part of parts) gl.attachShader(program, part)
        gl.linkProgram(program)
        return { name, program, parts }
    })
    while (parallel && !jobs.every(({ program }) => gl.getProgramParameter(program, parallel.COMPLETION_STATUS_KHR))) {
        await new Promise((next) => setTimeout(next, 16))
        if (gl.isContextLost()) return null
    }
    while (busy?.()) await new Promise((next) => setTimeout(next, 50))
    if (gl.isContextLost()) return null
    const made = {}
    for (const { name, program, parts } of jobs) {
        if (!gl.getProgramParameter(program, gl.LINK_STATUS))
            throw new Error(`${name}: ${parts.map((part) => gl.getShaderInfoLog(part)).join(" ")}`)
        for (const part of parts) gl.deleteShader(part)
        const u = {}
        for (let i = gl.getProgramParameter(program, gl.ACTIVE_UNIFORMS) - 1; i >= 0; i--) {
            const { name: uniform } = gl.getActiveUniform(program, i)
            u[uniform.replace("[0]", "")] = gl.getUniformLocation(program, uniform)
        }
        made[name] = { use: () => gl.useProgram(program), u }
    }
    return made
}

/** A texture from a picture or a canvas, with premultiplied alpha and smaller copies for soft and distant use. `slanted` keeps it sharp where it
 * is seen from the side */
export function pictureTexture(gl, source, slanted = false) {
    const texture = gl.createTexture()
    gl.bindTexture(gl.TEXTURE_2D, texture)
    // A bitmap was premultiplied when it was decoded
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, !(source instanceof ImageBitmap))
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, source)
    gl.generateMipmap(gl.TEXTURE_2D)
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE)
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE)
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR)
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR)
    const sides = slanted && gl.getExtension("EXT_texture_filter_anisotropic")
    if (sides) gl.texParameterf(gl.TEXTURE_2D, sides.TEXTURE_MAX_ANISOTROPY_EXT, 8)
    return texture
}

export const smooth = (from, to, x) => {
    const t = Math.min(1, Math.max(0, (x - from) / (to - from)))
    return t * t * (3 - 2 * t)
}
export const mix = (a, b, t) => a + (b - a) * t

/** Soft noise in three directions, read from a small picture. Worked out in the program instead, a graphics driver takes seconds to prepare a program
 *  that uses it often, and a phone draws it slowly */
export const NOISE = `uniform sampler2D GRAIN;
float vn(vec3 x){vec3 i=floor(x),f=x-i;f=f*f*(3.-2.*f);vec2 g=textureLod(GRAIN,(i.xy+vec2(37.,239.)*i.z+f.xy+.5)/256.,0.).yx;return mix(g.x,g.y,f.z);}`

const grains = new WeakMap()
/** Hands a program that picture. Its two colors are neighboring layers of the noise, so one look into it is enough */
export function useNoise(gl, u) {
    if (!grains.has(gl) || !gl.isTexture(grains.get(gl))) {
        const side = 256,
            one = new Uint8Array(side * side),
            both = new Uint8Array(side * side * 2)
        // The same every time, so the sky in the box is too. This start gives it bright clouds
        for (let i = 0, k = 7; i < one.length; i++) one[i] = (k = (Math.imul(k, 1664525) + 1013904223) >>> 0) >>> 24
        for (let y = 0; y < side; y++)
            for (let x = 0; x < side; x++) {
                both[(y * side + x) * 2] = one[((y + 239) % side) * side + ((x + 37) % side)]
                both[(y * side + x) * 2 + 1] = one[y * side + x]
            }
        const texture = gl.createTexture()
        gl.bindTexture(gl.TEXTURE_2D, texture)
        gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1)
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.RG8, side, side, 0, gl.RG, gl.UNSIGNED_BYTE, both)
        gl.pixelStorei(gl.UNPACK_ALIGNMENT, 4)
        for (const [key, value] of [
            [gl.TEXTURE_MIN_FILTER, gl.LINEAR],
            [gl.TEXTURE_MAG_FILTER, gl.LINEAR],
            [gl.TEXTURE_WRAP_S, gl.REPEAT],
            [gl.TEXTURE_WRAP_T, gl.REPEAT],
        ])
            gl.texParameteri(gl.TEXTURE_2D, key, value)
        grains.set(gl, texture)
    }
    gl.activeTexture(gl.TEXTURE2)
    gl.bindTexture(gl.TEXTURE_2D, grains.get(gl))
    gl.uniform1i(u.GRAIN, 2)
    gl.activeTexture(gl.TEXTURE0)
}
