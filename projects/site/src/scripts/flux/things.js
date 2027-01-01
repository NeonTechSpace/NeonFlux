// The things in the box: Where each one floats, and how it is drawn in the light that comes out of the opening.
// They leave the box one after the other and drift on the current in three lanes, all in the same direction
import { mix, smooth } from "./gl.js"

const THING_VS = `#version 300 es
uniform vec4 AT;uniform vec2 VIEWPORT;uniform float ROLL,ROOM;out vec2 uv;out vec2 px;
void main(){vec2 c=(vec2(gl_VertexID&1,gl_VertexID>>1)-.5)*ROOM;uv=c+.5;vec2 d=c*AT.zw;float s=sin(ROLL),k=cos(ROLL);px=AT.xy+vec2(d.x*k-d.y*s,d.x*s+d.y*k);gl_Position=vec4(px.x/VIEWPORT.x*2.-1.,1.-px.y/VIEWPORT.y*2.,0,1);}`

const THING_FS = `#version 300 es
precision highp float;in vec2 uv;in vec2 px;uniform sampler2D ART,LIT;uniform vec4 AT,LAMP;uniform vec3 LIGHT,TINT;uniform float ROLL,DEEP,SOFT,DIM,NEAR,T,BURN;out vec4 o;
bool on(vec2 p){return all(lessThan(abs(p-.5),vec2(.5)));}
float a(vec2 p){return textureLod(ART,p,3.6).a;}
// The light of a thing that is pointed at. It lies around the thing and never on its paint: close to its outline it is bright, it reaches far
// out in soft steps, and one stretch of it runs round the outline like the current around the box
float shape(vec2 p,float soft,float edge){vec2 d=min(p,1.-p);return textureLod(ART,p,soft).a*smoothstep(0.,edge,min(d.x,d.y));}
vec3 glow(){
  vec2 wide=AT.zw/max(AT.z,AT.w);vec3 k=vec3(0);
  for(int i=0;i<16;i++){vec2 way=vec2(cos(float(i)*.3927),sin(float(i)*.3927))/wide;k+=vec3(shape(uv+way*.03,2.,.015),shape(uv+way*.11,3.5,.06),shape(uv+way*.23,4.5,.14));}
  k/=16.;vec2 d=(uv-.5)*wide;float run=pow(.5+.5*cos(atan(d.y,d.x)-T*1.5),3.)*smoothstep(.02,.3,length(d)),end=1.-smoothstep(.6,.96,length(d));
  return (mix(TINT,vec3(1.),.45)*k.x*k.x*(.5+.7*run)+TINT*(k.y*k.y*(.8+.7*run)+pow(k.z,1.4)*(.8+.45*run)))*NEAR*end;
}
void main(){
  vec4 s=on(uv)?texture(ART,uv,SOFT):vec4(0);vec3 halo=NEAR>.01?glow()*(1.-s.a):vec3(0);if(s.a<.004){o=vec4(halo,0);return;}
  // A thing with a lamp of its own is painted once more with the lamp on, which lies over it while it is pointed at
  if(BURN>.01){vec4 l=texture(LIT,uv,SOFT)*BURN;s.rgb=l.rgb+s.rgb*(1.-l.a);}
  // The outline of the picture stands in for its shape, which is enough for a rim of light on the side that faces the box
  float e=.035;vec2 n=vec2(a(uv-vec2(e,0))-a(uv+vec2(e,0)),a(uv-vec2(0,e))-a(uv+vec2(0,e)));
  float k=cos(ROLL),z=sin(ROLL);n=vec2(n.x*k-n.y*z,n.x*z+n.y*k);
  vec2 to=LAMP.xy-px;float far=length(to)/LAMP.z,rim=max(dot(n,to/max(length(to),1.)),0.),glow=LAMP.w/(1.+far*far*1.4);
  vec3 c=s.rgb*mix(1.,.62,DEEP);
  c=mix(c,vec3(.075,.085,.25)*s.a,DEEP*.42);
  c+=(LIGHT*rim*1.05*glow+LIGHT*s.rgb*glow*.34)*s.a;
  c+=TINT*rim*.30*s.a*(1.-DEEP*.6);
  // Its paint gets brighter, and keeps all its lines and shadows. A lamp of its own does that by itself
  c*=1.+.14*NEAR*(1.-BURN);c+=mix(TINT,vec3(1.),.3)*rim*.5*NEAR*s.a;
  float shade=1.-DIM*.62;c*=shade;
  o=vec4(c+halo,s.a);
}`

