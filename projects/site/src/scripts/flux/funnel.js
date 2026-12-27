// The shape of the vortex, for the programs that draw it and for the box that comes up its throat

/** Where a look meets it: The way from its axis to the wall there, and how wide the vortex looks there, in shares of its mouth. Every ring of it
 *  is smaller than the one before and closer to the far end, and past 1 the look meets what comes over the edge. `wallAt` is how near that is to
 *  the eye. The throat is narrower than the box, so the liquid has to let it through */
export const FUNNEL = `
uniform mat3 GATE;uniform vec3 GATEC;uniform vec2 RIM,FAR;
vec3 funnel(vec2 sp){
  vec3 from=vec3(0,0,D),d=normalize(vec3(sp,-D)),p=from+d*(dot(GATEC-from,GATE[2])/dot(d,GATE[2]))-GATEC;vec2 q=vec2(dot(p,GATE[0]),dot(p,GATE[1]))/RIM;
  float E=1.-dot(q,FAR),A=dot(FAR,FAR)-1.,K=dot(q,q)-1.,u=min(-K/(E+sqrt(max(E*E-A*K,0.))),.99);
  return vec3((q-FAR*u)/(1.-u),1.-u);
}
float wallAt(float wide){return GATEC.z-(wide<1.?D*.42*(1.-wide)/wide:(1.-wide)*.8);}`

/** Hands a program where the vortex is. `frame` holds its three directions, `rim` how wide and high its mouth is, `axis` where its far end lies */
export function setFunnel(gl, u, { frame, middle, rim, axis }) {
    gl.uniformMatrix3fv(u.GATE, false, frame)
    gl.uniform3fv(u.GATEC, middle)
    gl.uniform2fv(u.RIM, rim)
    gl.uniform2fv(u.FAR, axis)
}

/** The way from the box down the throat, as an eye that far away sees it: towards the far end */
export function downThroat({ frame, middle, rim, axis }, eye) {
    const way = [0, 1, 2].map((i) => middle[i] + frame[i] * axis[0] * rim[0] + frame[i + 3] * axis[1] * rim[1])
    way[2] -= eye
    const long = Math.hypot(...way)
    return way.map((side) => side / long)
}
