// The box: Sealed, its sides are windows into a small world, where the black hole of the Fluxerly conductor hangs over its water. Then a
// hinged lid lets the light out, the sides turn to glass and a small quasar spins on its floor.
// It is drawn in two layers, so the things inside and around it can pass between its back and its front
import { FOLDS } from "./current.js"
import { downThroat, FUNNEL, setFunnel } from "./funnel.js"
import { mix, smooth } from "./gl.js"
import { LIQUID } from "./liquid.js"

// The centers of the lower part and of the lid, in a cube that reaches from -1 to 1
const BASE = { middle: [0, -0.275, 0] }
// The lid is 0.55 high and turns on the upper back edge
const LID = { middle: [0, 0.725, 0] }
const HINGE = [0, 0.45, -1]
/** How far the camera stands away, in the same units */
export const EYE = 5

const BOX_VS = `#version 300 es
uniform vec4 RECT;uniform vec2 VIEWPORT;out vec2 px;
void main(){vec2 c=vec2(gl_VertexID&1,gl_VertexID>>1);px=mix(RECT.xy,RECT.zw,c);gl_Position=vec4(px.x/VIEWPORT.x*2.-1.,1.-px.y/VIEWPORT.y*2.,0,1);}`

// Under the box: its shadow, and a little of the light it lets out
const SHADE = `
vec3 neon(float k){return mix(vec3(.46,.70,1.),vec3(.80,.52,1.),clamp(k,0.,1.));}
vec4 shade(vec2 sp){
  vec2 so=sp-vec2(BC.x,BC.y-1.02)*D/(D-BC.z);float r=so.x*so.x*.62+so.y*so.y*8.5,ripple=folds(so*vec2(1.5,3.),T*.9);
  return vec4(neon(.5+.5*sin(so.x*2.2+T*.4))*exp(-r*1.1)*(.05+.30*LIGHT)*(.75+.25*sin(ripple*2.4)),clamp(.66*exp(-r)+.2*exp(-r*2.2),0.,.9)*FADE);
}`
// All there is to the back of a closed box, which hides its far sides
const UNDER = `#version 300 es
precision highp float;in vec2 px;uniform vec4 VIEW;uniform vec3 BC;uniform float T,LIGHT,FADE;out vec4 o;const float D=${EYE}.;
${FOLDS}${SHADE}
void main(){vec4 c=shade(vec2(px.x-VIEW.x,VIEW.y-px.y)/VIEW.z)*FADE;o=vec4(min(c.rgb,vec3(1.)),clamp(c.a,0.,1.));}`

