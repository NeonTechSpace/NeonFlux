// The portal: A tear in space the closed box comes out of. Through it the look goes down a tunnel whose walls stream past, the light
// around its torn rim is bent along it, and splinters of the place it broke out of drift off. While the lid opens, it runs out and closes.
// It is drawn in two layers, the tunnel before the box and what floats this side of it after the box
import { EYE } from "./box.js"
import { FOLDS } from "./current.js"

const PORTAL_VS = `#version 300 es
uniform vec4 RECT;uniform vec2 VIEWPORT;out vec2 px;
void main(){vec2 c=vec2(gl_VertexID&1,gl_VertexID>>1);px=mix(RECT.xy,RECT.zw,c);gl_Position=vec4(px.x/VIEWPORT.x*2.-1.,1.-px.y/VIEWPORT.y*2.,0,1);}`

const common = (lite) => `#version 300 es
#define LITE ${lite ? 1 : 0}
#define THREADS ${lite ? 2 : 3}
precision highp float;in vec2 px;
uniform vec4 VIEW;uniform mat3 R;uniform vec3 C;uniform vec2 RIM;uniform float T,FLOW,STRONG,WIDE;out vec4 o;
const float D=${EYE}.;const vec3 CYAN=vec3(.22,.86,1.),BLUE=vec3(.20,.36,1.),VIOLET=vec3(.56,.22,1.),PINK=vec3(1.,.28,.80);
${FOLDS}
float h1(float n){return fract(sin(n*127.1)*43758.5453);}
float h3(vec3 p){p=fract(p*.3183099+.1);p*=17.;return fract(p.x*p.y*p.z*(p.x+p.y+p.z));}
float vn(vec3 x){vec3 i=floor(x),f=fract(x);f=f*f*(3.-2.*f);return mix(mix(mix(h3(i),h3(i+vec3(1,0,0)),f.x),mix(h3(i+vec3(0,1,0)),h3(i+vec3(1,1,0)),f.x),f.y),mix(mix(h3(i+vec3(0,0,1)),h3(i+vec3(1,0,1)),f.x),mix(h3(i+vec3(0,1,1)),h3(i+vec3(1,1,1)),f.x),f.y),f.z);}
// Splinters of glass that broke out of the rim, drift off and tumble. One to a cell of a grid around it, so a pixel only looks at its own
vec4 splinters(float a,float r,float many,float from,float seed){
  float across=.30,ring=floor((r-from)/across),cell=a/6.2831853*many+ring*.5+T*.010*(ring+1.),i=mod(floor(cell),many),k=h1(i+ring*37.+seed);
  if(ring<0.||ring>1.||k>.52-.20*ring)return vec4(0);
  vec2 f=vec2((fract(cell)-.5)*6.2831853/many*r,(fract((r-from)/across)-.5)*across);
  float j=h1(i*1.7+ring*11.+seed),l=h1(i*5.3+ring*3.+seed),turn=k*20.+T*(.16+.3*j)*(j>.5?1.:-1.),size=(.030+.050*j*j)*(1.-.2*ring);f-=(vec2(j,l)-.5)*vec2(.12,.09);
  f=mat2(cos(turn),-sin(turn),sin(turn),cos(turn))*f;float tip=cos(T*(.3+.6*l)+k*9.);f.x/=.35+.65*abs(tip);
  // A crooked shard: what four edges at uneven angles leave, long and thin or broad
  float e1=f.y+size*(.35+.3*l),e2=dot(f,vec2(.94,.34))+size*(.30+.35*j),e3=dot(f,vec2(-.80,.60))+size*(.45+.4*k),e4=dot(f,vec2(.25,-.97))+size*(.9+.9*l),by=1.3/VIEW.z;
  float e=min(min(e1,e2),min(e3,e4)),in_=smoothstep(-by,by,e);
  // It still shows the place behind the portal, and flashes when it turns to the light
  float ramp=clamp(.5+(f.x*.7+f.y)/size*.35,0.,1.),flash=pow(abs(tip),24.);
  vec3 c=mix(mix(vec3(.05,.06,.24),VIOLET*.55,l),mix(BLUE,CYAN,j),ramp*ramp)*(.55+.5*k)+smoothstep(.0045+by,.0,min(e1,e2))*mix(CYAN,vec3(1.),.5)*.9+vec3(.8,.92,1.)*flash*.7;
  return vec4(c*in_,in_*.94)*smoothstep(from,from+.06,r);
}
`

