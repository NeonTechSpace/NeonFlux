// The portal: A pool of magnetic liquid that stands upright behind the closed box. A field pulls it into spikes along its lip and winds it
// down a deep funnel, and drops that came loose hang around it. While the lid opens, it runs out and closes.
// As the page opens, the pool is still shut. It bristles, swells, tears, and the box comes out of it.
// It is drawn in two layers, the pool before the box and what floats this side of it after the box
import { EYE } from "./box.js"
import { smooth } from "./gl.js"
import { LIQUID } from "./liquid.js"

const PORTAL_VS = `#version 300 es
uniform vec4 RECT;uniform vec2 VIEWPORT;out vec2 px;
void main(){vec2 c=vec2(gl_VertexID&1,gl_VertexID>>1);px=mix(RECT.xy,RECT.zw,c);gl_Position=vec4(px.x/VIEWPORT.x*2.-1.,1.-px.y/VIEWPORT.y*2.,0,1);}`

const common = (lite) => `#version 300 es
#define LITE ${lite ? 1 : 0}
precision highp float;in vec2 px;
uniform vec4 VIEW;uniform mat3 R;uniform vec3 C;uniform vec2 RIM;uniform float T,FLOW,STRONG,WIDE;out vec4 o;
const float D=${EYE}.,TURN=6.2831853;
float h1(float n){return fract(sin(n*127.1)*43758.5453);}
float h3(vec3 p){p=fract(p*.3183099+.1);p*=17.;return fract(p.x*p.y*p.z*(p.x+p.y+p.z));}
float vn(vec3 x){vec3 i=floor(x),f=fract(x);f=f*f*(3.-2.*f);return mix(mix(mix(h3(i),h3(i+vec3(1,0,0)),f.x),mix(h3(i+vec3(0,1,0)),h3(i+vec3(1,1,0)),f.x),f.y),mix(mix(h3(i+vec3(0,0,1)),h3(i+vec3(1,0,1)),f.x),mix(h3(i+vec3(0,1,1)),h3(i+vec3(1,1,1)),f.x),f.y),f.z);}
${LIQUID}
// Drops that came loose and hang in the field, each a little out of shape. One to a cell of a grid around the rim, so a pixel only looks at its own
vec4 drops(float a,float r,float many,float from,float seed){
  float across=.26,ring=floor((r-from)/across),cell=a/TURN*many+ring*.5+T*.008*(ring+1.),i=mod(floor(cell),many),k=h1(i+ring*37.+seed);
  if(ring<0.||ring>1.||k>(LITE==1?.22:.40)-.16*ring)return vec4(0);
  vec2 f=vec2((fract(cell)-.5)*TURN/many*r,(fract((r-from)/across)-.5)*across);
  float j=h1(i*1.7+ring*11.+seed),l=h1(i*5.3+ring*3.+seed),size=(.012+.040*j*j)*(1.-.2*ring),beat=T*(.7+l)+k*40.;
  f-=(vec2(j,l)-.5)*vec2(.10,.08)+vec2(sin(beat*.6),cos(beat*.8))*.012;f*=vec2(1.+.14*sin(beat),1.-.14*sin(beat));
  float d=length(f)/size,by=1.4/(VIEW.z*size);if(d>1.+by)return vec4(0);
  float s=sin(a),c=cos(a);vec2 n=mat2(s,-c,c,s)*(f/size)*min(1.,1./max(d,1e-3));
  return vec4(liquid(normalize(vec3(n,sqrt(max(1.-min(d*d,1.),0.))+.02)),1.),1.)*smoothstep(1.+by,1.-by,d)*smoothstep(from,from+.05,r);
}
`