// The back and the front are programs of their own. Each leaves out what only the other one draws, and a graphics driver gets two
// small programs ready far sooner than one large one
const boxShader = (front, lite) => `#version 300 es
#define FRONT ${front}
#define LITE ${lite ? 1 : 0}
#define WAVES ${lite ? 1 : 2}
#define DEPTH ${lite ? 5 : 8}
precision highp float;in vec2 px;
uniform vec4 VIEW;uniform mat3 Q,QL;uniform vec3 BC,LC,LAMP;uniform float T,SEAL,OPEN,LIGHT,FADE,COAT,AWAY;uniform sampler2D WORDS;out vec4 o;
const float D=${EYE}.;const vec3 BH=vec3(1.,.725,1.),LH=vec3(1.,.275,1.);
${FOLDS}
float hash(vec3 p){p=fract(p*.3183099+.1);p*=17.;return fract(p.x*p.y*p.z*(p.x+p.y+p.z));}
float vn(vec3 x){vec3 i=floor(x),f=fract(x);f=f*f*(3.-2.*f);return mix(mix(mix(hash(i),hash(i+vec3(1,0,0)),f.x),mix(hash(i+vec3(0,1,0)),hash(i+vec3(1,1,0)),f.x),f.y),mix(mix(hash(i+vec3(0,0,1)),hash(i+vec3(1,0,1)),f.x),mix(hash(i+vec3(0,1,1)),hash(i+vec3(1,1,1)),f.x),f.y),f.z);}
bool hitBox(vec3 ro,vec3 rd,mat3 q,vec3 c,vec3 h,out float a,out float b,out vec3 na,out vec3 nb){vec3 O=(ro-c)*q,d=rd*q;d+=vec3(equal(d,vec3(0)))*1e-5;vec3 m=1./d,n=m*O,k=abs(m)*h,t1=-n-k,t2=-n+k;a=max(max(t1.x,t1.y),t1.z);b=min(min(t2.x,t2.y),t2.z);if(a>b||b<0.)return false;na=q*(-sign(d)*step(t1.yzx,t1.xyz)*step(t1.zxy,t1.xyz));nb=q*(sign(d)*step(t2.xyz,t2.yzx)*step(t2.xyz,t2.zxy));return true;}
float cover(vec3 ro,vec3 rd,float a,float b,vec3 na,vec3 nb){float u=max(dot(rd,nb),0.),v=max(-dot(rd,na),0.);float d=(b-a)*u*v/max(sqrt(u*u+v*v),1e-4);float w=max(D-(ro.z+rd.z*a),.5)/(D*VIEW.z);return smoothstep(0.,w*1.35,d);}
float edge(vec3 l,vec3 h){vec3 d=h-abs(l);float a=min(d.x,min(d.y,d.z)),b=max(d.x,max(d.y,d.z));return d.x+d.y+d.z-a-b;}
vec3 sky(vec3 d){return mix(vec3(.025,.032,.12),vec3(.16,.11,.38),.5+.5*d.y)+vec3(.24,.30,.64)*pow(max(d.y,0.),5.);}
vec4 over(vec4 under,vec4 s){return vec4(under.rgb*(1.-s.a)+s.rgb,under.a*(1.-s.a)+s.a);}
${SHADE}${LIQUID}${front ? FUNNEL : ""}
float h2(vec2 p){vec3 q=fract(vec3(p.xyx)*.1031);q+=dot(q,q.yzx+33.33);return fract((q.x+q.y)*q.z);}
// Stars in a grid of cells, a few of them lit, each at its own spot and pace. Never smaller than a pixel, so they do not flicker away
float stars(vec2 p,float cells,float lit){
  float r=max(.045,1.15*cells/(VIEW.z*VIEW.w));p*=cells;vec2 i=floor(p),f=p-i-.5;float k=h2(i),j=h2(i+17.3);
  float d=length(f-(vec2(j,h2(i+41.7))-.5)*.7);
  return step(1.-lit,k)*(.62+.38*sin(T*(.7+j*2.2)+k*50.))*(exp(-d*d/(r*r))+.05*exp(-d*8.));
}
// Space behind a face. The look goes on through it, so near stars pass far ones while the box turns
vec3 cosmos(vec3 at,vec3 d,vec3 n){
  vec3 ab=abs(n),s=d/max(abs(dot(d,n)),.4),p1=at+s*.3,p2=at+s*.85,p3=at+s*1.7;
  vec2 a=ab.z>.5?p1.xy:ab.x>.5?p1.zy:p1.xz,b=ab.z>.5?p2.xy:ab.x>.5?p2.zy:p2.xz,c=ab.z>.5?p3.xy:ab.x>.5?p3.zy:p3.xz;
  float side=dot(n,vec3(3.1,7.7,1.3)),far=folds(c*.62+side,T*.4),near=folds(b*.95-side+far*.3,T*.6);
  // A cloud with fine threads in it, blue where it is thin and pink where it is dense, and dark dust in front
  float thread=pow(clamp(1.-abs(sin(folds(b*2.1+near*.45,T*.5)*1.9+far)),0.,1.),2.2);
  float cloud=smoothstep(-.9,1.8,far)*smoothstep(-1.4,1.4,near);
  vec3 v=mix(vec3(.05,.17,.62),vec3(.40,.13,.78),smoothstep(-.9,1.1,near))*cloud*(.34+.52*thread);
  v+=mix(vec3(.30,.62,1.),vec3(1.,.44,.80),smoothstep(-.3,1.3,near))*cloud*cloud*thread*.34;
  v*=1.-.62*exp(-pow((far-.2)*3.,2.))*(.6+.4*thread);
  float glint=stars(a,4.2,.30)+stars(b+3.7,7.5,.34)*.75+stars(c+9.1,13.,.40)*.5;
  return v+mix(vec3(.74,.86,1.),vec3(1.,.86,.96),smoothstep(-.4,.8,near))*glint;
}
// One star per cell on a sphere around the middle, seen from inside. Spheres of several sizes pass each other as the box turns
float shell(vec3 p,vec3 d,float r,float cells,float lit){
  float h=dot(p,d),t=-h+sqrt(max(h*h-dot(p,p)+r*r,0.));vec3 q=(p+d*t)/r,w=abs(q);
  vec2 f=w.z>max(w.x,w.y)?q.xy/w.z:w.x>w.y?q.yz/w.x+9.:q.xz/w.y+21.;
  return stars(f,cells,lit);
}
// The world in the box: The black hole of the Fluxerly conductor over its water. HOLE is where it hangs, H its shadow and AXIS the axis of
// its disk, which the closed box is seen almost along
const vec3 HOLE=vec3(.0,.33,-.02),AXIS=vec3(.0696,.9590,-.2736);const float H=.215,UNIT=H/2.6,LEVEL=-.42;
// A star circles it out here, in units of the hole, and loses its matter to the disk
const float ORBIT=9.6;float around(){return T*.24+2.2;}
const vec3 CYAN=vec3(.36,.92,1.),VIOLET=vec3(.62,.42,1.);
// Every ten seconds it swallows something: how far the disk flares, how far its ring of light has gone out, how bright that is
vec3 gulp(){float s=mod(T+7.,10.)-1.3;return vec3(smoothstep(-.12,.05,s)*exp(-max(s,0.)/.6),3.+10.*(1.-pow(1.-clamp(s/1.1,0.,1.),1.7)),smoothstep(0.,.08,s)*smoothstep(1.1,.3,s));}
// The water: its height in x, its slope in y and z. It stands higher under the hole, rings run in toward it, and each gulp sends one out
vec3 sea(vec2 p){
  vec2 q=p-HOLE.xz;float r=length(q)+1e-4,s=mod(T+7.,10.)-1.5;vec2 to=q/r;
  float a=p.x*6.3+T*1.2,b=p.y*8.7-T*1.05+p.x*2.6,c=(p.x+p.y)*15.+T*2.2,rise=.15*exp(-r*r*20.),run=.011*exp(-r*1.9),turn=r*27.+T*3.2;
  vec3 h=vec3(LEVEL+.014*sin(a)+.010*sin(b)+.006*sin(c)+rise+run*sin(turn),.088*cos(a)+.026*cos(b)+.09*cos(c),.087*cos(b)+.09*cos(c));
  float slope=-40.*r*rise+run*27.*cos(turn);if(s>0.){float o=(r-s*.62)/.075,ring=.050*exp(-o*o-s*.9);h.x+=ring;slope-=2.*o/.075*ring;}
  h.yz+=to*slope;return h;
}
// Where the eye is, in the box's own space. The mirror in the water looks from below it. Which side of the disk shows depends on that alone,
// never on a single look, or the light over the hole would break off along a line
vec3 eye,N;
// The disk is always seen a little from above. Where the box turns too far for that, it leans along
void lookIn(vec3 from){eye=from;vec3 d=normalize(HOLE-eye);float g=dot(AXIS,d);N=normalize(AXIS+d*(min(g,-.15)-g));}
void facing(out vec3 d,out vec3 x,out vec3 y,out float g){d=normalize(HOLE-eye);g=dot(N,d);y=normalize(N-d*g);x=cross(y,d);}
// The matter of the disk, drawn out into threads along its way round. The inner ones overtake the outer ones
vec3 threads(float orbit,float angle){
  float l=log(orbit),w=angle-2.7*l,a=w-T*.55,c=w-T*1.05;
  float broad=vn(vec3(cos(a)*1.5,sin(a)*1.5,l*8.)),fine=vn(vec3(cos(c)*2.6+7.,sin(c)*2.6,l*27.));
#if LITE
  return vec3(broad,fine,.5+.5*sin(l*150.+broad*9.));
#else
  return vec3(broad,fine,vn(vec3(cos(c)*3.4+3.,sin(c)*3.4,l*74.)));
#endif
}
// The hole and its disk along a look that passes it at B. The far side's light is bent up and over the hole, after Beloborodov, as on the conductor's face
vec4 hole(vec3 O,vec3 d,float most){
  float m=-dot(O,d);if(m<0.)return vec4(0);vec3 B=O+d*m;float b=length(B)+1e-4,g;
  if(b>UNIT*14.)return vec4(0);
  vec3 D0,x,y,G=gulp();facing(D0,x,y,g);float flat_=max(abs(g),.13),tall=sqrt(1.-flat_*flat_);
  float up=dot(B,y)/b*sign(-g),side=dot(B,x)/b,under=max(-up,0.);
  float light=(b+max(b-H,0.)*.20*smoothstep(0.,.6,up))/UNIT,lean=tall/flat_*up,across=1./sqrt(1.+lean*lean),behind=lean*across;
  float bent=.5*(1.+behind)/max(1.-behind,.001),orbit=sqrt(bent*bent+light*light/(across*across))-bent;
  vec2 facing=across*vec2(side,up/flat_);float angle=atan(facing.y,facing.x);
  // What comes towards the eye is brighter and bluer, what leaves is dimmer and redder
  float toward=.5-.5*facing.x,beam=.30+1.60*toward*toward*toward+.35*toward;
  vec3 s=orbit<13.?threads(max(orbit,1.),angle):vec3(0);
  float body=smoothstep(2.7,3.05,orbit)*smoothstep(11.6,5.,orbit),glow=pow(3./max(orbit,3.),1.55);
  float silk=pow(s.x,2.)*.9+pow(s.y,3.)*2.6+pow(s.z,3.)*1.5*smoothstep(9.,3.5,orbit);
  // The star's matter winds in behind it and lights the disk where it falls onto it
  float late=mod(around()-angle,6.2831853),lane=ORBIT*exp(-late*.20),off=(orbit-lane)/(.20+.16*late),stream=exp(-off*off)*smoothstep(5.2,.2,late)*smoothstep(0.,.10,late);
  float disk=(body*silk*glow*beam*1.55+stream*(1.1-.10*late)*(.45+.8*s.y)*(.5+.6*beam))*(1.+.8*G.x);
  float heat=clamp(glow*(.42+.75*toward)+.25*G.x+.28*stream,0.,1.3);
  vec3 tone=mix(vec3(.62,.12,.95),vec3(.30,.38,1.),smoothstep(.10,.34,heat));tone=mix(tone,CYAN,smoothstep(.30,.62,heat));tone=mix(tone,vec3(1.,.97,.93),smoothstep(.58,1.05,heat));
  vec3 shine=tone*disk*(1.6+.5*under);float ripple=(orbit-G.y)/.6;shine+=vec3(.75,.94,1.)*exp(-ripple*ripple)*G.z*.9;
  // Light that went round the hole before it got here: a thin bright line at its edge, and the far side once more below it
  float fine_=1.4/(VIEW.z*VIEW.w),ring=exp(-pow((b-H*1.035)/max(H*.016,fine_),2.)),second=exp(-pow((b-H*1.13)/(H*.045),2.))*smoothstep(-.1,.7,-up);
  shine+=mix(vec3(.72,.60,1.),vec3(.92,1.,1.),toward)*(ring*(.55+1.5*toward+.6*G.x)+second*(.25+.9*toward)*(.4+s.y));
  shine+=mix(VIOLET,CYAN,toward)*exp(-max(b-H,0.)/(H*.30))*step(H,b)*(.10+.25*G.x);
  float shadow=1.-smoothstep(H*.985,H*1.01,b),front=min(1.,1.5*disk)*step(orbit,12.);
  float most_=max(max(shine.r,shine.g),shine.b)+1e-4;shine*=(1.-exp(-most_*1.35))/most_;
  return vec4(shine,max(shadow*(1.-front),.92*front))*smoothstep(most+.02,most-.10,m-.30);
}
// The star itself, a point too bright to look at, with the rays an eye gives it. Light from behind the hole comes over it, so it is seen there
vec4 sun(vec3 O,vec3 d,float most,out float t){
  float a=around(),g;vec3 D0,x,y;facing(D0,x,y,g);vec3 at=(x*cos(a)+cross(x,N)*sin(a))*ORBIT*UNIT;
  float back=dot(at,D0),far=ORBIT*UNIT,high=1.-(1.+back/far)*(1.-1./ORBIT);vec3 aside=at-D0*back;aside*=far*sqrt(max(1.-high*high,0.))/sqrt(1.-1./ORBIT)/max(length(aside),1e-3);
  t=back-dot(O,d);if(t<0.||t>most)return vec4(0);vec3 B=O+d*(-dot(O,d))-aside;
  vec2 p=vec2(dot(B,x),dot(B,y));float r=length(p),beat=.92+.08*sin(T*5.);
  float core=smoothstep(.030,.018,r),halo=.0016/(r*r+.0016)*.75+exp(-r*17.)*.42,ray=exp(-abs(p.x)*80.-abs(p.y)*13.)+exp(-abs(p.y)*80.-abs(p.x)*13.);
  vec3 c=vec3(1.,.98,.95)*core*1.3+mix(CYAN,vec3(1.),.45)*(halo+ray*.55)*beat;
  return vec4(c,clamp(core+halo*.5,0.,1.));
}
vec4 put(vec4 top,vec4 under){return top+under*(1.-top.a);}
// All that hangs in the air, up to where the look ends: the hole, its star and the water it draws up
vec4 air(vec3 p,vec3 d,float most){
  vec3 O=p-HOLE;float m=-dot(O,d),t1;vec4 c=hole(O,d,most),star=sun(O,d,most,t1);
  c=t1<m?put(star,c):put(c,star);
  float q=dot(d.xz,d.xz),t=-dot(O.xz,d.xz)/max(q,.02);vec3 at=O+d*t;float y=(at.y+HOLE.y-LEVEL-.10)/(HOLE.y-LEVEL-.10-H*.8);
  if(t>0.&&t<most&&y>-.15&&y<1.){float wide=.018+.060*pow(1.-clamp(y,0.,1.),2.2),r=length(at.xz)*sign(at.x*d.z-at.z*d.x),k=exp(-r*r/(wide*wide));
    float twist=.55+.45*sin(y*34.-T*7.+r/wide*2.4);c=put(c,vec4(mix(CYAN,vec3(.80,.96,1.),twist)*k*twist*1.05,k*.55)*smoothstep(1.,.75,y)*smoothstep(-.15,.05,y));}
  return c;
}
// Far space. Every look is turned towards the hole, the more the closer it passes, so the stars and the bright band stretch into arcs around it
vec3 heaven(vec3 p,vec3 d){
  vec3 O=p-HOLE;float m=-dot(O,d),b=0.;
  if(m>0.){vec3 B=O+d*m;b=length(B)+1e-4;float turn=2.6*UNIT/max(b,H*1.02)*pow(1.-.90*H*H/max(b*b,H*H*1.04),-.60)*smoothstep(0.,.45,m);turn=min(turn,2.8);d=normalize(d*cos(turn)-B/b*sin(turn));p=mix(p,HOLE+B,smoothstep(0.,.6,m));}
  // The band leans across the sky, with threads of gas and dark dust along it
  float lat=dot(d,normalize(vec3(.42,.86,-.30))),n=vn(d*3.1+2.),k=vn(d*7.3+n*2.),band=exp(-lat*lat*9.),dust=0.;
#if !LITE
  dust=smoothstep(.42,.70,vn(d*vec3(5.,9.,5.)+n*2.6+11.));
#endif
  vec3 gas=mix(mix(vec3(.05,.22,.70),vec3(.44,.12,.86),smoothstep(.3,.7,n)),vec3(1.,.42,.74),smoothstep(.52,.86,k)*n);
  vec3 v=mix(vec3(.007,.011,.046),vec3(.030,.016,.090),.5+.5*d.y)+gas*(band*(.18+1.05*k*k)*(1.-.75*dust)+.10*n*n*k);
#if LITE
  float glint=shell(p,d,2.6,15.,.34)*1.1;
#else
  float glint=shell(p,d,1.9,9.,.20)*1.25+shell(p,d,4.,24.,.24+.36*band)*.85;
#endif
  return v+mix(vec3(.70,.86,1.),vec3(1.,.88,.94),n)*glint;
}
// Down in the water: darker the deeper, with the disk's light falling through the waves
vec3 below(vec3 p,vec3 d){
  vec3 far=(sign(d)-p)/d;float t=min(min(far.x,far.y),far.z);vec3 X=p+d*t,M=p+d*t*.5;float deep_=clamp((LEVEL-X.y)/.58,0.,1.);
  vec2 w=X.xz*4.6+X.y*2.4;w+=.8*vec2(sin(w.y*1.1+T*1.1),cos(w.x*1.3-T*.9));float net=pow(1.-abs(sin(w.x+sin(w.y+T*.5))),6.),shaft=.5+.5*sin((M.x-M.z*.6)*13.+sin(M.y*3.+T)*1.5);
  float glow=exp(-dot(M.xz-HOLE.xz,M.xz-HOLE.xz)*1.5);
  vec3 c=mix(vec3(.020,.190,.360),vec3(.012,.034,.135),deep_)*(1.15-.30*min(t,1.6));
  c+=vec3(.16,.62,.86)*glow*(shaft*shaft*.34+.12)*(1.-.55*deep_)+vec3(.35,.90,1.)*net*(.10+.42*glow)*smoothstep(.55,1.,deep_);
  return c+VIOLET*.05*(.5+.5*X.x);
}
// What a look into the closed box meets. Every side is a window into this one place, so the picture runs on across the edges
vec3 inside(vec3 p,vec3 d,float water){
  if(p.y<water)return below(p,d);
  float t=1e3;if(d.y<-.02){t=(LEVEL-p.y)/d.y;for(int i=0;i<WAVES;i++){vec3 q=p+d*t;t+=(sea(q.xz).x-q.y)/d.y*.8;}}
  vec3 q=p+d*t;bool wet=t<9.&&max(abs(q.x),abs(q.z))<1.;vec4 a=air(p,d,wet?t:1e3);if(a.a>.995)return a.rgb;vec3 back;
  if(wet){
    vec3 h=sea(q.xz),n=normalize(vec3(-h.y,1.,-h.z)),r=reflect(d,n);r.y=abs(r.y)+.02;r=normalize(r);
    float f=.14+.80*pow(1.-max(-dot(n,d),0.),2.2);vec3 up;
#if LITE
    // A phone mirrors only the glow of the disk and the dark of the hole in it
    vec3 O=q-HOLE,B=O-r*dot(O,r);float b=length(B);up=mix(vec3(.02,.03,.10),mix(VIOLET,CYAN,.5+B.x*1.5)*1.3,exp(-b*b*7.)*smoothstep(H*.8,H*1.3,b))+vec3(.03,.05,.14)*r.y;
#else
    vec3 over_=eye;eye.y=2.*LEVEL-eye.y;vec4 m=air(q+vec3(0.,.004,0.),r,1e3);eye=over_;up=heaven(q,r)*(1.-m.a)+m.rgb*1.2;
#endif
    back=mix(below(q,normalize(d+vec3(0.,-.35,0.))),up,f);
    // Light on the slopes that face the disk
    vec3 L=normalize(HOLE-q);float s=max(dot(n,normalize(L-d)),0.);s*=s;s*=s;s*=s;s*=s;back+=vec3(.50,.90,1.)*s*s*.55;
  }else back=heaven(p,d);
  return back*(1.-a.a)+a.rgb;
}
// What is left of the liquid on a box that has just come out of it. It runs down the faces in tongues and leaves the top first
vec4 coat(vec3 cube,vec3 n,vec3 nw,float e){
  vec3 ab=abs(n);vec2 f=ab.z>.5?cube.xy:ab.x>.5?cube.zy:cube.xz;float along=ab.y>.5?1.1+.18*cube.z:cube.y*.5+.5;
  float tongue=vn(vec3(f.x*4.2+n.x*7.,cube.y*.55+T*.25,n.z*3.))*.42+vn(vec3(f.x*11.,cube.y*1.4+T*.4,n.x*5.+9.))*.13,left=COAT*1.75-.18-along-tongue+.28;
  if(left<-.12)return vec4(0);
  vec3 at=vec3(f.x*2.6,f.y*1.5+(ab.y>.5?0.:T*1.1),T*.5+n.x*3.+n.y*7.);float h=vn(at),hx=vn(at+vec3(.14,0.,0.))-h,hy=vn(at+vec3(0.,.14,0.))-h;
  // Thick at its lower end, and drawn round over the edges of the box
  float swell_=exp(-max(left,0.)*16.)*1.5,round_=exp(-e*6.5);vec3 up=Q*vec3(0.,1.,0.);
  vec3 m=normalize(nw+vec3(-hx,-hy,0.)*5.2-up*swell_+(Q*normalize(cube)-nw)*round_*.9);
  float on=smoothstep(0.,.018,left);vec3 c=liquid(m,1.)*on+vec3(.24,.82,1.)*exp(-abs(left)*46.)*.55;
  return vec4(c,on);
}
// One closed face of either part: a thick, polished pane with the words standing in it as blocks, and light in the seam
vec3 sealed(vec3 cube,vec3 n,vec3 nw,vec3 rd,vec3 look,float e,float line){
  lookIn((vec3(0,0,D)-BC)*Q+vec3(0,-.275,0));
  float nd=max(-dot(rd,nw),0.);vec3 rf=reflect(rd,nw),ab=abs(n);
  // The rim of the pane is cut at an angle, so it catches the light
  float cut=1.-smoothstep(.040-line*.5,.040+line*.5,e);float water=ab.y<.5?sea(cube.xz).x:LEVEL;vec3 m=inside(cube,look,water)*(1.-cut*.45);
  vec3 far=(sign(look)-cube)/look,X=cube+look*min(min(far.x,far.y),far.z);
  float back=edge(X,vec3(1.));m+=neon(X.y*.5+.5)*(exp(-back*60.)*.20+exp(-back*9.)*.045);
  vec2 fu=ab.z>.5?vec2(cube.x*sign(n.z),cube.y):ab.x>.5?vec2(-cube.z*sign(n.x),cube.y):vec2(cube.x,-cube.z*sign(n.y));
  vec3 bn=look/max(abs(dot(look,n)),.45);vec2 slide=ab.z>.5?vec2(bn.x*sign(n.z),bn.y):ab.x>.5?vec2(-bn.z*sign(n.x),bn.y):vec2(bn.x,-bn.z*sign(n.y));
  vec2 uv=fu*.5+.5;uv.y=1.-uv.y;slide*=vec2(.5,-.5);vec2 gx=dFdx(uv),gy=dFdy(uv);
  // Only near the letters, which stand in a band across the middle
  if((ab.y<.5||n.y>.5)&&abs(uv.y-.60)<.19){
    // The sides of the letters, from deep in the glass up to its surface
    float side=0.,shade=0.;
    for(int i=DEPTH;i>0;i--){float k=float(i)/float(DEPTH),ink=smoothstep(.2,.8,textureGrad(WORDS,uv+slide*k*.085,gx,gy).a);side=max(side*(1.-ink)+ink*(1.-k*.80),side*(1.-ink));shade=max(shade,ink);}
    float halo=textureGrad(WORDS,uv+slide*.11,gx*9.,gy*9.).a,w=smoothstep(.12,.88,textureGrad(WORDS,uv,gx,gy).a);
    m*=1.-.55*halo*(1.-shade);m=mix(m,mix(vec3(.05,.05,.24),mix(vec3(.24,.46,1.),vec3(.62,.36,1.),uv.x),side),shade*.94);
    vec2 px=vec2(1.6/1024.);float lit=textureGrad(WORDS,uv+px,gx,gy).a-textureGrad(WORDS,uv-px,gx,gy).a;
    m=mix(m,vec3(.86,.91,1.)+lit*.25,w);
  }
  // The water stands against the panes with a bright line
  if(ab.y<.5){float at=cube.y-water;m+=vec3(.45,.92,1.)*(exp(-abs(at)*110.)*.75+exp(-abs(at)*16.)*.12); }
  // Polish: a soft window of light and the sky, stronger the flatter the look
  float sheen=smoothstep(.20,.0,abs(rf.x*.62-rf.y*.55+.30))*.5+smoothstep(.06,.0,abs(rf.x*.62-rf.y*.55-.02))*.4;
  m+=(sky(rf)*.38+vec3(.42,.46,.95)*sheen*.20)*(.25+.95*pow(1.-nd,2.));
  m+=vec3(.30,.36,.92)*pow(max(dot(rf,normalize(vec3(-.52,.82,.58))),0.),18.)*.5;
  m+=neon(cube.y*.5+.5)*cut*(.10+.22*pow(max(dot(nw,normalize(vec3(-.4,.8,.45))),0.),1.5));
  m+=neon(cube.y*.5+.5)*((1.-smoothstep(0.,line,e))*.95+.10*exp(-e*28.)+(1.-smoothstep(0.,line*.8,abs(e-.040)))*.22);
  if(ab.y<.5){float beat=.6+.4*sin(cube.x*2.4+cube.z*2.4-T*1.6);m+=mix(vec3(.46,.72,1.),vec3(1.,.52,.90),beat)*(exp(-abs(cube.y-.45)*70.)*(.55+2.4*LIGHT)+exp(-abs(cube.y-.45)*9.)*.55*LIGHT);}
  if(COAT>0.){vec4 wet=coat(cube,n,nw,e);m=m*(1.-wet.a)+wet.rgb;}
  return m;
}
float gone(vec3 cube){float n=vn(cube*2.4+1.)*.6+vn(cube*6.)*.4;return n*.55+(cube.y*.5+.5)*.45;}
vec4 lidLayer(vec3 ro,vec3 rd,float a,float b,vec3 na,vec3 nb,float cov){
  vec3 l=(ro+rd*a-LC)*QL,cube=l+vec3(0,.725,0),n=na*QL;float line=2./VIEW.z/max(-dot(rd,na),.16),e=edge(l,LH);
  float th=-.12+SEAL*1.2,g=gone(cube),solid=SEAL>.999?1.:1.-smoothstep(th-.02,th+.02,g),burn=SEAL>.999||SEAL<.001?0.:exp(-abs(g-th)*46.);
  float nd=max(-dot(rd,na),0.),F=.05+.75*pow(1.-nd,4.);vec3 rf=reflect(rd,na);
  vec3 lb=(ro+rd*b-LC)*QL;float eb=edge(lb,LH);
  vec3 g3=sky(rf)*F*.7+neon(cube.y*.5+.5)*((1.-smoothstep(0.,line,e))*1.05+.18*exp(-e*24.)+(1.-smoothstep(0.,line*1.2,eb))*.3)+vec3(.82,.88,1.)*pow(max(dot(rf,normalize(vec3(-.52,.82,.58))),0.),70.)*.9;
  // The underside catches what shines out of the box
  float under=max(-na.y,0.);g3+=LAMP*under*LIGHT*.34;
  vec4 glass=vec4(g3,F*.6+.06);
  vec4 r=glass;if(solid>0.)r=mix(glass,vec4(sealed(cube,n,na,rd,rd*QL,e,line)+LAMP*LIGHT*under*1.3*exp(-dot(l.xz,l.xz)*.7),1.),solid);r.rgb+=neon(cube.y)*burn*1.1;
  return r*cov;
}
void main(){
  vec2 sp=vec2(px.x-VIEW.x,VIEW.y-px.y)/VIEW.z;vec3 ro=vec3(0,0,D),rd=normalize(vec3(sp,-D));
  float a=0.,b=0.,a2=0.,b2=0.;vec3 na=vec3(0),nb=vec3(0),na2=vec3(0),nb2=vec3(0);
  bool h=hitBox(ro,rd,Q,BC,BH,a,b,na,nb),h2=hitBox(ro,rd,QL,LC,LH,a2,b2,na2,nb2);
  float cov=h?cover(ro,rd,a,b,na,nb):0.,cov2=h2?cover(ro,rd,a2,b2,na2,nb2):0.;
#if FRONT==1
  // Closed, both parts are one cube. Each with soft edges of its own, they would let what is behind them shine through their seam
  if(OPEN<.001){
    float t0,t1;vec3 n0,n1;bool lid=h2&&(!h||a2<a);cov=hitBox(ro,rd,Q,BC+Q*vec3(0.,.275,0.),vec3(1),t0,t1,n0,n1)?cover(ro,rd,t0,t1,n0,n1):0.;cov2=cov;
    h=h&&!lid;h2=lid;
  }
#endif
  bool lidNear=h2&&(OPEN<.22||(h&&a2<a-.03)),lidHere=h2&&(FRONT==1?lidNear:!lidNear);
  vec4 acc=vec4(0);
#if FRONT==0
  acc=shade(sp);
  if(lidHere)acc=over(acc,lidLayer(ro,rd,a2,b2,na2,nb2,cov2));
#endif
  if(h){
    vec3 l=(ro+rd*a-BC)*Q,cube=l+vec3(0,-.275,0),n=na*Q;float line=2./VIEW.z/max(-dot(rd,na),.16),e=edge(l,BH);
    bool top=n.y>.5;float th=-.12+SEAL*1.2,g=gone(cube);
    float solid=top?0.:SEAL>.999?1.:1.-smoothstep(th-.02,th+.02,g),burn=top||SEAL>.999||SEAL<.001?0.:exp(-abs(g-th)*46.);
#if FRONT==0
    // Nobody sees the far sides through a closed box
    if(solid<1.&&SEAL<.999){
      vec3 X=ro+rd*b,lx=(X-BC)*Q,cx=lx+vec3(0,-.275,0),nl=nb*Q;float e2=edge(lx,BH);
      vec3 wall=mix(vec3(.016,.020,.066),vec3(.052,.046,.14),clamp(cx.y*.5+.5,0.,1.));float keep=.30;
      if(nl.y<-.5){
        // A quasar lies on the floor: Two arms of the current wind into a core that is too bright to look at, and rings run out from it
        vec2 f=lx.xz;float r=length(f),wind=atan(f.y,f.x)+2.1*log(r+.10)-T*.42,ep=.05;
        vec2 bent=f*1.45+.34*vec2(cos(wind),sin(wind));
        float h0=folds(bent,T*1.1),hx=folds(bent+vec2(ep,0.),T*1.1),hy=folds(bent+vec2(0.,ep),T*1.1);
        vec3 N=normalize(vec3((h0-hx)*3.,(h0-hy)*3.,1.));float s=pow(max(dot(reflect(vec3(0,0,-1),N),normalize(vec3(-.42,.62,.68))),0.),20.);
        float arm=pow(.5+.5*cos(2.*wind+h0*.75),2.)*smoothstep(1.5,.2,r),fil=pow(clamp(1.-abs(sin(h0*1.7+wind)),0.,1.),4.);
        float core=exp(-r*r*75.),halo=exp(-r*r*4.2),ring=pow(.5+.5*cos(r*21.-T*2.6+h0*.5),10.)*exp(-r*1.9)*smoothstep(.12,.34,r);
        float k=.5+.5*sin(wind+r*3.4+h0*.6);
        vec3 tint=mix(vec3(.30,.62,1.),vec3(.86,.38,1.),k);
        wall=mix(vec3(.018,.030,.13),vec3(.085,.030,.21),k)+tint*(arm*.52+fil*.42*(.25+.75*arm)+halo*.26+ring*.24);
        wall+=vec3(1.,.55,.86)*arm*arm*halo*.34+vec3(1.,.95,.98)*(core*.95+s*.34*(.25+arm));
        wall+=vec3(.82,.90,1.)*(stars(f+2.3,7.,.42)+stars(f+7.9,13.,.45)*.6)*(1.-halo*.8);
        wall*=.8+.42*LIGHT;keep=.02;
      }else{
        // The far sides are space too. Where the quasar's rings meet them, waves run up, and two of them make a pattern
        float up=exp(-(cx.y+1.)*2.2);vec2 side=vec2(cx.x+cx.z,cx.y);
        float d1=length(side-vec2(-.55,-1.05)),d2=length(side-vec2(.62,-1.05)),meet=.5+.25*(cos(d1*17.-T*2.6)+cos(d2*17.-T*2.6));
        wall=vec3(.012,.015,.055)+cosmos(cx,rd*Q,nl)*.95;
        wall*=mix(.5,1.,smoothstep(0.,.3,e2));
        wall+=mix(vec3(.24,.46,1.),vec3(.70,.32,.98),.5+.5*sin(cx.x*2.2+T*.4))*(up*.34+pow(meet,5.)*(.10+up)*.62);
        wall+=LAMP*LIGHT*.07*(1.-.6*cx.y);
      }
      wall+=neon(cx.y*.5+.5)*((1.-smoothstep(0.,line*1.2,e2))*.26+.06*exp(-e2*18.));
      vec4 w=vec4(wall,1.-keep)*(1.-solid);
      acc=over(acc,w*cov);
    }
#else
      vec4 f=vec4(0);
      if(top)f.rgb+=neon(.7)*(1.-COAT)*((1.-smoothstep(0.,line*1.2,e))*(1.1+.9*LIGHT)+.16*exp(-e*22.))+LAMP*LIGHT*.07;
      else{
        float nd=max(-dot(rd,na),0.),F=.04+.7*pow(1.-nd,4.2);vec3 rf=reflect(rd,na);
        vec3 gl=sky(rf)*F*.42+pow(1.-nd,2.8)*neon(na.y*.5+.5)*.16+vec3(.82,.88,1.)*pow(max(dot(rf,normalize(vec3(-.52,.82,.58))),0.),78.);
        gl+=neon(cube.y*.5+.5)*((1.-smoothstep(0.,line,e))*1.15+.2*exp(-e*26.));
        f=vec4(gl,F*.6);
        if(solid>0.)f=mix(f,vec4(sealed(cube,n,na,rd,rd*Q,e,line),1.),solid);
        f.rgb+=neon(cube.y+.4)*burn*1.2;
      }
      acc=over(acc,f*cov);
#endif
  }
#if FRONT==1
  if(lidHere)acc=over(acc,lidLayer(ro,rd,a2,b2,na2,nb2,cov2));
  // The lid and the box share one edge at the hinge. Drawn by both, its pixels never add up to a clean line, so it gets one of its own
  if(OPEN>.22){
    vec3 A=Q*vec3(-1.,.45,-1.),B=Q*vec3(1.,.45,-1.);vec2 a0=A.xy*D/(D-A.z),b0=B.xy*D/(D-B.z),ab=b0-a0,at=sp-a0;
    float d=length(at-ab*clamp(dot(at,ab)/dot(ab,ab),0.,1.))*VIEW.z,hinge=(1.-smoothstep(.75,.75+1.2/VIEW.w,d))*smoothstep(.22,.4,OPEN);
    acc=mix(acc,vec4(neon(.62)*1.25,1.),hinge*.92);acc.rgb+=neon(.7)*exp(-d*.42)*.16*smoothstep(.22,.4,OPEN);
  }
#endif
#if FRONT==1
  // On its way up the throat only what is through the liquid shows. The liquid stands up against it there, and the far light lies over it
  if(AWAY>.001){
    float at=h?a:1e3;if(h2)at=min(at,a2);
    if(at<1e3){
      float wide=funnel(sp).z,free=D+rd.z*at-wallAt(wide),soft=.05+.02*AWAY;acc*=smoothstep(-soft,soft,free);
      acc.rgb+=(mix(vec3(.34,.28,1.),vec3(.44,.88,1.),exp(-max(free,0.)*4.))*exp(-max(free,0.)*(5./(1.+AWAY*.25)))*.75*min(1.,AWAY*2.)+vec3(.30,.36,1.)*(1.-exp(-AWAY*.07)))*acc.a;
    }
  }
#endif
  acc*=FADE;
  o=vec4(min(acc.rgb,vec3(1.)),clamp(acc.a,0.,1.));
}`

