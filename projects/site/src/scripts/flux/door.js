// The door: As the page opens, a pane of light draws itself open in the dark, the box comes through it, and it shuts behind it.
// Nobody sees clearly through the pane, so the box is a blurred shape until it is this side of it. A black, magnetic liquid holds on to it, comes
// out with it, stretches between the two and lets go
import { FOLDS } from "./current.js"
import { NOISE, smooth, useNoise } from "./gl.js"
import { LIQUID } from "./liquid.js"
import { EYE, GATE, rotX, rotY, setDoor, times, turn, upright } from "./space.js"

// The place behind the door: how high its water lies, how far behind the door the conductor hangs, how high he does, and where his mouth is below his middle
const WATER = -1.62,
    HIM = 3.2,
    ME = 0.62,
    MOUTH = -1.18,
    // How far a look through the middle of the door goes down, so the horizon lies a little above it
    DOWN = 0.085
/** The directions of that place, for a door as it stands when nobody moves it. A door that is turned a little shows more of one side of it */
function worldOf(frame, middle) {
    const [x, y, z] = [0, 3, 6].map((from) =>
        middle.reduce((sum, side, i) => sum + (side - (i === 2 ? EYE : 0)) * frame[from + i], 0),
    )
    return times(rotX(-DOWN - Math.atan2(y, Math.hypot(x, z))), rotY(Math.atan2(x, -z)))
}

const DOOR_VS = `#version 300 es
uniform vec4 RECT;uniform vec2 VIEWPORT;out vec2 px;
void main(){vec2 c=vec2(gl_VertexID&1,gl_VertexID>>1);px=mix(RECT.xy,RECT.zw,c);gl_Position=vec4(px.x/VIEWPORT.x*2.-1.,1.-px.y/VIEWPORT.y*2.,0,1);}`

// Q and BC say where the box is
const common = `#version 300 es
precision highp float;in vec2 px;
uniform vec4 VIEW;uniform float T,LIGHT;uniform mat3 Q;uniform vec3 BC;out vec4 o;
${GATE}
const float D=${EYE}.;const vec3 BLUE=vec3(.30,.58,1.),VIOLET=vec3(.62,.36,1.),PINK=vec3(1.,.46,.86);
float cube(vec3 at){vec3 a=abs((at-BC)*Q)-.94;return length(max(a,0.))+min(max(a.x,max(a.y,a.z)),0.)-.06;}
`