const DUST_VS = `#version 300 es
uniform vec4 MOUTH;uniform vec2 VIEWPORT;uniform float T,LIGHT,DENSITY;out float glow;
float h(float n){return fract(sin(n*127.1)*43758.5453);}
void main(){float i=float(gl_VertexID),r=h(i),l=fract(h(i+7.)+T*(.018+.03*h(i+3.)));vec2 p=MOUTH.xy+vec2((h(i+11.)-.5)*MOUTH.z*(.5+1.5*l)+sin(T*.5+i)*16.,-l*MOUTH.w);
p.x+=sin(l*5.+i)*22.;glow=LIGHT*sin(3.1416*l)*(.35+.65*r);gl_Position=vec4(p.x/VIEWPORT.x*2.-1.,1.-p.y/VIEWPORT.y*2.,0,1);gl_PointSize=(1.6+3.2*r*r)*DENSITY;}`
const DUST_FS = `#version 300 es
precision mediump float;in float glow;out vec4 o;void main(){vec2 d=gl_PointCoord*2.-1.;float a=exp(-dot(d,d)*3.2)*glow;o=vec4(vec3(.72,.80,1.)*a,0.);}`

export const thingSources = { thing: [THING_VS, THING_FS], dust: [DUST_VS, DUST_FS] }

// How far out each lane runs, how many things it carries and how long one round takes, in seconds
const LANES = [
    { out: 0.44, count: 3, round: 96 },
    { out: 0.72, count: 5, round: 142 },
    { out: 1, count: 5, round: 196 },
]
const TURN = Math.PI * 2

/** Gives every thing its lane and its place in it. The first ones out travel the furthest */
export function lanes(count) {
    const order = LANES.toReversed().flatMap((lane, l) =>
        Array.from({ length: lane.count }, (_, n) => ({
            ...lane,
            lane: 2 - l,
            start: (n / lane.count) * TURN + l * 0.55 + 0.35,
        })),
    )
    return Array.from({ length: count }, (_, i) => order[i % order.length])
}

/**
 * The room the box and its things have, from the part of the screen that is theirs. The still picture is laid out with the
 * same numbers when the site is built
 */
export function fieldFor({ width, height, left = 0, top = 0 }) {
    const tall = height > width * 1.12,
        unit = Math.min(1.42, Math.max(0.5, Math.min(height / 860, width / (tall ? 640 : 900))))
    const ry = height * (tall ? 0.29 : 0.27),
        rx = Math.min(width / 2 - (tall ? 34 : 84) * unit - 8, ry * (tall ? 1.1 : 3.4))
    return {
        tall,
        unit,
        rx,
        ry,
        x: left + width / 2,
        y: top + height * (tall ? 0.53 : 0.56),
        // The box steps back while its things come out
        near: Math.min(height * 0.215, width * 0.235),
        far: Math.min(height * 0.15, width * (tall ? 0.17 : 0.12)),
        lift: height * 0.035,
        rise: height * 0.2,
        size: unit * (tall ? 0.86 : 1),
    }
}

/**
 * Where everything is at one moment. `out` is how far the unboxing has come, from 0 to 1, and `clock` the time the lanes
 * have been running. `inside` tells where a thing still lies in the box. Places and sizes come back in CSS pixels, `depth`
 * from -1 at the back to 1 at the front, and `boxed` while a thing has not left the box
 */
