// The box: Sealed, its sides are windows into a small world, where the black hole of the Fluxerly conductor hangs over its water. Then a
// hinged lid lets the light out, the sides turn to glass and a small quasar spins on its floor.
// It is drawn in two layers, so the things inside and around it can pass between its back and its front
import { FOLDS } from "./current.js"
import { mix, NOISE, pictureTexture, smooth, useNoise } from "./gl.js"
import { EYE, GATE, rotX, setDoor, times, turn, upright } from "./space.js"

// The centers of the lower part and of the lid, in a cube that reaches from -1 to 1
const BASE = { middle: [0, -0.275, 0] }
// The lid is 0.55 high and turns on the upper back edge
const LID = { middle: [0, 0.725, 0] }
const HINGE = [0, 0.45, -1]
// Left alone, the hole swallows once in so many seconds, the first time soon after the box has come
const TIDE = 9.5,
    FIRST = 5.2,
    // The light of a gulp starts this long before it
    LEAD = 0.12
/** How hungry it is, by the seconds since it last swallowed: It lets go right after that, rests a little, and then wants more and more */
const hunger = (since) => (since < 0.8 ? 1 - smooth(0, 0.8, since) : smooth(1, 6.4, since))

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
const boxShader = (front, lite, shut = false) => `#version 300 es
#define FRONT ${front}
#define LITE ${lite ? 1 : 0}
#define WAVES ${lite ? 1 : 4}
#define DEPTH ${lite ? 5 : 8}
precision highp float;in vec2 px;
uniform vec4 VIEW;uniform mat3 Q,QL;uniform vec3 BC,LC,LAMP;uniform float T,SEAL,OPEN,LIGHT,FADE,THROUGH;uniform vec4 FACE;uniform vec3 SWAY;uniform vec2 ROPE[4];uniform vec4 PULL;uniform vec2 GAP;uniform float EAT,DOWN,SINCE;uniform sampler2D WORDS,SHEET,TOP,SKY,VOID;out vec4 o;
const float D=${EYE}.;const vec3 BH=vec3(1.,.725,1.),LH=vec3(1.,.275,1.);
${FOLDS}
${NOISE}
bool hitBox(vec3 ro,vec3 rd,mat3 q,vec3 c,vec3 h,out float a,out float b,out vec3 na,out vec3 nb){vec3 O=(ro-c)*q,d=rd*q;d+=vec3(equal(d,vec3(0)))*1e-5;vec3 m=1./d,n=m*O,k=abs(m)*h,t1=-n-k,t2=-n+k;a=max(max(t1.x,t1.y),t1.z);b=min(min(t2.x,t2.y),t2.z);if(a>b||b<0.)return false;na=q*(-sign(d)*step(t1.yzx,t1.xyz)*step(t1.zxy,t1.xyz));nb=q*(sign(d)*step(t2.xyz,t2.yzx)*step(t2.xyz,t2.zxy));return true;}
float cover(vec3 ro,vec3 rd,float a,float b,vec3 na,vec3 nb){float u=max(dot(rd,nb),0.),v=max(-dot(rd,na),0.);float d=(b-a)*u*v/max(sqrt(u*u+v*v),1e-4);float w=max(D-(ro.z+rd.z*a),.5)/(D*VIEW.z);return smoothstep(0.,w*1.35,d);}
float edge(vec3 l,vec3 h){vec3 d=h-abs(l);float a=min(d.x,min(d.y,d.z)),b=max(d.x,max(d.y,d.z));return d.x+d.y+d.z-a-b;}
vec3 sky(vec3 d){return mix(vec3(.025,.032,.12),vec3(.16,.11,.38),.5+.5*d.y)+vec3(.24,.30,.64)*pow(max(d.y,0.),5.);}
vec4 over(vec4 under,vec4 s){return vec4(under.rgb*(1.-s.a)+s.rgb,under.a*(1.-s.a)+s.a);}
${SHADE}${shut ? GATE : ""}
float h2(vec2 p){vec3 q=fract(vec3(p.xyx)*.1031);q+=dot(q,q.yzx+33.33);return fract((q.x+q.y)*q.z);}
// Stars in a grid of cells, a few of them lit, each at its own spot and pace. Never smaller than a pixel, so they do not flicker away
float stars(vec2 p,float cells,float lit){
  float r=max(.045,1.15*cells/(VIEW.z*VIEW.w));p*=cells;vec2 i=floor(p),f=p-i-.5;float k=h2(i),j=h2(i+17.3);
  float d=length(f-(vec2(j,h2(i+41.7))-.5)*.7);
  return step(1.-lit,k)*(.62+.38*sin(T*(.7+j*2.2)+k*50.))*(exp(-d*d/(r*r))+.05*exp(-d*8.));
}
// How small a picture shows that has this many pixels to one unit
float near(float px){return clamp(log2(px/(VIEW.z*VIEW.w)),0.,3.);}
// The painted space all around, whose lower edge is where the water begins
vec3 space(vec3 d){float down=.46-(asin(clamp(d.y,-1.,1.))+.26)/1.60;vec3 v=textureLod(SKY,vec2(atan(d.z,d.x)/3.1415927+.12+T*.0010,clamp(down,0.,.995)),near(420.)).rgb;return mix(vec3(.018,.026,.11),v*v*.62+v*.17,smoothstep(-.06,.14,down));}
// Space behind a face. The look goes on through it, so near stars pass far ones while the box turns
vec3 cosmos(vec3 at,vec3 d,vec3 n){
  vec3 ab=abs(n),s=d/max(abs(dot(d,n)),.4),p1=at+s*.3,p2=at+s*.85,p3=at+s*1.7;
  vec2 a=ab.z>.5?p1.xy:ab.x>.5?p1.zy:p1.xz,b=ab.z>.5?p2.xy:ab.x>.5?p2.zy:p2.xz,c=ab.z>.5?p3.xy:ab.x>.5?p3.zy:p3.xz;
  float side=dot(n,vec3(3.1,7.7,1.3)),far=folds(c*.62+side,T*.4),near=folds(b*.95-side+far*.3,T*.6);
  vec3 v=space(normalize(at*.55+d+vec3(0.,.10,0.)))*(.95+.12*sin(far+near));
  float glint=stars(a,4.2,.20)*.9+stars(b+3.7,7.5,.22)*.75+stars(c+9.1,13.,.22)*.5;
  return v+mix(vec3(.80,.96,1.),vec3(1.,.88,.96),smoothstep(-.4,.8,near))*glint;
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
// Every now and then it swallows: how far the disk flares, how far its ring of light has gone out, how bright that is
vec3 gulp(){float s=SINCE;return vec3(smoothstep(-.12,.05,s)*exp(-max(s,0.)/.6),3.+10.*(1.-pow(1.-clamp(s/1.1,0.,1.),1.7)),smoothstep(0.,.08,s)*smoothstep(1.1,.3,s));}
// The water: its height in x, its slope in y and z. The hole draws it up to a peak, rings run in toward it, and each gulp sends one out. SWAY is
// how far it leans as the box moves, and how rough that makes it, and the peak stands where the foot of the rope of water is
vec3 sea(vec2 p){
  vec2 q=p-HOLE.xz-ROPE[0];float r=length(q)+1e-4,s=SINCE-.25,rough=1.+2.6*SWAY.z;vec2 to=q/r;
  float a=p.x*6.3+T*1.2,b=p.y*8.7-T*1.05+p.x*2.6,c=(p.x+p.y)*15.+T*2.2,rise=.055*exp(-r*r*12.),peak=.045*exp(-r*7.),lift=PULL.x*exp(-r*r*2.6),run=.011*clamp(.25+.35*PULL.z,.25,1.3)*exp(-r*1.9),turn=r*27.+T*3.2;
  vec3 h=vec3(LEVEL+(.014*sin(a)+.010*sin(b)+.006*sin(c))*rough+rise+peak+lift+run*sin(turn),vec2(.088*cos(a)+.026*cos(b)+.09*cos(c),.087*cos(b)+.09*cos(c))*rough);
  float slope=-24.*r*rise-7.*peak-5.2*r*lift+run*27.*cos(turn);if(s>0.){float o=(r-s*.62)/.075,ring=.066*exp(-o*o-s*.9);h.x+=ring;slope-=2.*o/.075*ring;}
  h.x+=dot(SWAY.xy,p);h.yz+=to*slope+SWAY.xy;return h;
}
// The conductor's water is cut from paper: flat bodies, each with a crisp crest of mint and a few light lines in it
const vec3 MINT=vec3(.80,1.,.97),GOLD=vec3(1.,.77,.42);
// The bodies are painted strips, one under the other in the sheet with the disk of the hole, each with its crest laid flat at its top. ALONG runs
// round the box, whose four sides are two of their repeats, and DOWN from the crest that the waves give them
const float PX=512.,HIGH=1360.,ROW=368.;
vec3 strip(float n,float along,float down){return textureLod(SHEET,vec2(along*PX/2048.,(n*ROW+clamp(8.5+down*PX,1.,349.))/HIGH),near(PX)).rgb;}
// Where a place lies on the way round the box, and which way that goes there
float round_(vec3 pane,vec3 p,out vec2 way){
  if(abs(pane.z)>.999){way=vec2(sign(pane.z),0.);return pane.z>0.?p.x:4.-p.x;}
  way=vec2(0.,-sign(pane.x));return pane.x>0.?2.-p.z:6.+p.z;
}
// Seen from above it is layers of paper, one on the other up to the peak, each with its crest and the shadow it throws on the one below
vec3 leaves(vec3 h,vec2 p){
  float up=(h.x-LEVEL-dot(SWAY.xy,p)+.032)*27.,k=floor(up),f=up-k,steep=max(length(h.yz-SWAY.xy)*27.,2.),wide=clamp(steep*.0085,.05,.55),soft=clamp(steep*1.6/(VIEW.z*VIEW.w),.02,.4);
  float s=clamp(k*.17+.10,0.,1.);
  vec3 c=mix(mix(vec3(.16,.17,.66),vec3(.10,.36,.88),smoothstep(0.,.3,s)),mix(vec3(.13,.66,.93),vec3(.52,.95,.96),smoothstep(.55,1.,s)),smoothstep(.2,.6,s));
  c*=1.-.42*smoothstep(.62,1.,f)*(1.-smoothstep(1.-soft,1.,f)*.5);
  // Away from the peak it is the painted water, which the waves bend and the box pushes about
  vec2 q=p-HOLE.xz-ROPE[0];float r=length(q),turned=1.5*exp(-r*2.6);q=mat2(cos(turned),sin(turned),-sin(turned),cos(turned))*q;
  vec3 art=textureLod(TOP,q*.42+h.yz*.055-SWAY.xy*.35+vec2(T*.007,-T*.004),near(430.)+.35).rgb*(1.+clamp(dot(h.yz-SWAY.xy,vec2(-.9,.7)),-.28,.30));
  c=mix(c,MINT,max(smoothstep(wide+soft,wide,f)*step(.5,k),smoothstep(1.-soft*.7,1.,f)));
  return mix(art,c,smoothstep(.40,.24,r));
}
// Where the eye is, in the box's own space. The mirror in the water looks from below it. Which side of the disk shows depends on that alone,
// never on a single look, or the light over the hole would break off along a line
vec3 eye,N;
// The disk is always seen a little from above. Where the box turns too far for that, it leans along
void lookIn(vec3 from){eye=from;vec3 d=normalize(HOLE-eye);float g=dot(AXIS,d);N=normalize(AXIS+d*(min(g,-.15)-g));}
void facing(out vec3 d,out vec3 x,out vec3 y,out float g){d=normalize(HOLE-eye);g=dot(N,d);y=normalize(N-d*g);x=cross(y,d);}
// The disk is a painted strip as well, laid round the hole. It swings in and out a little on its way round and turns, the inner lanes ahead
vec4 lanes(float orbit,float angle){
  float w=angle-1.15*log(orbit)-T*.55,at=orbit+.16*sin(w*2.)+.08*sin(w*3.+1.7+T*.13);
  return textureLod(SHEET,vec2(w/6.2831853,(1104.5+clamp(.075+(at-2.75)/6.9*.56,0.,.995)*255.)/HIGH),clamp(near(2048./(6.2831853*orbit*UNIT))-.6,.4,2.4));
}
// The hole and its disk along a look that passes it at B. The far side's light is bent up and over the hole, after Beloborodov, as on the conductor's face
vec4 hole(vec3 O,vec3 d,float most){
  float m=-dot(O,d);if(m<0.)return vec4(0);vec3 B=O+d*m;float b=length(B)+1e-4,g;
  if(b>UNIT*14.)return vec4(0);
  vec3 D0,x,y,G=gulp();G.x=min(G.x+.7*EAT,1.3);facing(D0,x,y,g);float flat_=max(abs(g),.13),tall=sqrt(1.-flat_*flat_);
  float up=dot(B,y)/b*sign(-g),side=dot(B,x)/b,under=max(-up,0.);
  float light=(b+max(b-H,0.)*.20*smoothstep(0.,.6,up))/UNIT,lean=tall/flat_*up,across=1./sqrt(1.+lean*lean),behind=lean*across;
  float bent=.5*(1.+behind)/max(1.-behind,.001),orbit=sqrt(bent*bent+light*light/(across*across))-bent;
  vec2 facing=across*vec2(side,up/flat_);float angle=atan(facing.y,facing.x);
  // What comes towards the eye is brighter and bluer, what leaves is dimmer and redder
  float toward=.5-.5*facing.x,beam=.30+1.60*toward*toward*toward+.35*toward;
  float fine_=1.4/(VIEW.z*VIEW.w),toward3=smoothstep(.10,.80,toward);vec4 s=orbit<13.?lanes(max(orbit,1.),angle):vec4(0);
  float body=smoothstep(2.72,2.85,orbit)*smoothstep(9.6,7.6,orbit),far=clamp((orbit-2.8)/6.4,0.,1.);
  // The star's matter winds in behind it and lights the disk where it falls onto it
  float late=mod(around()-angle,6.2831853),lane=ORBIT*exp(-late*.20),off=(orbit-lane)/(.20+.16*late),stream=smoothstep(1.1,.7,abs(off))*smoothstep(5.2,.2,late)*smoothstep(0.,.10,late);
  // Teal where it comes towards the eye, violet where it leaves
  vec3 tone=s.rgb/max(s.a,.01);float lum=dot(tone,vec3(.25,.6,.15));tone=mix(mix(tone,vec3(.62,.42,1.)*(lum*1.25+.06),.62),tone,toward3);
  float disk=max(body*s.a,stream*.9);tone=mix(tone,mix(MINT,GOLD,.25),stream*.55)+.30*G.x;
  vec3 shine=mix(vec3(.045,.055,.24)*body,tone*(.80+.40*beam*.5),disk);float ripple=(orbit-G.y)/.6;shine+=vec3(.75,.94,1.)*exp(-ripple*ripple)*G.z*.8;
  // Light that went round the hole before it got here: a thin bright line at its edge, and the far side once more below it
  float evening=smoothstep(-.45,.35,up),ring=smoothstep(.040+fine_/H,.030,abs(b/H-1.035));
  float shadow=1.-smoothstep(H*.985,H*1.01,b),front=max(disk,body*.62*smoothstep(9.,5.,orbit))*step(orbit,12.);
  // Nothing comes out of it but the depth of a night, with the blue lines the conductor's has in it, and gold on its rim. All of it falls in:
  // It winds itself inwards, the faster the nearer to the middle and the hungrier the hole is. Two pictures of that take turns, so it never ends
  vec2 in_=vec2(dot(B,x),-dot(B,y))/H;vec3 night=vec3(0);
  for(int i=0;i<2;i++){
    float f=fract(DOWN+float(i)*.5),r=length(in_),wind=(f-.5)*(1.1+2.6*(1.-min(r,1.)));vec2 q=mat2(cos(wind),sin(wind),-sin(wind),cos(wind))*in_*exp(1.1*(f-.5));
    night+=textureLod(VOID,q*.488/max(1.,length(q)*1.02)+.5,near(256./(2.*H))).rgb*(1.-abs(2.*f-1.));
  }
  // Deep down nothing shines any more
  night*=mix(.35,1.55,smoothstep(.02,.42,length(in_)))*(1.+.35*G.x);
  shine=mix(shine,night,shadow*(1.-front));shine=mix(shine,mix(mix(VIOLET,CYAN,toward),GOLD*1.04,evening),ring*(1.-front*step(up,0.)));
  shine+=mix(mix(VIOLET,CYAN,toward),GOLD,.6*evening)*exp(-max(b-H,0.)/(H*.34))*step(H,b)*(.16+.25*G.x)*(1.-front);
  return vec4(shine,max(max(shadow,ring),front))*smoothstep(most+.02,most-.10,m-.30);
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
// Where the rope of water is on its way from the peak up to the hole: four places the site moves by their weight, and one smooth line through them
vec2 rope(float up){
  float x=up*3.,a=x-1.,b=x-2.,c=x-3.;float turn=T*.35;
  return ROPE[0]*(-a*b*c/6.)+ROPE[1]*(x*b*c*.5)+ROPE[2]*(-x*a*c*.5)+ROPE[3]*(x*a*b/6.)+vec2(cos(turn),sin(turn))*.09*up*up*up*(1.-up)*2.;
}
// All that hangs in the air, up to where the look ends: the hole, its star and the water it draws up
vec4 air(vec3 p,vec3 d,float most){
  vec3 O=p-HOLE;float m=-dot(O,d),t1;vec4 c=hole(O,d,most),star=sun(O,d,most,t1);
  c=t1<m?put(star,c):put(c,star);
  // The rope of water it draws off the peak. It is heavy: Thick and slow at its foot, it climbs in lumps that get faster and thinner the nearer the
  // hole is, and it hangs behind when the box moves
  const float TOP_=H*.60;float foot=LEVEL+PULL.x+.075+dot(SWAY.xy,ROPE[0])-HOLE.y,high=max(-TOP_-foot,.10),fat=clamp(sqrt(PULL.z),.55,2.6),q=max(dot(d.xz,d.xz),.02),run=sqrt(q),t=0.,y=0.;vec2 c0=(ROPE[1]+ROPE[2])*.5;
  for(int i=0;i<${lite ? 2 : 3};i++){t=dot(c0-O.xz,d.xz)/q;y=(O.y+d.y*t-foot)/high;c0=rope(clamp(y,0.,1.));}
  if(t>0.&&t<most+.16&&y>-.5&&y<1.){
    float r=dot(O.xz+d.xz*t-c0,vec2(d.z,-d.x))/run,up=clamp(y,0.,1.),
      // It tears where the hole lets go: What is below falls back, what is above is still swallowed. Both ends are round
      whole=max(sqrt(clamp((GAP.x-up)/.16,0.,1.)),sqrt(clamp((up-GAP.y)/.16,0.,1.))),climb=3.4*pow(up,.55)-PULL.w,l=fract(climb),lump=smoothstep(0.,.62,l)*smoothstep(1.,.74,l)*(.65+.35*sin(floor(climb)*2.4))*smoothstep(0.,.12,up);
    float wide=((.014+.052*pow(1.-up,1.7))*(1.+.70*lump*(1.-.45*up))*fat*whole+1e-4+(.060+.19*PULL.y)*exp(-up*high/(.46*PULL.y))),x=r/wide;
    // It is round: One looks at its near side, which lies higher than its middle the further down one looks
    float Y=y+sqrt(max(1.-x*x,0.))*wide*max(-d.y,0.)/run/high;up=clamp(Y,0.,1.);
    float fine=1.4/(VIEW.z*VIEW.w*wide),in_=smoothstep(1.+fine,1.-fine,abs(x))*smoothstep(1.,.95,y)*min(1.,wide*260.)*smoothstep(-.012,.012,Y),round_=asin(clamp(x,-1.,1.));
    // Cut from paper as the rest of the water: two tones, threads that wind up it as it is pulled, and a crest along both sides
    float wind=sin(round_*2.+pow(up,.6)*9.-PULL.w*3.2),line=1.5*fine+.10;
    vec3 body=mix(mix(vec3(.09,.36,.84),vec3(.15,.62,.93),smoothstep(0.,.8,up)),vec3(.36,.88,.97),smoothstep(.55-line,.55+line,wind));body*=1.-.34*smoothstep(-.35+line,-.35-line,x);
    body=mix(body,MINT,smoothstep(.90-line*.4,.90+line*.4,wind)*.8);
    float rim=min(.30,.0060/wide+.05);body=mix(body,MINT,smoothstep(1.-rim-fine,1.-rim,abs(x))*.92);
    c=put(c,vec4(body,1.)*in_);
  }
#if !LITE
  // Some of it is too heavy and falls back. The rougher the ride, the more
  for(int i=0;i<5;i++){
    float k=float(i),life=T*.62+k*.37,n=floor(life),a=fract(life)*1.35,from=.30+.38*h2(vec2(n,k)),turn=6.28*h2(vec2(k+3.,n));if(h2(vec2(n+7.,k))>.40+.35*SWAY.z+.35*EAT)continue;
    vec3 D_=vec3(rope(from)+vec2(cos(turn),sin(turn))*(.03+.17*a),foot+high*from+.16*a-.62*a*a).xzy;if(D_.y<LEVEL-HOLE.y+.02)continue;
    float s=dot(D_-O,d);if(s<0.||s>most+.05)continue;float size=.013+.010*h2(vec2(k,n+4.)),r=length(O+d*s-D_),fine=1.4/(VIEW.z*VIEW.w);
    c=put(c,vec4(mix(vec3(.14,.58,.92),MINT,smoothstep(size*.55,size*.55+fine,r)),1.)*smoothstep(size+fine,size,r));
  }
#endif
  return c;
}
// Far space. Every look is turned towards the hole, the more the closer it passes, so the stars and the bright band stretch into arcs around it
vec3 heaven(vec3 p,vec3 d){
  vec3 O=p-HOLE;float m=-dot(O,d),b=0.;
  if(m>0.){vec3 B=O+d*m;b=length(B)+1e-4;float turn=2.6*UNIT/max(b,H*1.02)*pow(1.-.90*H*H/max(b*b,H*H*1.04),-.60)*smoothstep(0.,.45,m);turn=min(turn,2.8);d=normalize(d*cos(turn)-B/b*sin(turn));p=mix(p,HOLE+B,smoothstep(0.,.6,m));}
  // Painted space: clouds of gas cut from paper, galaxies, planets and moons, and the last light of an evening low down
  float n=vn(d*2.3+2.);vec3 v=space(d);
  // The hole lights the evening around it
  if(b>0.)v+=vec3(.95,.42,.50)*exp(-b*b*5.)*.30+GOLD*exp(-b*b*17.)*.26;
#if LITE
  float glint=shell(p,d,2.6,15.,.34)*1.1;
#else
  float glint=shell(p,d,1.9,9.,.20)*1.25+shell(p,d,4.,24.,.34)*.85;
#endif
  return v+mix(vec3(.80,.92,1.),vec3(1.,.88,.94),n)*glint;
}
// Down in the water stand three sheets of it, one behind the other, cyan, blue and violet as in the conductor's eyes. They pass each other as the box
// turns, each with waves of its own, and light of the disk falls through them
vec3 below(vec3 p,vec3 d){
  vec3 far=(sign(d)-p)/d,X=p+d*min(min(far.x,far.y),far.z);vec2 way;
  float glow=exp(-dot(X.xz*.5+p.xz*.5-HOLE.xz,X.xz*.5+p.xz*.5-HOLE.xz)*1.7),wild=1.+2.*SWAY.z,at=round_(p,p,way),push=dot(SWAY.xy,way);
  // How deep it is under the crest. Further down the painted lines are calmer than the waves over them
  float one=sea(p.xz).x-p.y;one=mix(one,LEVEL-p.y,smoothstep(.05,.45,one)*.6);
  vec3 c=strip(0.,at-push*.4+T*.012,one),a=p+d*.12,b=p+d*.03;
  float two=LEVEL-.150+dot(SWAY.xy,a.xz)*.74+(.024*sin((a.x-a.z)*5.2-T*.8)+.012*sin((a.x+a.z)*9.+T*1.1))*wild-a.y,three=LEVEL-.325+dot(SWAY.xy,b.xz)*.48+(.022*sin((b.x-b.z)*6.1+T*.65+1.)+.010*sin((b.x+b.z)*10.-T*.9))*wild-b.y,soft=1.4/(VIEW.z*VIEW.w);
  // The shadow of a sheet on the one behind it
  c*=1.-.36*smoothstep(-.09,0.,two);c=mix(c,strip(1.,round_(p,a,way)-push*.7-T*.018+1.3,mix(two,LEVEL-.150-a.y,smoothstep(.05,.4,two)*.6)),smoothstep(-soft,soft,two));
  c*=1.-.36*smoothstep(-.09,0.,three);c=mix(c,strip(2.,round_(p,b,way)-push*1.1+T*.026+2.7,mix(three,LEVEL-.325-b.y,smoothstep(.05,.3,three)*.6)),smoothstep(-soft,soft,three));
  return c*(.86+.30*glow);
}
// What a look into the closed box meets. Every side is a window into this one place, so the picture runs on across the edges
vec3 inside(vec3 p,vec3 d,float water){
  if(p.y<water)return below(p,d);
  float t=1e3;if(d.y<-.02){t=(LEVEL+PULL.x*.5-p.y)/d.y;for(int i=0;i<WAVES;i++){vec3 q=p+d*t;t+=(sea(q.xz).x-q.y)/d.y*.72;}}
  vec3 q=p+d*t;bool wet=t<9.&&max(abs(q.x),abs(q.z))<1.;vec4 a=air(p,d,wet?t:1e3);if(a.a>.995)return a.rgb;vec3 back;
  if(wet){
    vec3 h=sea(q.xz),n=normalize(vec3(-h.y,1.,-h.z)),r=reflect(d,n);r.y=abs(r.y)+.02;r=normalize(r);
    // It mirrors the evening the flatter one looks, and the disk and the dark of the hole over it
    float f=.05+.34*pow(1.-max(-dot(n,d),0.),2.6);vec3 O=q-HOLE,B=O-r*dot(O,r);float b=length(B);
    vec3 up=mix(vec3(.34,.16,.46),mix(VIOLET,CYAN,.5+B.x*1.5),exp(-b*b*7.)*smoothstep(H*.8,H*1.3,b));
    back=mix(leaves(h,q.xz),up,f);
    // The low light of its rim glitters on the way to the eye, as a sun's does
    vec2 to=normalize(eye.xz-HOLE.xz),w=q.xz-HOLE.xz;float path=exp(-pow(dot(w,vec2(-to.y,to.x))/(.07+.16*max(dot(w,to),0.)),2.))*smoothstep(.05,.2,dot(w,to));
    back+=GOLD*path*smoothstep(.62,.80,sin(dot(w,to)*46.-T*1.8+2.*sin(q.x*7.+T))*sin(dot(w,vec2(-to.y,to.x))*15.+T*1.1+2.*sin(dot(w,to)*9.)))*.62;
  }else back=heaven(p,d);
  return back*(1.-a.a)+a.rgb;
}
// One closed face of either part: a thick, polished pane with the words standing in it as blocks, and light in the seam
vec3 sealed(vec3 cube,vec3 n,vec3 nw,vec3 rd,vec3 look,float e,float line){
  lookIn((vec3(0,0,D)-BC)*Q+vec3(0,-.275,0));
  float nd=max(-dot(rd,nw),0.);vec3 rf=reflect(rd,nw),ab=abs(n);
  // The rim of the pane is cut at an angle, so it catches the light
  float cut=1.-smoothstep(.040-line*.5,.040+line*.5,e);float water=ab.y<.5?sea(cube.xz).x:LEVEL;vec3 m=inside(cube,look,water);m*=(.70+.10*dot(m,vec3(.33)))*(1.-cut*.45);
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
  // The water stands against the panes with a crest
  if(ab.y<.5){float at=cube.y-water,fine=1.3/(VIEW.z*VIEW.w);m=mix(m,MINT,smoothstep(.013+fine,.013,abs(at))*(1.-cut*.6));m+=vec3(.45,.92,1.)*exp(-abs(at)*18.)*.12;}
  // Polish: a soft window of light and the sky, stronger the flatter the look
  float sheen=smoothstep(.20,.0,abs(rf.x*.62-rf.y*.55+.30))*.5+smoothstep(.06,.0,abs(rf.x*.62-rf.y*.55-.02))*.4;
  m+=(sky(rf)*.38+vec3(.42,.46,.95)*sheen*.20)*(.25+.95*pow(1.-nd,2.));
  m+=vec3(.30,.36,.92)*pow(max(dot(rf,normalize(vec3(-.52,.82,.58))),0.),18.)*.5;
  m+=neon(cube.y*.5+.5)*cut*(.10+.22*pow(max(dot(nw,normalize(vec3(-.4,.8,.45))),0.),1.5));
  m+=neon(cube.y*.5+.5)*((1.-smoothstep(0.,line,e))*.95+.10*exp(-e*28.)+(1.-smoothstep(0.,line*.8,abs(e-.040)))*.22);
  if(ab.y<.5){float beat=.6+.4*sin(cube.x*2.4+cube.z*2.4-T*1.6);m+=mix(vec3(.46,.72,1.),vec3(1.,.52,.90),beat)*(exp(-abs(cube.y-.45)*70.)*(.55+2.4*LIGHT)+exp(-abs(cube.y-.45)*9.)*.55*LIGHT);}
  return m;
}
${shut ? SHUT : PARTS}`