/** Phones get the same world with less in the mirror of the water */
export const boxSources = (lite) => ({
    under: [BOX_VS, UNDER],
    back: [BOX_VS, boxShader(0, lite)],
    front: [BOX_VS, boxShader(1, lite)],
})

const rotX = (t) => [1, 0, 0, 0, Math.cos(t), Math.sin(t), 0, -Math.sin(t), Math.cos(t)]
const rotY = (t) => [Math.cos(t), 0, -Math.sin(t), 0, 1, 0, Math.sin(t), 0, Math.cos(t)]
/** Column-major 3x3 matrices, as WebGL reads them */
const times = (a, b) => {
    const out = new Float32Array(9)
    for (let c = 0; c < 3; c++)
        for (let r = 0; r < 3; r++) out[c * 3 + r] = a[r] * b[c * 3] + a[r + 3] * b[c * 3 + 1] + a[r + 6] * b[c * 3 + 2]
    return out
}
const turn = (m, [x, y, z]) => [0, 1, 2].map((r) => m[r] * x + m[r + 3] * y + m[r + 6] * z)

/** Where the box and its lid stand. `open` runs from 0 to 1, `yaw` and `pitch` are the view onto it */
export function boxPose({ open, yaw, pitch }) {
    const q = times(rotX(pitch), rotY(yaw)),
        swing = rotX(-open * 1.92),
        lid = times(q, swing)
    const fromHinge = turn(
        swing,
        LID.middle.map((v, i) => v - HINGE[i]),
    )
    return {
        q,
        lid,
        baseAt: turn(q, BASE.middle),
        lidAt: turn(
            q,
            fromHinge.map((v, i) => v + HINGE[i]),
        ),
        /** The middle of the opening, where the light and the things come out */
        mouth: turn(q, [0, 0.45, 0]),
        /** The place of a thing that still lies in the box */
        inside: (x, y, z) => turn(q, [x, y, z]),
    }
}

