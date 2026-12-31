// The door: As the page opens, a pane of light draws itself open in the dark, the box comes through it, and it shuts behind it.
// Nobody sees clearly through the pane, so the box is a blurred shape until it is this side of it. A black, magnetic liquid holds on to it, comes
// out with it, stretches between the two and lets go
import { FOLDS } from "./current.js"
import { NOISE, smooth, useNoise } from "./gl.js"
import { LIQUID } from "./liquid.js"
import { EYE, GATE, setDoor, turn, upright } from "./space.js"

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

// ECHO is how wide the two panes behind the first one are. They open and shut a little later. SHAPE is a small picture of the box as it would be
// without the door, and SPOT where that lies on the screen. CREW is the sheet with the conductor and his companions. ALONE
// leaves him out, because he stands before the door himself, and only the water still shows him. AIM
// moves the place behind the door so that he stands in the middle of it
const PANE = `${common}
uniform vec2 ECHO;uniform float FLASH;uniform vec4 SPOT;uniform vec2 AIM;uniform float SPIT,ALONE,CHARGE;uniform sampler2D SHAPE,CREW;
${FOLDS}
float frame(vec2 p,vec2 h){vec2 q=abs(p)-h+.05;return length(max(q,0.))+min(max(q.x,q.y),0.)-.05;}
// Where the look meets the pane that stands this far behind the first one
vec2 onto(vec3 rd,float back,out float t){vec3 at=GATEC-GATE[2]*back-vec3(0,0,D);t=dot(at,GATE[2])/dot(rd,GATE[2]);return ((rd*t-at)*GATE).xy;}
vec4 shape(vec2 at,float lod){vec2 uv=(at-SPOT.xy)/SPOT.zw;uv.y=1.-uv.y;return textureLod(SHAPE,uv,lod);}
// Where the box comes from: the conductor of Fluxerly over his water, as on the homepage of the SDK. He floats and blinks, the current runs behind
// him and the water mirrors it all. SPIT is how long ago he spat out the box, CHARGE how far he has charged himself up for it, and P a place in this scene with its middle in the middle of the door
const float WATER=-1.55;
float hash(float n){return fract(sin(n*127.1)*43758.5453);}
vec4 sprite(vec2 at,vec2 middle,vec2 size,vec4 spot,float lean){
  float s=sin(lean),c=cos(lean);vec2 q=mat2(c,s,-s,c)*(at-middle)/size+.5;vec2 off=abs(q-.5)*spot.zw-spot.zw*.5;if(max(off.x,off.y)>9.)return vec4(0);
  return texture(CREW,vec2(spot.x+q.x*spot.z,spot.y+(1.-q.y)*spot.w)/256.);
}
vec3 night(vec2 p,vec3 d){
  vec2 P=p+d.xy/max(-d.z,.1)*3.2-AIM;float wet=step(P.y,WATER),deep_=max(WATER-P.y,0.),glint=1.;
  // The water: a mirror that waves, with rings running out under him
  if(wet>.5){
    float ring=length(vec2(P.x,deep_*3.4)),beat=max(SPIT,0.);glint=sin(ring*4.2-T*3.4)*exp(-ring*.28)+1.6*exp(-pow((ring-beat*7.)*1.6,2.))*step(.01,SPIT);
    P.x+=(sin(P.y*8.+T*2.6)*.055+sin(P.y*19.-T*3.7)*.028)*(.5+deep_)+glint*.05;P.y=WATER+deep_*1.12;
  }
  // His companions are far up, and what the door shows of the water is low. Their mirror image is pressed together, so it still lies in there
  vec2 C=vec2(P.x,mix(P.y,WATER+deep_*mix(1.7,2.35,ALONE),wet));
  vec3 c=mix(vec3(.010,.017,.060),vec3(.050,.028,.130),smoothstep(-4.,4.5,P.x))+vec3(.03,.13,.30)*exp(-(P.y-WATER)*1.6);
  // The current rises from the water on the left to the sky on the right, and light runs along its upper edge
  float u=clamp((P.x+5.2)/10.4,0.,1.2),edge=WATER+.18+.45*u+4.6*pow(u,2.3)+.12*sin(u*5.-T*.7),low=edge-(.35+1.35*u),flow=folds(vec2(u*3.6-T*.32,(P.y-edge)*.85),T*1.4);
  float in_=smoothstep(low-.35,low+.35,P.y)*smoothstep(edge+.10,edge-.16,P.y),lit=exp(-pow((P.y-edge)/.10,2.)),run=fract(T*.36)*1.5-.2;
  vec3 hue=mix(vec3(.10,.34,.90),vec3(.46,.20,.95),smoothstep(.25,.85,u));c+=hue*in_*(.21+.15*flow)+mix(hue,vec3(.62,.95,1.),.6)*lit*(.34+.9*exp(-pow((u-run)/.07,2.)));
  // His companions, each on a slow path of its own. Where the door stands open for long, the plane flies through, and the balloon drifts in from
  // the left and goes up. Both start and end further out than the pane shows from any side, which is 5.6 to the sides and 4.8 up
  float fly=ALONE*(mod(T*.95+1.7,12.4)-6.2),way=mod(T*.5+3.,10.)/10.;vec2 rise=vec2(-2.3-3.8*pow(max(1.-way*2.,0.),2.),-.9+6.5*pow(way,1.35));
  vec4 K=vec4(0),s=sprite(C,mix(vec2(-2.55+.16*sin(T*.9),.30+.12*sin(T*1.3+1.)),vec2(fly,1.45+.040*fly*fly*-1.+.20*sin(fly*1.7)),ALONE),vec2(1.15,.92),vec4(188,98,60,48),.10*sin(T*.8)+ALONE*.16*cos(fly*1.7));K=K*(1.-s.a*.9)+vec4(s.rgb*(.95+.75*wet),s.a*.9);
  s=sprite(C,vec2(2.75+.10*sin(T*.7+2.),1.75+.16*sin(T*1.1)),vec2(1.2,1.53),vec4(192,14,48,61),.12*sin(T*.9+1.));K=K*(1.-s.a*.9)+vec4(s.rgb*(1.+.60*wet),s.a*.9);
  s=sprite(C,mix(vec2(-1.95+.12*sin(T*.6),-.82+.10*sin(T*1.2+3.)),rise+vec2(.10*sin(T*.9),.05*sin(T*1.3)),ALONE),vec2(.62,.95)*(1.+.25*ALONE),vec4(196,170,42,64),.07*sin(T)+ALONE*.06*sin(T*1.7));K=K*(1.-s.a*.9)+vec4(s.rgb*(.95+.75*wet),s.a*.9);
  if(wet<.5)c=c*(1.-K.a)+K.rgb;
  // He leans back a little as he spits
  float kick=SPIT>0.?exp(-SPIT*4.5)*sin(min(SPIT*9.,3.1416)):0.;kick-=CHARGE*(.42+.05*sin(T*31.));float blink=fract(T*.21+.35);vec2 me=vec2(.05*sin(T*.8),.95+.10*sin(T*1.5)+.10*kick),q=(P-me)/vec2(2.95,4.27*(1.+.05*kick));
  // An eye that shuts goes dark, down to a line
  float shut=smoothstep(.030,.012,abs(blink-.5));vec2 eye=vec2(q.x<-.01?-.235:.21,-.075),e=q-eye;
  s=ALONE*(1.-wet)>.5?vec4(0):sprite(q,vec2(0),vec2(1),vec4(12,12,159,230),.035*sin(T*.9)-.05*kick);s.rgb=mix(s.rgb,vec3(.012,.018,.060),shut*smoothstep(1.4,.95,length(e/vec2(.085,.075)))*smoothstep(.004,.020,abs(e.y)));c=c*(1.-s.a)+s.rgb*1.05;
  // In the water they lie over his mirror image, which is so large that it would hide them
  if(wet>.5)c=c*(1.-K.a)+K.rgb;
  // Before that he draws light into the black hole of his mouth, which glows the more he has
  if(CHARGE>.01){
    vec2 m=P-me-vec2(0.,-1.28);float m2=dot(m,m);c+=(vec3(.50,.85,1.)*exp(-m2*(16.-9.*CHARGE))*1.1+vec3(.62,.36,1.)*exp(-m2*2.4)*.5)*CHARGE*(.82+.18*sin(T*27.));
    for(int i=0;i<9;i++){float k=float(i),a=fract(T*(1.1+.5*hash(k))+hash(k+5.)),w=k*2.4+a*2.6;vec2 to=m-vec2(cos(w),sin(w)*.8)*1.9*(1.-a)*(1.-a);c+=mix(vec3(.45,.9,1.),vec3(1.,.72,.45),hash(k+4.))*exp(-dot(to,to)*(120.+160.*a))*smoothstep(0.,.35,a)*CHARGE*1.3;}
  }
  // Sparks from the black hole of his mouth
  if(SPIT>0.&&SPIT<1.4){
    vec2 m=P-me-vec2(0.,-1.28);c+=(vec3(.5,.8,1.)*exp(-dot(m,m)*14.)*.9+vec3(.6,.3,1.)*exp(-dot(m,m)*2.2)*.4)*exp(-SPIT*5.);
    for(int i=0;i<8;i++){float k=float(i),a=SPIT*(1.1+.9*hash(k)),b=(hash(k+9.)-.5)*5.;vec2 to=m-vec2(b*a,1.6*(hash(k+2.)-.25)*a-2.9*a*a);c+=mix(vec3(.45,.9,1.),vec3(1.,.55,.9),hash(k+4.))*exp(-dot(to,to)*150.)*smoothstep(.05,.25,a)*exp(-a*1.6)*1.4;}
  }
  if(wet>.5)c=c*vec3(.34,.50,.66)*exp(-deep_*.22)+vec3(.012,.035,.10)+vec3(.20,.62,.95)*max(glint,0.)*.16*exp(-P.x*P.x*.18-deep_*.5);
  c+=vec3(.42,.86,1.)*exp(-pow((p.y+d.y/max(-d.z,.1)*3.2-AIM.y-WATER)/.07,2.))*(.30+.75*exp(-P.x*P.x*.35));
  return c;
}
void main(){
  vec3 rd=normalize(vec3(vec2(px.x-VIEW.x,VIEW.y-px.y)/VIEW.z,-D));float t,t1,t2;vec2 p=onto(rd,0.,t);
  float by=t/(D*VIEW.z*VIEW.w)*1.1,d=frame(p,PANE),near=cube(GATEC+GATE*vec3(p,0.));
  float wave=sin(near*15.-T*10.)*exp(-max(near,0.)*2.1)*smoothstep(1.6,.2,near);
  // When he spits before an open door, the pane feels it too
  if(ALONE>.5&&SPIT>0.){float r=length(p-vec2(-.1,-.5));wave+=.9*sin(r*8.-SPIT*13.)*exp(-pow((r-SPIT*3.)*1.3,2.))*exp(-SPIT*1.1);}
  vec3 tone=mix(BLUE,VIOLET,smoothstep(-.9,.9,p.x/2.+p.y*.32));tone=mix(tone,PINK,smoothstep(.55,1.5,p.y*.42-p.x*.28)*.55);
  vec3 c=vec3(0);float alpha=0.,inside=smoothstep(by,-by,d);
  if(inside>0.){
    float e=max(-d,0.);
    // Slow light in the glass, over what is behind it
    float f=folds(p*vec2(.62,.34)+vec2(wave*.10,T*.05),T*1.5);
    c=night(p+vec2(wave*.10,wave*.07),rd*GATE)*1.12+tone*(.05+.04*f)+mix(tone,vec3(1.),.35)*(.34*exp(-e*3.6)+.30*exp(-e*17.));
    // What is behind it, the more out of focus the further away it is
    float blur=SPOT.z*clamp(.004+max(near,0.)*.007,.004,.016),lod=log2(max(blur*float(textureSize(SHAPE,0).x)/SPOT.z,1.));vec4 b=shape(px,lod)*.28;
    for(int i=0;i<6;i++){float a=float(i)*1.0472+.4;b+=shape(px+vec2(cos(a),sin(a))*blur*1.25,lod)*.12;}
    // It stands out against the place it comes from, and its light goes before it
    vec4 halo=shape(px,lod+2.6);c*=1.-.5*halo.a;
    c=c*(1.-.97*b.a)+(b.rgb*1.2+halo.rgb*.34+tone*b.a*.08);
    // The box and its liquid keep the light from the glass around them
    c*=1.-.55*exp(-max(near,0.)*7.);
    c+=mix(tone,vec3(.8,.94,1.),.6)*max(wave,0.)*.34;
    c+=vec3(.86,.92,1.)*FLASH*.5;c*=inside;alpha=inside*.86;
  }
  // Its edges, and those of the panes behind it
  float d1=frame(onto(rd,.20,t1),vec2(ECHO.x,PANE.y)),d2=frame(onto(rd,.46,t2),vec2(ECHO.y,PANE.y));
  float line=exp(-pow(d/(by*1.1+.004),2.)),echo=exp(-pow(d1/(by*1.3+.004),2.))*.55+exp(-pow(d2/(by*1.3+.004),2.))*.28,out_=max(d,0.);
  c+=mix(tone,vec3(1.),.72)*line*1.15+mix(tone,vec3(1.),.25)*echo*(1.-inside*.45);
  c+=tone*(exp(-out_*7.)*.30+exp(-out_*2.1)*.13)*smoothstep(1.15,.3,out_)*(1.-inside)*(1.+FLASH*2.);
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
    const wide = (late) => {
        const open = smooth(0.08 + late, 0.32 + late, seconds),
            shut = smooth(1.68 + late, 1.9 + late, seconds)
        return Math.max(0.006, open * (1 + 0.05 * Math.sin(Math.PI * open)) * (1 - shut))
    }
    // One movement from his mouth to the place of the box: soon fast, then slower and slower until it stands
    const gone = Math.min(1, Math.max(0, (seconds - LEAVES) / (BIRTH - LEAVES))),
        left = (1 - gone * (0.7 + 0.3 * gone)) ** 2.2
    return {
        /** The shares of its width the door and the two panes behind it have, and of its height */
        wide: [wide(0), wide(0.04), wide(0.08)],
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

/** Where a look through the middle of a door ends, as far behind it as the scene lies */
function aimOf(frame, middle) {
    const along = (from) => middle.reduce((sum, side, i) => sum + (side - (i === 2 ? EYE : 0)) * frame[from + i], 0)
    return [0, 3].map((from) => (along(from) / -along(6)) * 3.2)
}
/** A door that simply stands open, with nothing coming through */
export function openDoorAt({ yaw, pitch }) {
    const frame = upright({ yaw, pitch }),
        middle = [0, 0, 0],
        // Wider than for the box, because its conductor stands before it
        pane = [2.5, 2.15]
    return {
        door: { frame, middle, pane, aim: aimOf(frame, middle) },
        echo: [pane[0], pane[0]],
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
 *  from the box. The door gives way to it, down and inwards, as far as the box still fits through, and then gets smaller */
export function doorAt({ birth, pitch, tall, room }) {
    const behind = tall ? 2.5 : 2.6,
        frame = upright({ yaw: tall ? -0.34 : -0.62, pitch }),
        [right, up, out] = [0, 3, 6].map((from) => [...frame.slice(from, from + 3)]),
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
        aim = aimOf(frame, middle),
        // One bow from his mouth up, over and through the door to the place of the box
        bow = [
            put(aim[0] - shift[0], aim[1] - shift[1] - 0.33, -behind - 3.2),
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
        door: { frame, middle, aim, pane: [wide * birth.wide[0], high * birth.high] },
        echo: [wide * birth.wide[1], wide * birth.wide[2]],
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
    { view, size, door, echo, box, shape, crew, time, light, flash, hold, spit, charge = 0, alone = false },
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
    gl.uniform2fv(u.ECHO, echo)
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
        gl.uniform2fv(u.AIM, door.aim)
    }
    gl.enable(gl.BLEND)
    gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA)
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4)
}
