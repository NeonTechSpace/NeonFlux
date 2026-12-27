// The box: Sealed, its sides are windows into a small world, where the black hole of the Fluxerly conductor hangs over its water. Then a
// hinged lid lets the light out, the sides turn to glass and a small quasar spins on its floor.
// It is drawn in two layers, so the things inside and around it can pass between its back and its front
import { FOLDS } from "./current.js"
import { mix, smooth } from "./gl.js"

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

// The back and the front are programs of their own. Each leaves out what only the other one draws, and a graphics driver gets two
// small programs ready far sooner than one large one
const boxShader = (front, lite) => `#version 300 es
#define FRONT ${front}
#define LITE ${lite ? 1 : 0}
#define WAVES ${lite ? 1 : 2}
#define DEPTH ${lite ? 5 : 8}
precision highp float;in vec2 px;
uniform vec4 VIEW;uniform mat3 Q,QL;uniform vec3 BC,LC,LAMP;uniform float T,SEAL,OPEN,LIGHT,FADE;uniform sampler2D WORDS;out vec4 o;
const float D=${EYE}.;const vec3 BH=vec3(1.,.725,1.),LH=vec3(1.,.275,1.);
${FOLDS}
float hash(vec3 p){p=fract(p*.3183099+.1);p*=17.;return fract(p.x*p.y*p.z*(p.x+p.y+p.z));}
float vn(vec3 x){vec3 i=floor(x),f=fract(x);f=f*f*(3.-2.*f);return mix(mix(mix(hash(i),hash(i+vec3(1,0,0)),f.x),mix(hash(i+vec3(0,1,0)),hash(i+vec3(1,1,0)),f.x),f.y),mix(mix(hash(i+vec3(0,0,1)),hash(i+vec3(1,0,1)),f.x),mix(hash(i+vec3(0,1,1)),hash(i+vec3(1,1,1)),f.x),f.y),f.z);}
bool hitBox(vec3 ro,vec3 rd,mat3 q,vec3 c,vec3 h,out float a,out float b,out vec3 na,out vec3 nb){vec3 O=(ro-c)*q,d=rd*q;d+=vec3(equal(d,vec3(0)))*1e-5;vec3 m=1./d,n=m*O,k=abs(m)*h,t1=-n-k,t2=-n+k;a=max(max(t1.x,t1.y),t1.z);b=min(min(t2.x,t2.y),t2.z);if(a>b||b<0.)return false;na=q*(-sign(d)*step(t1.yzx,t1.xyz)*step(t1.zxy,t1.xyz));nb=q*(sign(d)*step(t2.xyz,t2.yzx)*step(t2.xyz,t2.zxy));return true;}
float cover(vec3 ro,vec3 rd,float a,float b,vec3 na,vec3 nb){float u=max(dot(rd,nb),0.),v=max(-dot(rd,na),0.);float d=(b-a)*u*v/max(sqrt(u*u+v*v),1e-4);float w=max(D-(ro.z+rd.z*a),.5)/(D*VIEW.z);return smoothstep(0.,w*1.35,d);}
float edge(vec3 l,vec3 h){vec3 d=h-abs(l);float a=min(d.x,min(d.y,d.z)),b=max(d.x,max(d.y,d.z));return d.x+d.y+d.z-a-b;}
vec3 sky(vec3 d){return mix(vec3(.025,.032,.12),vec3(.16,.11,.38),.5+.5*d.y)+vec3(.24,.30,.64)*pow(max(d.y,0.),5.);}
vec4 over(vec4 under,vec4 s){return vec4(under.rgb*(1.-s.a)+s.rgb,under.a*(1.-s.a)+s.a);}
vec3 neon(float k){return mix(vec3(.46,.70,1.),vec3(.80,.52,1.),clamp(k,0.,1.));}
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
// The world in the box: The black hole of the Fluxerly conductor over its water. HOLE is where it hangs, H its shadow and N the axis of its disk
const vec3 HOLE=vec3(.02,.30,-.04),N=vec3(.1386,.9704,.1980);const float H=.185,UNIT=H/2.6,LEVEL=-.42;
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
// The hole and its disk along a look that passes it at B. The far side's light is bent up and over the hole, after Beloborodov, as on the conductor's face
vec4 hole(vec3 O,vec3 d,float most){
  float m=-dot(O,d);if(m<0.)return vec4(0);vec3 B=O+d*m;float b=length(B)+1e-4,g=dot(N,d);
  if(b>UNIT*13.)return vec4(0);
  float flat_=max(abs(g),.16),tall=sqrt(1.-flat_*flat_);vec3 y=normalize(N-d*g),x=cross(y,d),G=gulp();
  float up=dot(B,y)/b*sign(-g),from=b/(1.+.07*G.x),side=dot(B,x)/b,under=max(-up,0.);
  float light=(from+max(from-H,0.)*.20*smoothstep(0.,.6,up))/UNIT,lean=tall/flat_*up,across=1./sqrt(1.+lean*lean),behind=lean*across;
  float bent=.5*(1.+behind)/max(1.-behind,.001),orbit=sqrt(bent*bent+light*light/(across*across))-bent;
  vec2 facing=across*vec2(side,up/flat_);float angle=atan(facing.y,facing.x),toward=.5-.5*facing.x,beam=.42+.95*toward*toward;
  float wound=angle-2.6*log(max(orbit,1.))-T*1.5,arms=.5+.5*sin(2.*wound),lanes=.5+.5*sin(orbit*5.2+.8*sin(3.*wound)),lap=fract((angle-T*1.9)/6.2831853);
  float clump=pow(lap,6.)*smoothstep(1.,.86,lap)*smoothstep(1.3,.2,abs(orbit-3.9)),body=smoothstep(2.75,3.25,orbit)*smoothstep(10.8,3.4,orbit);
  float disk=(body*(.30+.62*arms*arms+.24*lanes)*beam+clump*(.35+.75*toward))*(1.+.7*G.x);
  vec3 tone=mix(VIOLET,CYAN,smoothstep(.2,.75,toward));tone=mix(tone,mix(vec3(.86,.95,1.),vec3(1.,.84,.52),.45+.55*G.x),smoothstep(5.,3.,orbit)*(.6+.4*G.x));
  vec3 shine=tone*disk*(1.35+.8*under);float ripple=(orbit-G.y)/.75;shine+=vec3(.70,.92,1.)*exp(-ripple*ripple)*G.z*.8;
  float ring=smoothstep(H*.11,0.,abs(from-H*1.05));shine+=mix(vec3(.66,.56,1.),vec3(.86,1.,1.),toward)*ring*(.25+.6*toward+.35*G.x);
  shine+=mix(VIOLET,CYAN,toward)*exp(-max(from-H,0.)/(H*.42))*step(H,from)*(.16+.2*G.x);
  float shadow=1.-smoothstep(H*.97,H*1.02,from);shadow*=1.-min(1.,1.3*disk)*step(orbit,10.8)*(1.-step(0.,up)*0.);
  float seen=smoothstep(most+.02,most-.10,m-.30);
  return vec4(shine,max(shadow,.88*min(1.,1.3*disk)))*seen;
}
// A small world on its way round the hole, lit by the disk
vec4 world(vec3 p,vec3 d,float most,vec3 at,float r,vec3 a,vec3 b,out float t){
  vec3 O=p-at;t=-dot(O,d);vec3 B=O+d*t;float k=dot(B,B),e=1.3*2./(VIEW.z*VIEW.w);if(t<0.||t>most||k>(r+e)*(r+e))return vec4(0);
  vec3 n=normalize(B-d*sqrt(max(r*r-k,0.)));vec3 L=normalize(HOLE-at);float lit=max(dot(n,L)*.85+.15,0.),band=.5+.5*sin(n.y*15.+2.*sin(n.x*4.+T*.3));
  vec3 c=mix(a,b,band)*(.42+1.05*lit)*(.50+.50*max(-dot(n,d),0.))+mix(CYAN,VIOLET,.4)*pow(1.-max(-dot(n,d),0.),3.)*(.35+.5*lit);
  return vec4(c,1.)*smoothstep(r+e,r-e,sqrt(k));
}
vec3 path(float turn,float r,float lean){return HOLE+vec3(cos(turn)*r,sin(turn)*lean+.02,sin(turn)*r);}
vec4 put(vec4 top,vec4 under){return top+under*(1.-top.a);}
// All that hangs in the air, up to where the look ends: the hole, the worlds around it and the water it draws up
vec4 air(vec3 p,vec3 d,float most){
  vec3 O=p-HOLE;float m=-dot(O,d),t1,t2;vec4 c=hole(O,d,most);
  vec4 w1=world(p,d,most,path(T*.21+.6,.74,.13),.098,vec3(1.,.44,.46),vec3(1.,.78,.62),t1),w2=world(p,d,most,path(-T*.33+3.4,.56,-.20),.052,vec3(.20,.70,.92),vec3(.70,.95,1.),t2);
#if !LITE
  // The larger one wears a ring
  vec3 R=normalize(vec3(.35,1.,-.30)),P1=p-path(T*.21+.6,.74,.13);float tr=-dot(P1,R)/dot(d,R),rr=length(P1+d*tr),band=smoothstep(.128,.134,rr)*smoothstep(.196,.188,rr)*(.55+.45*sin(rr*260.));
  if(tr>0.&&tr<most&&rr<.2){vec4 ring=vec4(vec3(1.,.80,.72)*band*.85,band*.7);w1=tr<t1||w1.a<=0.?put(ring,w1):put(w1,ring);t1=t1>0.?t1:tr;}
#endif
  c=t1<m?put(w1,c):put(c,w1);c=t2<m?put(w2,c):put(c,w2);
  float q=dot(d.xz,d.xz),t=-dot(O.xz,d.xz)/max(q,.02);vec3 at=O+d*t;float y=(at.y+HOLE.y-LEVEL-.10)/(HOLE.y-LEVEL-.10-H*.8);
  if(t>0.&&t<most&&y>-.15&&y<1.){float wide=.018+.060*pow(1.-clamp(y,0.,1.),2.2),r=length(at.xz)*sign(at.x*d.z-at.z*d.x),k=exp(-r*r/(wide*wide));
    float twist=.55+.45*sin(y*34.-T*7.+r/wide*2.4);c=put(c,vec4(mix(CYAN,vec3(.80,.96,1.),twist)*k*twist*1.05,k*.55)*smoothstep(1.,.75,y)*smoothstep(-.15,.05,y));}
  return c;
}
vec3 heaven(vec3 p,vec3 d){
  vec3 O=p-HOLE;float m=-dot(O,d);if(m>0.){vec3 B=O+d*m;float b2=dot(B,B)+.004;d=normalize(d-B/b2*.050);}
  float up=.5+.5*d.y;vec3 c=p*.5+d*2.1;
  float n=.5+.5*sin(c.x*1.7+1.3*sin(c.y*1.9+c.z*.8+T*.03)+.7*sin(c.z*3.1-c.x*1.3)),k=.5+.5*sin(c.z*2.2+1.1*sin(c.x*1.4-c.y*2.1)+2.);
  vec3 v=mix(vec3(.007,.011,.046),vec3(.034,.016,.095),up)+mix(vec3(.05,.26,.66),vec3(.44,.12,.78),k)*n*n*n*(.45+.55*k)*.42;
#if LITE
  float glint=shell(p,d,2.6,13.,.24);
#else
  float glint=shell(p,d,1.9,9.,.18)*1.15+shell(p,d,4.,22.,.32)*.65;
#endif
  return v+mix(vec3(.72,.86,1.),vec3(1.,.88,.97),up)*glint;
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
    vec4 m=air(q+vec3(0.,.004,0.),r,1e3);up=heaven(q,r)*(1.-m.a)+m.rgb*1.2;
#endif
    back=mix(below(q,normalize(d+vec3(0.,-.35,0.))),up,f);
    // Light on the slopes that face the disk
    vec3 L=normalize(HOLE-q);float s=max(dot(n,normalize(L-d)),0.);s*=s;s*=s;s*=s;s*=s;back+=vec3(.50,.90,1.)*s*s*.55;
  }else back=heaven(p,d);
  return back*(1.-a.a)+a.rgb;
}
// One closed face of either part: a thick, polished pane with the words standing in it as blocks, and light in the seam
vec3 sealed(vec3 cube,vec3 n,vec3 nw,vec3 rd,vec3 look,float e,float line){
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
  bool lidNear=h2&&(OPEN<.22||(h&&a2<a-.03)),lidHere=h2&&(FRONT==1?lidNear:!lidNear);
  vec4 acc=vec4(0);
#if FRONT==0
    vec2 foot=vec2(BC.x,BC.y-1.02)*D/(D-BC.z);vec2 so=sp-foot;float r=so.x*so.x*.62+so.y*so.y*8.5;
    acc=vec4(0,0,0,clamp(.66*exp(-r)+.2*exp(-r*2.2),0.,.9)*FADE);
    float ripple=folds(so*vec2(1.5,3.),T*.9);
    acc.rgb+=neon(.5+.5*sin(so.x*2.2+T*.4))*exp(-r*1.1)*(.05+.30*LIGHT)*(.75+.25*sin(ripple*2.4));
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
      if(top)f.rgb+=neon(.7)*((1.-smoothstep(0.,line*1.2,e))*(1.1+.9*LIGHT)+.16*exp(-e*22.))+LAMP*LIGHT*.07;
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
  acc*=FADE;
  o=vec4(min(acc.rgb,vec3(1.)),clamp(acc.a,0.,1.));
}`