// Closed, both parts are one cube, and nothing of the glass has to be ready yet
const SHUT = `void main(){
  vec2 sp=vec2(px.x-VIEW.x,VIEW.y-px.y)/VIEW.z;vec3 ro=vec3(0,0,D),rd=normalize(vec3(sp,-D)),na,nb;float a,b;o=vec4(0);
  if(!hitBox(ro,rd,Q,BC+Q*vec3(0.,.275,0.),vec3(1),a,b,na,nb))return;
  vec3 X=ro+rd*a,cube=(X-BC)*Q-vec3(0.,.275,0.),n=na*Q;bool lid=cube.y>.45;
  float line=2./VIEW.z/max(-dot(rd,na),.16),e=lid?edge(cube-vec3(0.,.725,0.),LH):edge(cube+vec3(0.,.275,0.),BH);
  vec4 c=vec4(sealed(cube,n,na,rd,rd*Q,e,line),1.);
  // On its way through the door only what is this side of it is drawn. The pane itself shows the rest, out of focus
  if(THROUGH<1.){float past=dot(X-GATEC,GATE[2]),soft=.7/VIEW.z;c.rgb+=vec3(.80,.90,1.)*exp(-max(past,0.)*24.)*.7+vec3(.46,.48,1.)*exp(-max(past,0.)*2.8)*.22;c*=smoothstep(-soft,soft,past);}
  c*=cover(ro,rd,a,b,na,nb)*FADE;o=vec4(min(c.rgb,vec3(1.)),clamp(c.a,0.,1.));
}`

