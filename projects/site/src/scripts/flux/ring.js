// The ring: The closed box is so heavy that the light around it circles it, and the far side of the ring shows above its top, because
// space bends there. While the lid opens, the ring runs out into the current.
// It is drawn in two halves, the far one before the box and the near one after it
import { EYE } from "./box.js"
import { FOLDS } from "./current.js"

const RING_VS = `#version 300 es
uniform vec4 RECT;uniform vec2 VIEWPORT;out vec2 px;
void main(){vec2 c=vec2(gl_VertexID&1,gl_VertexID>>1);px=mix(RECT.xy,RECT.zw,c);gl_Position=vec4(px.x/VIEWPORT.x*2.-1.,1.-px.y/VIEWPORT.y*2.,0,1);}`

const RING = `#version 300 es
precision highp float;in vec2 px;
uniform vec4 VIEW;uniform mat3 R;uniform vec3 C;uniform float T,SPIN,NEAR,STRONG,WIDE;const float PULL=4.6;out vec4 o;
const float D=${EYE}.;
${FOLDS}
float hash3(vec3 p){p=fract(p*.3183099+.1);p*=17.;return fract(p.x*p.y*p.z*(p.x+p.y+p.z));}
float vn(vec3 x){vec3 i=floor(x),f=fract(x);f=f*f*(3.-2.*f);return mix(mix(mix(hash3(i),hash3(i+vec3(1,0,0)),f.x),mix(hash3(i+vec3(0,1,0)),hash3(i+vec3(1,1,0)),f.x),f.y),mix(mix(hash3(i+vec3(0,0,1)),hash3(i+vec3(1,0,1)),f.x),mix(hash3(i+vec3(0,1,1)),hash3(i+vec3(1,1,1)),f.x),f.y),f.z);}
// Streaks along the way round: slow to change along it, quick to change across it, and softer where a pixel covers several of them
float streak(float a,float r,float many,float seed,float by){return mix(vn(vec3(cos(a)*1.15+seed,sin(a)*1.15,r*many)),.5,smoothstep(.25,1.1,by*many));}
// The light at a place on the ring's plane, with the box in the middle. by is how far the next pixel is
vec4 light(vec2 v,float by){
  float r=length(v),from=1.60+WIDE*1.9,wide=1.05+WIDE*1.3;
  float a=atan(v.y,v.x),s=SPIN*.5;vec2 w=mat2(cos(s),-sin(s),sin(s),cos(s))*v;
  float h=folds(w*.6,T*.8),x=(r-from+h*.035)/wide;
  if(x<-.2||x>1.)return vec4(0);
  float body=smoothstep(-.03,.07,x)*pow(1.-clamp(x,0.,1.),1.7);
  float wind=r*1.5;
  float s1=streak(a+wind+SPIN*.42,r,5.5,2.,by),s2=streak(a+wind+SPIN*.60,r,14.,7.,by),s3=streak(a+wind+SPIN*.80,r,34.,13.,by);
  float silk=pow(s1,1.6)*.75+pow(s2,2.4)*.95+pow(s3,3.)*.75;
  float lip=exp(-pow((x-.045)*max(4.,min(24.,.8*wide/max(by,.001))),2.));
  // The side that comes towards the eye is brighter
  float side=.58+.46*cos(a-2.7),run=.80+.20*sin(a*2.+SPIN*.9+h);
  vec3 hue=mix(vec3(.40,.68,1.),vec3(.62,.36,1.),smoothstep(.02,.42,x+.10*h));hue=mix(hue,vec3(1.,.40,.80),smoothstep(.34,.95,x+.12*h)*.8);
  vec3 c=hue*body*(.10+silk*1.25)+mix(hue,vec3(1.),.6)*body*silk*silk*.8+vec3(.86,.93,1.)*lip*(.45+.9*s1);
  c*=side*run*1.05;c/=1.+max(max(c.r,c.g),c.b)*.42;
  return vec4(c,clamp(body*(.35+.4*silk)+lip*.4,0.,.85));
}
void main(){
  vec2 sp=vec2(px.x-VIEW.x,VIEW.y-px.y)/VIEW.z;vec3 ro=vec3(0,0,D),rd=normalize(vec3(sp,-D)),n=R[1];
  float t=dot(C-ro,n)/dot(rd,n),here=1.;vec3 p=ro+rd*t;
  if(NEAR>.5){
    here=step(0.,t)*step(C.z,p.z);
  }else{
    // Behind the middle every ray leans towards the box, the more the closer it passed. That lifts the far side over the top
    vec3 m=ro+rd*((C.z-ro.z)/rd.z);float above=dot(m-C,n)/n.y,b=length(vec2(m.x-C.x,above));
    here=step(0.,above);above=max(above,0.);above*=above/(above+.09);
    vec3 bent=normalize(rd-vec3((m.x-C.x)*.12,above,0.)/b*min(3.,PULL/(b*b)));
    t=dot(C-m,n)/dot(bent,n);p=m+bent*t;here*=step(0.,t);
  }
  // Nothing is thrown away before this, or the step to the next pixel would be unknown along the seam of the halves
  vec2 v=vec2(dot(p-C,R[0]),dot(p-C,R[2]));
  vec4 c=light(v,length(fwidth(v))*.7)*here;
  o=vec4(min(c.rgb*STRONG,vec3(1.)),c.a*min(1.,STRONG)*NEAR);
}`

export const ringSources = { ring: [RING_VS, RING] }

/** Draws one half of the ring. `frame` holds the three directions of its plane, `spin` how far it has turned and `wide` how far it has run out */
export function drawRing(gl, { u, use }, { view, size, frame, middle, time, spin, near, strong, wide }) {
    use()
    const reach = view.scale * (3.6 + wide * 2.2)
    gl.uniform4f(u.RECT, view.x - reach, view.y - reach * 0.8, view.x + reach, view.y + reach * 0.9)
    gl.uniform2f(u.VIEWPORT, size.width, size.height)
    gl.uniform4f(u.VIEW, view.x, view.y, view.scale, size.density ?? 1)
    gl.uniformMatrix3fv(u.R, false, frame)
    gl.uniform3fv(u.C, middle)
    gl.uniform1f(u.T, time)
    gl.uniform1f(u.SPIN, spin)
    gl.uniform1f(u.NEAR, near ? 1 : 0)
    gl.uniform1f(u.STRONG, strong)
    gl.uniform1f(u.WIDE, wide)
    gl.enable(gl.BLEND)
    gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA)
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4)
}