// Seen in shares of the rim, which is an ellipse and becomes a circle that way. AXIS is where the far end of the funnel lies, aside from the
// middle, so more of one wall shows than of the other. MAGNET is the pointer, which pulls the lip into longer spikes near it.
// While the page opens, POOL says how far the pool has torn open, how much it bristles and how high it swells
const pool = (lite, opening) => `${common(lite)}
uniform vec2 AXIS;uniform vec3 MAGNET,POOL;
#if ${opening ? 1 : 0}
#define OPENING
// The height of the closed pool: waves, a hill where the box pushes, and the cones a magnet draws up, in their honeycomb
float swell(vec2 q){
  float r2=dot(q,q);vec2 g=q*8.5,s=vec2(1.,1.7320508);vec4 at=floor(vec4(g,g-vec2(.5,.8660254))/s.xyxy)+.5,to=vec4(g-at.xy*s,g-(at.zw+.5)*s);
  float d=sqrt(min(dot(to.xy,to.xy),dot(to.zw,to.zw))),cone=max(1.-d*1.75,0.);
  return POOL.z*.62*exp(-r2*4.2)+.26*vn(vec3(q*1.25+3.,T*.26))+.020*sin(sqrt(r2)*15.-T*2.6+3.4*vn(vec3(q*1.7,T*.2)))*(.75+POOL.y*.5)+POOL.y*.105*cone*cone*(1.+.35*sin(T*9.+q.x*9.))*exp(-r2*2.1);
}
#endif
void main(){
  vec2 sp=vec2(px.x-VIEW.x,VIEW.y-px.y)/VIEW.z;vec3 ro=vec3(0,0,D),rd=normalize(vec3(sp,-D)),face=R[2];
  float t=dot(C-ro,face)/dot(rd,face);vec3 p=ro+rd*t-C;vec2 v=vec2(dot(p,R[0]),dot(p,R[1]))/RIM;float r=length(v)+1e-4,a=atan(v.y,v.x);vec2 at=v/r;
  float by=1.5/(VIEW.z*RIM.x);vec3 c=vec3(0);float solid=0.;
  // The lip, as thick as a finger and never quite round. Its spikes stand in a row, each of its own height
  float rough=vn(vec3(at*1.9,T*.26))-.5,many=LITE==1?38.:58.,place=a/TURN*many+1.1*sin(a*2.+T*.17)+.7*sin(a*5.-T*.13),i=floor(place+.5),one=place-i,cone=1.-abs(one)*2.;
  vec2 pull=at-MAGNET.xy;float calm=smoothstep(.30,.78,vn(vec3(at*1.9,T*.16+9.))),tall=(.014+.105*calm*calm)*(.30+.85*h1(mod(i,many)))*(1.+POOL.y*1.3)+MAGNET.z*.15*exp(-dot(pull,pull)*7.);
  float grown=1.+WIDE*.9,thick=.055+.075*vn(vec3(at*1.6+5.,T*.21)),inner=(.985+rough*.06-thick)*grown,edge=(.985+rough*.06+tall*cone*cone)*grown;
  if(r<edge+by*2.){
    if(r>inner-by){
      float m=clamp((r-inner)/(edge-inner),0.,1.),out_=-cos(3.1415927*m),lean=-sign(one)*cone*tall*many*.62*m*(1.-smoothstep(.45,.5,abs(one)));
      vec3 n=normalize(vec3(at*out_+vec2(-at.y,at.x)*lean,sin(3.1415927*m)*.85+.10));
      c=liquid(n,1.);solid=smoothstep(edge+by,edge-by,r);c*=solid;
    }else{
      // How far down the look meets the wall: every ring of the funnel is smaller than the one before and closer to the far end
      vec2 q=v/inner;float E=1.-dot(q,AXIS),A=dot(AXIS,AXIS)-1.,K=min(dot(q,q)-1.,0.),u=clamp(-K/(E+sqrt(max(E*E-A*K,0.))),0.,.97),R_=1.-u,deep_=u/R_;
      vec2 wall=(q-AXIS*u)/R_;float turn=deep_*1.7-FLOW*.10,near_=exp(-deep_*.95);vec2 w=mat2(cos(turn),-sin(turn),sin(turn),cos(turn))*wall;
      // The liquid runs down it in folds
      float slide=deep_*1.7-FLOW*.42,fold=vn(vec3(w*3.,slide)),fx=vn(vec3(w*3.+vec2(-w.y,w.x)*.16,slide))-fold,fy=vn(vec3(w*3.,slide+.16))-fold;
      vec2 side=vec2(-wall.y,wall.x);vec3 n=normalize(vec3(-wall*.62-side*fx*3.6+wall*fy*2.6,.62));
      c=liquid(n,.25)*(.30+.85*fold);
      // Light runs down with it in rings, closer together the deeper they are
      float h=deep_*3.7-FLOW*.34+fold*.16,thin=3.7*by/(R_*R_),band=exp(-pow((.5-abs(fract(h)-.5))/(.030+thin),2.));
      c+=mix(vec3(.24,.46,1.),vec3(.26,.88,1.),fold)*band*(LITE==1?.30:.42)*(1.-smoothstep(.10,.35,thin));
      c*=near_*1.15;c+=vec3(.30,.26,1.)*smoothstep(.45,.97,u)*.20+vec3(.004,.006,.020);solid=1.;
#ifdef OPENING
      float torn=r/inner-POOL.x*1.25+(vn(vec3(at*2.6,3.))-.5)*.30*min(1.,POOL.x*5.),skin=smoothstep(0.,by*3.,torn);
      if(skin>0.){
        float e=.014,h0=swell(q);vec2 g=vec2(h0-swell(q+vec2(e,0.)),h0-swell(q+vec2(0.,e)))/e;
        // Where it has torn, it curls back
        g+=at*exp(-torn*13.)*1.9*min(1.,POOL.x*9.);
        c=mix(c,liquid(normalize(vec3(g*1.35,1.)),1.),skin);
      }
#endif
    }
  }
  if(r>edge-by){
    float near=max(r-edge,0.),gone=exp(-near*5.);vec3 g=mix(vec3(.20,.36,1.),vec3(.56,.22,1.),.5+.5*sin(a*2.+T*.3))*gone*(LITE==1?.10:.15);
#if !LITE
    // The lines of the field, where dust shows them
    float lane=max(r-(1.04+rough*.05)*grown,0.)*26.,k0=floor(lane),cells=floor(9.+h1(k0+3.)*12.),run=a/TURN*cells+T*(h1(k0)-.5)*.5+h1(k0+7.),k=h1(mod(floor(run),cells)+k0*13.),span=.42*exp(-near*2.2);
    g+=mix(vec3(.22,.86,1.),vec3(.86,.62,1.),h1(k0+k))*step(.86,k)*smoothstep(span,span*.2,abs(fract(run)-.5))*exp(-pow((fract(lane)-.5)*4.6,2.))*gone*.42;
#endif
    c+=g*(1.-solid);vec4 s=drops(a,r/grown,19.,1.14,0.);c=c*(1.-s.a)+s.rgb;solid=max(solid,s.a);
  }
  o=vec4(min(c,vec3(1.))*STRONG,solid*min(1.,STRONG));
}`