// Down the tunnel. Its rim is an ellipse, so everything is counted in shares of the rim, where it is a circle
const tunnel = (lite) => `${common(lite)}
void main(){
  vec2 sp=vec2(px.x-VIEW.x,VIEW.y-px.y)/VIEW.z;vec3 ro=vec3(0,0,D),rd=normalize(vec3(sp,-D)),n=R[2];
  float t=dot(C-ro,n)/dot(rd,n);vec3 p=ro+rd*t-C;vec2 v=vec2(dot(p,R[0]),dot(p,R[1]))/RIM;float r=length(v)+1e-4,a=atan(v.y,v.x);vec2 at=v/r;
  // The tear is never quite round and never quite still
  float rough=vn(vec3(at*2.3,T*.35))-.5,fray=vn(vec3(at*9.,T*.9+4.))-.5,edge=1.+WIDE*.9+rough*.085+fray*.035,x=r/edge;
  vec3 c=vec3(0);float solid=0.,by=1.5/(VIEW.z*RIM.x);
  if(x<1.02){
    // Where the look meets the wall of the tunnel behind the rim
    vec3 e=vec3(dot(rd,R[0])/RIM.x,dot(rd,R[1])/RIM.y,-dot(rd,n));vec2 q=v/edge;
    float A=dot(e.xy,e.xy)+1e-5,B=dot(q,e.xy),K=min(dot(q,q)-1.,0.),s=(-B+sqrt(max(B*B-A*K,0.)))/A,deep_=min(s*e.z,40.);
    vec2 w=q+e.xy*s;float turn=deep_*.26+FLOW*.12;w=mat2(cos(turn),-sin(turn),sin(turn),cos(turn))*w;
    float u=atan(w.y,w.x),far=1.-exp(-deep_*.30);
    float plasma=vn(vec3(w*1.7,deep_*.8-FLOW*1.3)),warp=(plasma-.5)*.9;
    // What streams past is drawn out along the tunnel: broad beams, and fine threads whose colors part as through a prism
    float beams=vn(vec3(w*5.+warp,deep_*.34-FLOW*1.5)),fine=vn(vec3(w*17.+warp,deep_*.30-FLOW*2.4));
#if LITE
    float finer=fine;
#else
    float finer=vn(vec3(w*17.+warp+.13,deep_*.30-FLOW*2.4));
#endif
    beams=smoothstep(.45,.95,beams);
    float band=pow(.5+.5*cos(3.*u+deep_*1.5-FLOW*1.2+plasma*4.),5.),run=fract(deep_*.62+FLOW*.55+plasma*.18),wave=pow(1.-run,9.)+pow(run,40.);
    vec3 hue=mix(mix(BLUE,VIOLET,smoothstep(.30,.62,plasma)),PINK,smoothstep(.60,.86,plasma+.22*band));
    c=hue*(.16+.62*plasma*plasma*plasma)+hue*band*.55*(.4+beams);
    c+=mix(hue,CYAN,.6)*beams*1.05;
    c+=(CYAN*pow(fine,6.)+PINK*pow(finer,6.)*.9+VIOLET*pow(fine*finer,3.)*1.2)*3.6*(1.-.3*far);
    c+=mix(CYAN,vec3(1.),.45)*wave*(.10+.75*beams+.5*fine);
    // Light comes up from the far end, and the walls darken just inside the rim, which gives them their depth
    c*=mix(.30,1.5,smoothstep(.0,1.3,deep_));c+=mix(vec3(.26,.34,1.),vec3(.80,.93,1.),far)*pow(far,2.2)*1.5;
    solid=smoothstep(1.+by,1.-by,x);c*=solid;
  }
  // The rim: a white-hot edge with threads of lightning along it
  float near=x-1.,line=0.;vec3 rim=vec3(0);
  if(abs(near)<.34)for(int i=0;i<THREADS;i++){float k=float(i),off=(vn(vec3(at*(4.+3.*k)+k*9.,T*(1.6+k*.8)))-.5)*(.05+.045*k),g=abs(near-off);line=.0042/(g+.0042);rim+=mix(vec3(.90,.97,1.),k<.5?CYAN:k<1.5?PINK:VIOLET,.35+.25*k)*line*line*(1.7-.45*k)*(.45+.9*vn(vec3(at*3.+k*5.,T*.7)));rim+=(k<.5?CYAN:k<1.5?PINK:VIOLET)*exp(-g*(16.-3.*k))*.24*smoothstep(.34,.2,abs(near));}
  c+=rim;
  if(near>0.){
    float gone=exp(-near*4.2);
    c+=mix(BLUE,VIOLET,.5+.5*sin(a*2.+T*.3))*gone*.20;
    // Light from behind runs along the rim, in arcs that get shorter further out
    float lane=near*30.,i=floor(lane),pace=(h1(i)-.5)*.9,cells=floor(9.+h1(i+3.)*14.),g=a/6.2831853*cells+T*pace+h1(i+7.),k=h1(mod(floor(g),cells)+i*13.),span=.42*exp(-near*2.2);
    float arc=step(.74,k)*smoothstep(span,span*.2,abs(fract(g)-.5))*exp(-pow((fract(lane)-.5)*4.6,2.));
    c+=mix(CYAN,vec3(1.,.82,.96),h1(i+k))*arc*gone*1.15;
    vec4 s=splinters(a,x,17.,1.06,0.);c=c*(1.-s.a)+s.rgb;solid=max(solid,s.a);
  }
  // Rolled off by its brightest color, so the light stays blue and pink where it is strong
  float most=max(max(c.r,c.g),c.b)+1e-4;c=mix(c*(1.-exp(-most*1.25))/most,1.-exp(-c*1.3),.42);
  o=vec4(c*STRONG,solid*min(1.,STRONG));
}`