/** Which way the portal behind the closed box looks: its right, its up and the way out of it */
export const portalFrame = ({ yaw, pitch, roll }) => {
    const lean = new Float32Array([Math.cos(roll), Math.sin(roll), 0, -Math.sin(roll), Math.cos(roll), 0, 0, 0, 1])
    return times(lean, times(rotX(pitch), rotY(yaw)))
}

/** The words on the box, drawn once. The mouth of the shader reads only how much ink there is */
export function wordsPicture() {
    const canvas = document.createElement("canvas")
    canvas.width = canvas.height = 1024
    const ink = canvas.getContext("2d")
    ink.fillStyle = "#fff"
    ink.textAlign = "center"
    ink.textBaseline = "middle"
    ink.font = "700 208px Bricolage, sans-serif"
    ink.fillText("trust me", 512, 600)
    return canvas
}

/** Where a closed box lies on the screen, from the corners of its cube, with a little room for soft edges */
const outline = (view, q, from) => {
    const at = [-1, 1].flatMap((x) =>
        [-1, 1].flatMap((y) =>
            [-1, 1].map((z) => {
                const [cx, cy, cz] = turn(q, [x, y, z]).map((side, i) => side + from[i]),
                    near = (view.scale * EYE) / (EYE - cz)
                return [view.x + cx * near, view.y - cy * near]
            }),
        ),
    )
    const xs = at.map(([x]) => x),
        ys = at.map(([, y]) => y)
    return [Math.min(...xs) - 3, Math.min(...ys) - 3, Math.max(...xs) + 3, Math.max(...ys) + 3]
}