// This side of the box: a few drops closer to the eye
const FLOAT = (lite) => `${common(lite)}
void main(){
  vec2 sp=vec2(px.x-VIEW.x,VIEW.y-px.y)/VIEW.z;vec3 ro=vec3(0,0,D),rd=normalize(vec3(sp,-D)),n=R[2],from=C+n*1.5;
  float t=dot(from-ro,n)/dot(rd,n);vec3 p=ro+rd*t-from;vec2 v=vec2(dot(p,R[0]),dot(p,R[1]))/RIM;float r=length(v)/(1.+WIDE*.9);
  o=drops(atan(v.y,v.x)+.4,r,11.,.84,53.)*STRONG;
}`

/** Phones get the same pool with fewer spikes and drops. `birth` is the pool while it is still shut or tearing */
export const portalSources = (lite) => ({
    portal: [PORTAL_VS, pool(lite, false)],
    birth: [PORTAL_VS, pool(lite, true)],
    drops: [PORTAL_VS, FLOAT(lite)],
})

/** The opening of the page in seconds, and what everything in it does at a moment of it */
export const BIRTH = 2.9
export function birthAt(seconds) {
    const share = Math.min(1, Math.max(0, (seconds - 0.62) / 1.15)),
        // Past its size and back, as something that comes free
        rise = 1 + 2.1 * (share - 1) ** 3 + 1.1 * (share - 1) ** 2
    return {
        pool: [
            smooth(0.95, 1.85, seconds),
            smooth(0.08, 0.7, seconds) * (1 - smooth(1.7, 2.8, seconds)),
            smooth(0.25, 1.05, seconds),
        ],
        /** The size of the box, how far it still has to turn, and how much of the liquid is still on it */
        size: seconds < 0.62 ? 0 : rise,
        turn: 1 - smooth(0.62, 2.2, seconds),
        coat: 1 - smooth(1.35, 2.75, seconds),
    }
}

/** Draws one layer of the portal. `frame` holds its three directions, `rim` how wide and high it is, `axis` where its far end lies, `magnet`
 *  where the pointer is and how much it pulls, `flow` how far its walls have run and `wide` how far it has run out */
export function drawPortal(
    gl,
    { u, use },
    { view, size, frame, middle, rim, axis, magnet = [0, 0, 0], pool = [1, 0, 0], time, flow, strong, wide },
) {
    use()
    const reach = 1.75 + wide * 1.2
    gl.uniform4f(
        u.RECT,
        view.x - view.scale * rim[0] * reach,
        view.y - view.scale * rim[1] * reach,
        view.x + view.scale * rim[0] * reach,
        view.y + view.scale * rim[1] * reach,
    )
    gl.uniform2f(u.VIEWPORT, size.width, size.height)
    gl.uniform4f(u.VIEW, view.x, view.y, view.scale, size.density ?? 1)
    gl.uniformMatrix3fv(u.R, false, frame)
    gl.uniform3fv(u.C, middle)
    gl.uniform2fv(u.RIM, rim)
    gl.uniform2fv(u.AXIS, axis)
    gl.uniform3fv(u.MAGNET, magnet)
    gl.uniform3fv(u.POOL, pool)
    gl.uniform1f(u.T, time)
    gl.uniform1f(u.FLOW, flow)
    gl.uniform1f(u.STRONG, strong)
    gl.uniform1f(u.WIDE, wide)
    gl.enable(gl.BLEND)
    gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA)
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4)
}