// This side of the box: a few larger splinters, and the glow of the rim on everything in it
const float = (lite) => `${common(lite)}
void main(){
  vec2 sp=vec2(px.x-VIEW.x,VIEW.y-px.y)/VIEW.z;vec3 ro=vec3(0,0,D),rd=normalize(vec3(sp,-D)),n=R[2],from=C+n*1.5;
  float t=dot(from-ro,n)/dot(rd,n);vec3 p=ro+rd*t-from;vec2 v=vec2(dot(p,R[0]),dot(p,R[1]))/RIM;float r=length(v)/(1.+WIDE*.9);
  vec4 s=splinters(atan(v.y,v.x)+.4,r,9.,.80,53.);
  o=vec4(s.rgb*1.1,s.a)*STRONG*smoothstep(.80,.90,r);
}`

/** Phones get the same portal with fewer threads in it */
export const portalSources = (lite) => ({ portal: [PORTAL_VS, tunnel(lite)], splinters: [PORTAL_VS, float(lite)] })

/** Draws one layer of the portal. `frame` holds its three directions, `rim` how wide and high it is, `flow` how far its walls have run and
 *  `wide` how far it has torn open */
export function drawPortal(gl, { u, use }, { view, size, frame, middle, rim, time, flow, strong, wide }) {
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
    gl.uniform1f(u.T, time)
    gl.uniform1f(u.FLOW, flow)
    gl.uniform1f(u.STRONG, strong)
    gl.uniform1f(u.WIDE, wide)
    gl.enable(gl.BLEND)
    gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA)
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4)
}
