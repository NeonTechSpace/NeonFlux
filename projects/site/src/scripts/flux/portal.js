// The portal: A vortex of magnetic liquid that stands upright behind the closed box. Its arms wind down a deep throat towards a light at the
// far end, and where they come over the edge they peel off into the dark. Drops that came loose hang around it.
// As the page opens, it turns open from one point, and the box comes up its throat and out of it. While the lid opens, it widens and fades.
// It is drawn in two layers, the vortex before the box and what floats this side of it after the box
import { EYE } from "./box.js"
import { FUNNEL, setFunnel } from "./funnel.js"
import { smooth } from "./gl.js"
import { LIQUID } from "./liquid.js"

const PORTAL_VS = `#version 300 es
uniform vec4 RECT;uniform vec2 VIEWPORT;out vec2 px;
void main(){vec2 c=vec2(gl_VertexID&1,gl_VertexID>>1);px=mix(RECT.xy,RECT.zw,c);gl_Position=vec4(px.x/VIEWPORT.x*2.-1.,1.-px.y/VIEWPORT.y*2.,0,1);}`

const common = (lite) => `#version 300 es
#define LITE ${lite ? 1 : 0}
precision highp float;in vec2 px;
uniform vec4 VIEW;uniform float T,FLOW,STRONG;out vec4 o;
const float D=${EYE}.,TURN=6.2831853;
float h1(float n){return fract(sin(n*127.1)*43758.5453);}
float h3(vec3 p){p=fract(p*.3183099+.1);p*=17.;return fract(p.x*p.y*p.z*(p.x+p.y+p.z));}
float vn(vec3 x){vec3 i=floor(x),f=fract(x);f=f*f*(3.-2.*f);return mix(mix(mix(h3(i),h3(i+vec3(1,0,0)),f.x),mix(h3(i+vec3(0,1,0)),h3(i+vec3(1,1,0)),f.x),f.y),mix(mix(h3(i+vec3(0,0,1)),h3(i+vec3(1,0,1)),f.x),mix(h3(i+vec3(0,1,1)),h3(i+vec3(1,1,1)),f.x),f.y),f.z);}
${LIQUID}${FUNNEL}
// Drops that came loose and hang in the field, each a little out of shape. One to a cell of a grid around the rim, so a pixel only looks at its own
vec4 drops(float a,float r,float many,float from,float seed){
  float across=.26,ring=floor((r-from)/across),cell=a/TURN*many+ring*.5+T*.012*(ring+1.),i=mod(floor(cell),many),k=h1(i+ring*37.+seed);
  if(ring<0.||ring>1.||k>(LITE==1?.18:.30)-.12*ring)return vec4(0);
  vec2 f=vec2((fract(cell)-.5)*TURN/many*r,(fract((r-from)/across)-.5)*across);
  float j=h1(i*1.7+ring*11.+seed),l=h1(i*5.3+ring*3.+seed),size=(.010+.034*j*j)*(1.-.2*ring),beat=T*(.7+l)+k*40.;
  f-=(vec2(j,l)-.5)*vec2(.10,.08)+vec2(sin(beat*.6),cos(beat*.8))*.012;f*=vec2(1.+.14*sin(beat),1.-.14*sin(beat));
  float d=length(f)/size,by=1.4/(VIEW.z*size);if(d>1.+by)return vec4(0);
  float s=sin(a),c=cos(a);vec2 n=mat2(s,-c,c,s)*(f/size)*min(1.,1./max(d,1e-3));
  return vec4(liquid(normalize(vec3(n,sqrt(max(1.-min(d*d,1.),0.))+.02)),1.),1.)*smoothstep(1.+by,1.-by,d)*smoothstep(from,from+.05,r);
}
`