/** Phones get the same world with less in the mirror of the water */
export const boxSources = (lite) => ({ back: [BOX_VS, boxShader(0, lite)], front: [BOX_VS, boxShader(1, lite)] })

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

/** The plane of the ring around the closed box: seen from as high as the box, and leaning a little to one side */
export function ringFrame({ pitch, roll, y }) {
    const lean = new Float32Array([Math.cos(roll), Math.sin(roll), 0, -Math.sin(roll), Math.cos(roll), 0, 0, 0, 1])
    return { frame: times(lean, rotX(pitch)), middle: turn(rotX(pitch), [0, y, 0]) }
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

/** Draws one layer of the box with its own program, the back or the front */
export function drawBox(gl, { u, use }, { view, size, pose, time, seal, open, light, lamp, fade = 1, words }) {
    use()
    const reach = view.scale * mix(2.3, 3.1, smooth(0, 0.6, open))
    const rect = [view.x - reach, view.y - reach * 1.12, view.x + reach, view.y + view.scale * 2.3]
    gl.activeTexture(gl.TEXTURE0)
    gl.bindTexture(gl.TEXTURE_2D, words)
    gl.uniform1i(u.WORDS, 0)
    gl.uniform4f(u.RECT, ...rect)
    gl.uniform2f(u.VIEWPORT, size.width, size.height)
    gl.uniform4f(u.VIEW, view.x, view.y, view.scale, size.density ?? 1)
    gl.uniformMatrix3fv(u.Q, false, pose.q)
    gl.uniformMatrix3fv(u.QL, false, pose.lid)
    gl.uniform3fv(u.BC, pose.baseAt)
    gl.uniform3fv(u.LC, pose.lidAt)
    gl.uniform3fv(u.LAMP, lamp)
    gl.uniform1f(u.T, time)
    gl.uniform1f(u.SEAL, seal)
    gl.uniform1f(u.OPEN, open)
    gl.uniform1f(u.LIGHT, light)
    gl.uniform1f(u.FADE, fade)
    gl.enable(gl.BLEND)
    gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA)
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4)
}