// What lies behind the door is a place of its own with a real far and near: Each thing in it stands as far away as it is, so they pass each other when
// the door or the pointer moves. WORLD turns a look into the directions of that place. SHAPE is a small picture of the box as it would be
// without the door, and SPOT where that lies on the screen. CREW is the sheet with the conductor and his companions. ALONE
// leaves him out, because he stands before the door himself, and only the water still shows him
const PANE = `${common}
uniform float FLASH;uniform vec4 SPOT;uniform mat3 WORLD;uniform float SPIT,ALONE,CHARGE,BREATH;uniform sampler2D SHAPE,CREW;
${FOLDS}
float frame(vec2 p,vec2 h){vec2 q=abs(p)-h+.05;return length(max(q,0.))+min(max(q.x,q.y),0.)-.05;}
// Where the look meets the pane
vec2 onto(vec3 rd,out float t){vec3 at=GATEC-vec3(0,0,D);t=dot(at,GATE[2])/dot(rd,GATE[2]);return ((rd*t-at)*GATE).xy;}
vec4 shape(vec2 at,float lod){vec2 uv=(at-SPOT.xy)/SPOT.zw;uv.y=1.-uv.y;return textureLod(SHAPE,uv,lod);}
// Where the box comes from: the conductor of Fluxerly over his water, as on the homepage of the SDK. He floats and blinks, the current runs far behind
// him, lamps on the water lead out to him, and the water mirrors it all. SPIT is how long ago he spat out the box, CHARGE how far he has charged himself
// up for it, in breaths that BREATH counts. The door stands at 0, HIM is how far behind it he hangs, and the water goes on to the horizon
const float WATER=${WATER},HIM=${HIM.toFixed(1)},THICK=.62;
const vec3 DEEP=vec3(.004,.008,.028),HAZE=vec3(.018,.070,.165);
float hash(float n){return fract(sin(n*127.1)*43758.5453);}
float hash2(vec2 p){return fract(sin(dot(p,vec2(127.1,311.7)))*43758.5453);}
// Where a look is when it has come this far behind the door, and nowhere if it started further back or ends before
vec2 cut(vec3 O,vec3 R,float far,float end){float s=(-far-O.z)/R.z;return s<0.||s>end?vec2(99.):(O+R*s).xy;}
// A picture of the sheet that hangs this far behind the door and is this high, as small a copy of it as the screen shows
vec4 sprite(vec2 at,float far,vec2 middle,vec2 size,vec4 spot,float lean,float high){
  float s=sin(lean),c=cos(lean);vec2 q=mat2(c,s,-s,c)*(at-middle)/size+.5;vec2 off=abs(q-.5)*spot.zw-spot.zw*.5;if(max(off.x,off.y)>9.)return vec4(0);
  float lod=log2(max(spot.w*2.*(D-GATEC.z+far)/(high*VIEW.z*VIEW.w*D),1.));return textureLod(CREW,vec2(spot.x+q.x*spot.z,spot.y+(1.-q.y)*spot.w)/256.,lod-.35);
}
vec3 stars(vec3 R){vec2 g=vec2(R.x,R.y)/max(-R.z,.2)*17.,i=floor(g),f=g-i-.5;float k=hash2(i);vec2 d=f-(vec2(hash2(i+3.1),hash2(i+7.7))-.5)*.7;return mix(vec3(.55,.85,1.),vec3(1.,.8,.95),hash2(i+1.3))*step(.70,k)*exp(-dot(d,d)*mix(420.,130.,hash2(i+5.)))*(.55+.45*sin(T*(.6+k*2.)+k*40.));}
vec3 sky(vec3 O,vec3 R,float wet){
  float high=R.y/max(-R.z,.05),cloud=folds(vec2(R.x*3.1-T*.012,high*4.4+.7),T*.5);
  vec3 c=mix(DEEP,vec3(.024,.012,.062),smoothstep(-.5,.7,R.x))+vec3(.050,.026,.120)*smoothstep(-.2,1.9,cloud)*smoothstep(.02,.3,high)+HAZE*1.5*exp(-max(high,0.)*8.)+stars(R)*smoothstep(.0,.12,high)*(1.-wet*.5);
  // The current rises far away from the water on the left to the sky on the right, and light runs along its upper edge
  vec2 P=cut(O,R,13.,1e3)/2.05;float u=clamp((P.x+5.2)/10.4,0.,1.2),edge=.34+.45*u+3.9*pow(u,2.3)+.12*sin(u*5.-T*.7),low=edge-(.30+1.15*u),flow=folds(vec2(u*3.6-T*.32,(P.y-edge)*.85),T*1.4);
  float in_=smoothstep(low-.35,low+.35,P.y)*smoothstep(edge+.08,edge-.14,P.y),lit=exp(-pow((P.y-edge)/.055,2.)),run=fract(T*.30)*1.5-.2;
  vec3 hue=mix(vec3(.08,.32,.86),vec3(.40,.17,.86),smoothstep(.25,.85,u));
  return c+hue*in_*(.19+.13*flow)+mix(hue,vec3(.62,.95,1.),.45)*lit*(.26+.75*exp(-pow((u-run)/.06,2.)));
}
vec3 night(vec3 O,vec3 R){
  // His companions, each on a slow path of its own: the drop far away, the balloon closer, the plane low over the water behind him. All of them hang so far
  // behind the door that the water below them is in sight, since what flies low and shows in no water looks wrong. Where the door stands open for long,
  // the plane flies through, and the balloon drifts in from the left and goes up
  float fly=ALONE*(mod(T*.95+1.7,12.4)-6.2),way=mod(T*.5+3.,10.)/10.,pull=CHARGE*(.5+.5*sin(BREATH))*.10,in2=CHARGE*(.72+.28*sin(BREATH));
  vec2 rise=vec2(-2.3-3.8*pow(max(1.-way*2.,0.),2.),-.5+6.5*pow(way,1.35)),
    plane=mix(vec2(2.02+.13*sin(T*.9),-.93+.09*sin(T*1.3+1.))*(1.-pull),vec2(fly*1.15,-.46-.012*fly*fly+.15*sin(fly*1.7)),ALONE),
    balloon=mix(vec2(-2.18+.12*sin(T*.6),1.35+.16*sin(T*1.2+3.))*(1.-pull),rise*1.15+vec2(.10*sin(T*.9),.05*sin(T*1.3)),ALONE),
    drop=vec2(3.35+.12*sin(T*.7+2.),2.05+.20*sin(T*1.1))*(1.-pull);
  // He leans back a little as he spits, and with every breath he takes before. An eye that shuts goes dark, down to a line
  float kick=SPIT>0.?exp(-SPIT*4.5)*sin(min(SPIT*9.,3.1416)):0.;kick-=CHARGE*(.30+.34*sin(BREATH));float shut=smoothstep(.030,.012,abs(fract(T*.21+.35)-.5));
  vec2 me=vec2(.05*sin(T*.8),${ME}+.08*sin(T*1.5)+.10*kick);
  vec3 c=vec3(0),left=vec3(1);float wet=0.;
  // First the look itself, up to the water, then what the water mirrors. The loop starts at a zero the driver cannot see through, so it stays a loop
  for(int part=int(min(T,0.));part<2;part++){
    float end=R.y<-.001?(WATER-O.y)/R.y:1e3;vec4 s;
    vec2 at=cut(O,R,HIM,end),q=(at-me)/vec2(2.72,3.94*(1.+.05*kick)),m=at-me-vec2(0.,${MOUTH});float r=length(m*vec2(1.,1.12)),round_=atan(m.y,m.x);
    // His mouth is a black hole. He draws light into it with every breath: It gets darker, and a thin ring of light turns around it
    if(CHARGE>.01&&r<4.){
      float turned=.5+.5*sin(round_*2.-T*7.+r*16.),thin=exp(-pow((r-.235-.02*sin(BREATH))/.030,2.));
      vec3 lit=mix(vec3(.30,.74,1.),vec3(1.,.70,.40),smoothstep(-.6,.8,cos(round_+T*1.7)))*thin*(.30+.62*turned)+vec3(.20,.42,.95)*exp(-r*2.7)*.16;
      // What he draws in comes from all around, winding and faster and faster
      for(int i=0;i<10;i++){float k=float(i),a=fract(T*(.55+.35*hash(k))+hash(k+5.)),w=k*2.4+a*a*4.6;vec2 to=m-vec2(cos(w),sin(w)*.86)*(2.5*(1.-a*a)+.12);lit+=mix(vec3(.45,.9,1.),vec3(1.,.72,.45),hash(k+4.))*exp(-dot(to,to)*(170.+260.*a))*smoothstep(0.,.3,a)*.95;}
      c+=left*lit*in2;
    }
    // Sparks from it as he spits
    if(SPIT>0.&&SPIT<1.4&&r<5.){
      vec3 lit=(vec3(.5,.8,1.)*exp(-r*r*14.)*.6+vec3(.6,.3,1.)*exp(-r*r*2.2)*.2)*exp(-SPIT*5.);
      for(int i=0;i<8;i++){float k=float(i),a=SPIT*(1.1+.9*hash(k)),b=(hash(k+9.)-.5)*5.;vec2 to=m-vec2(b*a,1.6*(hash(k+2.)-.25)*a-2.9*a*a);lit+=mix(vec3(.45,.9,1.),vec3(1.,.55,.9),hash(k+4.))*exp(-dot(to,to)*150.)*smoothstep(.05,.25,a)*exp(-a*1.6)*1.2;}
      c+=left*lit;
    }
    if(ALONE*(1.-wet)<.5){
      vec2 eye=vec2(q.x<-.01?-.235:.21,-.075),e=q-eye;s=sprite(q,HIM,vec2(0),vec2(1),vec4(12,12,159,230),.035*sin(T*.9)-.05*kick,3.94);
      s.rgb=mix(s.rgb,vec3(.012,.018,.060),shut*smoothstep(1.4,.95,length(e/vec2(.085,.075)))*smoothstep(.004,.020,abs(e.y)));
      c+=left*s.rgb*(1.-.80*exp(-r*r*34.)*in2)*.94;left*=1.-s.a;
    }
    // Lamps swim on the water in two rows, from the door out to the horizon
    for(int i=0;i<10;i++){
      float k=float(i/2),side=float(i%2)*2.-1.,far=1.0+k*1.5+k*k*.95,own=hash(float(i)+2.);vec3 to=vec3(side*(1.62+.05*k*k)+.05*sin(T*.7+own*9.),WATER+.12+.03*sin(T*1.3+own*20.),-far)-O;float t=dot(to,R);if(t<0.||t>end+.6)continue;
      float d=length(to-R*t),core=.036+.0014*(t+7.);c+=left*mix(vec3(.36,.80,1.),vec3(1.,.74,.44),step(.5,own))*(exp(-d*d/(core*core))*.9+.0050/(d*d+.014)*(.55+.12*sin(T*2.+own*30.)))/(1.+far*.05);
    }
    s=sprite(cut(O,R,4.4,end),4.4,plane,vec2(1.06,.85),vec4(188,98,60,48),.10*sin(T*.8)+ALONE*.16*cos(fly*1.7),.85);c+=left*mix(s.rgb,HAZE*s.a,.10);left*=1.-s.a;
    s=sprite(cut(O,R,5.,end),5.,balloon,vec2(.84,1.28)*(1.+.2*ALONE),vec4(196,170,42,64),.07*sin(T)+ALONE*.06*sin(T*1.7),1.28);c+=left*mix(s.rgb,HAZE*s.a,.16);left*=1.-s.a;
    s=sprite(cut(O,R,7.,end),7.,drop,vec2(1.55,1.98),vec4(192,14,48,61),.12*sin(T*.9+1.),1.98);c+=left*mix(s.rgb,HAZE*s.a,.30);left*=1.-s.a;
    if(end>999.){c+=left*sky(O,R,wet);break;}
    // The water: a mirror that waves. It goes on before the door, so what it shows does not break off at the sill. Rings run out under him, and in towards him while he draws breath
    vec3 w=O+R*end;w.y=WATER;vec2 to=w.xz-vec2(0.,-HIM);float g=length(to)+1e-3,away=max(end,0.),calm=1./(1.+away*.22),beat=max(SPIT,0.);
    float ring=mix(sin(g*5.2-T*3.1),sin(g*7.+T*6.5),min(CHARGE,1.))*exp(-g*mix(.62,.40,CHARGE))*(1.+1.2*CHARGE)+2.2*exp(-pow((g-beat*5.)*1.5,2.))*step(.01,SPIT)*exp(-beat*.9);
    vec2 n=(vec2(sin(w.x*2.7+w.z*1.6+T*1.5)+.6*sin(w.x*6.1-w.z*3.3-T*2.2),sin(w.z*3.4-T*1.8+w.x)+.6*sin(w.z*7.3+w.x*2.4+T*2.6))*.028+to/g*ring*.055)*calm;
    float flat_=pow(1.-min(-R.y,1.),4.),crest=smoothstep(.80,1.,sin(folds(w.xz*vec2(.9,1.5)+n*3.,T*2.2)*2.6))*calm,far=1.-exp(-away*.050);
    c+=left*mix((DEEP*2.+vec3(.006,.050,.105))*(1.-flat_)+vec3(.12,.50,.72)*(crest*.22+max(ring,0.)*.22*calm)+vec3(.05,.24,.38)*exp(-g*1.1)*.5,HAZE*1.5+vec3(.010,.034,.090),far);
    left*=mix(vec3(.46,.66,.86)*mix(.60,1.,flat_),vec3(.12),far);wet=1.;
    O=w;R=normalize(vec3(R.x+n.x,max(-R.y+n.y*.7,.004),R.z+n.y*.3));
  }
  return c;
}
void main(){
  vec3 rd=normalize(vec3(vec2(px.x-VIEW.x,VIEW.y-px.y)/VIEW.z,-D));float t;vec2 p=onto(rd,t);
  float by=t/(D*VIEW.z*VIEW.w)*1.1,d=frame(p,PANE),near=cube(GATEC+GATE*vec3(p,0.));
  float wave=sin(near*15.-T*10.)*exp(-max(near,0.)*2.1)*smoothstep(1.6,.2,near);
  // When he spits before an open door, the pane feels it too
  if(ALONE>.5&&SPIT>0.){float r=length(p-vec2(-.1,-.5));wave+=.9*sin(r*8.-SPIT*13.)*exp(-pow((r-SPIT*3.)*1.3,2.))*exp(-SPIT*1.1);}
  vec3 tone=mix(BLUE,VIOLET,smoothstep(-.9,.9,p.x/2.+p.y*.32));tone=mix(tone,PINK,smoothstep(.55,1.5,p.y*.42-p.x*.28)*.45);
  vec3 c=vec3(0);float alpha=0.,inside=smoothstep(by,-by,d);
  if(inside>0.){
    // The door is thick. A look from the side meets the wall it stands in, before it gets out on the other side
    vec3 look=rd*GATE;vec2 side=(sign(look.xy)*PANE-p)/(look.xy+vec2(equal(look.xy,vec2(0)))*1e-5);float run=min(side.x,side.y),deep=-look.z*run,soft=by*1.5*max(1.,-look.z/max(abs(side.x<side.y?look.x:look.y),1e-3)),wall=smoothstep(soft,-soft,deep-THICK);
    if(wall<1.)c=night(WORLD*vec3(p+vec2(wave*.05,wave*.04),0.),normalize(WORLD*look));
    if(wall>0.){
      float in_=clamp(deep/THICK,0.,1.),upright_=step(side.x,side.y),along=upright_>.5?p.y+look.y*run:p.x+look.x*run;
      // Dark metal, with a groove that a little light runs along, and the light of the place behind it on its far edge
      vec3 w=mix(vec3(.010,.013,.034),vec3(.030,.040,.098),in_)*(upright_>.5?1.:look.y<0.?1.35:.7)+tone*in_*in_*in_*.15;
      float groove=abs(in_-.46);w*=1.-.6*smoothstep(.05,.03,groove);w+=tone*exp(-pow(groove/.022,2.))*(.12+.55*exp(-pow(mod(along*.5-T*.5,2.6)-1.3,2.)*9.));w+=mix(tone,vec3(.7,.92,1.),.3)*exp(-pow((in_-1.)/.045,2.))*.42;
      c=mix(c,w,wall);
    }
    // What comes through it, the more out of focus the further away it is
    float blur=SPOT.z*clamp(.004+max(near,0.)*.007,.004,.016),lod=log2(max(blur*float(textureSize(SHAPE,0).x)/SPOT.z,1.));vec4 b=shape(px,lod)*.28;
    for(int i=0;i<6;i++){float a=float(i)*1.0472+.4;b+=shape(px+vec2(cos(a),sin(a))*blur*1.25,lod)*.12;}
    // It stands out against the place it comes from, and its light goes before it
    vec4 halo=shape(px,lod+2.6);c*=1.-.5*halo.a;
    c=c*(1.-.97*b.a)+(b.rgb*1.1+halo.rgb*.30+tone*b.a*.05);
    // The box and its liquid keep the light from the glass around them
    c*=1.-.55*exp(-max(near,0.)*7.);
    c+=mix(tone,vec3(.8,.94,1.),.6)*max(wave,0.)*mix(.24,.07,ALONE);
    c+=vec3(.70,.84,1.)*FLASH*.30;c*=inside;alpha=inside;
  }
  // Its edge, a thin line of light, and what of it falls into the dark around
  float line=exp(-pow(d/(by*1.0+.0065),2.)),out_=max(d,0.);
  c+=mix(tone,vec3(1.),.38)*line*(.80+.4*FLASH);
  c+=tone*(exp(-out_*9.)*.15+exp(-out_*2.4)*.055)*smoothstep(1.15,.3,out_)*(1.-inside)*(1.+FLASH*2.2);
  o=vec4(min(c,vec3(1.))*LIGHT,clamp(alpha+line,0.,1.)*LIGHT);
}`