// MAGNET is the pointer, which draws the arms near it out further. SURGE is the wave the box pushes ahead of it: how deep down it is, how strong
// it runs along the walls, and how far it throws the arms out over the edge
const vortex = (lite) => `${common(lite)}
uniform vec3 MAGNET,SURGE;
const float ARMS=8.,TWIST=15.;
void main(){
  vec3 hit=funnel(vec2(px.x-VIEW.x,VIEW.y-px.y)/VIEW.z);vec2 w=hit.xy;float wide=hit.z,s=-log(wide),a=atan(w.y,w.x),by=1.5/(VIEW.z*RIM.x*wide);
  // Over the edge they bend round it, as something flung out of a spin
  float curl=max(-s,0.),twist=TWIST*(1.+4.4*curl);
  // Along an arm the phase stays the same, so turning the vortex and drawing it down its throat are one and the same movement
  float fold=vn(vec3(w*1.5,s*1.5-FLOW*.10)),fine=vn(vec3(w*4.2,s*4.6-FLOW*.38)),phase=ARMS*a+TWIST*(s-2.2*curl*curl)-FLOW+(fold-.5)*3.4+(fine-.5)*.7;
  float k=floor(phase/TURN+.5),off=phase-k*TURN,own=h1(mod(k,ARMS)+3.);
  // Over the edge every arm runs out into a point of its own length
  vec2 pull=w-MAGNET.xy;float reach=.34+.42*own*own+.07*sin(T*.5+own*30.)*own+MAGNET.z*.20*exp(-dot(pull,pull)*5.)+SURGE.z*(.10+.22*own);
  float past=(wide-1.)/max(reach,.02),half_=3.1415927*(past<0.?1.:pow(max(1.-past,0.),1.5)),x=off/max(half_,1e-3),soft=length(vec2(ARMS,twist))*by;
  float solid=past<0.?1.:smoothstep(-soft,soft,half_-abs(off))*smoothstep(1.,.35,past);
  float deep_=max(s,0.),near=exp(-deep_*1.25);vec2 round_=normalize(ARMS*vec2(-w.y,w.x)-twist*w);vec3 c=vec3(0);
  vec3 tint=mix(vec3(.16,.50,1.),vec3(.58,.24,1.),.5+.5*sin(a+s*1.7+own*2.+.6));
  if(solid>0.){
    // Each arm is round, thick and wet. The walls lean towards the eye at the mouth and away from it further down
    x=clamp(x,-1.,1.);float lift=sqrt(1.-x*x*.94);
    // Finer strands run along it
    vec3 n=normalize(vec3(round_*(x*1.05+.30*near*sin(off*3.+fold*5.+fine*2.))-w*(.55-.35*near)+vec2(-w.y,w.x)*(fine-.5)*.9+w*(fold-.5)*.5,lift*.95+.12));
    c=liquid(n,near)*(.16+.70*near);
    // The light at the far end falls up the throat, on the side of every arm that looks down it
    float lit=max(dot(n.xy,-w),0.);c+=mix(vec3(.30,.34,1.),vec3(.30,.78,1.),deep_*.45)*lit*lit*(.10+.55*smoothstep(.15,1.6,s))*(.5+.5*lift);
    // And it shines through between them
    float gap=(1.-abs(x))*half_,line=max(.13,soft*1.1);
    c+=mix(tint,vec3(.42,.90,1.),smoothstep(.5,2.,s))*(exp(-gap*gap/(line*line))*min(1.,.13/soft+.25)*.85+exp(-gap*3.6)*.20)*smoothstep(-.02,.10,s)*(.55+.45*fold);
    float end=wide*wide;c+=vec3(.36,.24,1.)*exp(-end*9.)*.34+vec3(.52,.74,1.)*exp(-end*40.)*.90;
    float wave=(s-SURGE.x)/.16;c+=tint*exp(-wave*wave)*SURGE.y*lift*.8;
    // The ends thin out into the dark
    c*=solid*(1.-.55*smoothstep(0.,.9,past));
  }
  float out_=max(wide-1.,0.);
  if(solid<1.){
    vec3 g=tint*exp(-out_*4.6)*(LITE==1?.13:.18)*(.55+.45*cos(off));
#if !LITE
    // Dust on its way in, drawn out along the arms
    float lane=phase*3./TURN,at=mod(floor(lane),ARMS*3.),run=s*3.2-T*(.16+.12*h1(at+5.))+h1(at)*9.,j=h1(at+floor(run)*13.);
    g+=mix(vec3(.40,.86,1.),vec3(.84,.62,1.),j*7.-6.)*step(.80,j)*exp(-pow((fract(lane)-.5)*7.,2.))*smoothstep(.0,.35,fract(run))*smoothstep(1.,.5,fract(run))*exp(-out_*2.6)*.50;
#endif
    c+=g*(1.-solid);vec4 d=drops(a,wide,17.,1.16,0.);c=c*(1.-d.a)+d.rgb;solid=max(solid,d.a);
  }
  o=vec4(min(c,vec3(1.))*STRONG,solid*min(1.,STRONG));
}`