const PARTS = `float gone(vec3 cube){float n=vn(cube*2.4+1.)*.6+vn(cube*6.)*.4;return n*.55+(cube.y*.5+.5)*.45;}
vec4 lidLayer(vec3 ro,vec3 rd,float a,float b,vec3 na,vec3 nb,float cov){
  vec3 l=(ro+rd*a-LC)*QL,cube=l+vec3(0,.725,0),n=na*QL;float line=2./VIEW.z/max(-dot(rd,na),.16),e=edge(l,LH);
  float th=-.12+SEAL*1.2,g=gone(cube),solid=SEAL>.999?1.:1.-smoothstep(th-.02,th+.02,g),burn=SEAL>.999||SEAL<.001?0.:exp(-abs(g-th)*46.);
  float nd=max(-dot(rd,na),0.),F=.05+.75*pow(1.-nd,4.);vec3 rf=reflect(rd,na);
  vec3 lb=(ro+rd*b-LC)*QL;float eb=edge(lb,LH);
  vec3 g3=sky(rf)*F*.7+neon(cube.y*.5+.5)*((1.-smoothstep(0.,line,e))*1.05+.18*exp(-e*24.)+(1.-smoothstep(0.,line*1.2,eb))*.3)+vec3(.82,.88,1.)*pow(max(dot(rf,normalize(vec3(-.52,.82,.58))),0.),70.)*.9;
  // The underside catches what shines out of the box
  float under=max(-na.y,0.);g3+=LAMP*under*LIGHT*.34;
  vec4 glass=vec4(g3,F*.6+.06);
  vec4 r=glass;if(solid>0.)r=mix(glass,vec4(sealed(cube,n,na,rd,rd*QL,e,line)+LAMP*LIGHT*under*.62*exp(-dot(l.xz,l.xz)*.7),1.),solid);r.rgb+=neon(cube.y)*burn*1.1;
  return r*cov;
}
// The rim of the opening. Its far edges stand behind what hangs in the box, its near ones before it
vec3 rim(vec3 l,float line,bool far){
  vec3 eye=vec3(0,0,1)*Q;vec2 near=step(0.,l.xz*eye.xz),d=1.-abs(l.xz)+9.*(far?near:1.-near);float e=min(d.x,d.y);
  return neon(.7)*((1.-smoothstep(0.,line*1.2,e))*(1.1+.9*LIGHT)+.16*exp(-e*22.));
}
void main(){
  vec2 sp=vec2(px.x-VIEW.x,VIEW.y-px.y)/VIEW.z;vec3 ro=vec3(0,0,D),rd=normalize(vec3(sp,-D));
  float a=0.,b=0.,a2=0.,b2=0.;vec3 na=vec3(0),nb=vec3(0),na2=vec3(0),nb2=vec3(0);
  bool h=hitBox(ro,rd,Q,BC,BH,a,b,na,nb),h2=hitBox(ro,rd,QL,LC,LH,a2,b2,na2,nb2);
  float cov=h?cover(ro,rd,a,b,na,nb):0.,cov2=h2?cover(ro,rd,a2,b2,na2,nb2):0.;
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
        // A galaxy lies on the floor, cut from paper as the conductor's hole is: Two arms of crisp lanes wind into a core of mint and gold, and
        // rings run out from it over the night below
        vec2 f=lx.xz;float r=length(f)+1e-4,wind=atan(f.y,f.x)+2.1*log(r+.10)-T*.42,fine=1.6/(VIEW.z*VIEW.w);
        float h0=folds(f*1.45+.34*vec2(cos(wind),sin(wind)),T*1.1),way=cos(2.*wind+h0*.55),thick=way-mix(-.10,.80,smoothstep(.10,1.2,r)),soft=clamp(fine*6./r,.03,.5),here=smoothstep(1.42,1.30,r);
        vec3 teal=mix(vec3(.12,.46,.96),vec3(.20,.84,.98),smoothstep(.9,.25,r)),plum=mix(vec3(.36,.22,.86),vec3(.66,.42,1.),smoothstep(.9,.25,r)),arm=mix(plum,teal,smoothstep(-.15,.15,sin(wind)));
        wall=mix(vec3(.030,.040,.17),vec3(.075,.045,.24),.5+.5*sin(wind+r*3.4))+arm*exp(-r*r*3.2)*.30;
        // Every lane throws a shadow on the one below it, and has a lit edge
        wall*=1.-.5*here*smoothstep(-.30,0.,thick);
        wall=mix(wall,arm*.62,here*smoothstep(0.,soft,thick));wall=mix(wall,mix(arm,vec3(1.),.12),here*smoothstep(.17,.17+soft,thick)*smoothstep(1.2,1.05,r));
        // A thinner lane runs along behind each arm
        float thin=abs(cos(2.*wind+h0*.55+1.75)-.80-.10*r)-.05*smoothstep(1.35,.4,r);wall=mix(wall,mix(plum,teal,smoothstep(.15,-.15,sin(wind)))*.9,smoothstep(soft*.5,0.,thin)*smoothstep(.22,.34,r)*here*.75);
        wall=mix(wall,vec3(.80,1.,.97),here*smoothstep(.055+soft*.4,.055,abs(thick-.03))*.80);
        float ring=abs(fract(r*3.2-T*.42+h0*.06)-.5)/3.2;wall=mix(wall,vec3(.55,.80,1.),smoothstep(.007+fine,.007,ring)*smoothstep(.30,.5,r)*smoothstep(1.5,.6,r)*.42);
        // In the middle they fall into a small hole like the one of the closed box, with night in it and gold on its rim
        float core=r/.17,sharp=fine/.17;wall+=vec3(.75,.38,.42)*exp(-max(core-1.,0.)*2.6)*.26;wall=mix(wall,textureLod(VOID,f/.17*.488+.5,near(256./.34)).rgb,smoothstep(1.+sharp,1.,core));wall=mix(wall,vec3(1.,.77,.42),smoothstep(.085+sharp,.075,abs(core-1.07)));
        wall+=vec3(.86,.95,1.)*(stars(f+2.3,7.,.26)+stars(f+7.9,13.,.24)*.6)*(1.-here*smoothstep(-.1,.1,thick)*.8);
        wall*=.64+.30*LIGHT;keep=.02;
      }else{
        // The far sides are space too. Where the quasar's rings meet them, waves run up, and two of them make a pattern
        float up=exp(-(cx.y+1.)*2.2);vec2 side=vec2(cx.x+cx.z,cx.y);
        float d1=length(side-vec2(-.55,-1.05)),d2=length(side-vec2(.62,-1.05)),meet=.5+.25*(cos(d1*17.-T*2.6)+cos(d2*17.-T*2.6));
        wall=vec3(.012,.015,.055)+cosmos(cx,rd*Q,nl)*.70;
        wall*=mix(.5,1.,smoothstep(0.,.3,e2));
        wall+=mix(vec3(.24,.46,1.),vec3(.70,.32,.98),.5+.5*sin(cx.x*2.2+T*.4))*(up*.34+pow(meet,5.)*(.10+up)*.62);
        wall+=LAMP*LIGHT*.07*(1.-.6*cx.y);
      }
      wall+=neon(cx.y*.5+.5)*((1.-smoothstep(0.,line*1.2,e2))*.26+.06*exp(-e2*18.));
      vec4 w=vec4(wall,1.-keep)*(1.-solid);
      acc=over(acc,w*cov);
    }
    if(top)acc.rgb+=rim(l,line,true)*cov;
#else
      vec4 f=vec4(0);
      if(top)f.rgb+=rim(l,line,false)+LAMP*LIGHT*.07;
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
  // In front of whoever stands in the box the edges of the glass are only faint, so none of them cuts through his face
  vec2 head=abs(sp-FACE.xy)/FACE.zw;head*=head*head;acc*=1.-.8*(1.-SEAL)*smoothstep(.8,.35,dot(head,head));
  if(lidHere)acc=over(acc,lidLayer(ro,rd,a2,b2,na2,nb2,cov2));
#else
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
export const boxSources = (lite) => ({
    shut: [BOX_VS, boxShader(1, lite, true)],
    under: [BOX_VS, UNDER],
    front: [BOX_VS, boxShader(1, lite)],
    back: [BOX_VS, boxShader(0, lite)],
})

/** Where the box and its lid stand. `open` runs from 0 to 1, `yaw` and `pitch` are the view onto it */
export function boxPose({ open, yaw, pitch }) {
    const q = upright({ yaw, pitch }),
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

/**
 * The water in the box answers every move of it, as in a glass that is carried: It piles up on the side it is thrown to, swings past level and
 * settles, and waves thrown back by the walls meet in the middle and rise there.
 * The hole pulls at it, with a force that grows with the square of how near the water is. So whatever brings the water up to it, it pulls all the
 * harder: The peak climbs, more water goes up, and faster. The rope of water has weight as well. Its foot stands where the water is nearest to the
 * hole and gets there slowly, and the rest is pulled along behind it, up to the hole that holds its end.
 * Whoever moves the box makes it drink: The rope gets thick as long as the box is on its way. Once the box stands still, the hole swallows what it
 * has, lets go, and the water falls back and comes to rest. Nobody has to wait for a clock then. Left alone, it only sips: A thin rope grows up, is
 * swallowed now and then, tears and falls back.
 * Hands the box how far the water leans to both sides and how rough it is, the four places of the rope, how high the water stands in the middle
 * and how high its peak, how much goes up it and how far that has come, between which two heights the rope is torn, how well fed the hole is, how
 * far its inside has fallen in and how long ago it swallowed
 */
const WHOLE = 1.2
export function createSway() {
    const pull = (Math.PI * 2) / 1.25,
        most = 0.3,
        // How far the lower end of the hole hangs over level water, and how high the peak stands under it when all is calm
        hang = 0.62,
        calm = 0.1,
        // For each place of the rope from its foot up: how fast it swings, how soon it rests and how hard a push throws it
        knots = [
            { swing: 3.4, rest: 1, thrown: 6 },
            { swing: 6.4, rest: 1.5, thrown: 15 },
            { swing: 8.2, rest: 2, thrown: 10 },
        ].map((knot) => ({ ...knot, at: [0, 0], speed: [0, 0] })),
        rise = { at: 0, speed: 0 },
        peak = { at: calm, speed: 0 }
    let last = null,
        lean = [0, 0],
        speed = [0, 0],
        flow = 1,
        climbed = 0,
        fed = 0,
        down = 0,
        torn = false,
        gap = [WHOLE, WHOLE],
        since = TIDE - FIRST,
        // How much somebody moves the box right now, and whether the hole is drinking because of it
        stir = 0,
        drinks = false
    const held = (x, end = most) => Math.min(end, Math.max(-end, x))
    /** Something that swings to where it belongs, so many times a second, and loses this share of it on the way */
    const swing = (it, to, often, loss, step) => {
        const pace = Math.PI * 2 * often
        it.speed += ((to - it.at) * pace ** 2 - 2 * loss * pace * it.speed) * step
        it.at += it.speed * step
    }
    return (dt, { at, yaw, tip, q }) => {
        let to = [0, 0],
            up = 0,
            moved = 0
        if (dt) {
            const now = { at, yaw, move: [0, 0, 0] }
            if (last) {
                now.move = at.map((side, i) => (side - last.at[i]) / dt)
                const push = now.move.map((side, i) => Math.min(30, Math.max(-30, (side - last.move[i]) / dt))),
                    along = (from) => push.reduce((sum, side, i) => sum + side * q[from + i], 0)
                // Thrown back by a push, dragged along by a turn, and level when the box tips
                to = [held(-along(0) / 16 - ((yaw - last.yaw) / dt) * 0.2), held(-along(6) / 16 + Math.tan(tip) * 1.9)]
                // A box that is pulled down leaves its water behind, further up
                up = held(-along(3) / 90, 0.12)
                // The box always sways a little by itself, which is no hand
                moved = Math.min(
                    1,
                    Math.max(0, Math.hypot(...now.move) * 0.7 + Math.abs(yaw - last.yaw) / dt - 0.08) * 4,
                )
            }
            last = now
        }
        // In short steps, so a slow frame can't throw the water out of the box
        const parts = Math.ceil(dt * 120),
            step = dt / parts
        for (let i = 0; i < parts; i++) {
            for (const k of [0, 1]) {
                speed[k] += ((to[k] - lean[k]) * pull ** 2 - 0.44 * pull * speed[k]) * step
                lean[k] = held(lean[k] + speed[k] * step)
            }
            // It wakes at once and is over soon after the box stands still, sooner than the water has come to rest
            stir += (moved - stir) * Math.min(1, step * (moved > stir ? 9 : 3.6))
            if (stir > 0.45) drinks = true
            since += step
            if (drinks) {
                since = Math.min(since, TIDE - 1)
                if (stir < 0.2) {
                    drinks = false
                    since = -LEAD
                }
            } else if (since > TIDE - LEAD) since = -LEAD
            const wild = drinks ? stir : 0,
                thirst = Math.max(0.52 * hunger(since), wild)
            swing(rise, Math.min(0.24, up + Math.hypot(...speed) ** 2 * 0.09 * stir + 0.05 * thirst), 1.1, 0.34, step)
            const want = 0.16 + 2.9 * thirst ** 1.6
            // A slope brings the nearest water closer as well
            const near = (hang - rise.at) / Math.hypot(1, ...lean),
                force = Math.min(5, want * ((hang - calm) / Math.max(0.16, near - peak.at)) ** 2)
            // The higher the peak, the more of its own weight pulls it down again, or the hole would never let go of it
            swing(peak, Math.min((calm * force) / (0.9 + 10 * peak.at ** 2), near - 0.17), 1.2, 0.3, step)
            peak.at = Math.min(near - 0.15, Math.max(0.03, peak.at))
            flow += (force - flow) * Math.min(1, step * 5)
            climbed += 0.8 * Math.sqrt(flow) * step
            down += (0.1 + 0.16 * Math.min(4, flow)) * step
            if (!torn && flow < 0.6) {
                torn = true
                gap = [0.6, 0.6]
            }
            if (torn) {
                gap[0] = flow < 0.75 ? Math.max(0, gap[0] - 0.9 * step) : gap[0] + 0.75 * Math.sqrt(flow) * step
                gap[1] = Math.min(WHOLE, gap[1] + 1.3 * step)
                if (gap[0] >= gap[1]) {
                    torn = false
                    gap = [WHOLE, WHOLE]
                }
            }
            fed += (Math.min(1, Math.max(0, (flow - 1.15) / 3)) - fed) * Math.min(1, step * (flow > 2 ? 4 : 0.9))
            for (const k of [0, 1])
                for (const [n, knot] of knots.entries()) {
                    // Every place above the foot belongs in the middle between its neighbors
                    const home = n ? (knots[n - 1].at[k] + (knots[n + 1]?.at[k] ?? 0)) / 2 : near * lean[k] * 1.3
                    knot.speed[k] +=
                        ((home - knot.at[k]) * knot.swing ** 2 - knot.rest * knot.speed[k] + to[k] * knot.thrown) * step
                    knot.at[k] = held(knot.at[k] + knot.speed[k] * step, 0.42)
                }
        }
        return {
            lean: [...lean, Math.min(1, Math.hypot(...speed) * 0.9)],
            rope: [...knots.flatMap((knot) => knot.at), 0, 0],
            pull: [rise.at, peak.at, flow, climbed],
            gap: [...gap],
            fed,
            down,
            since,
        }
    }
}

/** What its world is painted on: the sheet with its water and the disk of its hole, the water from above, the space around and the inside of
 *  the hole */
const ART = { SHEET: "water", TOP: "surface", SKY: "sky", VOID: "void" }
/** Asks for the pictures and unpacks them, which can start before there is a canvas. A phone gets them at half their size, which its box is not
 *  larger than */
export const boxPictures = (small) =>
    Promise.all(
        Object.values(ART).map(async (file) => {
            const answer = await fetch(`/art/box/${file}.avif`, { signal: AbortSignal.timeout(8000) })
            if (!answer.ok) throw new Error(`The picture ${file} of the box is missing`)
            const whole = await createImageBitmap(await answer.blob())
            return small && whole.width > 256
                ? createImageBitmap(whole, { resizeWidth: whole.width / 2, resizeQuality: "high" })
                : whole
        }),
    )
/** Hands them to the graphics chip */
export function boxArt(gl, pictures) {
    const made = {}
    for (const [i, name] of Object.keys(ART).entries()) {
        made[name] = pictureTexture(gl, pictures[i])
        // The strips and the space go on sideways, and the water in both directions
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.REPEAT)
        if (name === "TOP") gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.REPEAT)
        pictures[i].close()
    }
    return made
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

const LEVEL = {
    lean: [0, 0, 0],
    rope: [0, 0, 0, 0, 0, 0, 0, 0],
    pull: [0, 0.1, 1, 0],
    gap: [WHOLE, WHOLE],
    fed: 0,
    down: 0,
    since: TIDE / 2,
}
/** Draws one layer of the box with its own program: what lies under a closed one, a closed one, the back or the front. `tight` draws no more than the closed
 *  box covers. On its way through a `door`, it is still `from` away from its place */
export function drawBox(
    gl,
    { u, use },
    {
        view,
        size,
        pose,
        time,
        seal,
        open,
        light,
        lamp,
        fade = 1,
        words,
        tight = false,
        from = [0, 0, 0],
        door,
        sway = LEVEL,
        art,
        // Who stands in it: his middle, and half his width and height
        face = [0, -9, 1, 1],
    },
) {
    use()
    const moved = (at) => at.map((side, i) => side + from[i])
    const reach = view.scale * mix(2.3, 3.1, smooth(0, 0.6, open))
    const rect = tight
        ? outline(view, pose.q, from)
        : [view.x - reach, view.y - reach * 1.12, view.x + reach, view.y + view.scale * 2.3]
    if (u.GRAIN) useNoise(gl, u)
    gl.activeTexture(gl.TEXTURE0)
    gl.bindTexture(gl.TEXTURE_2D, words)
    gl.uniform1i(u.WORDS, 0)
    for (const [i, [name, texture]] of Object.entries(art ?? {}).entries()) {
        gl.activeTexture(gl.TEXTURE4 + i)
        gl.bindTexture(gl.TEXTURE_2D, texture)
        gl.uniform1i(u[name], 4 + i)
    }
    gl.activeTexture(gl.TEXTURE0)
    gl.uniform4f(u.RECT, ...rect)
    gl.uniform2f(u.VIEWPORT, size.width, size.height)
    gl.uniform4f(u.VIEW, view.x, view.y, view.scale, size.density ?? 1)
    gl.uniformMatrix3fv(u.Q, false, pose.q)
    gl.uniformMatrix3fv(u.QL, false, pose.lid)
    gl.uniform3fv(u.BC, moved(pose.baseAt))
    gl.uniform3fv(u.LC, moved(pose.lidAt))
    gl.uniform3fv(u.LAMP, lamp)
    gl.uniform1f(u.T, time)
    gl.uniform3fv(u.SWAY, sway.lean)
    gl.uniform2fv(u.ROPE, sway.rope)
    gl.uniform4fv(u.PULL, sway.pull)
    gl.uniform2fv(u.GAP, sway.gap)
    gl.uniform1f(u.DOWN, sway.down)
    gl.uniform1f(u.EAT, sway.fed)
    gl.uniform1f(u.SINCE, sway.since)
    gl.uniform1f(u.SEAL, seal)
    gl.uniform1f(u.OPEN, open)
    gl.uniform1f(u.LIGHT, light)
    gl.uniform1f(u.FADE, fade)
    gl.uniform4fv(u.FACE, face)
    gl.uniform1f(u.THROUGH, door ? 0 : 1)
    if (door) setDoor(gl, u, door)
    gl.enable(gl.BLEND)
    gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA)
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4)
}