// The liquid between the pane and the box, on this side of the pane. HOLD is how far up the box it reaches, how much it swells where the two
// meet and how far its threads are stretched, which tear at 1. GRIP is where the threads hold on to the back of the box, in the door's own
// directions. The loops start at a zero the driver cannot see through. It would write each of them out otherwise, and take seconds for it
const PULL = (lite) => `${common}
#define THREADS ${lite ? 3 : 5}
#define ZERO int(min(T,0.))
uniform vec3 HOLD,GRIP[5];
${LIQUID}
${NOISE}
float merge(float a,float b,float k){float h=max(k-abs(a-b),0.)/k;return min(a,b)-h*h*k*.25;}
// The distance to the surface of all of it: the pane, the box and what holds them together. It leaves in part how far the first two are away
vec2 part;
float body(vec3 at){
  float pane=at.z,box=cube(GATEC+GATE*at),far=smoothstep(.02,.40,min(PANE.x-abs(at.x),PANE.y-abs(at.y)));part=vec2(pane,box);
  // It climbs the box in tongues, thick at their ends
  float tongue=vn(vec3(at.xy*2.1+7.,T*.25)),up=HOLD.x*(.25+1.5*tongue)-pane,film=mix(-.05,.055,smoothstep(-.01,.14,up))+.035*smoothstep(.0,.08,up)*smoothstep(.34,.08,up);
  float all=merge(pane+.05,box-film,max(HOLD.y*far,.01));
  // Threads reach from one to the other, thin out in the middle and tear there. What is left runs back into both
  for(int i=ZERO;i<THREADS;i++){
    vec3 g=GRIP[i];float k=float(i),way=clamp(at.z/max(g.z,.02),0.,1.),bow=way*(1.-way);
    vec2 line=g.xy*(1.06-.06*way)+bow*.30*vec2(sin(T*2.1+k*2.3),cos(T*1.8+k*1.7)-.5);
    float thin=(.20-.018*k)*(1.+2.6*(.25-bow)-HOLD.z*(1.18+.13*k));
    all=min(all,merge(all,max(length(at.xy-line)-thin,at.z-g.z)+step(g.z,.02),.16*far+.01));
  }
  return all;
}
void main(){
  vec3 rd=normalize(vec3(vec2(px.x-VIEW.x,VIEW.y-px.y)/VIEW.z,-D)),ro=(vec3(0,0,D)-GATEC)*GATE,d=rd*GATE;o=vec4(0);
  // Only what is this side of the pane and no further out than the box
  float t=max((3.4-ro.z)/d.z,0.),last=(.02-ro.z)/d.z,gap=1.;vec3 at=ro+d*last;if(cube(GATEC+GATE*at)>4.)return;
  for(int i=ZERO;i<${lite ? 40 : 56};i++){at=ro+d*t;gap=body(at);if(gap<.003||t>last)break;t+=gap*.82;}
  // Bare glass and bare box are not its business. It ends where they begin, in a hard, wet edge
  float pane=part.x,over=min(part.y-.010,pane-.045);if(t>last||gap>.02||over<-.02)return;
  vec3 n=vec3(0);for(int i=ZERO;i<4;i++){vec3 e=.5773*(2.*vec3((((i+3)>>1)&1),((i>>1)&1),(i&1))-1.);n+=e*body(at+e*.014);}
  // Fine ripples run back along it towards the pane
  vec3 r=vec3(at.xy*8.+3.*sin(at.yx*2.3),at.z*4.+T*3.);n=GATE*normalize(normalize(n)+.13*vec3(sin(r.y+r.z),sin(r.x-r.z*.8),0.));
  // It mirrors its lamps and the light of the door behind it
  float back=max(dot(n,-GATE[2]),0.),flat_=1.-max(dot(n,-rd),0.);
  vec3 c=liquid(n,1.)*1.1+mix(BLUE,VIOLET,.5+.5*n.x)*(back*back*.9+flat_*flat_*flat_*.55)+mix(BLUE,vec3(1.),.45)*exp(-(pane-.04)*22.)*.45;
  o=vec4(min(c,vec3(1.)),1.)*smoothstep(-.004,.006,over)*LIGHT;
}`