// This side of the box: a few drops closer to the eye
const FLOAT = (lite) => `${common(lite)}
void main(){vec3 at=funnel(vec2(px.x-VIEW.x,VIEW.y-px.y)/VIEW.z);o=drops(atan(at.y,at.x)+.4,at.z,11.,.90,53.)*STRONG;}`

/** Phones get the same vortex with fewer drops and no dust */
export const portalSources = (lite) => ({ portal: [PORTAL_VS, vortex(lite)], drops: [PORTAL_VS, FLOAT(lite)] })

/** The opening of the page in seconds, and what everything in it does at a moment of it */
export const BIRTH = 3.4,
    /** From here on the box is on its way */
    LEAVES = 0.75
export function birthAt(seconds) {
    const share = Math.min(1, Math.max(0, (seconds - LEAVES) / 1.35)),
        // It turns open a little past its size and back
        open = Math.min(1, Math.max(0, seconds / 1.1)) - 1,
        // Out of the far end fast, and slower the closer it comes. It swings a little past its place, as something that has torn free
        away =
            34 * (1 - share) ** 3.2 -
            0.5 * Math.sin(Math.PI * smooth(1.75, 2.75, seconds)) * (1 - smooth(1.75, 3.1, seconds))
    return {
        rim: 1 + 1.9 * open ** 3 + 0.9 * open ** 2,
        /** How far the box still is from its place, how far it has to turn, and how much of the liquid is still on it */
        away,
        turn: 1 - smooth(LEAVES, 2.5, seconds),
        coat: 1 - smooth(1.95, 3.35, seconds),
        /** How much of its light and shadow falls below it already */
        here: smooth(1.6, 2.4, seconds),
        surge: [
            Math.log(1 + Math.max(0, away - 1) / 2.4),
            0.75 * smooth(0.8, 1.2, seconds) * (1 - smooth(1.7, 2.2, seconds)),
            smooth(1.45, 1.85, seconds) * (1 - smooth(1.85, 3, seconds)),
        ],
    }
}

/** Draws one layer of the vortex. `magnet` is where the pointer is and how much it pulls, `flow` how far the vortex has turned and `surge` the
 *  wave of the box that comes out of it */
export function drawPortal(
    gl,
    { u, use },
    { view, size, funnel, magnet = [0, 0, 0], surge = [0, 0, 0], time, flow, strong },
) {
    use()
    // What comes over the edge comes towards the eye, so it reaches further on the side away from the far end
    const reach = 1.8 + surge[2] * 0.2,
        [left, right, below, above] = [0, 1].flatMap((i) =>
            [-1, 1].map(
                (side) =>
                    (funnel.middle[i] + funnel.rim[i] * (side * reach - (reach - 1) * funnel.axis[i])) * view.scale,
            ),
        )
    gl.uniform4f(u.RECT, view.x + left, view.y - above, view.x + right, view.y - below)
    gl.uniform2f(u.VIEWPORT, size.width, size.height)
    gl.uniform4f(u.VIEW, view.x, view.y, view.scale, size.density ?? 1)
    setFunnel(gl, u, funnel)
    gl.uniform3fv(u.MAGNET, magnet)
    gl.uniform3fv(u.SURGE, surge)
    gl.uniform1f(u.T, time)
    gl.uniform1f(u.FLOW, flow)
    gl.uniform1f(u.STRONG, strong)
    gl.enable(gl.BLEND)
    gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA)
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4)
}
