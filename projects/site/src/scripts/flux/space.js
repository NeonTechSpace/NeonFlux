// The space the box and its door stand in. The eye looks at it from the front, and half a box is one unit

/** How far the eye stands away */
export const EYE = 5

/** For a program that has to know where the door stands: its right, its up and the way out of it, its middle, and half its width and height now */
export const GATE = `uniform mat3 GATE;uniform vec3 GATEC;uniform vec2 PANE;`
export function setDoor(gl, u, { frame, middle, pane }) {
    gl.uniformMatrix3fv(u.GATE, false, frame)
    gl.uniform3fv(u.GATEC, middle)
    gl.uniform2fv(u.PANE, pane)
}

export const rotX = (t) => [1, 0, 0, 0, Math.cos(t), Math.sin(t), 0, -Math.sin(t), Math.cos(t)]
export const rotY = (t) => [Math.cos(t), 0, -Math.sin(t), 0, 1, 0, Math.sin(t), 0, Math.cos(t)]
/** Column-major 3x3 matrices, as WebGL reads them */
export const times = (a, b) => {
    const out = new Float32Array(9)
    for (let c = 0; c < 3; c++)
        for (let r = 0; r < 3; r++) out[c * 3 + r] = a[r] * b[c * 3] + a[r + 3] * b[c * 3 + 1] + a[r + 6] * b[c * 3 + 2]
    return out
}
/** The right, the up and the way out of something that stands upright and is seen from a little above */
export const upright = ({ yaw, pitch }) => times(rotX(pitch), rotY(yaw))
export const turn = (m, [x, y, z]) => [0, 1, 2].map((r) => m[r] * x + m[r + 3] * y + m[r + 6] * z)
