import { dashboardUrl } from "../dashboard-url.js"
import {
    BOX,
    FE,
    FEATURE_ART,
    FEATURE_MENU_HINT,
    featureDescription,
    featureDocs,
    featureExtraLinks,
    featurePath,
    featureTitle,
    homeDescription,
    homeHero,
    homeTitle,
} from "../features.js"

;(() => {
    const $ = (i) => document.getElementById(i),
        art = (k) => FEATURE_ART[k],
        R = "https://github.com/NeonTechSpace/NeonFlux",
        root = document.documentElement,
        nf = $("nf")
    try {
        history.scrollRestoration = "manual"
    } catch {}
    let homeY = 0
    const framed = window.__inline || window.self !== window.top
    if (!framed) root.classList.add("page")
    const ss = (a, b, x) => {
            x = Math.min(1, Math.max(0, (x - a) / (b - a)))
            return x * x * (3 - 2 * x)
        },
        store = {
            get() {
                try {
                    return localStorage.getItem("nf.motion")
                } catch {
                    return null
                }
            },
            set(v) {
                try {
                    localStorage.setItem("nf.motion", v)
                } catch {}
            },
        }
    let motion = store.get() ? store.get() === "on" : !matchMedia("(prefers-reduced-motion: reduce)").matches
    const desktop = () =>
        matchMedia(
            framed ? "(hover:hover) and (pointer:fine)" : "(hover:hover) and (pointer:fine) and (min-width:1024px)",
        ).matches
    const byK = Object.fromEntries(FE.map((f) => [f.k, f]))
    // The feature a page's address names, or null on the homepage
    const pageFeature = () => {
        const slug = /^\/features\/([^/]+)\/?$/.exec(location.pathname)?.[1]
        return FE.find((f) => f.d === slug)?.k ?? null
    }
    // Older links used #f-mod or #f-moderation style addresses
    const adoptOldLink = () => {
        const old = /^#f-(.+)$/.exec(location.hash)?.[1]
        const target = old ? (byK[old] ?? FE.find((f) => f.d === old)) : null
        if (target) history.replaceState(null, "", featurePath(target))
        else if (location.hash === "#home") history.replaceState(null, "", "/")
    }
    adoptOldLink()
    /* ---------- shared GLSL: multi-planar semi-liquid flux energy field ---------- */
    const NOISE = `float hash(vec3 p){p=fract(p*.3183099+.1);p*=17.;return fract(p.x*p.y*p.z*(p.x+p.y+p.z));}
float vn(vec3 x){vec3 i=floor(x),f=fract(x);f=f*f*(3.-2.*f);return mix(mix(mix(hash(i),hash(i+vec3(1,0,0)),f.x),mix(hash(i+vec3(0,1,0)),hash(i+vec3(1,1,0)),f.x),f.y),mix(mix(hash(i+vec3(0,0,1)),hash(i+vec3(1,0,1)),f.x),mix(hash(i+vec3(0,1,1)),hash(i+vec3(1,1,1)),f.x),f.y),f.z);}
float fluxH(vec2 p,float t,vec2 m,vec3 rp){vec2 q=p*1.45;q+=.48*vec2(sin(q.y*1.25+t*.18),cos(q.x*1.15-t*.15));q+=.26*vec2(sin(q.y*2.35-t*.14+q.x*.65),cos(q.x*2.15+t*.16-q.y*.55));vec2 d=p-m;q+=d*1.35*exp(-dot(d,d)*5.5);vec2 e=p-rp.xy;float r=length(e);q+=e/max(r,.001)*sin(r*24.-rp.z*13.)*exp(-rp.z*2.1)*exp(-r*1.9)*.22;vec2 w=q+.34*vec2(cos(q.y*1.9+t*.11),sin(q.x*1.8-t*.12));return sin(w.x*1.35+w.y*.65+t*.07)+.72*cos(w.y*1.55-w.x*.55-t*.06)+.38*sin(w.x*2.4+w.y*2.1);}
vec3 sky(vec2 p,float t,vec2 m,vec3 rp,vec2 fc,float base,float glow){float vig=1.-smoothstep(.18,1.65,length(p*vec2(.78,1.02)));vec3 c=mix(vec3(.018,.020,.048),vec3(.036,.040,.088),vig);vec2 pDeep=p*.56+vec2(1.9,0.);float hDeep=fluxH(pDeep,t*.45,vec2(9.),vec3(0.,0.,9.));float deepMass=smoothstep(-.35,.95,.5+.5*sin(hDeep*1.45));c+=mix(vec3(.028,.042,.12),vec3(.085,.036,.165),.5+.5*sin(pDeep.x*1.2-pDeep.y*1.4))*deepMass*.48*vig;vec2 pn=p;float eps=.042;float h0=fluxH(pn,t,m,rp),hx=fluxH(pn+vec2(eps,0.),t,m,rp),hy=fluxH(pn+vec2(0.,eps),t,m,rp);vec3 N=normalize(vec3((h0-hx)*3.8,(h0-hy)*3.8,1.));vec3 L1=normalize(vec3(-.48,.68,.55)),L2=normalize(vec3(.62,-.32,.71));float ndl1=max(dot(N,L1),0.),ndl2=max(dot(N,L2),0.);float spec=pow(max(dot(reflect(vec3(0,0,-1),N),L1),0.),20.),spec2=pow(max(dot(reflect(vec3(0,0,-1),N),L2),0.),14.);float crest=smoothstep(.18,.96,.5+.5*sin(h0*2.35)),valley=smoothstep(.0,.55,.5+.5*sin(h0*2.35)),filament=pow(clamp(1.-abs(sin(h0*1.95)),0.,1.),5.2);c*=mix(.72,1.06,valley);vec2 d=p-m;float pg=exp(-dot(d,d)*4.5);float flowMix=.5+.5*sin(pn.x*1.4-pn.y*1.1+h0*.8+t*.09);vec3 liquidBody=mix(vec3(.07,.11,.29),vec3(.17,.08,.32),flowMix);vec3 energyCol=mix(vec3(.36,.62,1.),vec3(.76,.44,1.),flowMix);vec3 roseTint=vec3(1.,.44,.78);float vis=clamp(base*6.2,.20,1.0);c+=liquidBody*(crest*.40+ndl1*.18)*vis;c+=energyCol*(filament*.30+ndl2*.09)*vis;c+=mix(energyCol,roseTint,.42)*(spec*.36+spec2*.14)*(vis+.35*pg);c+=mix(energyCol,roseTint,.35)*glow*pg*(.42+filament*.75+spec*.9);vec2 a1=p-vec2(.22,.38),a2=p-vec2(.72,.04);float lo=smoothstep(-.52,-.04,p.y);c+=L*lo*(vec3(.28,.40,1.)*.24*exp(-dot(a1,a1)*4.8)+vec3(.62,.26,1.)*.14*exp(-dot(a2,a2)*7.5));
#ifdef FAR
{vec2 pNear=p*1.18+vec2(-1.3,0.);float hNear=fluxH(pNear,t*.78,vec2(9.),vec3(0.,0.,9.));float wisp=pow(clamp(1.-abs(sin(hNear*1.75)),0.,1.),6.8);float bokeh=smoothstep(.84,.995,.5+.5*sin(pNear.x*5.2+hNear*1.6)*cos(pNear.y*4.8-hNear*1.4));c+=mix(vec3(.34,.58,1.),vec3(.88,.46,.98),.5+.5*sin(pNear.y*1.9+hNear))*(wisp*.10+bokeh*.07);}
#endif
return c+(hash(vec3(fc,1.))-.5)/170.;}`
    const VS = `#version 300 es
void main(){vec2 p=vec2((gl_VertexID<<1)&2,gl_VertexID&2);gl_Position=vec4(p*2.-1.,0,1);}`
    const HERO = `#version 300 es
precision highp float;uniform vec2 RS,M;uniform vec3 V,BC,LC,RP;uniform float T,WT,seal,scan,PA,bgT,smoke,chk,L,FL,OP,BS;uniform mat3 Q,QL;uniform float SHD;uniform vec4 TX,WB;uniform vec4 P[12];uniform float PI[12];uniform sampler2D W,A,E,C;out vec4 o;const float D=5.,B=2.4;
const vec2 AA8[8]=vec2[8](vec2(.0625,-.1875),vec2(-.0625,.1875),vec2(.3125,.0625),vec2(-.1875,-.3125),vec2(-.3125,.3125),vec2(-.4375,-.0625),vec2(.1875,.4375),vec2(.4375,-.4375));
${NOISE}
bool box(vec3 ro,vec3 rd,mat3 q,vec3 c,vec3 h,out float a,out float b,out vec3 na,out vec3 nb){vec3 O=(ro-c)*q,d=rd*q;d+=vec3(equal(d,vec3(0)))*1e-5;vec3 m=1./d,n=m*O,k=abs(m)*h,t1=-n-k,t2=-n+k;a=max(max(t1.x,t1.y),t1.z);b=min(min(t2.x,t2.y),t2.z);if(a>b||b<0.)return false;na=q*(-sign(d)*step(t1.yzx,t1.xyz)*step(t1.zxy,t1.xyz));nb=q*(sign(d)*step(t2.xyz,t2.yzx)*step(t2.xyz,t2.zxy));return true;}
bool boxTest(vec3 ro,vec3 rd,mat3 q,vec3 c,vec3 h){vec3 O=(ro-c)*q,d=rd*q;d+=vec3(equal(d,vec3(0)))*1e-5;vec3 m=1./d,n=m*O,k=abs(m)*h,t1=-n-k,t2=-n+k;float a=max(max(t1.x,t1.y),t1.z),b=min(min(t2.x,t2.y),t2.z);return a<=b&&b>=0.;}
float edge(vec3 p,vec3 c,mat3 q,vec3 h){vec3 d=h-abs((p-c)*q);float a=min(d.x,min(d.y,d.z)),b=max(d.x,max(d.y,d.z));return d.x+d.y+d.z-a-b;}
vec3 env(vec3 d){return mix(vec3(.025,.032,.12),vec3(.18,.11,.38),.5+.5*d.y)+vec3(.24,.30,.64)*pow(max(d.y,0.),5.);}
vec3 compWord(vec3 bg,vec2 uv,vec2 fcPos,float animT){vec2 bPad=vec2(max(96.,(WB.z-WB.x)*.28),44.);if(fcPos.x<WB.x-bPad.x||fcPos.x>WB.z+bPad.x||fcPos.y<WB.y-bPad.y||fcPos.y>WB.w+bPad.y)return bg;vec4 wd=textureLod(W,uv,0.);vec4 wBlur=textureLod(W,uv,3.5);float aSh=textureLod(W,uv+vec2(-1.6/RS.x,5.2/RS.y),0.).a;vec2 wUV=clamp((fcPos-WB.xy)/max(WB.zw-WB.xy,vec2(1.)),0.,1.);bg*=1.-aSh*(1.-wd.a)*.56;float fluxBloom=clamp(wBlur.g-wBlur.r,0.,1.);vec3 auraCol=mix(vec3(.30,.58,1.),vec3(.88,.40,.98),.5+.5*sin(wUV.x*3.6-animT*.55));bg+=auraCol*fluxBloom*(1.-wd.a)*.44;vec2 wbMid=vec2((WB.x+WB.z)*.5,WB.y-4.),wbRad=max((WB.zw-WB.xy)*vec2(.58,.22),vec2(24.,8.));vec2 dp=(fcPos-wbMid)/wbRad;float d2=dot(dp,dp);float pool=exp(-d2*1.7)*(1.-smoothstep(.55,1.35,d2));bg+=mix(vec3(.18,.30,.72),vec3(.56,.26,.82),smoothstep(.36,.82,wUV.x))*pool*(1.-wd.a)*.20;if(wd.a<=.002)return bg;float aUp=textureLod(W,uv+vec2(0.,2.2/RS.y),0.).a;float aLt=textureLod(W,uv-vec2(2.0/RS.x,0.),0.).a;float isFlux=clamp((wd.g-wd.r)/max(wd.a,1e-4),0.,1.);float topRim=clamp(1.-aUp,0.,1.),leftRim=clamp(1.-aLt,0.,1.);float yShade=smoothstep(0.,.86,wUV.y);vec3 neonCol=mix(vec3(.56,.62,.80),vec3(.98,.99,1.),yShade);neonCol+=vec3(.14,.20,.44)*(1.-smoothstep(0.,.45,wUV.y));float sweep=pow(clamp(1.-abs(sin(wUV.x*2.4-wUV.y*.85-animT*.42)),0.,1.),12.);neonCol+=vec3(.88,.94,1.)*sweep*.42;neonCol+=vec3(1.)*(topRim*.44+leftRim*.18);vec3 wordCol=neonCol;if(isFlux>.01){vec2 fp=vec2(wUV.x*3.2-animT*.16,wUV.y*1.55);float fh=fluxH(fp,animT*1.1,vec2(9.),vec3(0.,0.,9.)),fhx=fluxH(fp+vec2(.065,0.),animT*1.1,vec2(9.),vec3(0.,0.,9.)),fhy=fluxH(fp+vec2(0.,.065),animT*1.1,vec2(9.),vec3(0.,0.,9.));vec3 fN=normalize(vec3((fh-fhx)*3.5,(fh-fhy)*3.5,1.));float fSpec=pow(max(dot(reflect(vec3(0,0,-1),fN),normalize(vec3(-.38,.72,.58))),0.),14.);float fFil=pow(clamp(1.-abs(sin(fh*2.15)),0.,1.),2.6);float cMix=clamp((wUV.x-.42)*1.85+.18*sin(fh*1.4+animT*.5),0.,1.);vec3 fBase=mix(vec3(.24,.54,1.),vec3(.68,.36,1.),smoothstep(0.,.65,cMix));fBase=mix(fBase,vec3(1.,.42,.78),smoothstep(.45,1.,cMix));vec3 fluxCol=fBase*mix(.76,1.10,yShade)+mix(vec3(.52,.82,1.),vec3(1.,.58,.88),cMix)*fFil*.56+vec3(.98,.96,1.)*fSpec*.72;fluxCol+=vec3(.90,.95,1.)*(topRim*.58+leftRim*.26);wordCol=mix(neonCol,fluxCol,isFlux);}return mix(bg,wordCol,wd.a);}
vec3 drawP(vec3 col,vec3 ro,vec3 rd,float tLo,float tHi,bool hit,float a,float opq){for(int i=0;i<12;i++){if(P[i].w<=0.)continue;float t=(P[i].z-ro.z)/rd.z;if(t<tLo||t>=tHi)continue;vec3 w=ro+rd*t;vec2 u=(w.xy-P[i].xy)/P[i].w*.5+.5;if(u.x<0.||u.y<0.||u.x>1.||u.y>1.)continue;float id=PI[i];vec2 cell=vec2(mod(id,4.),2.-floor(id/4.));float gp=D/max(D-P[i].z,.5);vec4 s=textureLod(A,(u*.9375+.03125+cell)/vec2(4,3),max(0.,log2(240./max(1.,2.*P[i].w*V.z*gp))-.7))*PA;float outT=smoothstep(.55,1.2,P[i].z);float zDepth=smoothstep(-.65,.38,P[i].z);float dep=mix(mix(.64,1.03,zDepth)*(P[i].z>1.?mix(.82,1.,smoothstep(1.5,1.88,P[i].z)):1.),1.,outT);s.rgb*=dep;s.rgb=mix(s.rgb,vec3(.16,.20,.48)*s.a,(1.-zDepth)*.20*(1.-outT));float lowBounce=(1.-smoothstep(-.85,.15,P[i].y))*(1.-outT);s.rgb+=vec3(.30,.46,.92)*lowBounce*s.a*.12;if(chk>.001&&(!hit||t>=a)){float scg=exp(-abs(P[i].y-scan)*12.)*chk;s.rgb+=vec3(.32,.52,.98)*scg*s.a*.45;}if(hit&&t>=a)s*=1.-opq;col=col*(1.-s.a)+s.rgb;}return col;}
vec3 shadeLid(vec3 col,vec3 ro,vec3 rd,vec3 Lv,float a2,vec3 na2,vec3 LH,float ch2){vec3 PL=ro+rd*a2;float lw2=2.0/V.z/max(-dot(rd,na2),.16);float ndv2=max(-dot(rd,na2),0.),F2=.05+.75*pow(1.-ndv2,4.);vec3 rf2=reflect(rd,na2),ec2=mix(vec3(.52,.72,1.),vec3(.78,.56,1.),clamp(PL.y*.5+.5,0.,1.))*(1.-.22*OP);float eL=edge(PL,LC,QL,LH);vec3 lidCol=mix(col,env(rf2),F2*.72);lidCol+=vec3(.82,.88,1.)*pow(max(dot(rf2,Lv),0.),72.)*.9;lidCol+=ec2*((1.-smoothstep(0.,lw2,eL))*1.15+.2*exp(-eL*26.));return mix(col,lidCol,ch2);}
vec3 shadeSample(vec2 fcS,vec3 col,vec3 sk,vec3 UH,vec3 BH,vec3 LH,vec3 c,vec3 hs,float cy,bool closed,float fadeBox,float fadeLid,vec3 Lv){
vec2 sp=(fcS-V.xy)/V.z;vec3 ro=vec3(0,0,D),rd=normalize(vec3(sp,-D));
float a=0.,b=0.,a2=0.,b2=0.;vec3 na=vec3(0),nb=vec3(0),na2=vec3(0),nb2=vec3(0);
bool h=false,h2=false;
if(closed){h=box(ro,rd,Q,vec3(0),UH,a,b,na,nb);}else{h=box(ro,rd,Q,BC,BH,a,b,na,nb);if(OP<.985)h2=box(ro,rd,QL,LC,LH,a2,b2,na2,nb2);}
float ch1=h?1.:0.,ch2=h2?fadeLid:0.;
vec3 c0=col;
float opq=0.,burn=0.,lw=2.0/V.z;
bool lidBehindBack=h&&h2&&a2>=b;
bool lidInChamber=h&&h2&&a2>=a&&a2<b;
bool lidInFront=h&&h2&&a2<a;
if(lidBehindBack){
  if(PA>.001)col=drawP(col,ro,rd,a2,999.,h,a,opq);
  col=shadeLid(col,ro,rd,Lv,a2,na2,LH,ch2);
  if(PA>.001)col=drawP(col,ro,rd,b,a2,h,a,opq);
  c0=col;
}
if(h){
  lw=2.0/V.z/max(-dot(rd,na),.16);
  vec3 P0=ro+rd*a,X=ro+rd*b;
  vec3 l0=(P0-c)*Q,lx=(X-c)*Q;
  float invS=1./max(BS,.01);
  vec3 cube=vec3(l0.x,l0.y+cy,l0.z)*invS,cx=vec3(lx.x,lx.y+cy,lx.z)*invS;
  vec3 nfl=na*Q,nbl=nb*Q;
  bool openTop=!closed&&nfl.y>.5;
  float nv=vn(cube*2.4+1.)*.6+vn(cube*6.)*.4,th=seal*1.3-.15;
  opq=openTop?0.:(1.-smoothstep(th-.015,th+.015,nv));
  if(seal>.001&&seal<.999&&!openTop)burn=exp(-abs(nv-th)*50.);
  vec3 rBg=openTop?rd:normalize(mix(rd,refract(rd,na,1./1.06),.45));
  vec3 sh=X+rBg*((-B-X.z)/min(rBg.z,-.05));
  vec2 px=V.xy+V.z*sh.xy*D/(D+B);
  vec3 bgThru=compWord(sk,px/RS,px,WT);
  vec3 roomTint=mix(vec3(.022,.026,.078),vec3(.062,.054,.155),clamp(cx.y*.5+.5,0.,1.));
  vec3 wallCol=mix(bgThru*.68,roomTint,.56);
  if(nbl.y<-.5){
    vec2 fxz=lx.xz*invS;
    float rad2=dot(fxz,fxz);
    float e=.055;
    float fh0=fluxH(fxz*1.75,T*1.15,vec2(9.),vec3(0.,0.,9.));
    float fhx=fluxH((fxz+vec2(e,0.))*1.75,T*1.15,vec2(9.),vec3(0.,0.,9.));
    float fhy=fluxH((fxz+vec2(0.,e))*1.75,T*1.15,vec2(9.),vec3(0.,0.,9.));
    vec3 fN=normalize(vec3((fh0-fhx)*3.2,(fh0-fhy)*3.2,1.));
    float fSpec=pow(max(dot(reflect(vec3(0,0,-1),fN),normalize(vec3(-.42,.62,.68))),0.),20.);
    float fFil=pow(clamp(1.-abs(sin(fh0*2.1)),0.,1.),3.4);
    float fMix=.5+.5*sin(fxz.x*2.2-fxz.y*1.9+fh0+T*.38);
    vec3 poolCol=mix(vec3(.06,.11,.30),vec3(.25,.12,.48),fMix);
    vec3 fluxGlow=mix(vec3(.42,.72,1.),vec3(.92,.46,1.),fMix);
    float fCalm=1.-.34*chk;
    vec3 floorCol=poolCol+fluxGlow*(.32*exp(-rad2*1.2)+.52*fFil)*fCalm+vec3(.94,.88,1.)*fSpec*.58*fCalm;
    float rimD=max(abs(fxz.x),abs(fxz.y));
    floorCol+=mix(vec3(.50,.78,1.),vec3(1.,.50,.82),fMix)*smoothstep(.72,1.,rimD)*.46*fCalm;
    wallCol=mix(bgThru*.22,floorCol,.94);
  } else {
    float coreWash=exp(-dot(cx.xy,cx.xy)*1.35);
    wallCol+=mix(vec3(.16,.26,.72),vec3(.38,.18,.70),clamp(cx.y*.5+.5,0.,1.))*coreWash*.24;
    float ao=smoothstep(0.,.30,edge(X,c,Q,hs));
    wallCol*=mix(.56,1.,ao);
    vec3 camL=normalize((ro-c)*Q);
    bool mainBack=abs(camL.z)>=abs(camL.x)?(nbl.z*(-sign(camL.z))>.5):(nbl.x*(-sign(camL.x))>.5);
    float backGain=smoothstep(.02,.15,abs(abs(camL.z)-abs(camL.x)));
    float upBounce=exp(-(cx.y+1.)*2.2);
    wallCol+=mix(vec3(.24,.46,.98),vec3(.68,.28,.90),.5+.5*sin(cx.x*2.2+T*.4))*upBounce*.26*(1.-.55*chk*float(mainBack));
    float waveY=-.74+.045*sin(cx.x*4.4+cx.z*4.4+T*1.35)+.02*cos(cx.x*8.-T*.9);
    float subLiquid=1.-smoothstep(waveY-.22,waveY+.12,cx.y);
    float meniscusLine=exp(-abs(cx.y-waveY)*24.);
    vec3 menCol=mix(vec3(.40,.70,1.),vec3(.88,.44,.96),.5+.5*sin(cx.x*2.6+T*.5));
    wallCol+=menCol*(subLiquid*.24+meniscusLine*.46)*(1.-.6*chk*float(mainBack));
    if(chk>.001&&mainBack&&abs(nbl.y)<.5){
      vec3 ab=abs(nbl);
      vec2 fu=ab.z>.5?vec2(-cx.x*sign(nbl.z),cx.y):vec2(cx.z*sign(nbl.x),cx.y);
      vec2 cu=fu*.5+.5;
      float padMask=smoothstep(.02,.055,min(min(cu.x,1.-cu.x),min(fu.y*.5+.5,.97-(fu.y*.5+.5))));
      float cd=textureLod(C,cu,max(0.,log2(1024./(2.*V.z))-.5)).a;
      float cg=chk*backGain;
      wallCol=mix(wallCol,wallCol*.26,cg*.82);
      wallCol+=vec3(.74,.92,1.)*cd*cg*padMask*.92;
    }
  }
  float e2=edge(X,c,Q,hs);
  wallCol+=vec3(.38,.48,.88)*((1.-smoothstep(0.,lw*1.2,e2))*.22+.06*exp(-e2*18.))*(1.-.22*OP);
  vec3 midP=(ro+rd*((a+b)*.5)-c)*invS;
  wallCol+=mix(vec3(.22,.34,.92),vec3(.46,.24,.88),.45)*exp(-dot(midP,midP)*1.65)*(.16+.35*FL)*(1.-opq);
  if(smoke>.001){
    vec3 fr=mix(vec3(.05,.045,.18),vec3(.13,.10,.38),clamp(P0.y*.5+.5,0.,1.))+vec3(.07,.06,.22)*vn(cube*2.2+vec3(0,T*.12,0));
    wallCol=mix(wallCol,fr,smoke*.88);
  }
  vec3 O2=(ro-c)*Q,d2=rd*Q;
  float ts=(scan*BS-cy-O2.y)/d2.y;
  if(abs(scan)<1.5&&ts>a&&ts<b){
    vec3 sp3=(ro+rd*ts-c)*Q*invS;
    float sEdge=max(abs(sp3.x),abs(sp3.z));
    wallCol+=vec3(.32,.56,1.)*(.12+.24*smoothstep(.65,1.,sEdge));
  }
  if(abs(scan)<1.5){wallCol+=vec3(.42,.66,1.)*exp(-abs(cx.y-scan)*48.)*.38;}
  col=mix(c0,wallCol,ch1*fadeBox);
}
if(lidInChamber){
  if(PA>.001)col=drawP(col,ro,rd,a2,999.,h,a,opq);
  col=shadeLid(col,ro,rd,Lv,a2,na2,LH,ch2);
  if(PA>.001)col=drawP(col,ro,rd,a,a2,h,a,opq);
} else if(h){
  if(PA>.001)col=drawP(col,ro,rd,a,lidBehindBack?b:999.,h,a,opq);
} else if(h2){
  if(PA>.001)col=drawP(col,ro,rd,a2,999.,false,0.,0.);
  col=shadeLid(col,ro,rd,Lv,a2,na2,LH,ch2);
  if(PA>.001)col=drawP(col,ro,rd,0.,a2,false,0.,0.);
} else {
  if(PA>.001)col=drawP(col,ro,rd,0.,999.,false,0.,0.);
}
if(h){
  vec3 P0=ro+rd*a,l0=(P0-c)*Q,cube=vec3(l0.x,l0.y+cy,l0.z)/max(BS,.01),nfl=na*Q;
  bool openTop=!closed&&nfl.y>.5;
  vec3 frontCol=col;
  if(!openTop){
    float ndv=max(-dot(rd,na),0.);
    float F=.04+.78*pow(1.-ndv,4.2);
    vec3 rf=reflect(rd,na);
    float e1=edge(P0,c,Q,hs);
    vec3 ec=mix(vec3(.52,.72,1.),vec3(.78,.56,1.),clamp(P0.y*.5+.5,0.,1.))*(1.-.22*OP);
    frontCol=mix(frontCol,env(rf),F*.68);
    float rim=pow(1.-ndv,2.8);
    frontCol+=rim*mix(vec3(.58,.40,1.),vec3(.52,.68,1.),smoothstep(-.4,.6,na.y))*.34*(1.-opq);
    frontCol+=vec3(.82,.88,1.)*pow(max(dot(rf,Lv),0.),78.)*1.05;
    frontCol+=ec*((1.-smoothstep(0.,lw,e1))*1.2+.24*exp(-e1*26.));
    if(closed&&abs(nfl.y)<.5){frontCol+=ec*exp(-abs(cube.y-.45)*95.)*.34*(1.-opq)*(1.-chk);}
    if(abs(scan)<2.){frontCol+=vec3(.55,.76,1.)*exp(-abs(cube.y-scan)*44.)*.62;}
    vec3 m=vec3(.022,.025,.084)+.006*vn(l0*vec3(1.4,80.,1.4)+nfl*3.);
    m+=vec3(.22,.28,.75)*pow(.5+.5*sin(cube.x*1.4+cube.y*.9-T*.5),22.)*.34;
    m+=vec3(.34,.40,.92)*pow(max(dot(rf,Lv),0.),18.)*.65;
    m+=vec3(.40,.32,.95)*pow(1.-ndv,3.)*.52;
    {vec3 ab=abs(nfl);vec2 fu=ab.z>.5?vec2(cube.x*sign(nfl.z),cube.y):ab.x>.5?vec2(-cube.z*sign(nfl.x),cube.y):vec2(cube.x,-cube.z*sign(nfl.y));vec2 uv=fu*.5+.5;float lod=max(0.,log2(1024./max(1.,2.*V.z*max(ndv,.25)))-.4);float e=smoothstep(.3,.7,textureLod(E,uv,lod).a),e3=textureLod(E,uv+vec2(.006,-.007),lod).a;m*=1.-.7*e3*(1.-e);m=mix(m,vec3(.84,.90,1.),e);}
    m+=ec*((1.-smoothstep(0.,lw,e1))*.85+.14*exp(-e1*28.));
    if(closed&&abs(nfl.y)<.5){float seamPulse=.55+.45*sin(cube.x*2.4+cube.z*2.4-T*1.6);m+=mix(vec3(.46,.72,1.),vec3(1.,.48,.82),seamPulse)*exp(-abs(cube.y-.45)*82.)*.48;}
    frontCol=mix(frontCol,m,opq);
    frontCol+=mix(vec3(.45,.66,1.),vec3(1.,.48,.75),clamp(cube.y*.5+.5,0.,1.))*burn*1.2;
  } else {
    float e1=edge(P0,c,Q,hs);
    vec3 ec=mix(vec3(.52,.72,1.),vec3(.78,.56,1.),clamp(P0.y*.5+.5,0.,1.))*(1.-.22*OP);
    frontCol+=ec*((1.-smoothstep(0.,lw*1.2,e1))*1.1+.18*exp(-e1*24.));
  }
  col=mix(col,frontCol,ch1*fadeBox);
  if(lidInFront){
    if(PA>.001)col=drawP(col,ro,rd,a2,a,h,a,opq);
    col=shadeLid(col,ro,rd,Lv,a2,na2,LH,ch2);
    if(PA>.001)col=drawP(col,ro,rd,0.,a2,h,a,opq);
  } else {
    if(PA>.001)col=drawP(col,ro,rd,0.,a,h,a,opq);
  }
}
return col;
}
void main(){vec2 fc=gl_FragCoord.xy,p0=(fc-.5*RS)/min(RS.x,RS.y),sp=(fc-V.xy)/V.z;vec3 ro=vec3(0,0,D),rd=normalize(vec3(sp,-D));vec2 sq=max(TX.xy-fc,fc-TX.zw);float tq=smoothstep(0.,.3*RS.y,length(max(sq,vec2(0.))));vec3 sk=sky(p0,bgT,M,RP,fc,.09*tq,.2*tq);vec3 col=compWord(sk,fc/RS,fc,WT);
vec3 UH=vec3(1.,1.,1.)*BS,BH=vec3(1.,.725,1.)*BS,LH=vec3(1.,.275,1.)*BS;
bool closed=OP<.005;
vec3 c=closed?vec3(0):BC,hs=closed?UH:BH;float cy=closed?0.:-.275*BS;
float fadeBox=mix(1.,.58,smoothstep(.45,1.,OP));
float fadeLid=1.-smoothstep(.62,.96,OP);
{vec2 baseP=vec2(c.x,c.y-hs.y*1.22)*D/max(D-c.z,1.5);vec2 so=sp-baseP;float rad=so.x*so.x*(.85+OP*.62)+so.y*so.y*(11.5+OP*6.5);float coreShd=exp(-rad*2.2);col*=1.-(.74*SHD*exp(-rad)+.22*SHD*coreShd);float ripple=fluxH(so*2.8,T*.9,vec2(9.),vec3(0.,0.,9.));float poolPresence=mix(.38,1.,OP)*SHD;float poolGlow=exp(-rad*1.55)*poolPresence*(.20+.11*sin(ripple*2.2));float meniscusRing=exp(-abs(sqrt(max(rad,1e-4))-.94-.03*sin(ripple*2.))*13.)*poolPresence*.30;vec3 poolTint=mix(vec3(.42,.66,1.),vec3(.88,.48,1.),.5+.5*sin(so.x*2.4+T*.5));col+=poolTint*(poolGlow+meniscusRing);col+=vec3(.24,.30,.82)*(.14*SHD+.55*FL)*exp(-dot(sp,sp)*.22);}
vec3 Lv=normalize(vec3(-.52,.82,.58));
float pxW=1.6*D/max(V.z,1.);
bool nearBox=boxTest(ro,rd,Q,c,hs+vec3(pxW));
bool nearLid=!closed&&OP<.985&&boxTest(ro,rd,QL,LC,LH+vec3(pxW));
bool needAA=nearLid;
if(nearBox&&!needAA){
  if(!boxTest(ro,rd,Q,c,max(hs-vec3(pxW),vec3(0.)))){needAA=true;}
  else{
    float a0=0.,b0=0.;vec3 na0=vec3(0),nb0=vec3(0);
    if(box(ro,rd,Q,c,hs,a0,b0,na0,nb0)){
      vec3 P0=ro+rd*a0,X0=ro+rd*b0;
      float lw0=2.0/V.z/max(-dot(rd,na0),.16);
      vec3 l0=(P0-c)*Q,nfl0=na0*Q;
      float cy0=(l0.y+cy)/max(BS,.01);
      if(edge(P0,c,Q,hs)<lw0*3.2||edge(X0,c,Q,hs)<lw0*2.6||(closed&&abs(nfl0.y)<.5&&abs(cy0-.45)<.045))needAA=true;
    }
  }
}
if(needAA){
  vec3 acc=vec3(0);
  for(int k=0;k<8;k++)acc+=shadeSample(fc+AA8[k],col,sk,UH,BH,LH,c,hs,cy,closed,fadeBox,fadeLid,Lv);
  col=acc*.125;
}else{
  col=shadeSample(fc,col,sk,UH,BH,LH,c,hs,cy,closed,fadeBox,fadeLid,Lv);
}
o=vec4(col,1);}`
    const BGF = `#version 300 es
precision highp float;uniform vec2 RS,M;uniform vec3 RP;uniform float T,L;out vec4 o;
#define FAR
${NOISE}
void main(){vec2 fc=gl_FragCoord.xy,p=(fc-.5*RS)/min(RS.x,RS.y);o=vec4(sky(p,T,M,RP,fc,.038,.18),1);}`
    function prog(gl, fs) {
        const mk = (t, s) => {
            const x = gl.createShader(t)
            gl.shaderSource(x, s)
            gl.compileShader(x)
            if (!gl.getShaderParameter(x, gl.COMPILE_STATUS)) throw Error(gl.getShaderInfoLog(x))
            return x
        }
        const p = gl.createProgram()
        gl.attachShader(p, mk(gl.VERTEX_SHADER, VS))
        gl.attachShader(p, mk(gl.FRAGMENT_SHADER, fs))
        gl.linkProgram(p)
        if (!gl.getProgramParameter(p, gl.LINK_STATUS)) throw Error(gl.getProgramInfoLog(p))
        gl.useProgram(p)
        gl.bindVertexArray(gl.createVertexArray())
        const u = {}
        for (let i = 0, n = gl.getProgramParameter(p, gl.ACTIVE_UNIFORMS); i < n; i++) {
            const info = gl.getActiveUniform(p, i)
            const a = info.name.replace("[0]", "")
            u[a] = gl.getUniformLocation(p, info.name)
        }
        return u
    }
    function tex(gl, unit, src, mip) {
        const t = gl.createTexture()
        gl.activeTexture(gl.TEXTURE0 + unit)
        gl.bindTexture(gl.TEXTURE_2D, t)
        gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, true)
        gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, true)
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, src)
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE)
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE)
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, mip ? gl.LINEAR_MIPMAP_LINEAR : gl.LINEAR)
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR)
        if (mip) gl.generateMipmap(gl.TEXTURE_2D)
        return t
    }
    /* ---------- hero ---------- */
    const CL = [
        [homeHero.claim, homeHero.sub],
        [
            "This one lets you look inside",
            "Every server tool in one box. Welcomes, safety, roles, tickets, events, voice rooms and more",
        ],
        [
            "So you can check how it all works",
            "One calm setup for moderation, automod, privacy controls and backups, all open for verification",
        ],
        ["So pop the lid", "Set up in a simple dashboard or chat, no code. Free to run your own copy"],
        [
            "You can look, but this one's private",
            "It runs for one community. Join its server, or ask for permission to manage it",
        ],
    ]
    let NA = false,
        knock = 0,
        knocks = 0
    const KN = [
        "Nobody's letting you in by knocking",
        "Still private",
        "It really is just for its own server",
        "You've got persistence. Maybe run your own?",
    ]
    const vHome = $("v-home"),
        hasHome = !!vHome,
        homeOn = () => !!vHome?.classList.contains("on")
    const stick = $("stick"),
        canvas = $("gl"),
        claim = $("claim"),
        sub = $("sub"),
        ticks = $("ticks") ? [...$("ticks").children] : [],
        hits = $("hits")
    let pinTop = 0,
        restTop = 0,
        pinStep = 0
    const stickMetrics = { left: 0, width: 0, height: 0 },
        bgMetrics = { left: 0, topDoc: 0, width: 0, height: 0 },
        endMetrics = { left: 0, topDoc: 0, width: 0, height: 0 }
    function measureLayout() {
        const y = scrollY
        if (hasHome) {
            const pinRect = $("pin").getBoundingClientRect(),
                restRect = $("rest").getBoundingClientRect(),
                stRect = stick.getBoundingClientRect(),
                endRect = $("end").getBoundingClientRect()
            pinTop = pinRect.top + y
            restTop = restRect.top + y
            stickMetrics.left = stRect.left
            stickMetrics.width = stRect.width
            stickMetrics.height = stRect.height
            const travel = restTop - pinTop - stickMetrics.height
            pinStep = travel > 0 ? travel / 3 : stickMetrics.height
            endMetrics.left = endRect.left
            endMetrics.topDoc = endRect.top + y
            endMetrics.width = endRect.width
            endMetrics.height = endRect.height
        }
        if (root.classList.contains("page")) {
            bgMetrics.left = 0
            bgMetrics.topDoc = 0
            bgMetrics.width = innerWidth
            bgMetrics.height = innerHeight
        } else {
            const bgRect = $("bg").getBoundingClientRect()
            bgMetrics.left = bgRect.left
            bgMetrics.topDoc = bgRect.top + y
            bgMetrics.width = bgRect.width
            bgMetrics.height = bgRect.height
        }
    }
    const stickViewTop = (y = scrollY) =>
        root.classList.contains("page")
            ? Math.min(restTop - stickMetrics.height - y, Math.max(0, pinTop - y))
            : pinTop - y
    let act = -1
    if (hasHome) {
        claim.innerHTML = CL.map(
            (c, i) =>
                `<p class="${i === 4 ? "na4" : ""}">${c[0]
                    .split(" ")
                    .map((w, k) => `<span class="w"><i style="--k:${k}">${w}</i></span>`)
                    .join(" ")}</p>`,
        ).join("")
        sub.innerHTML = CL.map((c, i) => `<p class="${i === 4 ? "na4" : ""}">${c[1]}</p>`).join("")
    }
    const HINT = [
        "Scroll to unbox it",
        "Keep scrolling to look closer",
        "One more scroll to pop the lid",
        "Tap any tool, or scroll to see a week in action",
    ]
    function setAct(n) {
        if (!hasHome || n === act) return
        act = n
        ;[claim, sub].forEach((b) => [...b.children].forEach((c, i) => c.classList.toggle("on", i === n)))
        ticks.forEach((b, i) => {
            b.classList.toggle("done", i <= n)
            b.classList.toggle("now", i === n)
            if (i === n) b.setAttribute("aria-current", "step")
            else b.removeAttribute("aria-current")
        })
        if (n < 4) $("hint").textContent = HINT[n]
        if (G && G.r && G.r.width < 1024) {
            const sb = document.querySelector(".h-say")?.getBoundingClientRect().bottom
            if (sb != null && Math.abs(sb - (G.sayB ?? sb)) > 2) size()
        }
    }
    const STOP = [0.05, 0.33, 0.56, 1]
    let idx = 0,
        bgDirty = true,
        lastY = 0
    let p = 0.05,
        tp = 0.05,
        autoT = null,
        visible = true,
        pm = [0, 0],
        pmT = [0, 0],
        rp = [0, 0, 9],
        T = 0
    let hitArtRequested = false
    const hitImgs = []
    const hitReady = BOX.map(() => false)
    if (hasHome) {
        BOX.forEach((f, i) => {
            const b = document.createElement("button")
            b.className = "hit"
            b.innerHTML = `<img class="hit-art" alt="" decoding="async" aria-hidden="true"><span>${f.n}</span>`
            b.dataset.i = i
            b.addEventListener("click", () => go(featurePath(f)))
            hits.append(b)
            hitImgs.push([b.querySelector(".hit-art"), art(f.k)])
        })
    }
    const hb = hits ? [...hits.children] : []
    const ensureHitArt = () => {
        if (hitArtRequested) return
        hitArtRequested = true
        hitImgs.forEach(([img, src], i) => {
            const finish = () => {
                if (img.naturalWidth > 0) hitReady[i] = true
            }
            const readyAfterLoad = () => {
                if (img.decode) img.decode().then(finish, finish)
                else finish()
            }
            img.addEventListener("load", readyAfterLoad, { once: true })
            img.src = src
            if (img.complete && img.naturalWidth > 0) readyAfterLoad()
        })
    }
    ticks.forEach((b, i) =>
        b.addEventListener("click", () => {
            autoT = null
            jump(i)
        }),
    )
    let heroTarget = 0,
        heroTargetUntil = 0
    function jump(i) {
        const clamped = Math.max(0, Math.min(3, i))
        idx = clamped
        tp = STOP[clamped]
        heroTarget = clamped
        heroTargetUntil = performance.now() + (motion ? 900 : 120)
        if (!motion) p = tp
        setAct(NA ? 4 : idx)
        if (root.classList.contains("page"))
            window.scrollTo({
                top: pinTop + clamped * (pinStep || stickMetrics.height || stick.offsetHeight),
                behavior: motion ? "smooth" : "auto",
            })
    }
    let G = null
    const WALL_ROWS = [
        ["Setup", "Clean web dashboard or chat, no code"],
        ["Safety", "Spam, raid and scam guards, test first"],
        ["Moderation", "Every case logged, appeals built in"],
        ["Community", "Welcomes, roles, tickets, events, voice"],
        ["Privacy", "Counts-only stats, members manage data"],
        ["Backups", "Full server snapshots sent privately"],
    ]
    const WALL_MOMENTS = [
        "14:02  Welcome checklist sent to @Maya",
        "14:05  Scam link caught before chat saw it",
        '14:08  Role "Artist" picked by @Leo',
        "14:11  Personal data export sent to @Sam",
    ]
    function initGL() {
        if (!canvas) return
        const gl = canvas.getContext("webgl2", {
            antialias: false,
            alpha: false,
            powerPreference: "high-performance",
        })
        if (!gl) throw Error("no webgl2")
        const u = prog(gl, HERO)
        G = {
            gl,
            u,
            scale: 1,
            wc: document.createElement("canvas"),
            ec: document.createElement("canvas"),
            pBuf: new Float32Array(48),
            piBuf: new Float32Array(12),
        }
        const ec = G.ec
        ec.width = 1024
        ec.height = 1024
        const x = ec.getContext("2d")
        x.font = "800 200px Bricolage, sans-serif"
        x.textAlign = "center"
        x.textBaseline = "middle"
        x.fillStyle = "#fff"
        x.fillText("trust me", 512, 512)
        tex(gl, 2, ec, true)
        const cc = document.createElement("canvas")
        cc.width = 1024
        cc.height = 1024
        const cx = cc.getContext("2d")
        cx.textBaseline = "top"
        cx.fillStyle = "#fff"
        cx.font = "800 38px Bricolage, sans-serif"
        cx.fillText("INSIDE NEONFLUX", 76, 114)
        cx.fillRect(76, 166, 872, 2.5)
        WALL_ROWS.forEach(([k, v], i) => {
            const y = 196 + i * 62
            cx.font = "700 28px Atkinson, sans-serif"
            cx.fillText(k, 76, y)
            cx.font = "400 27px Atkinson, sans-serif"
            cx.fillText(v, 268, y + 1)
        })
        cx.fillRect(76, 586, 872, 2)
        cx.globalAlpha = 0.85
        cx.font = "700 24px 'JetBrains Mono', monospace"
        cx.fillText("QUIETLY RUNNING", 76, 612)
        cx.font = "500 24px 'JetBrains Mono', monospace"
        WALL_MOMENTS.forEach((line, i) => cx.fillText(line, 76, 656 + i * 44))
        cx.fillRect(76, 846, 872, 2)
        cx.globalAlpha = 0.72
        cx.font = "600 24px 'JetBrains Mono', monospace"
        cx.fillText("Open source · Every line readable on GitHub", 76, 870)
        cx.globalAlpha = 1
        tex(gl, 3, cc, true)
        gl.uniform1i(u.C, 3)
        gl.uniform1i(u.W, 0)
        gl.uniform1i(u.A, 1)
        gl.uniform1i(u.E, 2)
        const at = new Image()
        at.decoding = "async"
        let atlasUploaded = false
        const up = () => {
            if (atlasUploaded) return
            atlasUploaded = true
            tex(gl, 1, at, true)
        }
        at.addEventListener("load", up)
        at.src = "/art/atlas.webp"
        if (at.complete && at.naturalWidth) up()
        size()
    }
    function size() {
        if (!G) return
        const r = stick.getBoundingClientRect()
        if (!r.width) return
        const dpr = Math.min(devicePixelRatio || 1, 1.5) * G.scale,
            w = Math.round(r.width * dpr),
            h = Math.round(r.height * dpr),
            { gl, u } = G
        canvas.width = w
        canvas.height = h
        gl.viewport(0, 0, w, h)
        gl.uniform2f(u.RS, w, h)
        const hw = $("hword"),
            hr = hw.getBoundingClientRect(),
            cs = getComputedStyle(hw),
            wc = G.wc
        wc.width = w
        wc.height = h
        const x = wc.getContext("2d")
        x.scale(dpr, dpr)
        x.font = `760 ${cs.fontSize} Bricolage, sans-serif`
        x.textBaseline = "alphabetic"
        try {
            x.letterSpacing = cs.letterSpacing
        } catch {}
        const a = NA ? "Priv" : "Neon",
            bw = NA ? "ate" : "Flux",
            tw = x.measureText(a + bw).width,
            fs = parseFloat(cs.fontSize),
            ta = cs.textAlign
        let lx = hr.left - r.left
        if (ta === "center") lx = (hr.width - tw) / 2 + (hr.left - r.left)
        const by = hr.top - r.top + hr.height * 0.5 + fs * 0.34
        // Encode material masks in W: white = sculpted Neon chrome, #00ff80 = live semi-liquid Flux
        x.fillStyle = "#ffffff"
        x.fillText(a, lx, by)
        const wa = x.measureText(a).width
        x.fillStyle = "#00ff80"
        x.fillText(bw, lx + wa, by)
        if (G.wt) gl.deleteTexture(G.wt)
        G.wt = tex(gl, 0, wc, true)
        gl.uniform4f(u.WB, lx * dpr, h - (by + fs * 0.14) * dpr, (lx + tw) * dpr, h - (by - fs * 0.78) * dpr)
        const an = $("anchor").getBoundingClientRect(),
            say = document.querySelector(".h-say").getBoundingClientRect()
        let Lx = an.left,
            Rx = an.right,
            Ty = Math.max(an.top, r.top + 62),
            By = an.bottom
        if (say.right > Lx + 4 && say.bottom > Ty) Ty = say.bottom + 8
        if (r.width < 1024 && hr.right > Lx + 4 && hr.left < Rx && hr.top < By) By = hr.top - 8
        const RW = Math.max(60, Rx - Lx),
            RH = Math.max(60, By - Ty)
        let mx = 0,
            my = 0
        for (let a = 0; a < 6.3; a += 0.2)
            for (const b0 of [0.18, 0.46, 0.74]) {
                const q = mul(ry(a), rx(b0))
                for (const X of [-1, 1])
                    for (const Y of [-1, 1])
                        for (const Z of [-1, 1]) {
                            const c = tv(q, [X, Y, Z]),
                                k = 5 / (5 - c[2])
                            mx = Math.max(mx, Math.abs(c[0]) * k)
                            my = Math.max(my, Math.abs(c[1]) * k)
                        }
            }
        G.s = Math.min(RW / 2 / mx, RH / 2 / my)
        G.cx = Lx - r.left + RW / 2
        G.cy = Ty - r.top + RH / 2
        G.dpr = dpr
        G.r = r
        gl.uniform3f(u.V, G.cx * dpr, h - G.cy * dpr, G.s * dpr)
        gl.uniform4f(
            u.TX,
            (say.left - r.left) * dpr,
            h - (say.bottom - r.top) * dpr,
            (say.right - r.left) * dpr,
            h - (say.top - r.top) * dpr,
        )
        const kb = $("knock").style,
            ks = G.s * 1.5
        kb.left = G.cx - ks + "px"
        kb.top = G.cy - ks + "px"
        kb.width = kb.height = ks * 2 + "px"
        const sp = { left: Lx, top: Ty, width: RW, height: RH },
            compact = r.width < 1024 && sp.height < 420,
            gridH = sp.height * (compact ? 0.72 : 0.6),
            cols = compact
                ? 4
                : [3, 4, 6].reduce((b, c) => {
                      const f = (q) =>
                          sp.width / q < 84 ? 0 : Math.min((sp.width / q) * 0.62, (gridH / Math.ceil(12 / q)) * 0.56)
                      return f(c) > f(b) ? c : b
                  }, 3),
            rows = Math.ceil(12 / cols),
            cw = sp.width / cols,
            chh = gridH / rows,
            tight = compact && cw < 76,
            lblH = compact ? (tight ? 20 : 22) : 40,
            stagger = compact ? 0 : 0.045,
            maxIconPx = compact
                ? Math.max(14, Math.min(cw * 0.46, chh - lblH - 10))
                : Math.min(cw * 0.6, chh * (r.width < 1024 ? 0.5 : 0.54)),
            rowPadTop = compact ? Math.max(1, (chh - (maxIconPx + lblH + 2)) * 0.5) : 0
        const hitsEl = $("hits")
        hitsEl.classList.toggle("compact", compact)
        hitsEl.classList.toggle("tight", tight)
        G.cols = cols
        G.compact = compact
        G.by = By - r.top
        G.sayB = say.bottom
        G.grid = BOX.map((f, i) => {
            const col = i % cols,
                row = Math.floor(i / cols),
                px = sp.left - r.left + cw * (col + 0.5),
                py = compact
                    ? sp.top - r.top + row * chh + rowPadTop + maxIconPx * 0.5
                    : sp.top - r.top + sp.height * 0.015 + chh * (row + 0.42 + (col % 2 ? stagger : -stagger * 0.5))
            return [(px - G.cx) / G.s, -(py - G.cy) / G.s, px, py]
        })
        G.gridBottomPx = compact
            ? sp.top - r.top + gridH + 2
            : Math.max(...G.grid.map((g) => g[3])) + maxIconPx * 0.5 + lblH + 4
        G.cell = maxIconPx / G.s / 2
        G.cw = cw
    }
    const mul = (a, b) => {
            const r = Array.from({ length: 9 })
            for (let c = 0; c < 3; c++)
                for (let i = 0; i < 3; i++)
                    r[c * 3 + i] = a[i] * b[c * 3] + a[3 + i] * b[c * 3 + 1] + a[6 + i] * b[c * 3 + 2]
            return r
        },
        rx = (t) => {
            const c = Math.cos(t),
                s = Math.sin(t)
            return [1, 0, 0, 0, c, s, 0, -s, c]
        },
        ry = (t) => {
            const c = Math.cos(t),
                s = Math.sin(t)
            return [c, 0, -s, 0, 1, 0, s, 0, c]
        },
        rz = (t) => {
            const c = Math.cos(t),
                s = Math.sin(t)
            return [c, s, 0, -s, c, 0, 0, 0, 1]
        },
        tv = (m, v) => [
            m[0] * v[0] + m[3] * v[1] + m[6] * v[2],
            m[1] * v[0] + m[4] * v[1] + m[7] * v[2],
            m[2] * v[0] + m[5] * v[1] + m[8] * v[2],
        ]
    function drawHero() {
        if (!G) return
        const { gl, u } = G
        knock = Math.max(0, knock - 0.016)
        const seal = NA ? 0 : 1 - ss(0.1, 0.27, p),
            scan = NA
                ? knock > 0
                    ? 1.35 - (1 - knock) * 2.7
                    : 9
                : idx === 2 && p > 0.45 && p < 0.7
                  ? motion
                      ? 1.25 * Math.sin(T * 0.9)
                      : 0.2
                  : 9,
            PA = NA ? 1 : ss(0.2, 0.3, p),
            open = NA ? 0 : ss(0.7, 0.92, p)
        const smoke = NA ? 0 : 1 - ss(0.42, 0.5, p),
            chk = NA ? 0 : ss(0.44, 0.54, p) * (1 - ss(0.68, 0.76, p))
        const settle = NA ? 1 : ss(0.14, 0.3, p)
        G.spin = (G.spin ?? 0) + (motion ? (T - (G.lastT ?? T)) * 0.16 * (1 - open * 0.55) * (1 - chk) : 0)
        G.lastT = T
        const baseYaw = -0.42 + G.spin
        if (chk > 0.02) G.chkSnap ??= Math.round(baseYaw / (Math.PI / 2)) * (Math.PI / 2) + 0.12
        else G.chkSnap = null
        const sh = knock * knock * Math.sin(knock * 38) * 0.16,
            yaw = baseYaw + ((G.chkSnap ?? baseYaw) - baseYaw) * chk * 0.92 + pm[0] * 0.5 + sh,
            pit = 0.46 - settle * 0.26 - pm[1] * 0.28 + open * 0.22 + sh * 0.5
        const Q = mul(ry(yaw), rx(pit))
        const off = (G.r ? G.r.height / G.s : 6) * 0.72 + 2.4,
            lift = [0, open * open * off, open * -0.3],
            QL = mul(Q, mul(rz(open * -0.5), rx(open * 0.7)))
        const bc = tv(Q, [0, -0.275, 0]),
            lc0 = tv(Q, [0, 0.725 * (1 - open * 0.3), 0])
        gl.uniformMatrix3fv(u.Q, false, Q)
        gl.uniformMatrix3fv(u.QL, false, QL)
        if (p > 0.15) ensureHitArt()
        let openBoxS = 0.44,
            boxS = 1 - open * (1 - openBoxS),
            pushZ = -open * 0.32,
            dropY = open * 1.28
        if (open > 0.001 && G.r && G.s) {
            const baseMargin =
                    G.r.height < 520
                        ? Math.max(18, G.r.height * 0.055)
                        : Math.max(40, Math.min(68, G.r.height * 0.072)),
                hasWordFloor = G.by != null && G.by < G.r.height - 20,
                floorLimitPx = hasWordFloor ? G.by - 4 : G.r.height - baseMargin,
                bandTopPx = (G.gridBottomPx ?? 0) + (G.compact ? 8 : 10),
                bandH = Math.max(24, floorLimitPx - bandTopPx),
                boxBudgetPx = Math.max(20, bandH - 8)
            // Measure open crystal height at default open scale (0.44) and shrink proportionally if the band below Step 4 icons is tighter
            const cornerYAt = (s, drop) => {
                let topY = Infinity,
                    botY = -Infinity
                const bY = bc[1] * s - drop,
                    bZ = bc[2] * s - 0.32
                for (const sx of [-1, 1])
                    for (const sy of [-1, 1])
                        for (const sz of [-1, 1]) {
                            const c = tv(Q, [sx * s, sy * 0.725 * s, sz * s])
                            const k = 5 / Math.max(1.2, 5 - (bZ + c[2]))
                            const syPx = G.cy - G.s * k * (bY + c[1])
                            if (syPx < topY) topY = syPx
                            if (syPx > botY) botY = syPx
                        }
                return botY - topY
            }
            const span44 = cornerYAt(0.44, 0)
            if (span44 > boxBudgetPx) openBoxS = 0.44 * Math.max(0.14, boxBudgetPx / span44)
            boxS = 1 - open * (1 - openBoxS)
            const bhX = openBoxS,
                bhY = 0.725 * openBoxS,
                bhZ = openBoxS,
                baseY = bc[1] * openBoxS,
                baseZ = bc[2] * openBoxS - 0.32
            let maxDropFloor = Infinity,
                minDropGrid = -Infinity
            for (const sx of [-1, 1]) {
                for (const sy of [-1, 1]) {
                    for (const sz of [-1, 1]) {
                        const corner = tv(Q, [sx * bhX, sy * bhY, sz * bhZ])
                        const wy = baseY + corner[1]
                        const wz = baseZ + corner[2]
                        const k = 5 / Math.max(1.2, 5 - wz)
                        const allowFloor = wy + (floorLimitPx - G.cy) / (G.s * k)
                        const needGrid = wy + (bandTopPx - G.cy) / (G.s * k)
                        if (allowFloor < maxDropFloor) maxDropFloor = allowFloor
                        if (needGrid > minDropGrid) minDropGrid = needGrid
                    }
                }
            }
            const targetDrop =
                minDropGrid <= maxDropFloor
                    ? openBoxS < 0.43
                        ? (minDropGrid + maxDropFloor) * 0.5
                        : Math.min(maxDropFloor, Math.max(1.28, minDropGrid))
                    : maxDropFloor
            dropY = Math.max(0, targetDrop) * open
        }
        const shdScale = open > 0.001 ? 1 - open * (1 - Math.min(1, openBoxS / 0.44)) : 1
        gl.uniform1f(u.BS, boxS)
        gl.uniform3f(u.BC, bc[0] * boxS, bc[1] * boxS - dropY, bc[2] * boxS + pushZ)
        gl.uniform3f(u.LC, lc0[0] + lift[0], lc0[1] + lift[1], lc0[2] + lift[2])
        gl.uniform1f(u.T, T)
        gl.uniform1f(u.WT, motion ? T : 7)
        gl.uniform1f(u.bgT, desktop() && motion ? T : 7)
        gl.uniform1f(u.seal, seal)
        gl.uniform1f(u.scan, scan)
        gl.uniform1f(u.OP, open)
        gl.uniform1f(u.smoke, smoke)
        gl.uniform1f(u.chk, chk)
        gl.uniform1f(u.PA, PA * (1 - chk * 0.9))
        gl.uniform1f(u.SHD, NA ? 0.6 : (1 - open * 0.22) * shdScale)
        gl.uniform1f(u.L, 1)
        gl.uniform1f(u.FL, NA ? 0 : ss(0.68, 0.84, p) * (1 - ss(0.84, 0.98, p)))
        gl.uniform2f(u.M, G.mx ?? 9, G.my ?? 9)
        gl.uniform3f(u.RP, rp[0], rp[1], rp[2])
        const list = BOX.map((f, i) => {
            const fl = motion ? Math.sin(T * 0.9 + i * 1.3) * 0.022 : 0,
                row = Math.floor(i / 4),
                ang = ((i % 4) * Math.PI) / 2 + (row * Math.PI) / 3 + 0.4,
                rad = 0.56 + chk * 0.3,
                l = tv(Q, [Math.cos(ang) * rad, 0.34 - row * 0.44 + fl, Math.sin(ang) * rad])
            const st = ss(0.02 * i, 0.5 + 0.02 * i, (open - 0.0) * 1.0),
                g = G.grid[i],
                bob = motion ? Math.sin(T * 1.1 + i) * (G.compact ? 0.008 : 0.02) : 0
            const gz = 1.55 + (i % 3) * 0.18,
                gp = 5 / (5 - gz),
                x = l[0] + (g[0] / gp - l[0]) * st,
                yy = l[1] + ((g[1] + bob) / gp - l[1]) * st,
                z = l[2] + (gz - l[2]) * st,
                sc0 = 0.17 * (1 - chk * 0.18),
                sc = sc0 + ((G.cell * (G.compact ? 1 : 0.94 + (i % 3) * 0.04)) / gp - sc0) * st,
                useDom = st >= 0.88 && open >= 0.65 && hitReady[i]
            return { x, y: yy, z, sc, i, st, g, useDom }
        })
        const sorted = list.slice().sort((a, b) => a.z - b.z)
        for (let k = 0; k < sorted.length; k++) {
            const s = sorted[k]
            G.pBuf[k * 4] = s.x
            G.pBuf[k * 4 + 1] = s.y
            G.pBuf[k * 4 + 2] = s.z
            G.pBuf[k * 4 + 3] = s.useDom ? 0 : s.sc
            G.piBuf[k] = s.i
        }
        gl.uniform4fv(u.P, G.pBuf)
        gl.uniform1fv(u.PI, G.piBuf)
        const lblOp = ss(0.76, 0.96, open).toFixed(2),
            btnVis = open > 0.55 ? "1" : "0"
        list.forEach((s) => {
            const b = hb[s.i],
                on = open > 0.82,
                artOp = s.useDom ? "1" : "0"
            if (open > 0.001 || b._on !== on || b._vis !== btnVis || b._aop !== artOp) {
                b.classList.toggle("on", on)
                if (b._vis !== btnVis) b.style.opacity = b._vis = btnVis
                const img = hitImgs[s.i][0],
                    lbl = b.lastElementChild
                if (b._aop !== artOp) img.style.opacity = b._aop = artOp
                if (b._lop !== lblOp) lbl.style.opacity = b._lop = lblOp
                const ps = 5 / (5 - s.z),
                    px = G.cx + s.x * G.s * ps,
                    py = G.cy - s.y * G.s * ps,
                    H = s.sc * G.s * ps,
                    artSize = H * 2,
                    hs = artSize.toFixed(2) + "px",
                    maxW = Math.max(48, Math.floor((G.cw || 116) - 2)),
                    w = Math.min(maxW, Math.max(G.compact ? maxW : 112, Math.ceil(artSize)))
                if (b._w !== w) {
                    b.style.width = w + "px"
                    b.style.marginLeft = -w / 2 + "px"
                    b._w = w
                }
                if (b._hs !== hs) {
                    b.style.setProperty("--hs", hs)
                    b._hs = hs
                }
                const tx = px.toFixed(2),
                    ty = (py - H).toFixed(2)
                if (b._tx !== tx || b._ty !== ty) {
                    b.style.transform = `translate3d(${tx}px,${ty}px,0)`
                    b._tx = tx
                    b._ty = ty
                }
                b._on = on
                b.tabIndex = on ? 0 : -1
            }
        })
        gl.drawArrays(gl.TRIANGLES, 0, 3)
    }
    /* ---------- page background, initialized lazily when needed ---------- */
    let B = null,
        bgScheduled = false,
        restObserver = null
    const bgCanvas = $("bg")
    if (canvas) {
        canvas.addEventListener("webglcontextlost", (e) => {
            e.preventDefault()
            G = null
        })
        canvas.addEventListener("webglcontextrestored", () => {
            if (!motion || !homeOn()) return
            try {
                initGL()
                drawHero()
            } catch {
                noGL()
            }
        })
    }
    if (bgCanvas) {
        bgCanvas.addEventListener("webglcontextlost", (e) => {
            e.preventDefault()
            B = null
            nf.classList.remove("bgon")
        })
        bgCanvas.addEventListener("webglcontextrestored", () => {
            ensureBG()
        })
    }
    function initBG() {
        const c = bgCanvas,
            gl = c?.getContext("webgl2", { antialias: false, alpha: false })
        if (!gl) return
        B = { gl, c, u: prog(gl, BGF) }
        sizeBG()
    }
    function ensureBG() {
        if (B || !window.WebGL2RenderingContext) return
        try {
            initBG()
        } catch {
            return
        }
        if (!B) return
        nf.classList.add("bgon")
        if (restObserver) {
            restObserver.disconnect()
            restObserver = null
        }
        drawBG()
        bgDirty = false
    }
    function scheduleBG() {
        if (B || bgScheduled || !window.WebGL2RenderingContext) return
        bgScheduled = true
        requestAnimationFrame(() => {
            bgScheduled = false
            ensureBG()
        })
    }
    function watchBG() {
        if (B || restObserver || !window.WebGL2RenderingContext) return
        const restEl = $("rest")
        if (!restEl) {
            ensureBG()
            return
        }
        restObserver = new IntersectionObserver(
            (entries) => {
                if (entries.some((entry) => entry.isIntersecting)) ensureBG()
            },
            { rootMargin: "400px 0px 400px 0px" },
        )
        restObserver.observe(restEl)
    }
    function sizeBG() {
        bgDirty = true
        if (!B) return
        const page = root.classList.contains("page"),
            w = page ? innerWidth : nf.clientWidth,
            h = page ? innerHeight : nf.scrollHeight,
            sc = Math.min(1, Math.sqrt(1100000 / (w * h)))
        B.c.width = w * sc
        B.c.height = h * sc
        B.w = w
        B.h = h
        if (page) {
            bgMetrics.left = 0
            bgMetrics.topDoc = 0
            bgMetrics.width = w
            bgMetrics.height = h
        }
        B.gl.viewport(0, 0, B.c.width, B.c.height)
        B.gl.uniform2f(B.u.RS, B.c.width, B.c.height)
        if (!motion) {
            drawBG()
            bgDirty = false
        }
    }
    function drawBG() {
        if (!B || !nf.classList.contains("bgon")) return
        const { gl, u } = B
        gl.uniform1f(u.T, motion && desktop() ? T : 7)
        gl.uniform1f(u.L, 0)
        gl.uniform2f(u.M, B.mx ?? 9, B.my ?? 9)
        gl.uniform3f(u.RP, rp[0], rp[1], rp[2])
        gl.drawArrays(gl.TRIANGLES, 0, 3)
    }
    function ripple(cx, cy) {
        if (!B && !G) return
        let left, top, width, height
        if (G && visible && homeOn() && stickMetrics.width && stickMetrics.height) {
            left = stickMetrics.left
            top = stickViewTop()
            width = stickMetrics.width
            height = stickMetrics.height
        } else if (bgMetrics.width && bgMetrics.height) {
            left = bgMetrics.left
            top = root.classList.contains("page") ? 0 : bgMetrics.topDoc - scrollY
            width = bgMetrics.width
            height = bgMetrics.height
        } else return
        const m = Math.min(width, height)
        rp = [(cx - left - width / 2) / m, -(cy - top - height / 2) / m, 0]
    }
    let ptrRaf = 0,
        ptrX = 0,
        ptrY = 0
    nf.addEventListener("pointermove", (e) => {
        if (e.pointerType === "touch" || !motion) return
        ptrX = e.clientX
        ptrY = e.clientY
        if (ptrRaf) return
        ptrRaf = requestAnimationFrame(() => {
            ptrRaf = 0
            if (G && G.r && stickMetrics.width && stickMetrics.height) {
                const top = stickViewTop(),
                    m = Math.min(stickMetrics.width, stickMetrics.height)
                G.mx = (ptrX - stickMetrics.left - stickMetrics.width / 2) / m
                G.my = -(ptrY - top - stickMetrics.height / 2) / m
                pmT = [(ptrX - stickMetrics.left) / stickMetrics.width - 0.5, (ptrY - top) / stickMetrics.height - 0.5]
            }
            if (B && bgMetrics.width && bgMetrics.height) {
                const top = root.classList.contains("page") ? 0 : bgMetrics.topDoc - scrollY,
                    m = Math.min(bgMetrics.width, bgMetrics.height)
                B.mx = (ptrX - bgMetrics.left - bgMetrics.width / 2) / m
                B.my = -(ptrY - top - bgMetrics.height / 2) / m
            }
        })
    })
    /* ---------- the week ---------- */
    const DAY = ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"]
    const SC = [
        [
            3.2,
            "auto",
            [
                ["bad", "xX_deals", "free nitro here spam.example"],
                ["bad", "xX_deals", "free nitro here spam.example"],
                ["bad", "xX_deals", "free nitro here spam.example"],
                ["r", "NeonFlux", "Removed them and logged it"],
            ],
        ],
        [
            18.67,
            "wel",
            [
                ["n", "", "Riley joined the server"],
                ["r", "NeonFlux", "Welcome Riley! Here's where to start"],
                ["c", "", ["Read the rules", "Pick your roles", "Say hello"]],
            ],
        ],
        [
            38.08,
            "ver",
            [
                ["n", "", "A new account arrives"],
                ["n", "", "Verification: Waiting for the check"],
                ["r", "NeonFlux", "Passed. They can talk now"],
            ],
        ],
        [
            45.5,
            "roles",
            [
                ["m", "Ana", "Can someone give me the artist role?"],
                ["m", "Mod", "You can pick it yourself on the website"],
                ["n", "", "Ana claimed Artist"],
            ],
        ],
        [
            59.25,
            "tic",
            [
                ["m", "Ben", "!ticket open"],
                ["r", "NeonFlux", "Ticket opened. Only you and staff can see this"],
                ["n", "", "Support replied two minutes later"],
            ],
        ],
        [
            71.83,
            "mod",
            [
                ["m", "Mod", "!mod warn @Sam don't post invite links"],
                [
                    "r",
                    "NeonFlux",
                    "Case #41: Warning of @Sam succeeded. Member notified by DM. Warning limit reached, see case #42",
                ],
            ],
        ],
        [
            81,
            "msg",
            [
                ["n", "", "Written last Tuesday"],
                ["r", "NeonFlux", "Season 3 starts Saturday. Bring friends"],
                ["n", "", "Published at 09:00"],
            ],
        ],
        [
            91.33,
            "help",
            [
                ["m", "Lea", "How do I link my account?"],
                ["m", "Mod", "!answer link-account"],
                ["r", "NeonFlux", "Saved answer posted"],
                ["m", "Lea", "!solved"],
            ],
        ],
        [
            113.5,
            "eve",
            [
                ["n", "", "Game night: 14 going"],
                ["r", "NeonFlux", "Game night starts in 30 minutes"],
            ],
        ],
        [
            117.17,
            "voi",
            [
                ["n", "", "Sam joined Join to create"],
                ["r", "NeonFlux", "Moved Sam into Sam's room"],
            ],
        ],
        [135.5, "msg", [["r", "NeonFlux", "Neonsy is live on Twitch"]]],
        [156, "lev", [["r", "NeonFlux", "Ana reached level 20 and earned the Regular role"]]],
        [164.25, "pro", [["n", "", "Ben shared a new build on the showcase"]]],
    ]
    const SAY = [
        "Someone floods a channel with links at 3 in the morning. Automod removes them before you wake up",
        "Someone new joins and gets a greeting and a short checklist",
        "A new account has to pass a check before it can talk",
        "Someone wants a role. They claim it on the website instead of asking a mod",
        "A member opens a ticket and talks to staff in private",
        "A member gets one warning too many and is timed out automatically",
        "Your announcement goes out when you scheduled it",
        "Staff post a saved answer with one command",
        "A reminder goes out before game night",
        "People join one voice channel and each gets a room of their own",
        "You go live on Twitch and the server gets an alert",
        "An active member levels up and earns a reward role automatically",
        "A member shares what they made on their own page",
    ]
    let wVis0 = 0
    const rail = $("rail"),
        feed = $("feed"),
        fea = $("fea")
    let wt = 0,
        wi = -1,
        wHold = 0,
        wPlay = true,
        wVis = false,
        lineT = []
    if (hasHome) {
        SC.forEach((s) => {
            const d = document.createElement("div")
            d.className = "dt"
            d.style.left = (s[0] / 168) * 100 + "%"
            rail.append(d)
            s.el = d
        })
        DAY.forEach((d, i) => {
            const e = document.createElement("div")
            e.className = "dy"
            e.style.left = (i / 7) * 100 + "%"
            e.textContent = d.slice(0, 3)
            rail.append(e)
        })
    }
    const esc = (s) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;")
    function wClock() {
        const h = wt % 24,
            d = Math.floor(wt / 24) % 7
        $("cday").textContent = DAY[d]
        $("ctime").textContent =
            String(Math.floor(h)).padStart(2, "0") + ":" + String(Math.floor((h % 1) * 60)).padStart(2, "0")
        rail.style.setProperty("--w", wt / 168)
        rail.setAttribute("aria-valuenow", Math.round(wt))
        const sun = Math.max(0, Math.sin(((h - 6) / 12) * Math.PI))
        $("wk").style.setProperty("--sun", sun.toFixed(2))
    }
    const CHAN = [
        "automod-log",
        "welcome",
        "verify",
        "general",
        "ticket-ben",
        "mod-log",
        "announcements",
        "help-forum",
        "events",
        "voice-lobby",
        "live-alerts",
        "general",
        "showcase",
    ]
    function scene(i, box, instant) {
        lineT.forEach(clearTimeout)
        lineT = []
        const s = SC[i]
        box.innerHTML = `<div class="feed-head"><span class="feed-ch"><b>#</b>${CHAN[i] ?? "general"}</span><small>Example</small></div>`
        let at = 120
        s[2].forEach((l) => {
            const add = () => {
                const e = document.createElement("div")
                if (l[0] === "c") {
                    e.className = "ln r"
                    e.innerHTML = l[2].map((t) => `<span class="chk"><i></i>${esc(t)}</span>`).join("")
                    box.append(e)
                    ;[...e.children].forEach((c, k) =>
                        instant
                            ? c.classList.add("on")
                            : lineT.push(setTimeout(() => c.classList.add("on"), 500 + k * 520)),
                    )
                    return
                }
                e.className = "ln " + (l[0] === "m" ? "" : l[0])
                e.innerHTML = (l[1] ? `<b>${esc(l[1])}</b>` : "") + esc(l[2])
                box.append(e)
                if (l[0] === "bad" && instant) e.classList.add("hit2")
                if (l[0] === "bad" && !instant) {
                    lineT.push(setTimeout(() => e.classList.add("hit2"), 1250))
                    lineT.push(setTimeout(() => e.classList.add("gone"), 1850))
                }
            }
            if (instant) add()
            else lineT.push(setTimeout(add, at))
            at += l[0] === "bad" ? 230 : 640
        })
    }
    function wShow(i, instant) {
        wi = i
        const s = SC[i],
            f = byK[s[1]]
        SC.forEach((x, k) => {
            x.el.classList.toggle("done", x[0] <= s[0])
            x.el.classList.toggle("now", k === i)
        })
        fea.innerHTML = `<img src="${art(f.k)}" alt="" loading="lazy" decoding="async"><div><a href="${featurePath(f)}">${s[1] === "msg" && i === 10 ? "Live alerts" : f.n}</a><p>${SAY[i]}</p></div>`
        scene(i, feed, instant || !motion)
    }
    function wStep(dt) {
        if (!hasHome || !wPlay || !wVis || !motion) return
        if (wHold > 0) {
            wHold -= dt
            return
        }
        const next = SC[(wi + 1) % SC.length]
        let rate = 3.2
        wt += rate * dt
        if (wi === SC.length - 1 && wt >= 168) {
            wt = 0
            wi = -1
            SC.forEach((x) => x.el.classList.remove("done", "now"))
            return
        }
        if (wi < SC.length - 1 && wt >= next[0]) {
            wt = next[0]
            wShow(wi + 1)
            wHold = Math.max(3.1, next[2].length * 0.95 + 0.8)
        }
        wClock()
    }
    let railRect = null
    function wSeek(e, rect) {
        const r = rect ?? rail.getBoundingClientRect(),
            h = Math.max(0, Math.min(168, ((e.clientX - r.left) / r.width) * 168))
        let best = 0,
            bd = 1e9
        SC.forEach((s, i) => {
            const d = Math.abs(s[0] - h)
            if (d < bd) {
                bd = d
                best = i
            }
        })
        wt = SC[best][0]
        wShow(best)
        wHold = 3.4
        wClock()
    }
    let drag = false
    if (hasHome) {
        rail.addEventListener("pointerdown", (e) => {
            drag = true
            railRect = rail.getBoundingClientRect()
            rail.setPointerCapture(e.pointerId)
            wSeek(e, railRect)
        })
        rail.addEventListener("pointermove", (e) => {
            if (drag && railRect) {
                const h = ((e.clientX - railRect.left) / railRect.width) * 168
                const c = SC.findIndex((s) => Math.abs(s[0] - h) < 2.5)
                if (c >= 0 && c !== wi) wSeek(e, railRect)
            }
        })
        rail.addEventListener("pointerup", () => {
            drag = false
            railRect = null
        })
        rail.addEventListener("keydown", (e) => {
            if (e.key === "ArrowRight" || e.key === "ArrowLeft") {
                e.preventDefault()
                const n = (wi + (e.key === "ArrowRight" ? 1 : -1) + SC.length) % SC.length
                wt = SC[n][0]
                wShow(n)
                wHold = 3.4
                wClock()
            }
        })
        $("wkp").addEventListener("click", () => {
            wPlay = !wPlay
            const wkp = $("wkp")
            wkp.textContent = wPlay ? "Pause" : "Play"
            wkp.dataset.paused = String(!wPlay)
        })
        wt = SC[0][0]
        wShow(0, true)
        wClock()
        wi = 0
        wHold = 2
    }
    /* ---------- parts and proof ---------- */
    if (!$("fml").children.length) {
        $("fml").innerHTML = FE.map(
            (f) =>
                `<li><a href="${featurePath(f)}" data-k="${f.k}"><span class="fmi" aria-hidden="true"><img src="${art(f.k)}" alt="" loading="lazy"></span><span class="fmt"><b>${f.n}<i class="fmh" aria-hidden="true"></i></b><small>${FEATURE_MENU_HINT[f.k]}</small></span></a></li>`,
        ).join("")
    }
    const topBar = document.querySelector(".top")
    const syncTop = (y = scrollY) => {
        topBar.toggleAttribute("data-over-content", fmOpen() || !!pageFeature() || (!heroCovers(y) && y > 10))
    }
    const fm = $("fm"),
        fmb = $("fmb"),
        fmp = $("fmp"),
        fms = $("fms")
    const fmOpen = () => fmb.getAttribute("aria-expanded") === "true"
    const FM_REFLEX_MS = 800
    let fmPointer = false,
        fmHoverAt = -Infinity,
        fmIn = 0,
        fmOut = 0
    function fmSet(on, focusBack) {
        clearTimeout(fmIn)
        clearTimeout(fmOut)
        if (!on) {
            fmPointer = false
            fmHoverAt = -Infinity
        }
        if (on === fmOpen()) return
        fmp.hidden = !on
        fmb.setAttribute("aria-expanded", String(on))
        fms.classList.toggle("on", on)
        syncTop()
        if (on) {
            topBar.classList.remove("hide")
            const here = pageFeature() ?? ""
            fmp.querySelectorAll("a").forEach((a) =>
                a.dataset.k === here ? a.setAttribute("aria-current", "page") : a.removeAttribute("aria-current"),
            )
        }
        if (focusBack) fmb.focus()
    }
    fm.addEventListener("pointerenter", (e) => {
        if (e.pointerType === "touch" || !matchMedia("(hover:hover)").matches) return
        clearTimeout(fmOut)
        if (fmOpen()) return
        fmIn = setTimeout(() => {
            fmPointer = true
            fmHoverAt = performance.now()
            fmSet(true)
        }, 110)
    })
    fm.addEventListener("pointerleave", (e) => {
        if (e.pointerType === "touch") return
        clearTimeout(fmIn)
        if (!fmPointer || !fmOpen()) return
        fmOut = setTimeout(() => {
            if (!fm.contains(document.activeElement)) fmSet(false)
        }, 180)
    })
    fmb.addEventListener("click", () => {
        clearTimeout(fmIn)
        if (!fmOpen()) {
            fmPointer = false
            fmSet(true)
        } else if (fmPointer && performance.now() - fmHoverAt <= FM_REFLEX_MS) {
            // Hover just opened the menu; pin it open instead of closing on a reflex click
            fmPointer = false
        } else {
            fmSet(false)
        }
    })
    fms.addEventListener("pointerdown", () => fmSet(false))
    fmp.addEventListener("click", (e) => {
        if (e.target.closest("a")) fmSet(false)
    })
    fm.addEventListener("focusout", (e) => {
        if (!fm.contains(e.relatedTarget)) fmSet(false)
    })
    fm.addEventListener("keydown", (e) => {
        const items = [...fmp.querySelectorAll("a")],
            i = items.indexOf(document.activeElement),
            cols = getComputedStyle($("fml")).gridTemplateColumns.split(" ").length
        if (e.key === "Escape" && fmOpen()) {
            e.preventDefault()
            fmSet(false, true)
        } else if (e.target === fmb && (e.key === "ArrowDown" || e.key === "ArrowUp")) {
            e.preventDefault()
            fmSet(true)
            items[e.key === "ArrowDown" ? 0 : items.length - 1].focus()
        } else if (i >= 0) {
            const to = {
                ArrowDown: i + cols,
                ArrowUp: i - cols,
                ArrowRight: i + 1,
                ArrowLeft: i - 1,
                Home: 0,
                End: items.length - 1,
            }[e.key]
            if (to === undefined) return
            e.preventDefault()
            items[(to + items.length) % items.length].focus()
        }
    })
    const LIVE = {
        "09-logs-scroll": [
            ["outline", null],
            ["bracket", null],
            ["paper", { y: 6, turn: 1.2, seconds: 5.9, around: [1100, 500] }],
            ["top-roll", null],
        ],
        "10-testing-flask": [
            ["outline", null],
            ["flask", null],
            ["water", { x: 8, turn: 1, seconds: 4.4, around: [1030, 1650] }],
            ["check", { y: -16, turn: 2.5, seconds: 5.3, around: [1025, 1220] }],
            ["glass", null],
            ["stopper", { y: -5, turn: 2, seconds: 6.1, around: [1024, 420] }],
        ],
        "04-toolbox": [
            ["outline", null],
            ["lid", { turn: -1.6, seconds: 7.3, around: [1200, 1000] }],
            ["box", null],
            ["wrench", { y: -8, turn: 5, seconds: 4.7, around: [950, 1120] }],
            ["vial", { y: -14, turn: -3.5, seconds: 5.9, around: [1300, 1200] }],
            ["front", null],
        ],
        "12-data-database": [
            ["outline", null],
            ["base", null],
            ["bottom", { y: 6, seconds: 6.3 }],
            ["third", { y: -7, seconds: 5.1 }],
            ["second", { y: 8, seconds: 7.2 }],
            ["top", { y: -9, seconds: 4.7 }],
            ["stars", { kind: "pulse", seconds: 3.1 }],
        ],
        "39-support-lifebuoy": [
            ["outline", null],
            ["ring", null],
            ["knot", { turn: 6, seconds: 4.9, around: [1034, 1650] }],
        ],
        "13-events-bell": [
            ["outline", null],
            ["bell", null],
            ["clapper", { turn: 9, seconds: 2.7, around: [966, 1344] }],
            ["rim", null],
            ["bolt", { y: -8, turn: 4, seconds: 3.9, around: [1487, 868] }],
        ],
        "32-announce-megaphone": [
            ["outline", null],
            ["waves", { kind: "pulse", seconds: 1.9 }],
            ["horn", null],
        ],
    }
    const lv = (n, cls, eager = false) => {
        const attrs = eager ? 'decoding="async"' : 'loading="lazy" decoding="async"'
        return `<div class="lv ${cls || ""}" aria-hidden="true">${LIVE[n]
            .map(([name, m]) => {
                if (!m) return `<img src="/art/parts/${n}/${name}.webp" alt="" ${attrs}>`
                if (m.kind === "pulse")
                    return `<img data-m="pulse" style="--sec:${m.seconds}s" src="/art/parts/${n}/${name}.webp" alt="" ${attrs}>`
                const a = m.around || [1024, 1024]
                return `<img data-m="sway" style="--sec:${m.seconds}s;--ox:${a[0] / 20.48}%;--oy:${a[1] / 20.48}%;--dx:${(m.x || 0) / 20.48}%;--dy:${(m.y || 0) / 20.48}%;--turn:${m.turn || 0}deg" src="/art/parts/${n}/${name}.webp" alt="" ${attrs}>`
            })
            .join("")}</div>`
    }
    if (hasHome) {
        $("pf").innerHTML = [
            [
                "09-logs-scroll",
                "The code",
                "You can read every line on GitHub",
                "Open the code",
                R + "/tree/main/projects/bot/src",
            ],
            [
                "10-testing-flask",
                "The tests",
                "Anyone can run the same checks the project runs",
                "How to run them",
                R + "/blob/main/docs/CONTRIBUTING.md",
            ],
            [
                "04-toolbox",
                "The license",
                "Apache 2.0, so you can change any part and keep your changes to yourself",
                "Read Apache 2.0",
                R + "/blob/main/LICENSE",
            ],
            [
                "12-data-database",
                "The export",
                "Export your server's data as a file other bots can load",
                "See export format",
                "/docs/features/backup/",
            ],
        ]
            .map(
                (p, i) =>
                    `<div class="pfi rv" style="transition-delay:${i * 0.09}s">${lv(p[0])}<h3>${p[1]}</h3><p>${p[2]}</p><a href="${p[4]}">${p[3]}</a></div>`,
            )
            .join("")
        $("cg").innerHTML = FE.map(
            (f) =>
                `<a class="cp" href="${featurePath(f)}"><img src="${art(f.k)}" alt="" loading="lazy" decoding="async"><span>${f.n}</span></a>`,
        ).join("")
    }
    const io = new IntersectionObserver(
        (es) =>
            es.forEach((e) => {
                if (e.isIntersecting) {
                    e.target.classList.add("in")
                    if (e.target._run) e.target._run()
                }
            }),
        { threshold: 0, rootMargin: "0px 0px 220px 0px" },
    )
    const revealVisible = () => {
        const limit = innerHeight + 220
        document.querySelectorAll(".rv:not(.in)").forEach((el) => {
            if (el.getBoundingClientRect().top <= limit) el.classList.add("in")
        })
    }
    const watch = () => {
        document.querySelectorAll(".rv,.auto").forEach((e) => io.observe(e))
        revealVisible()
    }
    watch()
    if (hasHome) {
        new IntersectionObserver((es) => {
            wVis = es[0].isIntersecting
            if (wVis && !wVis0 && motion) {
                wVis0 = 1
                wShow(0)
                wHold = 3.6
            }
        }).observe($("wk"))
        new IntersectionObserver(
            (es) => {
                visible = es[0].isIntersecting
                canvas.style.visibility = visible ? "" : "hidden"
            },
            { rootMargin: "-2px 0px -2px 0px" },
        ).observe(stick)
    }
    /* ---------- feature pages ---------- */
    function demoBlock() {
        return `<section class="sec"><p class="exm">Example</p><div class="dm" id="dm"></div></section>`
    }
    const HUES = {
        You: 250,
        Riley: 200,
        Mia: 280,
        Ben: 220,
        Lea: 300,
        Mod: 265,
        Support: 265,
        Sam: 230,
        xX_deals: 340,
        Alex: 190,
    }
    const M = (b, who, t, c) => {
        const e = document.createElement("div"),
            bot = who === "NeonFlux"
        e.className = "m " + (c || "")
        e.innerHTML =
            (who
                ? `<i class="av${bot ? " bot" : ""}" style="--h:${HUES[who] ?? 240}">${bot ? '<img src="/art/neonflux-bot.webp" alt="" loading="lazy" decoding="async">' : esc(who[0])}</i>`
                : "") + `<div>${who ? `<b>${esc(who)}${bot ? "<em>Bot</em>" : ""}</b>` : ""}<span>${t}</span></div>`
        b.append(e)
        b.scrollTop = b.scrollHeight
        return e
    }
    const later = (fn, ms) => (motion ? setTimeout(() => fn(), ms) : fn())
    function room(d, k, task, ctrl, head, body) {
        d.className = "dm dm2"
        d.innerHTML = `<div class="dc"><p class="dtask">${task}</p>${ctrl}<button class="again" id="dag">Start again</button></div><div class="cw"><div class="cwh">${head}</div><div class="cwb" id="dlg">${body || ""}</div></div>`
        enhance(d)
        $("dag").onclick = () => DEMO[k](d)
        return $("dlg")
    }
    function steps(d, k, task, head, seed, list) {
        const lg = room(
            d,
            k,
            task,
            `<ol class="dsteps">${list.map((x) => `<li data-n="${list.indexOf(x) + 1}">${x[0]}</li>`).join("")}</ol><button class="main" id="dgo"></button>`,
            head,
        )
        seed.forEach((x) => M(lg, x[0], x[1], x[2]))
        let i = 0
        const go = $("dgo"),
            items = [...d.querySelectorAll(".dsteps li")],
            paint = () => {
                items.forEach((el, n) => {
                    el.classList.toggle("done", n < i)
                    el.classList.toggle("now", n === i)
                })
                go.textContent = i < list.length ? list[i][1] : "Done"
                go.disabled = i >= list.length
            }
        paint()
        go.onclick = () => {
            const cur = list[i]
            i++
            paint()
            if (cur[3]) {
                d.querySelector(".cwh").innerHTML = cur[3]
                lg.innerHTML = ""
            }
            cur[2].forEach((x, n) => later(() => $("dlg") === lg && M(lg, x[0], x[1], x[2]), n * 420))
        }
    }
    const DEMO = {
        auto(d) {
            const lg = room(
                d,
                "auto",
                "Someone posts a blocked link. Choose what Automod does, then post it",
                '<p class="drule">Rule: Block links to <code>spam.example</code></p><div class="row seg" role="group" aria-label="Automod mode"><button id="mE" aria-pressed="true">Enforce</button><button id="mD" aria-pressed="false">Dry run</button></div><button class="main" id="dgo">Post the link</button>',
                "<span>#</span> general",
            )
            M(lg, "Mia", "Anyone up for a match tonight?")
            M(lg, "Ben", "I'm in after dinner")
            M(lg, "Lea", "Same here, save me a spot")
            let dry = false
            const set = (v) => {
                dry = v
                $("mE").setAttribute("aria-pressed", String(!v))
                $("mD").setAttribute("aria-pressed", String(v))
            }
            $("mE").onclick = () => set(false)
            $("mD").onclick = () => set(true)
            $("dgo").onclick = () => {
                const e = M(lg, "xX_deals", "free nitro here spam.example")
                later(() => {
                    if (dry)
                        M(lg, "NeonFlux", "Dry run: This would be removed. Nothing was touched, and it's in the log")
                    else {
                        e.classList.add("struck")
                        M(lg, "NeonFlux", "Removed the message from xX_deals and logged it")
                    }
                }, 500)
            }
        },
        guard(d) {
            const lg = room(
                d,
                "guard",
                "An account starts deleting channels. Choose how anti-nuke is set and whose account it is, then run it",
                '<div class="row seg" role="group" aria-label="Anti-nuke mode"><button id="mD" aria-pressed="true">Dry run</button><button id="mE" aria-pressed="false">Enforce</button></div><div class="row seg" role="group" aria-label="Whose account"><button id="wS" aria-pressed="true">A moderator</button><button id="wO" aria-pressed="false">The owner</button></div><button class="main" id="dgo">Run it</button>',
                "<span>#</span> staff-log",
            )
            let enforce = false,
                owner = false,
                running = false
            const pick = (on, off, value) => {
                on.setAttribute("aria-pressed", "true")
                off.setAttribute("aria-pressed", "false")
                return value
            }
            $("mD").onclick = () => (enforce = pick($("mD"), $("mE"), false))
            $("mE").onclick = () => (enforce = pick($("mE"), $("mD"), true))
            $("wS").onclick = () => (owner = pick($("wS"), $("wO"), false))
            $("wO").onclick = () => (owner = pick($("wO"), $("wS"), true))
            $("dgo").onclick = () => {
                if (running) return
                running = true
                const who = owner ? "Riley, the owner," : "Sam"
                M(lg, "", `${who} deleted #general`, "sys")
                later(() => M(lg, "", `${who} deleted #help`, "sys"), 350)
                later(() => M(lg, "", `${who} deleted #memes`, "sys"), 700)
                later(() => {
                    running = false
                    if (owner)
                        M(lg, "NeonFlux", "Alert only: I can't act on the server owner, so staff need to step in")
                    else if (enforce)
                        M(
                            lg,
                            "NeonFlux",
                            "Took Sam's roles with dangerous permissions. !antinuke restore gives those back",
                        )
                    else M(lg, "NeonFlux", "Dry run: Recorded and staff told. Nothing was touched")
                }, 1100)
            }
        },
        ver(d) {
            const lg = room(
                d,
                "ver",
                "Drag the spark into the ring. The real check is harder and moves",
                '<div class="spk" id="spk"><b style="left:82%;top:50%"></b><i id="spark" tabindex="0" role="application" aria-label="Spark. Drag it, or use the arrow keys, to reach the ring" style="left:12%;top:50%"></i></div><button class="alt" id="dhelp">I can\'t use motion</button>',
                "<span>#</span> verify",
            )
            M(lg, "", "Riley joined the server", "sys")
            M(lg, "NeonFlux", "Welcome, Riley. Pass the check to see the rest of the server")
            M(lg, "", "Riley can only see this channel for now", "sys")
            const a = $("spk"),
                s = $("spark")
            let x = 0.12,
                y = 0.5,
                done = false,
                dr = false,
                spkRect = null
            const put = (rect) => {
                s.style.left = x * 100 + "%"
                s.style.top = y * 100 + "%"
                const r = rect ?? a.getBoundingClientRect()
                if (!done && Math.hypot((x - 0.82) * r.width, (y - 0.5) * r.height) < 26) {
                    done = true
                    a.classList.add("done")
                    M(lg, "NeonFlux", "Verified, Riley. You now have the Member role")
                }
            }
            s.addEventListener("pointerdown", (e) => {
                dr = true
                spkRect = a.getBoundingClientRect()
                s.setPointerCapture(e.pointerId)
            })
            s.addEventListener("pointermove", (e) => {
                if (!dr || !spkRect) return
                x = Math.max(0.03, Math.min(0.97, (e.clientX - spkRect.left) / spkRect.width))
                y = Math.max(0.1, Math.min(0.9, (e.clientY - spkRect.top) / spkRect.height))
                put(spkRect)
            })
            s.addEventListener("pointerup", () => {
                dr = false
                spkRect = null
            })
            s.addEventListener("keydown", (e) => {
                const k = {
                    ArrowLeft: [-0.03, 0],
                    ArrowRight: [0.03, 0],
                    ArrowUp: [0, -0.06],
                    ArrowDown: [0, 0.06],
                }[e.key]
                if (k) {
                    e.preventDefault()
                    x = Math.max(0.03, Math.min(0.97, x + k[0]))
                    y = Math.max(0.1, Math.min(0.9, y + k[1]))
                    put()
                }
            })
            $("dhelp").onclick = () => M(lg, "NeonFlux", "No problem. Ask staff here and they can let you in")
        },
        wel(d) {
            const it = [
                ["Read the rules", ["", "Riley read the rules", "sys"]],
                ["Pick your roles", ["", "Riley picked Game nights", "sys"]],
                ["Say hello", ["Riley", "Hello everyone!"]],
            ]
            const lg = room(
                d,
                "wel",
                "You're Riley, and you just joined. Tick off the list",
                `<div class="chk2">${it.map((t) => `<button aria-pressed="false"><i></i>${String(t[0])}</button>`).join("")}</div><div class="bar2"><i id="wb"></i></div>`,
                "<span>#</span> welcome",
            )
            M(lg, "", "Riley joined the server", "sys")
            M(lg, "Mia", "Hi Riley, good to have you")
            M(lg, "NeonFlux", "Welcome, Riley! Here's where to start: Read the rules, pick your roles and say hello")
            const bs = [...d.querySelectorAll(".chk2 button")]
            let said = false
            bs.forEach((b, i) => {
                b.onclick = () => {
                    if (b.getAttribute("aria-pressed") === "true") return
                    b.setAttribute("aria-pressed", "true")
                    M(lg, it[i][1][0], it[i][1][1], it[i][1][2])
                    const n = bs.filter((x) => x.getAttribute("aria-pressed") === "true").length
                    $("wb").style.setProperty("--v", (n / 3) * 100 + "%")
                    if (n === 3 && !said) {
                        said = true
                        later(() => M(lg, "NeonFlux", "That's everything, Riley. You're all set"), 400)
                    }
                }
            })
        },
        tic(d) {
            steps(
                d,
                "tic",
                "Riley needs help from staff",
                "<span>#</span> general",
                [
                    ["Mia", "Anyone seen the new event?"],
                    ["Riley", "My role disappeared, who can help?"],
                    ["Mod", "Open a ticket so we can look at it privately"],
                ],
                [
                    [
                        "Ask for a ticket",
                        "Send !ticket open",
                        [
                            ["Riley", "<code>!ticket open</code>"],
                            ["NeonFlux", "The questions are in your DMs, Riley"],
                        ],
                    ],
                    [
                        "Answer in your DMs",
                        "Answer the question",
                        [
                            ["NeonFlux", "What do you need help with?"],
                            ["Riley", "My Member role is gone"],
                            [
                                "NeonFlux",
                                "That's every question. Send <code>!ticket submit 1 private</code> to open it",
                            ],
                        ],
                        "Direct message with NeonFlux",
                    ],
                    [
                        "Open it privately",
                        "Send it to staff",
                        [
                            ["Riley", "<code>!ticket submit 1 private</code>"],
                            ["NeonFlux", "Ticket opened. Only you and support can see it"],
                        ],
                    ],
                    [
                        "Staff reply",
                        "Let staff reply",
                        [
                            ["Support", "Fixed it. Can you check?"],
                            ["Riley", "It's back, thanks!"],
                        ],
                        "<span>#</span> ticket-riley",
                    ],
                    [
                        "Close it",
                        "Send !ticket close",
                        [
                            ["Riley", "<code>!ticket close</code>"],
                            ["NeonFlux", "Ticket closed, and the transcript is saved"],
                        ],
                    ],
                ],
            )
        },
        help(d) {
            steps(
                d,
                "help",
                "Lea asks something staff have answered before. Post the saved answer",
                "<span>#</span> help-forum",
                [
                    ["Lea", "How do I link my account?"],
                    ["NeonFlux", "Thanks for posting, Lea. Someone will be with you soon"],
                    ["Ben", "I was going to ask the same thing"],
                ],
                [
                    [
                        "Staff post a saved answer",
                        "Send !answer link-account",
                        [
                            ["Mod", "<code>!answer link-account</code>"],
                            ["NeonFlux", "Open Settings, then Accounts, then press Link"],
                        ],
                    ],
                    [
                        "Lea closes the post",
                        "Send !solved",
                        [
                            ["Lea", "<code>!solved</code>"],
                            ["NeonFlux", "Marked as solved and closed"],
                        ],
                    ],
                ],
            )
        },
        lev(d) {
            let xp = 1570
            const lg = room(
                d,
                "lev",
                "You're nearly at level 4, which earns a role. Send a message",
                '<div class="rank"><b id="lv">Level 3</b><span id="lx"></span><div class="bar2"><i id="lb"></i></div></div><button class="main" id="dgo">Send a message</button>',
                "<span>#</span> general",
            )
            M(lg, "Mia", "Good game last night")
            M(lg, "Ben", "That last round was close")
            M(lg, "You", "Same time this week?")
            const say = ["I'll bring the snacks", "Who's hosting?", "See you all then", "Count me in"]
            let n = 0
            const up = () => {
                const l = Math.floor(Math.sqrt(xp / 100)),
                    a = 100 * l * l,
                    b = 100 * (l + 1) * (l + 1)
                $("lv").textContent = "Level " + l
                $("lx").textContent = `${xp - a} of ${b - a} XP to level ${l + 1}`
                $("lb").style.setProperty("--v", ((xp - a) / (b - a)) * 100 + "%")
            }
            up()
            $("dgo").onclick = () => {
                const was = Math.floor(Math.sqrt(xp / 100))
                xp += 15
                M(lg, "You", say[n++ % say.length])
                up()
                const l = Math.floor(Math.sqrt(xp / 100))
                if (l > was) later(() => M(lg, "NeonFlux", `You reached level ${l} and earned the Regular role`), 300)
            }
        },
        eve(d) {
            const lg = room(
                d,
                "eve",
                "Say whether you're coming, then jump ahead to the reminder",
                '<div class="evc"><b>Game night</b><span>Saturday, 20:00 Berlin time</span><span>Bring your own snacks</span></div><div class="row seg" role="group" aria-label="Your answer"><button data-v="going" aria-pressed="false">Going</button><button data-v="maybe" aria-pressed="false">Maybe</button><button data-v="not-going" aria-pressed="false">Not going</button></div><div class="who" id="who"></div><button class="alt" id="dgo">Jump to the reminder</button>',
                "<span>#</span> events",
            )
            M(
                lg,
                "NeonFlux",
                "New event: Game night, Saturday at 20:00. React ✅, ❔ or ❌, or send <code>!event rsvp gamenight going</code>",
            )
            M(lg, "Mia", "<code>!event rsvp gamenight going</code>")
            M(lg, "Ben", "<code>!event rsvp gamenight going</code>")
            let me = null
            const base = ["Mia", "Ben", "Lea"],
                up = () => {
                    const g = me === "going" ? ["You", ...base] : base
                    $("who").innerHTML =
                        g.map((w) => `<i class="av" style="--h:${HUES[w]}" title="${w}">${w[0]}</i>`).join("") +
                        `<span>${g.length} going${me === "maybe" ? ", you might" : ""}</span>`
                }
            up()
            d.querySelectorAll(".seg button").forEach((b) => {
                b.onclick = () => {
                    me = b.dataset.v
                    d.querySelectorAll(".seg button").forEach((x) => x.setAttribute("aria-pressed", String(x === b)))
                    up()
                    M(lg, "You", `<code>!event rsvp gamenight ${me}</code>`)
                }
            })
            $("dgo").onclick = () => {
                M(lg, "", "Saturday, 19:30", "sys")
                M(lg, "NeonFlux", "Reminder: Game night starts in 30 minutes")
            }
        },
        pro(d) {
            const lg = room(
                d,
                "pro",
                "Change Ana's page and watch",
                '<label class="sl">Bio<input type="text" id="pa" value="I build tiny robots" maxlength="120"></label><label class="sl">Link<input type="text" id="pl" value="ana.example" maxlength="60"></label><div class="row seg" role="group" aria-label="Accent color"><button data-c="#6ea0ff" aria-pressed="true">Blue</button><button data-c="#b07fff" aria-pressed="false">Purple</button><button data-c="#ff7ac0" aria-pressed="false">Pink</button></div>',
                "Ana's page",
                '<div class="pfc" id="pfc"><i class="av big" style="--h:230">A</i><b>Ana</b><span id="pA"></span><a id="pL"></a><div class="pfm"><em>Showcase</em><div class="pfg"><i style="background-image:url(/art/neonflux-bot.webp)">Tiny robot</i><i style="background-image:url(/art/b-18-api-book.webp)">Code notebook</i><i style="background-image:url(/art/b-13-events-bell.webp)">Brass bell</i></div></div></div>',
            )
            const up = () => {
                $("pA").textContent = $("pa").value
                $("pL").textContent = $("pl").value
            }
            $("pa").oninput = up
            $("pl").oninput = up
            up()
            d.querySelectorAll(".seg button").forEach((b) => {
                b.onclick = () => {
                    d.querySelectorAll(".seg button").forEach((x) => x.setAttribute("aria-pressed", String(x === b)))
                    lg.style.setProperty("--pc", b.dataset.c)
                }
            })
        },
        msg(d) {
            const lg = room(
                d,
                "msg",
                "Write an announcement now and let it go out later",
                '<label class="sl">Message<input type="text" id="mt" value="Season 3 starts Saturday. Bring friends" maxlength="80"></label><p class="drule">Goes to <code>#announcements</code>, Saturday at 09:00</p><button class="main" id="dgo">Schedule it</button>',
                "<span>#</span> announcements",
            )
            M(lg, "NeonFlux", "The server is moving to new rules on Monday")
            M(lg, "NeonFlux", "Patch notes are up in #updates")
            M(lg, "NeonFlux", "Season 2 ends this week. Thanks for playing")
            const go = $("dgo")
            go.onclick = () => {
                if (!go.dataset.s) {
                    go.dataset.s = "1"
                    go.dataset.t = $("mt").value
                    $("mt").disabled = true
                    go.textContent = "Jump to Saturday"
                    M(lg, "", "Announcement scheduled", "sys")
                } else {
                    go.disabled = true
                    go.textContent = "Published"
                    M(lg, "", "Saturday, 09:00", "sys")
                    M(lg, "NeonFlux", esc(go.dataset.t))
                }
            }
        },
        voi(d) {
            const owners = ["Mia", "Sam", "Ben"]
            let rooms = ["Mia", "Sam"]
            const lg = room(
                d,
                "voi",
                "People join one channel, and each gets a room of their own",
                `<button class="main" id="dgo">Ben joins</button><button class="alt" id="dex">Everyone leaves</button>`,
                "Voice channels",
            )
            lg.classList.add("vt")
            const draw = () => {
                lg.innerHTML =
                    '<div class="vc gen">Join to create</div>' +
                    rooms
                        .map(
                            (r) =>
                                `<div class="vc"><span>${esc(r + "'s room")}</span><i class="av" style="--h:${HUES[r] ?? 240}">${r[0]}</i></div>`,
                        )
                        .join("") +
                    (rooms.length ? "" : '<p class="vn">No rooms right now</p>')
            }
            draw()
            $("dgo").onclick = () => {
                if (rooms.length < 3) rooms.push(owners[rooms.length])
                $("dgo").textContent = rooms.length < 3 ? `${owners[rooms.length]} joins` : "All three have rooms"
                $("dgo").disabled = rooms.length >= 3
                draw()
            }
            $("dex").onclick = () => {
                rooms = []
                $("dgo").textContent = "Mia joins"
                $("dgo").disabled = false
                draw()
            }
        },
    }
    function modBlock() {
        return `<section class="sec pad"><p class="exm">Example</p><h2>Warn Sam and see what the limit does</h2><p class="lead">Move the numbers and press Warn Sam</p>
<div class="sim sim3"><div class="ring" id="ring"><svg viewBox="0 0 100 100" aria-hidden="true"><defs><linearGradient id="rg" x1="0" x2="1"><stop offset="0" stop-color="#6ea0ff"/><stop offset="1" stop-color="#b07fff"/></linearGradient></defs><g id="segs"></g></svg><div class="ava"><b id="sam">Sam</b><span id="samst">No warnings</span></div></div>
<div class="ctrl"><div class="slr"><label class="sl">Warnings<output id="oW">3</output><input id="iW" type="range" min="2" max="20" value="3"></label><label class="sl">In days<output id="oD">30</output><input id="iD" type="range" min="1" max="365" value="30"></label><label class="sl">Timeout<output id="oT">1 hour</output><input id="iT" type="range" min="0" max="5" value="2"></label></div><p class="say2" id="say2"></p><p class="cmd" id="cmd"></p><div class="acts"><button class="main" id="warn">Warn Sam</button><button class="again" id="reset">Start again</button></div></div><div class="cw"><div class="cwh"><span>#</span> staff-log</div><div class="cwb" id="mfeed"></div></div></div>
<div class="steps" id="steps"><div class="st">Your permission is checked first</div><div class="st">The case is saved with your reason</div><div class="st">Sam gets a DM saying why</div><div class="st">It goes to the staff log</div></div></section>`
    }
    function modInit() {
        const T_ = [
            ["10m", "10 minutes"],
            ["30m", "30 minutes"],
            ["1h", "1 hour"],
            ["2h", "2 hours"],
            ["1d", "1 day"],
            ["7d", "7 days"],
        ]
        let n = 0,
            cs = 41,
            out = false,
            busy = false,
            modGen = 0
        const iW = $("iW"),
            iD = $("iD"),
            iT = $("iT"),
            ring = $("ring")
        const draw = () => {
            const N = +iW.value,
                C = 2 * Math.PI * 44,
                gap = N > 10 ? 1.2 : 2.4,
                len = C / N - gap
            $("segs").innerHTML = Array.from(
                { length: N },
                (_, i) =>
                    `<circle cx="50" cy="50" r="44" stroke-dasharray="${len} ${C - len}" stroke-dashoffset="${-i * (C / N)}" class="${i < n ? "on" : ""}"/>`,
            ).join("")
            $("oW").textContent = N
            $("oD").textContent = iD.value
            $("oT").textContent = T_[+iT.value][1]
            $("say2").textContent =
                `A timeout of ${T_[+iT.value][1]} after ${N} warnings in ${iD.value} day${iD.value == 1 ? "" : "s"}`
            $("cmd").textContent = `!mod warn-limit ${N} ${iD.value} ${T_[+iT.value][0]}`
            $("samst").textContent = out ? `Timed out, ${out}` : n ? `${n} of ${N} warnings` : "No warnings"
        }
        const steps = [...$("steps").children]
        const say = (who, t) => M($("mfeed"), who, t)
        const seedLog = () => {
            say("NeonFlux", "Case #39: Timeout of @Alex for 10 minutes. Reason: Arguing in #general")
            say("NeonFlux", "Case #40: Warning of @Alex. Reason: Spam in #general")
            say("Mod", "Alex has been told. Keeping an eye on it")
        }
        seedLog()
        const warn = () => {
            if (busy || out) return
            const turn = modGen
            busy = true
            steps.forEach((s) => s.classList.remove("on"))
            const d = motion ? 260 : 0
            steps.forEach((s, i) =>
                setTimeout(() => {
                    if (turn !== modGen) return
                    s.classList.add("on")
                }, i * d),
            )
            setTimeout(() => {
                if (turn !== modGen) return
                busy = false
                if (!$("mfeed")) return
                n++
                const hit = n >= +iW.value
                say(
                    "NeonFlux",
                    `Case #${cs}: Warning of @Sam. Reason: Spam in #general. Sam got a DM saying why${hit ? `. Warning limit reached, see case #${cs + 1}` : ""}`,
                )
                cs++
                if (hit) {
                    out = T_[+iT.value][1]
                    ring.classList.add("out")
                    say(
                        "NeonFlux",
                        `Case #${cs}: Timeout of @Sam for ${T_[+iT.value][1]}. Reason: Automatic: ${iW.value} warnings in ${iD.value} day${iD.value == 1 ? "" : "s"}`,
                    )
                    cs++
                }
                if (motion) {
                    ring.classList.remove("boom")
                    ring.getBoundingClientRect()
                    ring.classList.add("boom")
                    const r = ring.getBoundingClientRect()
                    ripple(r.left + r.width / 2, r.top + r.height / 2)
                }
                draw()
                $("warn").disabled = Boolean(out)
            }, d * 2)
        }
        ;[iW, iD, iT].forEach((x) =>
            x.addEventListener("input", () => {
                if (+iW.value <= n && !out) n = Math.max(0, +iW.value - 1)
                draw()
            }),
        )
        $("warn").addEventListener("click", warn)
        $("reset").addEventListener("click", () => {
            modGen++
            busy = false
            n = 0
            out = false
            ring.classList.remove("out", "boom")
            $("mfeed").innerHTML = ""
            seedLog()
            steps.forEach((s) => s.classList.remove("on"))
            $("warn").disabled = false
            draw()
        })
        draw()
    }
    function rolesBlock() {
        const m = [
            ["Region", "pick one", ["Europe", "Americas", "Asia"], 1],
            ["Games", "as many as you like", ["Valheim", "Factorio", "Rocket League"], 0],
        ]
        return `<section class="sec pad"><p class="exm">Example</p><h2>Claim a role</h2><p class="lead">This is the member's page on the website. Your card changes as you claim</p>
<div class="mc"><div class="me" id="me"><b>You</b><span class="mej">Member</span><div id="chips"></div></div><div class="mn">${m.map((x, i) => `<div data-s="${String(x[3])}"><h3>${String(x[0])}<small>${String(x[1])}</small></h3>${x[2].map((r) => `<div class="rl"><span>${r}</span><button data-r="${r}" data-m="${i}">Claim</button></div>`).join("")}</div>`).join("")}</div></div>
<button class="again" id="rag">Start again</button><p class="alt2">Prefer chat? Members can react to a message to get the role instead</p></section>`
    }
    function rolesInit() {
        const tc = { Europe: "#6ea0ff", Americas: "#b07fff", Asia: "#ff7ac0" }
        const chips = $("chips")
        let gen = 0
        const sync = () => {
            const on = [...document.querySelectorAll(".rl button.on")]
            chips.innerHTML = on.map((b) => `<em>${esc(b.dataset.r)}</em>`).join("")
            const reg = on.find((b) => tc[b.dataset.r])
            $("me").style.setProperty("--tc", reg ? tc[reg.dataset.r] : "#5a57e8")
        }
        $("rag").onclick = () => {
            gen++
            document.querySelectorAll(".rl button").forEach((b) => {
                b.disabled = false
                b.classList.remove("on", "wait")
                b.textContent = "Claim"
            })
            sync()
        }
        document.querySelectorAll(".rl button").forEach((b) =>
            b.addEventListener("click", () => {
                if (b.disabled || b.classList.contains("wait")) return
                const turn = gen
                const wrap = b.closest("[data-s]"),
                    single = wrap.dataset.s === "1",
                    was = b.classList.contains("on")
                b.disabled = true
                b.classList.add("wait")
                b.textContent = "Waiting"
                setTimeout(
                    () => {
                        if (turn !== gen || !b.isConnected) return
                        b.disabled = false
                        b.classList.remove("wait")
                        if (single && !was)
                            wrap.querySelectorAll("button.on").forEach((x) => {
                                x.classList.remove("on")
                                x.textContent = "Claim"
                            })
                        b.classList.toggle("on", !was)
                        b.textContent = was ? "Claim" : "Drop"
                        sync()
                    },
                    motion ? 520 : 0,
                )
            }),
        )
    }
    function feature(k) {
        const f = byK[k]
        if (!f) return
        const i = FE.indexOf(f),
            nx = FE[(i + 1) % FE.length],
            pv = FE[(i - 1 + FE.length) % FE.length],
            v = $("v-f")
        const letters = f.n
            .split("")
            .map((c, j) => `<span style="--k:${j}">${c === " " ? "&nbsp;" : c}</span>`)
            .join("")
        const links = [...featureDocs(f), ...featureExtraLinks(f)]
            .map(([href, label]) => `<a href="${href}">${label}</a>`)
            .join("")
        v.innerHTML = `<div class="fh pad ${f.cls || "floaty"}" style="--len:${f.n.length};--tc:${TINT[k]}"><nav class="fcrumb" aria-label="Breadcrumb"><a class="fback" href="/"><svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M19 12H5M11 18l-6-6 6-6"/></svg>Home</a><span class="fsep" aria-hidden="true">/</span><span class="fcur" aria-current="page">${f.n}</span></nav><h1><span class="sr-only">${esc(f.n)}</span><span aria-hidden="true">${letters}</span></h1><p>${f.l}</p>${{ tic: "39-support-lifebuoy", eve: "13-events-bell", msg: "32-announce-megaphone" }[k] ? lv({ tic: "39-support-lifebuoy", eve: "13-events-bell", msg: "32-announce-megaphone" }[k], "ic", true) : `<img class="ic" src="${art(k)}" alt="" decoding="async">`}</div><section class="pad fdm"><div class="scnd" style="--tc:${TINT[k]}">${k === "mod" ? modBlock() : k === "roles" ? rolesBlock() : demoBlock()}</div></section>
<section class="sec pad fcv"><h2>What it covers</h2><div class="two"><div><ul class="facts">${f.f.map((x, idx) => `<li style="--fi:${idx}">${esc(x)}</li>`).join("")}</ul><div class="src">${links}</div><div class="acts"><a class="main" href="${dashboardUrl}">Open dashboard</a></div></div></div></section>
<nav class="nxs pad" aria-label="Other features"><a class="nx" href="${featurePath(pv)}"><img src="${art(pv.k)}" alt="" loading="lazy" decoding="async"><span><small>Previous</small><b>${pv.n}</b></span></a><a class="nx nt" href="${featurePath(nx)}"><span><small>Next</small><b>${nx.n}</b></span><img src="${art(nx.k)}" alt="" loading="lazy" decoding="async"></a></nav><footer class="foot pad"><strong class="foot-brand"><span class="nf-mark" aria-hidden="true" style="--mark-size:20px"><img src="/favicon-48.png" alt="" width="20" height="20" decoding="async"></span><span>NeonFlux, open source under Apache 2.0</span></strong><a href="${dashboardUrl}">Dashboard</a><a href="/docs/">Docs</a><a href="https://github.com/NeonTechSpace/NeonFlux">GitHub</a><a href="https://github.com/NeonTechSpace/NeonFlux/blob/main/docs/SECURITY.md">Security</a><p class="lgl">NeonFlux is an independent project. It is not affiliated with, endorsed by or sponsored by Fluxer</p></footer>`
        if (k === "mod") modInit()
        else if (k === "roles") rolesInit()
        else DEMO[k]($("dm"))
        watch()
        enhance(v)
        if (f.cls === "slam" && motion)
            setTimeout(() => {
                const r = v.querySelector(".ic")?.getBoundingClientRect()
                if (r) ripple(r.left + r.width / 2, r.top + r.height * 0.8)
            }, 800)
    }
    const canonical = document.querySelector('link[rel="canonical"]')
    let navLink = false,
        lastPlace = location.pathname + location.hash,
        activeFeature = pageFeature(),
        activeNa = location.hash === "#no-access"
    // Moving inside the page keeps the animation running, while the address stays a real one that can be shared and indexed
    const go = (place) => {
        history.pushState(null, "", place)
        route()
    }
    const placeChanged = () => {
        adoptOldLink()
        if (location.pathname + location.hash === lastPlace) return
        if (location.hash === "#main" && pageFeature() === activeFeature && !activeNa) {
            lastPlace = location.pathname + location.hash
            $("main")?.focus()
            return
        }
        route()
    }
    function setHeadingTag(el, tag) {
        if (!el || el.tagName === tag.toUpperCase()) return el
        const next = document.createElement(tag)
        for (const { name, value } of el.attributes) next.setAttribute(name, value)
        next.append(...el.childNodes)
        el.replaceWith(next)
        return next
    }
    function syncHeroHeading() {
        if (!hasHome) return
        const still = !motion
        setHeadingTag(document.querySelector(".calm-h"), still && !NA ? "h1" : "h2")
        setHeadingTag(document.querySelector(".calmna-h"), still && NA ? "h1" : "h2")
        setHeadingTag($("hword"), still ? "h2" : "h1")
    }
    function route(instant = false) {
        fmSet(false)
        const h = location.hash.slice(1),
            k = pageFeature(),
            na = h === "no-access",
            link = navLink
        navLink = false
        if (!k && !hasHome) {
            location.assign(location.pathname + location.hash)
            return
        }
        lastPlace = location.pathname + location.hash
        activeFeature = k
        activeNa = na
        const shown = k ? byK[k] : null
        document.title = shown ? featureTitle(shown) : homeTitle
        document.querySelector('meta[name="description"]').content = shown ? featureDescription(shown) : homeDescription
        canonical.href = new URL(location.pathname, canonical.href).href
        const run = () => {
            const away = NA || $("v-f").classList.contains("on")
            snapState = [!k, !na]
            root.classList.toggle("snap", motion && !k && !na)
            topBar.classList.remove("hide")
            fmb.toggleAttribute("data-active", !!k)
            syncTop()
            if (na !== NA && hasHome) {
                NA = na
                nf.classList.toggle("na", na)
                $("hword").textContent = na ? "Private" : "NeonFlux"
                autoT = null
                act = -1
                if (na) {
                    $("hacts").innerHTML =
                        `<a class="main" href="/">Back to the homepage</a><a class="alt" href="/docs/self-hosting/overview/">Run your own</a>`
                    knocks = 0
                    $("knr").textContent = ""
                } else {
                    $("hacts").innerHTML =
                        `<a class="main" href="#try">Try the tools</a><a class="alt" href="/docs/self-hosting/overview/">Run your own</a>`
                }
                markLinks($("hacts"))
                syncHeroHeading()
            }
            vHome?.classList.toggle("on", !k)
            $("v-f").classList.toggle("on", !!k)
            if (k) {
                if ($("stage")) $("stage").innerHTML = ""
                feature(k)
                window.scrollTo(0, 0)
                if (!instant) $("main")?.focus({ preventScroll: true })
                measureLayout()
                if (ready) ensureBG()
                else scheduleBG()
            } else {
                $("v-f").innerHTML = ""
                if (!$("stage").firstChild) deckShow(deckK)
                if (na) window.scrollTo(0, 0)
                else if (h && h !== "home" && h !== "main" && away && !link) window.scrollTo(0, homeY)
                else if (h && h !== "home" && $(h)) $(h).scrollIntoView()
                else if (!h || h === "home") window.scrollTo(0, homeY)
                if (!instant && (away || na)) $("main")?.focus({ preventScroll: true })
                if (motion && ready && !G && window.WebGL2RenderingContext) {
                    try {
                        initGL()
                    } catch {
                        noGL()
                    }
                }
                size()
                measureLayout()
                scrollP()
                if (B) sizeBG()
                else if (!motion || !heroCovers()) {
                    if (ready) ensureBG()
                    else scheduleBG()
                } else watchBG()
            }
            snapSync()
        }
        if (!instant && document.startViewTransition && motion) {
            // A quick second move skips the first one's animation, which is fine
            document.startViewTransition(run).ready.catch(() => {})
        } else run()
    }
    addEventListener("hashchange", placeChanged)
    addEventListener("popstate", placeChanged)
    $("knock")?.addEventListener("click", (e) => {
        knock = 1
        $("knr").textContent = KN[knocks % KN.length]
        knocks++
        ripple(
            e.clientX || stickMetrics.left + stickMetrics.width / 2,
            e.clientY || stickViewTop() + stickMetrics.height / 2,
        )
    })
    document.addEventListener("click", (e) => {
        const skip = e.target.closest(".skip-link")
        if (skip) {
            e.preventDefault()
            const target = $("main")
            if (target) {
                target.focus()
                target.scrollIntoView({ block: "start" })
            }
            return
        }
        const a = e.target.closest('.nf a[href="#"]')
        if (a) e.preventDefault()
        if (e.target.closest('a[href="/"]')) homeY = 0
        const inner = e.target.closest(hasHome ? 'a[href="/"], a[href^="/features/"]' : 'a[href^="/features/"]')
        if (inner && !e.metaKey && !e.ctrlKey && !e.shiftKey && !e.altKey && e.button === 0) {
            e.preventDefault()
            navLink = true
            go(inner.getAttribute("href"))
            return
        }
        const same = e.target.closest('a[href^="#"]')
        if (same && same.getAttribute("href").length > 1) {
            navLink = true
            if (same.getAttribute("href") === location.hash) {
                e.preventDefault()
                route()
            }
        }
    })
    /* ---------- motion switch ---------- */
    /* ---------- try it ---------- */
    let deckK = "mod"
    const TINT = {
        mod: "#8b6cff",
        auto: "#4f8bff",
        guard: "#6c7cff",
        roles: "#b07fff",
        ver: "#3fb6ff",
        wel: "#9a7cff",
        tic: "#7c8cff",
        help: "#4f8bff",
        lev: "#b07fff",
        eve: "#6ea0ff",
        pro: "#4fc3e8",
        msg: "#7c6cff",
        voi: "#a06cff",
    }
    function deckShow(k) {
        if (!hasHome) return
        deckK = k
        const pick = $("rail2").querySelector(`button[data-k="${k}"]`)
        $("rail2").scrollLeft = pick.offsetLeft - ($("rail2").clientWidth - pick.offsetWidth) / 2
        const f = byK[k],
            st = $("stage")
        $("rail2")
            .querySelectorAll("button")
            .forEach((b) => b.setAttribute("aria-pressed", String(b.dataset.k === k)))
        const mv = { tic: "39-support-lifebuoy", eve: "13-events-bell", msg: "32-announce-megaphone" }[k]
        st.innerHTML = `<div class="scn" style="--tc:${TINT[k]}"><div class="scnd"><div class="scna">${mv ? lv(mv, "ic") : `<img src="${art(k)}" alt="" loading="lazy" decoding="async">`}</div><div class="scnh"><div><h3>${f.n}</h3><p>${f.l}</p></div><a class="more" href="${featurePath(f)}">More about ${f.n}<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5 12h14M13 6l6 6-6 6"/></svg></a></div>${
            k === "mod" ? modBlock() : k === "roles" ? rolesBlock() : demoBlock()
        }</div></div>`
        if (k === "mod") modInit()
        else if (k === "roles") rolesInit()
        else DEMO[k]($("dm"))
        watch()
        enhance(st)
    }
    if (hasHome) {
        $("rail2").innerHTML = [
            ["Safety", ["mod", "auto", "guard", "ver"]],
            ["Members", ["wel", "roles", "pro"]],
            ["Support", ["tic", "help"]],
            ["Activity", ["lev", "eve", "msg", "voi"]],
        ]
            .map(
                ([t, ks]) =>
                    `<div class="dg" style="--n:${ks.length}"><small>${String(t)}</small><div>${ks
                        .map(
                            (k) =>
                                `<button data-k="${k}" aria-pressed="false"><img src="${art(k)}" alt="" loading="lazy"><span>${byK[k].n}</span></button>`,
                        )
                        .join("")}</div></div>`,
            )
            .join("")
        $("rail2").addEventListener("click", (e) => {
            const b = e.target.closest("button")
            if (b) deckShow(b.dataset.k)
        })
        /* ---------- the dashboard, as an example ---------- */
        const BW = [
            ["Tickets", true],
            ["Levels", false],
            ["Welcome messages", true],
            ["Automod", true],
        ]
        let bwSaved = BW.map((r) => r[1]),
            bwNow = bwSaved.slice()
        function bwDraw() {
            const dirty2 = bwNow.some((v, i) => v !== bwSaved[i])
            const bwl = $("bwl")
            if (!bwl.firstElementChild) {
                bwl.innerHTML =
                    BW.map(
                        (r, i) =>
                            `<div class="bwrow"><span>${r[0]}</span><button class="tog" type="button" role="switch" aria-label="${r[0]}" aria-checked="${bwNow[i]}" data-i="${i}"><i></i></button></div>`,
                    ).join("") + `<button class="main" id="bws" type="button" aria-disabled="${!dirty2}">Save</button>`
            }
            const rows = bwl.querySelectorAll(".bwrow")
            BW.forEach((_, i) => {
                const row = rows[i]
                if (!row) return
                const dirtyRow = bwNow[i] !== bwSaved[i]
                const label = row.querySelector("span")
                if (label) {
                    let note = label.querySelector("em")
                    if (dirtyRow && !note) {
                        note = document.createElement("em")
                        note.textContent = "Not saved yet"
                        label.append(note)
                    } else if (!dirtyRow && note) {
                        note.remove()
                    }
                }
                row.querySelector(".tog")?.setAttribute("aria-checked", String(bwNow[i]))
            })
            $("bws")?.setAttribute("aria-disabled", String(!dirty2))
        }
        $("bwl").addEventListener("click", (e) => {
            const t = e.target.closest(".tog")
            if (t) {
                bwNow[+t.dataset.i] = !bwNow[+t.dataset.i]
                bwDraw()
            } else if (e.target.closest("#bws")) {
                if (!bwNow.some((v, i) => v !== bwSaved[i])) return
                bwNow.forEach((v, i) => {
                    if (v !== bwSaved[i]) {
                        const a = document.createElement("div")
                        a.className = "bwe"
                        a.innerHTML = `<span class="bwe-msg"><b>You</b> changed ${BW[i][0]}</span><span class="bw-diff ${v ? "on" : "off"}">${bwSaved[i] ? "On" : "Off"} &rarr; ${v ? "On" : "Off"}</span>`
                        $("bwa").prepend(a)
                        while ($("bwa").children.length > 4) $("bwa").lastChild.remove()
                    }
                })
                bwSaved = bwNow.slice()
                bwDraw()
            }
        })
        $("bwa").innerHTML =
            `<div class="bwe"><span class="bwe-msg"><b>Alex</b> changed Warning limit</span><span class="bw-diff on">5 &rarr; 3</span></div><div class="bwe"><span class="bwe-msg"><b>Mia</b> changed Welcome messages</span><span class="bw-diff on">Off &rarr; On</span></div><div class="bwe"><span class="bwe-msg"><b>Alex</b> changed Tickets</span><span class="bw-diff on">Off &rarr; On</span></div><div class="bwe"><span class="bwe-msg"><b>Sam</b> changed Automod</span><span class="bw-diff on">Off &rarr; On</span></div>`
        bwDraw()
        $("bwr").innerHTML = ["Europe", "Game nights", "Announcements"]
            .map((r) => `<button class="alt" aria-pressed="false">${r}</button>`)
            .join("")
        $("bwr").addEventListener("click", (e) => {
            const b = e.target.closest("button")
            if (b) b.setAttribute("aria-pressed", String(b.getAttribute("aria-pressed") !== "true"))
        })
        document.querySelector(".bwt").addEventListener("click", (e) => {
            const b = e.target.closest("button")
            if (!b) return
            document.querySelectorAll(".bwt button").forEach((x) => x.setAttribute("aria-pressed", String(x === b)))
            document.querySelectorAll(".bwv").forEach((v) => (v.hidden = v.dataset.v !== b.dataset.v))
        })
        $("vote").addEventListener("click", (e) => {
            const btn = e.currentTarget
            const on = btn.getAttribute("aria-pressed") !== "true"
            btn.setAttribute("aria-pressed", String(on))
            btn.querySelector("b").textContent = on ? "15" : "14"
        })
        document.querySelectorAll("#stp pre").forEach((pre) => {
            const codeEl = pre.querySelector("code")
            const rawCode = codeEl.textContent ?? ""
            codeEl.innerHTML = rawCode
                .split("\n")
                .map((line) =>
                    line
                        .split(" ")
                        .map((w, i) =>
                            i === 0
                                ? `<span class="hc">${w}</span>`
                                : w.startsWith("--")
                                  ? `<span class="hf">${w}</span>`
                                  : /^https?:|\//.test(w)
                                    ? `<span class="hu">${w}</span>`
                                    : `<span class="hs">${w}</span>`,
                        )
                        .join(" "),
                )
                .join("\n")
            const b = document.createElement("button")
            b.type = "button"
            b.className = "cpy"
            b.textContent = "Copy"
            let copyTimer = 0
            b.addEventListener("click", () => {
                clearTimeout(copyTimer)
                navigator.clipboard
                    .writeText(rawCode)
                    .then(() => {
                        b.textContent = "Copied"
                        b.dataset.copied = "true"
                        delete b.dataset.error
                    })
                    .catch(() => {
                        b.textContent = "Select it"
                        b.dataset.error = "true"
                        delete b.dataset.copied
                    })
                    .finally(() => {
                        copyTimer = setTimeout(() => {
                            b.textContent = "Copy"
                            delete b.dataset.copied
                            delete b.dataset.error
                        }, 1500)
                    })
            })
            pre.append(b)
        })
        $("orb").innerHTML = FE.map((f, i) => {
            const t = (i / FE.length) * Math.PI * 2 + 0.26
            return `<a href="${featurePath(f)}" aria-label="${f.n}" title="${f.n}" style="left:${(50 + 45 * Math.cos(t)).toFixed(1)}%;top:${(50 + 41 * Math.sin(t)).toFixed(1)}%;--d:${(0.5 + (i % 3) * 0.5).toFixed(1)};--o:${i}"><img src="${art(f.k)}" alt="" loading="lazy"></a>`
        }).join("")
        let endMoveRaf = 0,
            endX = 0,
            endY = 0
        $("end").addEventListener("pointermove", (e) => {
            if (!motion || e.pointerType === "touch") return
            endX = e.clientX
            endY = e.clientY
            if (endMoveRaf) return
            endMoveRaf = requestAnimationFrame(() => {
                endMoveRaf = 0
                if (!endMetrics.width || !endMetrics.height) return
                const top = endMetrics.topDoc - scrollY
                $("orb").style.setProperty("--px", ((endX - endMetrics.left) / endMetrics.width - 0.5).toFixed(3))
                $("orb").style.setProperty("--py", ((endY - top) / endMetrics.height - 0.5).toFixed(3))
            })
        })
    }
    function bindPill(row) {
        if (row._pill) return
        const pill = document.createElement("i")
        pill.className = "pill"
        pill.setAttribute("aria-hidden", "true")
        row.prepend(pill)
        row._pill = pill
        const place = () => {
            const on = row.querySelector('button[aria-pressed="true"]')
            row.classList.toggle("haspill", !!on)
            if (!on || !on.offsetWidth) return
            pill.style.width = on.offsetWidth + "px"
            pill.style.height = on.offsetHeight + "px"
            pill.style.transform = `translate(${on.offsetLeft}px,${on.offsetTop}px)`
        }
        place()
        pill.getBoundingClientRect()
        pill.classList.add("go")
        new MutationObserver(place).observe(row, {
            subtree: true,
            attributes: true,
            attributeFilter: ["aria-pressed"],
        })
        new ResizeObserver(place).observe(row)
    }
    function markLinks(scope = nf) {
        scope.querySelectorAll('a[href^="http"]:not([target])').forEach((l) => {
            l.target = "_blank"
            l.rel = "noopener"
        })
    }
    function bindPills(scope = nf) {
        scope.querySelectorAll(".dock,.bwt,.seg:not(.multi)").forEach(bindPill)
    }
    function enhance(scope = nf) {
        markLinks(scope)
        bindPills(scope)
    }
    if ($("tbk")) $("tbk").innerHTML = lv("12-data-database")
    document.addEventListener("click", (e) => {
        if (!motion) return
        const b = e.target.closest(".scnd .main,.scnd .chk2 button,.scnd .rl button")
        const pn = b && b.closest(".scnd")
        if (!pn) return
        pn.classList.remove("sw")
        pn.getBoundingClientRect()
        pn.classList.add("sw")
        const key = pageFeature() ?? deckK,
            obj = pn.querySelector(".scna > *") || document.querySelector("#v-f .fh .ic"),
            kind =
                {
                    mod: "strike",
                    auto: "strike",
                    ver: "strike",
                    eve: "swing",
                    msg: "swing",
                    voi: "swing",
                    lev: "swing",
                    tic: "spin",
                }[key] || "lift"
        if (obj) {
            obj.classList.remove("act-strike", "act-swing", "act-spin", "act-lift")
            obj.getBoundingClientRect()
            obj.classList.add("act-" + kind)
        }
    })
    {
        const items = [...document.querySelectorAll("#faq details")]
        const shut = (d, instant) => {
            if (!d.open) return
            const p = d.querySelector("p")
            d.classList.remove("on")
            if (instant || !motion) return void (d.open = false)
            const a = p.animate(
                [
                    { height: p.offsetHeight + "px", opacity: 1 },
                    { height: 0, opacity: 0, paddingTop: 0, paddingBottom: 0 },
                ],
                { duration: 220, easing: "cubic-bezier(0.32, 0.72, 0, 1)" },
            )
            a.onfinish = () => {
                if (!d.classList.contains("on")) d.open = false
            }
        }
        items.forEach((d) =>
            d.querySelector("summary").addEventListener("click", (e) => {
                e.preventDefault()
                if (d.classList.contains("on")) return shut(d)
                items.filter((o) => o !== d).forEach((o) => shut(o))
                d.open = true
                d.classList.add("on")
                if (!motion) return
                const p = d.querySelector("p")
                p.animate(
                    [
                        { height: 0, opacity: 0, paddingTop: 0, paddingBottom: 0 },
                        { height: p.offsetHeight + "px", opacity: 1 },
                    ],
                    { duration: 280, easing: "cubic-bezier(0.32, 0.72, 0, 1)" },
                )
            }),
        )
    }
    enhance(nf)
    const tog = $("tog")
    const fxSection = $("fluxerly")
    let tiltCard = null
    function clearTiltCard(card = tiltCard) {
        if (!card) return
        delete card.dataset.tilting
        card.style.removeProperty("--rx")
        card.style.removeProperty("--ry")
        card.style.removeProperty("--tx")
        card.style.removeProperty("--ty")
        card.style.removeProperty("--gx")
        card.style.removeProperty("--gy")
        if (card === tiltCard) tiltCard = null
    }
    if (window.matchMedia?.("(hover: hover) and (pointer: fine)").matches) {
        nf.addEventListener(
            "pointermove",
            (e) => {
                if (!motion || e.pointerType === "touch") return
                const card = e.target.closest?.(".fx-card, #more .tile, .pfi .lv")
                if (card !== tiltCard) clearTiltCard()
                if (!card) return
                tiltCard = card
                const rect = card.getBoundingClientRect()
                if (!rect.width || !rect.height) return
                const px = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width))
                const py = Math.max(0, Math.min(1, (e.clientY - rect.top) / rect.height))
                const nx = px * 2 - 1
                const ny = py * 2 - 1
                const maxTilt = Math.min(2.6, Math.max(1.2, 620 / Math.max(rect.width, rect.height)))
                card.dataset.tilting = "on"
                card.style.setProperty("--rx", `${(-ny * maxTilt).toFixed(2)}deg`)
                card.style.setProperty("--ry", `${(nx * maxTilt).toFixed(2)}deg`)
                card.style.setProperty("--tx", `${(nx * 8).toFixed(2)}px`)
                card.style.setProperty("--ty", `${(ny * 6).toFixed(2)}px`)
                card.style.setProperty("--gx", `${(px * 100).toFixed(1)}%`)
                card.style.setProperty("--gy", `${(py * 100).toFixed(1)}%`)
            },
            { passive: true },
        )
        nf.addEventListener("pointerleave", () => clearTiltCard(), { passive: true })
    }
    let fxMascot = null
    let fxNear = false
    let fxLoading = false
    let fxMod = null
    function syncFluxerlyMascot() {
        if (!fxSection) return
        if (!motion) {
            if (fxMascot) {
                fxMascot.dispose()
                fxMascot = null
            }
            return
        }
        if (fxMascot || fxLoading || !fxNear) return
        fxLoading = true
        ;(fxMod ? Promise.resolve(fxMod) : import("./fluxerly-mascot.js"))
            .then((mod) => {
                fxMod = mod
                fxLoading = false
                if (!motion || fxMascot) return
                fxMascot = mod.mountFluxerlyMascot(fxSection)
            })
            .catch(() => {
                fxLoading = false
            })
    }
    if (fxSection && "IntersectionObserver" in window) {
        new IntersectionObserver(
            (entries) => {
                fxNear = entries.some((entry) => entry.isIntersecting)
                if (fxNear) syncFluxerlyMascot()
            },
            { rootMargin: "240px 0px" },
        ).observe(fxSection)
    }
    function applyMotion() {
        const home = homeOn(),
            restEl = $("rest"),
            rb = restEl ? restEl.getBoundingClientRect().top : 1,
            anc =
                home && restEl && restEl.offsetHeight && rb <= 0
                    ? (() => {
                          const c =
                              [...restEl.children].find(
                                  (e) => e.offsetHeight && e.getBoundingClientRect().bottom > 0,
                              ) || restEl.firstElementChild
                          return { c, d: -c.getBoundingClientRect().top }
                      })()
                    : null
        tog.setAttribute("aria-checked", String(motion))
        root.toggleAttribute("data-still", !motion)
        root.classList.toggle("still", !motion)
        nf.classList.toggle("still", !motion)
        syncHeroHeading()
        syncFluxerlyMascot()
        bgDirty = true
        if (!motion) {
            autoT = null
            p = tp
            if (G) G.mx = G.my = null
            if (B) B.mx = B.my = null
            rp = [0, 0, 9]
            clearTiltCard()
        }
        snapSync()
        if (motion && ready && home) {
            if (!G && document.fonts) {
                try {
                    initGL()
                } catch {
                    noGL()
                    return
                }
            }
            size()
        }
        startFrame()
        if (home && ready) {
            if (anc) {
                const e = anc.c.offsetHeight ? anc.c : anc.c.nextElementSibling
                window.scrollTo(0, e.getBoundingClientRect().top + scrollY + (e === anc.c ? anc.d : 0))
            } else window.scrollTo(0, 0)
            measureLayout()
            snapSync()
            lastY = scrollY
            document.querySelector(".top").classList.remove("hide")
        } else {
            measureLayout()
        }
        if (!B) {
            if (!motion || !heroCovers()) {
                if (ready) ensureBG()
                else scheduleBG()
            } else watchBG()
        }
    }
    let ready = false
    tog.addEventListener("click", () => {
        ready = true
        motion = !motion
        store.set(motion ? "on" : "off")
        applyMotion()
    })
    /* ---------- main loop ---------- */
    function noGL() {
        motion = false
        $("tog").style.display = "none"
        applyMotion()
    }
    function scrollP(y = scrollY) {
        if (!root.classList.contains("page") || NA) return
        const step = pinStep || stickMetrics.height
        if (!step) return
        const endY = heroEndY(),
            now = performance.now()
        if (y > endY + 2) {
            if (y >= restTop + 2 && !heroReentering) {
                heroTargetUntil = 0
                heroReenterUntil = 0
            }
            if (heroReentering) heroReenterUntil = Math.max(heroReenterUntil, now + 380)
            if (now < heroTargetUntil) {
                const targetY = heroTarget > 3 ? restTop : pinTop + heroTarget * step
                if (Math.abs(y - targetY) > 12) return
                heroTargetUntil = 0
            }
            idx = 3
            heroTarget = y >= restTop - 2 ? 4 : 3
            tp = STOP[3]
            return
        }
        if (heroReentering) {
            heroReentering = false
            heroReenterUntil = Math.max(heroReenterUntil, now + 380)
        }
        if (now < heroReenterUntil && y > endY - step * 0.55) {
            idx = 3
            heroTarget = 3
            tp = STOP[3]
            return
        }
        if (now < heroTargetUntil) {
            const targetY = heroTarget > 3 ? restTop : pinTop + heroTarget * step
            if (Math.abs(y - targetY) > 12) return
            heroTargetUntil = 0
        }
        idx = Math.max(0, Math.min(3, Math.round((y - pinTop) / step)))
        heroTarget = idx
        tp = STOP[idx]
    }
    let scrollRaf = 0
    addEventListener(
        "scroll",
        () => {
            if (scrollRaf) return
            scrollRaf = requestAnimationFrame(() => {
                scrollRaf = 0
                const y = scrollY
                if (homeOn() && !NA) homeY = y
                snapSync(y)
                scrollP(y)
                if (!motion) p = tp
                const top = topBar
                syncTop(y)
                if (Math.abs(y - lastY) > 6) {
                    top.classList.toggle("hide", y > lastY && y > hideFrom() && !fmOpen())
                    lastY = y
                }
                if (!B && !heroCovers(y)) ensureBG()
            })
        },
        { passive: true },
    )
    let running = false,
        snapState = [true, true],
        heroReentering = false,
        heroReenterUntil = 0,
        wlock = 0,
        wlast = 0,
        wprev = 0,
        wheelAcc = 0,
        wheelDir = 0,
        wheelGestureLocked = false
    const inHero = () => hasHome && motion && snapState[0] && snapState[1] && root.classList.contains("page"),
        restY = () => restTop,
        heroEndY = () => pinTop + (pinStep || stickMetrics.height) * 3
    function hideFrom() {
        if (!homeOn()) return 70
        if (NA) return Infinity
        return restTop + 1
    }
    const heroCovers = (y = scrollY) => !NA && homeOn() && motion && y <= restTop - innerHeight + 2
    function snapSync(y = scrollY) {
        root.classList.toggle("snap", motion && snapState[0] && snapState[1] && y < restTop - 1)
    }
    function stepHero(dir) {
        const y = scrollY,
            ry = restY(),
            endY = heroEndY(),
            step = pinStep || stickMetrics.height,
            now = performance.now()
        if (!step || y > ry + 2) return false
        // Mirror the downward snap (Step 3 -> #rest): any upward step from #rest or the transition zone
        // snaps straight back to Step 3 fully in view without skipping early to Step 2
        if (y > endY + 2) {
            if (dir > 0) {
                heroReentering = false
                heroReenterUntil = 0
                heroTarget = 4
                heroTargetUntil = now + (motion ? 900 : 120)
                window.scrollTo({ top: ry, behavior: motion ? "smooth" : "auto" })
                return true
            }
            heroReentering = true
            heroReenterUntil = now + (motion ? 750 : 120)
            wlock = Math.max(wlock, heroReenterUntil)
            jump(3)
            return true
        }
        const cur = now < heroTargetUntil ? heroTarget : Math.max(0, Math.min(3, Math.round((y - pinTop) / step)))
        if (cur >= 4 && dir > 0) return false
        const n = cur + dir
        if (n < 0) {
            heroTarget = 0
            heroTargetUntil = now + 200
            return true
        }
        if (n > 3) {
            heroReentering = false
            heroReenterUntil = 0
            heroTarget = 4
            heroTargetUntil = now + (motion ? 900 : 120)
            idx = 3
            tp = STOP[3]
            if (!motion) p = tp
            setAct(NA ? 4 : 3)
            window.scrollTo({ top: ry, behavior: motion ? "smooth" : "auto" })
        } else jump(n)
        return true
    }
    addEventListener(
        "wheel",
        (e) => {
            if (fmOpen()) {
                if (e.target.closest?.(".fmp")) return
                fmSet(false)
            }
            if (!inHero() || e.ctrlKey || !e.deltaY) return
            const y = scrollY,
                ry = restY(),
                endY = heroEndY(),
                now = performance.now(),
                dyPx = e.deltaMode === 1 ? e.deltaY * 36 : e.deltaMode === 2 ? e.deltaY * innerHeight : e.deltaY
            // Below #rest: allow normal scrolling, except catch an upward scroll crossing into the hero
            // so scrolling up mirrors scrolling down and snaps cleanly back to Step 3
            if (y > ry + 2) {
                if (e.deltaY < 0 && y + dyPx < ry + 2) {
                    e.preventDefault()
                    wheelAcc = 0
                    wheelGestureLocked = true
                    wheelDir = -1
                    wlast = now
                    wprev = e.deltaY
                    heroReentering = true
                    heroReenterUntil = now + 750
                    wlock = now + 750
                    jump(3)
                }
                return
            }
            if ((y >= ry - 2 && e.deltaY > 0) || (heroTarget >= 4 && now < heroTargetUntil && e.deltaY > 0)) return
            e.preventDefault()
            // While snapping up from #rest back into Step 3, absorb extra upward ticks and trackpad inertia
            // until the hero is fully in view and settled so Step 3 never stutters or skips early to Step 2
            if (e.deltaY < 0 && (y > endY + 6 || heroReentering || now < heroReenterUntil)) {
                const alreadySnapping = heroTarget === 3 && (heroReentering || now < heroTargetUntil)
                const continuingGesture = now - wlast <= 160
                wheelAcc = 0
                wheelGestureLocked = true
                wheelDir = -1
                wlast = now
                wprev = e.deltaY
                if (!alreadySnapping && y > endY + 6) {
                    heroReentering = true
                    heroReenterUntil = now + 750
                    wlock = now + 750
                    jump(3)
                } else if (continuingGesture) {
                    heroReenterUntil = Math.max(heroReenterUntil, now + 260)
                    wlock = Math.max(wlock, now + 260)
                }
                return
            }
            if (e.deltaY > 0 && (heroReentering || now < heroReenterUntil)) {
                heroReentering = false
                heroReenterUntil = 0
                wlock = 0
                wheelGestureLocked = false
                stepHero(1)
                return
            }
            const dir = Math.sign(e.deltaY),
                abs = Math.abs(e.deltaY),
                gap = now - wlast,
                sameDelta = Math.abs(abs - Math.abs(wprev)) < 1.5,
                inInertia = wheelGestureLocked && dir === wheelDir && gap <= 160,
                wheelNotch =
                    e.deltaMode !== 0 ||
                    (!inInertia &&
                        abs >= 80 &&
                        Number.isInteger(e.deltaY) &&
                        (abs % 100 === 0 || abs % 120 === 0 || (sameDelta && gap > 45)))
            if (wheelNotch) {
                wheelAcc = 0
                wheelGestureLocked = false
                if (now < wlock && dir === wheelDir) {
                    wlast = now
                    wprev = e.deltaY
                    return
                }
                wlock = now + 260
                wheelDir = dir
                wlast = now
                wprev = e.deltaY
                stepHero(dir)
                return
            }
            // Smooth trackpad gesture: one swipe advances one step, and inertia tail does not trigger extra steps
            if (dir !== wheelDir || gap > 160) {
                wheelAcc = 0
                wheelGestureLocked = false
                if (dir !== wheelDir) wlock = 0
            } else if (wheelGestureLocked && now >= wlock && abs > Math.abs(wprev) * 2.2 + 12) {
                wheelAcc = 0
                wheelGestureLocked = false
            }
            wheelDir = dir
            wlast = now
            wprev = e.deltaY
            if (wheelGestureLocked || now < wlock) return
            wheelAcc += e.deltaY
            if (Math.abs(wheelAcc) < 32) return
            wheelAcc = 0
            wheelGestureLocked = true
            wlock = now + 420
            stepHero(dir)
        },
        { passive: false },
    )
    addEventListener("keydown", (e) => {
        if (!inHero() || e.target.closest?.("input,textarea,select,[role=application],.fm")) return
        const d = { ArrowDown: 1, PageDown: 1, " ": 1, ArrowUp: -1, PageUp: -1 }[e.key]
        if (!d || (e.key === " " && e.target.closest?.("button,a"))) return
        if (stepHero(e.shiftKey && e.key === " " ? -1 : d)) e.preventDefault()
    })
    document.querySelector(".top").addEventListener("focusin", (e) => e.currentTarget.classList.remove("hide"))
    let resizeRaf = 0
    const onResize = () => {
        if (resizeRaf) return
        resizeRaf = requestAnimationFrame(() => {
            resizeRaf = 0
            size()
            measureLayout()
            sizeBG()
            snapSync()
            scrollP()
            if (motion && homeOn() && G) drawHero()
            if (motion && desktop() && B) drawBG()
        })
    }
    new ResizeObserver(onResize).observe(nf)
    addEventListener("resize", onResize, { passive: true })
    const BG_FRAME_MS = 33
    let last = performance.now(),
        lastBgDraw = 0,
        slow = 0,
        okf = 0
    function startFrame() {
        if (!motion || document.hidden || running) return
        running = true
        last = performance.now()
        requestAnimationFrame(frame)
    }
    document.addEventListener("visibilitychange", () => {
        if (!document.hidden) startFrame()
    })
    function frame(now) {
        if (!motion || document.hidden) {
            running = false
            return
        }
        const dt = Math.min(0.1, (now - last) / 1000)
        last = now
        T += dt
        if (autoT !== null) {
            autoT += dt
            tp = Math.min(1, autoT / 24)
            if (autoT > 26) autoT = null
        }
        p += (tp - p) * (1 - Math.pow(0.002, dt))
        pm[0] += (pmT[0] - pm[0]) * 0.06
        pm[1] += (pmT[1] - pm[1]) * 0.06
        if (rp[2] < 8) rp[2] += dt
        if (visible && homeOn()) {
            drawHero()
            if (dt > 0.04) slow++
            else okf++
            if (slow > 35 && G && G.scale > 0.6) {
                G.scale = Math.max(0.6, G.scale - 0.15)
                slow = 0
                okf = 0
                size()
                measureLayout()
            }
            if (okf > 200) {
                if (G && G.scale < 1 && dt < 0.022) {
                    G.scale = Math.min(1, G.scale + 0.1)
                    size()
                    measureLayout()
                }
                slow = 0
                okf = 0
            }
        }
        if (desktop() && !heroCovers()) {
            if (!B) ensureBG()
            if (bgDirty || now - lastBgDraw >= BG_FRAME_MS) {
                drawBG()
                bgDirty = false
                lastBgDraw = now
            }
        }
        wStep(dt)
        setAct(NA ? 4 : idx)
        if (B && bgDirty && !(motion && desktop())) {
            drawBG()
            bgDirty = false
        }
        if (motion && !document.hidden) requestAnimationFrame(frame)
        else running = false
    }
    if (!window.WebGL2RenderingContext) noGL()
    else {
        applyMotion()
        ;(document.fonts?.ready ?? Promise.resolve())
            .then(() => {
                ready = true
                if (motion && !G && homeOn()) initGL()
                size()
                measureLayout()
                sizeBG()
            })
            .catch(noGL)
    }
    setAct(0)
    route(true)
    measureLayout()
    scrollP()
    startFrame()
})()