/** Phones get fewer threads */
export const doorSources = { pane: [DOOR_VS, PANE], pull: (lite) => [DOOR_VS, PULL(lite)] }

/** The opening of the page in seconds, and what everything in it does at a moment of it. Short, because people come back here */
export const BIRTH = 2.1,
    /** Here the conductor spits out the box. The door waits open for it */
    LEAVES = 0.34
export function birthAt(seconds, { lined = false, charge = 0 } = {}) {
    const open = smooth(0.08, 0.32, seconds),
        shut = smooth(1.68, 1.9, seconds)
    // One movement from his mouth to the place of the box: soon fast, then slower and slower until it stands
    const gone = Math.min(1, Math.max(0, (seconds - LEAVES) / (BIRTH - LEAVES))),
        left = (1 - gone * (0.7 + 0.3 * gone)) ** 2.2
    return {
        /** The shares of its width and its height the door has */
        wide: Math.max(0.006, open * (1 + 0.05 * Math.sin(Math.PI * open)) * (1 - shut)),
        // Where a line of light already stands on the page, it starts as high as that
        high: (lined ? 1 : smooth(0, 0.14, seconds)) * (1 - smooth(1.86, 2, seconds)),
        light: 1 - smooth(1.92, 2.04, seconds),
        flash: Math.exp(-(((seconds - 0.3) / 0.07) ** 2)) * 0.35 + Math.exp(-(((seconds - 1.88) / 0.07) ** 2)),
        /** Seconds since he spat, which share of its way the box still has before it, and how far it still has to turn */
        spit: seconds - LEAVES,
        /** How far he has charged himself up for it, which goes with the box */
        charge: charge * (1 - smooth(LEAVES, LEAVES + 0.18, seconds)),
        left,
        turn: 3.6 * left ** 1.85,
        /** How far the liquid reaches up the box, how much it swells where the two meet and how far its threads are stretched */
        hold: [
            0.1 + 0.34 * smooth(1, 1.2, seconds) - 0.75 * smooth(1.35, 1.65, seconds),
            0.3,
            1.2 * smooth(1.2, 1.85, seconds),
        ],
        /** How much of its light and shadow falls below it already */
        here: smooth(1.3, 1.8, seconds),
    }
}