/** Draws one layer of the box with its own program: what lies under a closed one, the back or the front. `tight` draws no more than the closed
 *  box covers. While it comes out of the vortex, `away` is how far down its `funnel` it still is, and `coat` how much liquid is left on it */
export function drawBox(
    gl,
    { u, use },
    { view, size, pose, time, seal, open, light, lamp, fade = 1, words, tight = false, coat = 0, away = 0, funnel },
) {
    use()
    const from = away ? downThroat(funnel, EYE).map((side) => side * away) : [0, 0, 0],
        moved = (at) => at.map((side, i) => side + from[i])
    const reach = view.scale * mix(2.3, 3.1, smooth(0, 0.6, open))
    const rect = tight
        ? outline(view, pose.q, from)
        : [view.x - reach, view.y - reach * 1.12, view.x + reach, view.y + view.scale * 2.3]
    gl.activeTexture(gl.TEXTURE0)
    gl.bindTexture(gl.TEXTURE_2D, words)
    gl.uniform1i(u.WORDS, 0)
    gl.uniform4f(u.RECT, ...rect)
    gl.uniform2f(u.VIEWPORT, size.width, size.height)
    gl.uniform4f(u.VIEW, view.x, view.y, view.scale, size.density ?? 1)
    gl.uniformMatrix3fv(u.Q, false, pose.q)
    gl.uniformMatrix3fv(u.QL, false, pose.lid)
    gl.uniform3fv(u.BC, moved(pose.baseAt))
    gl.uniform3fv(u.LC, moved(pose.lidAt))
    gl.uniform3fv(u.LAMP, lamp)
    gl.uniform1f(u.T, time)
    gl.uniform1f(u.SEAL, seal)
    gl.uniform1f(u.OPEN, open)
    gl.uniform1f(u.LIGHT, light)
    gl.uniform1f(u.FADE, fade)
    gl.uniform1f(u.COAT, coat)
    gl.uniform1f(u.AWAY, Math.max(0, away))
    if (away) setFunnel(gl, u, funnel)
    gl.enable(gl.BLEND)
    gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA)
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4)
}