export function float({ things, field, mouth, inside, out, clock, time, pointer }) {
    const count = things.length
    return things.map((thing, i) => {
        const { lane } = thing,
            begin = (i / count) * 0.6,
            gone = Math.min(1, Math.max(0, (out - begin) / 0.4)),
            rise = smooth(0, 0.4, gone),
            spread = smooth(0.24, 1, gone)
        // Each one swings into its lane from behind the box, and the lanes keep turning underneath
        const angle = lane.start + (clock / lane.round) * TURN - (1 - spread) * 1.7,
            reach = (field.tall ? 0.46 + lane.out * 0.54 : lane.out) * spread
        const depth = Math.sin(angle) * reach,
            near = 1 / (1 - depth * 0.24)
        const bob = Math.sin(time * (0.42 + i * 0.017) + i * 2.1) * field.unit * 7 * spread
        const lying = inside(i)
        // Out of the opening, up through the light and over the rim
        let x = mix(
                mix(lying.x, mouth.x + Math.sin(i * 2.4) * mouth.wide * 0.4, rise),
                field.x + Math.cos(angle) * field.rx * reach,
                spread,
            ),
            y = mix(
                mix(lying.y, mouth.y - field.rise * (0.8 + 0.2 * Math.cos(i * 3)), rise),
                field.y + Math.sin(angle) * field.ry * reach + bob - field.lift * (1.4 - reach),
                spread,
            )
        let roll = Math.sin(time * 0.31 + i * 1.7) * 0.07 + (1 - spread) * Math.sin(i * 1.9) * 0.4
        if (pointer?.on) {
            // Everything leans a little towards the pointer, the near things more than the far ones
            const dx = pointer.x - x,
                dy = pointer.y - y,
                away = Math.hypot(dx, dy) || 1,
                pull = (pointer.on * spread * 15 * field.unit * (0.6 + 0.4 * depth)) / (1 + away / (260 * field.unit))
            x +=
                (dx / away) * pull * Math.min(1, away / 60) -
                pointer.shiftX * spread * 30 * (0.4 + 0.6 * depth) * field.unit
            y +=
                (dy / away) * pull * Math.min(1, away / 60) -
                pointer.shiftY * spread * 16 * (0.4 + 0.6 * depth) * field.unit
            roll += (dx / away) * 0.05 * pointer.on * Math.exp(-away / (300 * field.unit))
        }
        return {
            i,
            x,
            y,
            depth: spread > 0 ? depth : lying.depth,
            size: mix(lying.size, thing.size * field.size * near, smooth(0.08, 0.9, gone)),
            roll,
            gone,
            boxed: gone < 0.34,
        }
    })
}

/** Draws one thing. `lamp` is the opening of the box, in CSS pixels, with how far and how strongly it shines */
export function drawThing(
    gl,
    { u, use },
    { texture, lit, burn, at, wide, high, size, lamp, light, tint, dim, near, time },
) {
    use()
    gl.activeTexture(gl.TEXTURE0)
    gl.bindTexture(gl.TEXTURE_2D, texture)
    const deep = Math.max(0, Math.min(1, -at.depth * 0.9)) * (1 - near)
    gl.uniform1i(u.ART, 0)
    if (lit) {
        gl.activeTexture(gl.TEXTURE1)
        gl.bindTexture(gl.TEXTURE_2D, lit)
    }
    gl.uniform1i(u.LIT, lit ? 1 : 0)
    gl.uniform1f(u.BURN, lit ? burn : 0)
    gl.uniform4f(u.AT, at.x, at.y, wide, high)
    gl.uniform2f(u.VIEWPORT, size.width, size.height)
    gl.uniform1f(u.ROLL, at.roll)
    gl.uniform4f(u.LAMP, lamp.x, lamp.y, lamp.far, lamp.strong)
    gl.uniform3fv(u.LIGHT, light)
    gl.uniform3fv(u.TINT, tint)
    gl.uniform1f(u.DEEP, deep)
    // What drifts far behind the box is a little out of focus
    gl.uniform1f(u.SOFT, deep * 1.1 - 0.35)
    gl.uniform1f(u.DIM, dim)
    gl.uniform1f(u.NEAR, near)
    gl.uniform1f(u.T, time)
    gl.uniform1f(u.ROOM, near > 0.01 ? 2 : 1)
    gl.enable(gl.BLEND)
    gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA)
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4)
}

export function drawDust(gl, { u, use }, { mouth, high, size, time, light, density }) {
    use()
    gl.uniform4f(u.MOUTH, mouth.x, mouth.y, mouth.wide, high)
    gl.uniform2f(u.VIEWPORT, size.width, size.height)
    gl.uniform1f(u.T, time)
    gl.uniform1f(u.LIGHT, light)
    gl.uniform1f(u.DENSITY, density)
    gl.enable(gl.BLEND)
    gl.blendFunc(gl.ONE, gl.ONE)
    gl.drawArrays(gl.POINTS, 0, 70)
}