/** A door that simply stands open, with nothing coming through. `turned` and `tipped` are how far it moves with the pointer and the page */
export function openDoorAt({ turned = 0, tipped = 0 } = {}) {
    const rest = { yaw: 0.36, pitch: 0.1 },
        frame = upright({ yaw: rest.yaw + turned, pitch: rest.pitch + tipped }),
        middle = [0, 0, 0],
        // Wider than for the box, because its conductor stands before it
        pane = [2.5, 2.15]
    return {
        door: { frame, middle, pane, world: worldOf(upright(rest), middle) },
        box: { q: frame, middle: [0, 0, -60] },
        light: 1,
        flash: 0,
        hold: [0, 0.3, 0],
        alone: true,
    }
}

/** In how many pieces the bow is measured */
const BOWS = 32
/** Where the door and the box in it are at a moment of the opening. The door stands behind the place of the box and to the side of it, turned
 *  towards it, so the box comes out of it sideways and towards the eye. `room` is how far the free part of the screen reaches up and to the side
 *  from the box. The door gives way to it, down and inwards, as far as the box still fits through, and then gets smaller. `turned` and `tipped` are how far
 *  it moves with the pointer, which shows more of the place behind it */
export function doorAt({ birth, tall, room, turned = 0, tipped = 0 }) {
    const behind = tall ? 2.5 : 2.6,
        rest = upright({ yaw: tall ? -0.34 : -0.62, pitch: 0.4 }),
        [right, up, out] = [0, 3, 6].map((from) => [...rest.slice(from, from + 3)]),
        half = [tall ? 1.8 : 1.95, 2.15],
        put = (x, y, z = -behind) => out.map((side, i) => side * z + right[i] * x + up[i] * y),
        seen = ([x, y, z]) => [x, y].map((side) => (side * EYE) / (EYE - z)),
        // How much further its far upper corner reaches than it may, in the measure of the door
        corner = seen(put(half[0], half[1])),
        [aside, above] = [corner[0] - room.side, corner[1] - room.high].map((over) => Math.max(0, over) * 1.6),
        shift = [Math.min(aside / 2, 0.3), Math.min(above, 0.75)],
        wide = Math.max(1.5, half[0] - Math.max(0, aside - shift[0]) / 2),
        high = Math.max(1.5, half[1] - Math.max(0, above - shift[1]) / 2),
        middle = put(-shift[0], -shift[1]),
        // Where it stands is settled for the door at rest. It turns around its own middle
        frame = upright({ yaw: (tall ? -0.34 : -0.62) + turned, pitch: 0.4 + tipped }),
        world = worldOf(rest, middle),
        // His mouth, in the directions of the door
        mouth = [0, 1, 2].map((i) => [0, ME + MOUTH, -HIM].reduce((sum, side, k) => sum + side * world[i * 3 + k], 0)),
        // One bow from his mouth up, over and through the door to the place of the box
        bow = [
            put(mouth[0] - shift[0], mouth[1] - shift[1], mouth[2] - behind),
            put(1, 2, -behind - 3.2),
            put(0, -0.45 * Math.min(1, shift[1] / 0.75), -behind - 2.2),
            [0, 0, 0],
        ],
        on = (t) => {
            const share = [(1 - t) ** 3, 3 * t * (1 - t) ** 2, 3 * t * t * (1 - t), t ** 3]
            return out.map((_, i) => bow.reduce((sum, at, k) => sum + at[i] * share[k], 0))
        },
        // It is measured, or the box would hurry where the bow is wide and dawdle where it is narrow
        marks = [0]
    for (let k = 1, last = on(0); k <= BOWS; k++) {
        const next = on(k / BOWS)
        marks.push(marks[k - 1] + Math.hypot(...next.map((side, i) => side - last[i])))
        last = next
    }
    const gone = (1 - birth.left) * marks[BOWS],
        k = Math.max(
            1,
            marks.findIndex((mark) => mark >= gone),
        ),
        from = birth.left > 0 ? on((k - 1 + (gone - marks[k - 1]) / (marks[k] - marks[k - 1])) / BOWS) : [0, 0, 0],
        // How far it still is behind the pane, with its middle
        before = -behind - from.reduce((sum, side, i) => sum + side * out[i], 0)
    return {
        door: { frame, middle, world, pane: [wide * birth.wide, high * birth.high] },
        from,
        // Whether some of it may be this side of the pane already
        arrives: before < 1.75,
        // Tiny in the mouth of a black hole
        grown: 0.03 + 0.97 * smooth(0, 0.42, 1 - birth.left),
    }
}

/** A small picture to draw the box into, for the pane to blur. `draw` gets the view and the size that fit it */
export function createShape(gl) {
    const side = 256,
        texture = gl.createTexture(),
        target = gl.createFramebuffer()
    gl.bindTexture(gl.TEXTURE_2D, texture)
    gl.texStorage2D(gl.TEXTURE_2D, 9, gl.RGBA8, side, side)
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR)
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE)
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE)
    gl.bindFramebuffer(gl.FRAMEBUFFER, target)
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, texture, 0)
    gl.bindFramebuffer(gl.FRAMEBUFFER, null)
    return {
        /** Where the picture lies on the screen, and the picture */
        take({ view, from, grown, draw }) {
            const near = EYE / (EYE - from[2]),
                wide = view.scale * near * 5 * grown,
                spot = [
                    view.x + from[0] * near * view.scale - wide / 2,
                    view.y - from[1] * near * view.scale - wide / 2,
                    wide,
                    wide,
                ],
                k = side / wide
            gl.bindFramebuffer(gl.FRAMEBUFFER, target)
            gl.viewport(0, 0, side, side)
            gl.clearColor(0, 0, 0, 0)
            gl.clear(gl.COLOR_BUFFER_BIT)
            // The picture always shows it whole. How large it is on the screen is up to the spot
            draw(
                {
                    x: side / 2 - from[0] * near * view.scale * grown * k,
                    y: side / 2 + from[1] * near * view.scale * grown * k,
                    scale: view.scale * grown * k,
                },
                { width: side, height: side, density: 1 },
            )
            gl.bindFramebuffer(gl.FRAMEBUFFER, null)
            gl.viewport(0, 0, gl.drawingBufferWidth, gl.drawingBufferHeight)
            gl.bindTexture(gl.TEXTURE_2D, texture)
            gl.generateMipmap(gl.TEXTURE_2D)
            return { texture, spot }
        },
        end() {
            gl.deleteTexture(texture)
            gl.deleteFramebuffer(target)
        },
    }
}

// Corners and edges at the back of the box, those first that are in sight
const GRIPS = [
    [0.94, 0.86, -0.9],
    [0.96, -0.16, -0.9],
    [0.1, 0.96, -0.9],
    [0.92, -0.88, -0.9],
    [-0.78, 0.94, -0.9],
]
/** The same place in the door's own directions */
const inside = ({ frame, middle }, at) =>
    [0, 3, 6].map((way) => at.reduce((sum, side, i) => sum + (side - middle[i]) * frame[way + i], 0))

/** Draws the pane, or the liquid that comes out of it. `box` is where the box is, with its three directions `q` and its `middle` */
export function drawDoor(
    gl,
    { u, use },
    { view, size, door, box, shape, crew, time, light, flash, hold, spit, charge = 0, breath = 0, alone = false },
) {
    use()
    const near = (view.scale * EYE) / (EYE - door.middle[2]),
        x = view.x + door.middle[0] * near,
        y = view.y - door.middle[1] * near,
        reach = near * (Math.hypot(...door.pane) + 1.2)
    gl.uniform4f(u.RECT, x - reach, y - reach, x + reach, y + reach)
    gl.uniform2f(u.VIEWPORT, size.width, size.height)
    gl.uniform4f(u.VIEW, view.x, view.y, view.scale, size.density ?? 1)
    setDoor(gl, u, door)
    if (u.GRAIN) useNoise(gl, u)
    gl.uniform3fv(u.HOLD, hold)
    if (u.GRIP)
        gl.uniform3fv(
            u.GRIP,
            GRIPS.flatMap((grip) =>
                inside(
                    door,
                    turn(box.q, grip).map((side, i) => side + box.middle[i]),
                ),
            ),
        )
    gl.uniformMatrix3fv(u.Q, false, box.q)
    gl.uniform3fv(u.BC, box.middle)
    gl.uniform1f(u.T, time)
    gl.uniform1f(u.LIGHT, light)
    gl.uniform1f(u.FLASH, flash)
    gl.uniform1f(u.SPIT, spit)
    gl.uniform1f(u.CHARGE, charge)
    gl.uniform1f(u.BREATH, breath)
    gl.uniform1f(u.ALONE, alone ? 1 : 0)
    if (crew) {
        gl.activeTexture(gl.TEXTURE0)
        // Without a box behind it the picture of it is empty, and far off the screen
        gl.bindTexture(gl.TEXTURE_2D, shape?.texture ?? crew)
        gl.uniform1i(u.SHAPE, 0)
        gl.uniform4fv(u.SPOT, shape?.spot ?? [-1e6, -1e6, 1, 1])
        gl.activeTexture(gl.TEXTURE1)
        gl.bindTexture(gl.TEXTURE_2D, crew)
        gl.uniform1i(u.CREW, 1)
        gl.uniformMatrix3fv(u.WORLD, false, door.world)
    }
    gl.enable(gl.BLEND)
    gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA)
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4)
}
