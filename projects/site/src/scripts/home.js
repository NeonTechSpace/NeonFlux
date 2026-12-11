import { dashboardUrl } from "../dashboard-url.js"
import {
    BOX_META as BOX,
    FE_META as FE,
    FEATURE_LIVE_ART,
    FEATURE_MENU_HINT,
    FEATURE_TINT as TINT,
    PROOF_CARDS,
    art,
    artSize,
    esc,
    featureDescription,
    featureDocs,
    featureExtraLinks,
    featurePath,
    featureTitle,
    homeDescription,
    homeHero,
    homeTitle,
    lv,
} from "./features-meta.js"

;(() => {
    const $ = (i) => document.getElementById(i),
        root = document.documentElement,
        nf = $("nf")
    try {
        history.scrollRestoration = "manual"
    } catch {}
    let homeY = 0
    const framed = window.__inline || window.self !== window.top
    if (!framed && !root.classList.contains("page")) root.classList.add("page")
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
    const desktopMql = matchMedia(
        framed ? "(hover:hover) and (pointer:fine)" : "(hover:hover) and (pointer:fine) and (min-width:1024px)",
    )
    let isDesktop = desktopMql.matches
    const onDesktopChange = (e) => {
        isDesktop = e.matches
        if (isDesktop && B) {
            bgDirty = true
            startFrame()
        }
    }
    if (desktopMql.addEventListener) desktopMql.addEventListener("change", onDesktopChange)
    else if (desktopMql.addListener) desktopMql.addListener(onDesktopChange)
    const hoverMql = matchMedia("(hover:hover)")
    let hasHover = hoverMql.matches
    const onHoverChange = (e) => {
        hasHover = e.matches
    }
    if (hoverMql.addEventListener) hoverMql.addEventListener("change", onHoverChange)
    else if (hoverMql.addListener) hoverMql.addListener(onHoverChange)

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

    /* ---------- pre-allocated 3D math scratch & hoisted box bounds ---------- */
    const setRx = (out, t) => {
            const c = Math.cos(t),
                s = Math.sin(t)
            out[0] = 1
            out[1] = 0
            out[2] = 0
            out[3] = 0
            out[4] = c
            out[5] = s
            out[6] = 0
            out[7] = -s
            out[8] = c
            return out
        },
        setRy = (out, t) => {
            const c = Math.cos(t),
                s = Math.sin(t)
            out[0] = c
            out[1] = 0
            out[2] = -s
            out[3] = 0
            out[4] = 1
            out[5] = 0
            out[6] = s
            out[7] = 0
            out[8] = c
            return out
        },
        setRz = (out, t) => {
            const c = Math.cos(t),
                s = Math.sin(t)
            out[0] = c
            out[1] = s
            out[2] = 0
            out[3] = -s
            out[4] = c
            out[5] = 0
            out[6] = 0
            out[7] = 0
            out[8] = 1
            return out
        },
        mulTo = (out, a, b) => {
            for (let c = 0; c < 3; c++) {
                const b0 = b[c * 3],
                    b1 = b[c * 3 + 1],
                    b2 = b[c * 3 + 2]
                out[c * 3] = a[0] * b0 + a[3] * b1 + a[6] * b2
                out[c * 3 + 1] = a[1] * b0 + a[4] * b1 + a[7] * b2
                out[c * 3 + 2] = a[2] * b0 + a[5] * b1 + a[8] * b2
            }
            return out
        },
        tvTo = (out, m, x, y, z) => {
            out[0] = m[0] * x + m[3] * y + m[6] * z
            out[1] = m[1] * x + m[4] * y + m[7] * z
            out[2] = m[2] * x + m[5] * y + m[8] * z
            return out
        }
    const mQ = new Float32Array(9),
        mQL = new Float32Array(9),
        mTmp1 = new Float32Array(9),
        mTmp2 = new Float32Array(9),
        mTmp3 = new Float32Array(9),
        vBc = new Float32Array(3),
        vLc0 = new Float32Array(3),
        vTmp = new Float32Array(3)
    const [BOX_MX, BOX_MY] = (() => {
        let mx = 0,
            my = 0
        for (let a = 0; a < 6.3; a += 0.2)
            for (const b0 of [0.18, 0.46, 0.74]) {
                mulTo(mQ, setRy(mTmp1, a), setRx(mTmp2, b0))
                for (const X of [-1, 1])
                    for (const Y of [-1, 1])
                        for (const Z of [-1, 1]) {
                            tvTo(vTmp, mQ, X, Y, Z)
                            const k = 5 / (5 - vTmp[2])
                            mx = Math.max(mx, Math.abs(vTmp[0]) * k)
                            my = Math.max(my, Math.abs(vTmp[1]) * k)
                        }
            }
        return [mx, my]
    })()

    /* ---------- shared GLSL: multi-planar semi-liquid flux energy field ---------- */
    const FLUX_BASE = `float hash(vec3 p){p=fract(p*.3183099+.1);p*=17.;return fract(p.x*p.y*p.z*(p.x+p.y+p.z));}
float vn(vec3 x){vec3 i=floor(x),f=fract(x);f=f*f*(3.-2.*f);return mix(mix(mix(hash(i),hash(i+vec3(1,0,0)),f.x),mix(hash(i+vec3(0,1,0)),hash(i+vec3(1,1,0)),f.x),f.y),mix(mix(hash(i+vec3(0,0,1)),hash(i+vec3(1,0,1)),f.x),mix(hash(i+vec3(0,1,1)),hash(i+vec3(1,1,1)),f.x),f.y),f.z);}
float fluxBase(vec2 p,float t){vec2 q=p*1.45;q+=.48*vec2(sin(q.y*1.25+t*.18),cos(q.x*1.15-t*.15));q+=.26*vec2(sin(q.y*2.35-t*.14+q.x*.65),cos(q.x*2.15+t*.16-q.y*.55));vec2 w=q+.34*vec2(cos(q.y*1.9+t*.11),sin(q.x*1.8-t*.12));return sin(w.x*1.35+w.y*.65+t*.07)+.72*cos(w.y*1.55-w.x*.55-t*.06)+.38*sin(w.x*2.4+w.y*2.1);}`
    const SKY_FN = `${FLUX_BASE}
float fluxH(vec2 p,float t,vec2 m,vec3 rp){vec2 q=p*1.45;q+=.48*vec2(sin(q.y*1.25+t*.18),cos(q.x*1.15-t*.15));q+=.26*vec2(sin(q.y*2.35-t*.14+q.x*.65),cos(q.x*2.15+t*.16-q.y*.55));vec2 d=p-m;q+=d*1.35*exp(-dot(d,d)*5.5);vec2 e=p-rp.xy;float r=length(e);q+=e/max(r,.001)*sin(r*24.-rp.z*13.)*exp(-rp.z*2.1)*exp(-r*1.9)*.22;vec2 w=q+.34*vec2(cos(q.y*1.9+t*.11),sin(q.x*1.8-t*.12));return sin(w.x*1.35+w.y*.65+t*.07)+.72*cos(w.y*1.55-w.x*.55-t*.06)+.38*sin(w.x*2.4+w.y*2.1);}
vec3 sky(vec2 p,float t,vec2 m,vec3 rp,vec2 fc,float base,float glow){float vig=1.-smoothstep(.18,1.65,length(p*vec2(.78,1.02)));vec3 c=mix(vec3(.018,.020,.048),vec3(.036,.040,.088),vig);vec2 pDeep=p*.56+vec2(1.9,0.);float hDeep=fluxBase(pDeep,t*.45);float deepMass=smoothstep(-.35,.95,.5+.5*sin(hDeep*1.45));c+=mix(vec3(.028,.042,.12),vec3(.085,.036,.165),.5+.5*sin(pDeep.x*1.2-pDeep.y*1.4))*deepMass*.48*vig;vec2 pn=p;float eps=.042;float h0=fluxH(pn,t,m,rp),hx=fluxH(pn+vec2(eps,0.),t,m,rp),hy=fluxH(pn+vec2(0.,eps),t,m,rp);vec3 N=normalize(vec3((h0-hx)*3.8,(h0-hy)*3.8,1.));vec3 L1=normalize(vec3(-.48,.68,.55)),L2=normalize(vec3(.62,-.32,.71));float ndl1=max(dot(N,L1),0.),ndl2=max(dot(N,L2),0.);float spec=pow(max(dot(reflect(vec3(0,0,-1),N),L1),0.),20.),spec2=pow(max(dot(reflect(vec3(0,0,-1),N),L2),0.),14.);float crest=smoothstep(.18,.96,.5+.5*sin(h0*2.35)),valley=smoothstep(.0,.55,.5+.5*sin(h0*2.35)),filament=pow(clamp(1.-abs(sin(h0*1.95)),0.,1.),5.2);c*=mix(.72,1.06,valley);vec2 d=p-m;float pg=exp(-dot(d,d)*4.5);float flowMix=.5+.5*sin(pn.x*1.4-pn.y*1.1+h0*.8+t*.09);vec3 liquidBody=mix(vec3(.07,.11,.29),vec3(.17,.08,.32),flowMix);vec3 energyCol=mix(vec3(.36,.62,1.),vec3(.76,.44,1.),flowMix);vec3 roseTint=vec3(1.,.44,.78);float vis=clamp(base*6.2,.20,1.0);c+=liquidBody*(crest*.40+ndl1*.18)*vis;c+=energyCol*(filament*.30+ndl2*.09)*vis;c+=mix(energyCol,roseTint,.42)*(spec*.36+spec2*.14)*(vis+.35*pg);c+=mix(energyCol,roseTint,.35)*glow*pg*(.42+filament*.75+spec*.9);vec2 a1=p-vec2(.22,.38),a2=p-vec2(.72,.04);float lo=smoothstep(-.52,-.04,p.y);c+=L*lo*(vec3(.28,.40,1.)*.24*exp(-dot(a1,a1)*4.8)+vec3(.62,.26,1.)*.14*exp(-dot(a2,a2)*7.5));
#ifdef FAR
{vec2 pNear=p*1.18+vec2(-1.3,0.);float hNear=fluxBase(pNear,t*.78);float wisp=pow(clamp(1.-abs(sin(hNear*1.75)),0.,1.),6.8);float bokeh=smoothstep(.84,.995,.5+.5*sin(pNear.x*5.2+hNear*1.6)*cos(pNear.y*4.8-hNear*1.4));c+=mix(vec3(.34,.58,1.),vec3(.88,.46,.98),.5+.5*sin(pNear.y*1.9+hNear))*(wisp*.10+bokeh*.07);}
#endif
return c+(hash(vec3(fc,1.))-.5)/170.;}`
    const VS = `#version 300 es
void main(){vec2 p=vec2((gl_VertexID<<1)&2,gl_VertexID&2);gl_Position=vec4(p*2.-1.,0,1);}`
    const HERO = `#version 300 es
precision highp float;uniform vec2 RS;uniform vec3 V,BC,LC;uniform float T,WT,seal,scan,PA,smoke,chk,FL,OP,BS,SHD;uniform mat3 Q,QL;uniform vec4 WB,WR;uniform vec4 P[12];uniform float PI[12];uniform sampler2D W,A,E,C;out vec4 o;const float D=5.;
${FLUX_BASE}
bool box(vec3 ro,vec3 rd,mat3 q,vec3 c,vec3 h,out float a,out float b,out vec3 na,out vec3 nb){vec3 O=(ro-c)*q,d=rd*q;d+=vec3(equal(d,vec3(0)))*1e-5;vec3 m=1./d,n=m*O,k=abs(m)*h,t1=-n-k,t2=-n+k;a=max(max(t1.x,t1.y),t1.z);b=min(min(t2.x,t2.y),t2.z);if(a>b||b<0.)return false;na=q*(-sign(d)*step(t1.yzx,t1.xyz)*step(t1.zxy,t1.xyz));nb=q*(sign(d)*step(t2.xyz,t2.yzx)*step(t2.xyz,t2.zxy));return true;}
float boxSil(vec3 ro,vec3 rd,float a,float b,vec3 na,vec3 nb){float u=max(dot(rd,nb),0.),v=max(-dot(rd,na),0.);float d=(b-a)*u*v/max(sqrt(u*u+v*v),1e-4);float pw=max(D-(ro.z+rd.z*a),.5)/(D*max(V.z,1.));return smoothstep(0.,pw*1.35,d);}
float edge(vec3 p,vec3 c,mat3 q,vec3 h){vec3 d=h-abs((p-c)*q);float a=min(d.x,min(d.y,d.z)),b=max(d.x,max(d.y,d.z));return d.x+d.y+d.z-a-b;}
vec3 env(vec3 d){return mix(vec3(.025,.032,.12),vec3(.18,.11,.38),.5+.5*d.y)+vec3(.24,.30,.64)*pow(max(d.y,0.),5.);}
vec4 over(vec4 L0,vec4 s){return vec4(L0.rgb*(1.-s.a)+s.rgb,L0.a*(1.-s.a)+s.a);}
vec4 compWord(vec2 fcPos,float animT,float edgeFade){vec2 bPad=vec2(max(96.,(WB.z-WB.x)*.28),44.);if(fcPos.x<WB.x-bPad.x||fcPos.x>WB.z+bPad.x||fcPos.y<WB.y-bPad.y||fcPos.y>WB.w+bPad.y)return vec4(0.);vec2 wrS=max(WR.zw,vec2(1.)),tuv=(fcPos-WR.xy)/wrS;bool inW=tuv.x>=0.&&tuv.x<=1.&&tuv.y>=0.&&tuv.y<=1.;vec4 wd=inW?textureLod(W,tuv,0.):vec4(0.);vec4 wBlur=inW?textureLod(W,tuv,3.5):vec4(0.);float aSh=inW?textureLod(W,tuv+vec2(-1.6,5.2)/wrS,0.).a:0.;vec2 wUV=clamp((fcPos-WB.xy)/max(WB.zw-WB.xy,vec2(1.)),0.,1.);float shA=aSh*(1.-wd.a)*.56;float fluxBloom=clamp(wBlur.g-wBlur.r,0.,1.);vec3 auraCol=mix(vec3(.30,.58,1.),vec3(.88,.40,.98),.5+.5*sin(wUV.x*3.6-animT*.55));vec3 glow=auraCol*fluxBloom*(1.-wd.a)*.44;vec2 wbMid=vec2((WB.x+WB.z)*.5,WB.y-4.),wbRad=max((WB.zw-WB.xy)*vec2(.58,.22),vec2(24.,8.));vec2 dp=(fcPos-wbMid)/wbRad;float d2=dot(dp,dp);float pool=exp(-d2*1.7)*(1.-smoothstep(.55,1.35,d2))*edgeFade;glow+=mix(vec3(.18,.30,.72),vec3(.56,.26,.82),smoothstep(.36,.82,wUV.x))*pool*(1.-wd.a)*.20;vec4 outW=vec4(glow,shA);if(wd.a<=.002)return outW;float aUp=textureLod(W,tuv+vec2(0.,2.2)/wrS,0.).a;float aLt=textureLod(W,tuv-vec2(2.0,0.)/wrS,0.).a;float isFlux=clamp((wd.g-wd.r)/max(wd.a,1e-4),0.,1.);float topRim=clamp(1.-aUp,0.,1.),leftRim=clamp(1.-aLt,0.,1.);float yShade=smoothstep(0.,.86,wUV.y);vec3 neonCol=mix(vec3(.56,.62,.80),vec3(.98,.99,1.),yShade);neonCol+=vec3(.14,.20,.44)*(1.-smoothstep(0.,.45,wUV.y));float sweep=pow(clamp(1.-abs(sin(wUV.x*2.4-wUV.y*.85-animT*.42)),0.,1.),12.);neonCol+=vec3(.88,.94,1.)*sweep*.42;neonCol+=vec3(1.)*(topRim*.44+leftRim*.18);vec3 wordCol=neonCol;if(isFlux>.01){vec2 fp=vec2(wUV.x*3.2-animT*.16,wUV.y*1.55);float fh=fluxBase(fp,animT*1.1),fhx=fluxBase(fp+vec2(.065,0.),animT*1.1),fhy=fluxBase(fp+vec2(0.,.065),animT*1.1);vec3 fN=normalize(vec3((fh-fhx)*3.5,(fh-fhy)*3.5,1.));float fSpec=pow(max(dot(reflect(vec3(0,0,-1),fN),normalize(vec3(-.38,.72,.58))),0.),14.);float fFil=pow(clamp(1.-abs(sin(fh*2.15)),0.,1.),2.6);float cMix=clamp((wUV.x-.42)*1.85+.18*sin(fh*1.4+animT*.5),0.,1.);vec3 fBase=mix(vec3(.24,.54,1.),vec3(.68,.36,1.),smoothstep(0.,.65,cMix));fBase=mix(fBase,vec3(1.,.42,.78),smoothstep(.45,1.,cMix));vec3 fluxCol=fBase*mix(.76,1.10,yShade)+mix(vec3(.52,.82,1.),vec3(1.,.58,.88),cMix)*fFil*.56+vec3(.98,.96,1.)*fSpec*.72;fluxCol+=vec3(.90,.95,1.)*(topRim*.58+leftRim*.26);wordCol=mix(neonCol,fluxCol,isFlux);}return vec4(outW.rgb*(1.-wd.a)+wordCol*wd.a,outW.a*(1.-wd.a)+wd.a);}
void main(){vec2 fc=gl_FragCoord.xy,sp=(fc-V.xy)/V.z;vec3 ro=vec3(0,0,D),rd=normalize(vec3(sp,-D));float edgeFade=smoothstep(0.,.06,fc.y/RS.y)*smoothstep(1.,.94,fc.y/RS.y);vec4 acc=compWord(fc,WT,edgeFade);
vec3 UH=vec3(1.,1.,1.)*BS,BH=vec3(1.,.725,1.)*BS,LH=vec3(1.,.275,1.)*BS;
bool closed=OP<.005;
vec3 c=closed?vec3(0):BC,hs=closed?UH:BH;float cy=closed?0.:-.275*BS;
float fadeBox=mix(1.,.58,smoothstep(.45,1.,OP));
float fadeLid=1.-smoothstep(.62,.96,OP);
{vec2 baseP=vec2(c.x,c.y-hs.y*1.22)*D/max(D-c.z,1.5);vec2 so=sp-baseP;float rad=so.x*so.x*(.85+OP*.62)+so.y*so.y*(11.5+OP*6.5);float coreShd=exp(-rad*2.2);float shDark=clamp(.74*SHD*exp(-rad)+.22*SHD*coreShd,0.,.92)*edgeFade;acc=over(acc,vec4(0.,0.,0.,shDark));float ripple=fluxBase(so*2.8,T*.9);float poolPresence=mix(.38,1.,OP)*SHD*edgeFade;float poolGlow=exp(-rad*1.55)*poolPresence*(.20+.11*sin(ripple*2.2));float meniscusRing=exp(-abs(sqrt(max(rad,1e-4))-.94-.03*sin(ripple*2.))*13.)*poolPresence*.30;vec3 poolTint=mix(vec3(.42,.66,1.),vec3(.88,.48,1.),.5+.5*sin(so.x*2.4+T*.5));acc.rgb+=poolTint*(poolGlow+meniscusRing);acc.rgb+=vec3(.24,.30,.82)*(.14*SHD+.55*FL)*exp(-dot(sp,sp)*.42)*edgeFade;}
vec3 Lv=normalize(vec3(-.52,.82,.58));
float a=0.,b=0.,a2=0.,b2=0.;vec3 na=vec3(0),nb=vec3(0),na2=vec3(0),nb2=vec3(0);
bool h=box(ro,rd,Q,c,hs,a,b,na,nb);
bool h2=!closed&&OP<.985&&box(ro,rd,QL,LC,LH,a2,b2,na2,nb2);
float ch1=h?boxSil(ro,rd,a,b,na,nb):0.,ch2=h2?fadeLid*boxSil(ro,rd,a2,b2,na2,nb2):0.;
float invS=1./max(BS,.01),opq=0.,burn=0.,lw=2.0/V.z;
vec3 P0=vec3(0),l0=vec3(0),cube=vec3(0),nfl=vec3(0);
bool openTop=false;
if(h){
  lw=2.0/V.z/max(-dot(rd,na),.16);
  P0=ro+rd*a;l0=(P0-c)*Q;cube=vec3(l0.x,l0.y+cy,l0.z)*invS;nfl=na*Q;
  openTop=!closed&&nfl.y>.5;
  if(!openTop){
    if(seal>=.999){opq=1.;}
    else if(seal>.001){float nv=vn(cube*2.4+1.)*.6+vn(cube*6.)*.4,th=seal*1.3-.15;opq=1.-smoothstep(th-.015,th+.015,nv);burn=exp(-abs(nv-th)*50.);}
  }
}
bool lidBehindBack=h&&h2&&a2>=b;
bool lidInChamber=h&&h2&&a2>=a&&a2<b;
vec4 L0=vec4(0),L1=vec4(0),L2=vec4(0),lidL=vec4(0);
if(h2){
  vec3 PL=ro+rd*a2;
  float lw2=2.0/V.z/max(-dot(rd,na2),.16);
  float ndv2=max(-dot(rd,na2),0.),F2=.05+.75*pow(1.-ndv2,4.);
  vec3 rf2=reflect(rd,na2),ec2=mix(vec3(.52,.72,1.),vec3(.78,.56,1.),clamp(PL.y*.5+.5,0.,1.))*(1.-.22*OP);
  float eL=edge(PL,LC,QL,LH);
  float la=ch2*F2*.72;
  vec3 lr=ch2*(env(rf2)*F2*.72+vec3(.82,.88,1.)*pow(max(dot(rf2,Lv),0.),72.)*.9+ec2*((1.-smoothstep(0.,lw2,eL))*1.15+.2*exp(-eL*26.)));
  lidL=vec4(lr,la);
}
bool lidPending=h2;
float tBack=lidBehindBack?b:999.,tFront=h?a:999.;
if(PA>.001){
  for(int i=0;i<12;i++){
    if(P[i].w<=0.)continue;
    float t=(P[i].z-ro.z)/rd.z;
    if(t<0.||t>=999.)continue;
    if(lidPending&&t<a2){
      if(lidBehindBack)L0=over(L0,lidL);
      else if(lidInChamber)L1=over(L1,lidL);
      else L2=over(L2,lidL);
      lidPending=false;
    }
    vec3 w=ro+rd*t;vec2 u=(w.xy-P[i].xy)/P[i].w*.5+.5;
    if(u.x<0.||u.y<0.||u.x>1.||u.y>1.)continue;
    float id=PI[i];vec2 cell=vec2(mod(id,4.),2.-floor(id/4.));
    float gp=D/max(D-P[i].z,.5);
    vec4 s=textureLod(A,(u*.9375+.03125+cell)/vec2(4,3),max(0.,log2(240./max(1.,2.*P[i].w*V.z*gp))-.7))*PA;
    float outT=smoothstep(.55,1.2,P[i].z);
    float zDepth=smoothstep(-.65,.38,P[i].z);
    float dep=mix(mix(.64,1.03,zDepth)*(P[i].z>1.?mix(.82,1.,smoothstep(1.5,1.88,P[i].z)):1.),1.,outT);
    s.rgb*=dep;
    s.rgb=mix(s.rgb,vec3(.16,.20,.48)*s.a,(1.-zDepth)*.20*(1.-outT));
    float lowBounce=(1.-smoothstep(-.85,.15,P[i].y))*(1.-outT);
    s.rgb+=vec3(.30,.46,.92)*lowBounce*s.a*.12;
    if(chk>.001&&(!h||t>=a)){float scg=exp(-abs(P[i].y-scan)*12.)*chk;s.rgb+=vec3(.32,.52,.98)*scg*s.a*.45;}
    if(h&&t>=a)s*=1.-opq;
    if(t>=tBack)L0=over(L0,s);
    else if(t>=tFront)L1=over(L1,s);
    else L2=over(L2,s);
  }
}
if(lidPending){
  if(lidBehindBack)L0=over(L0,lidL);
  else if(lidInChamber)L1=over(L1,lidL);
  else L2=over(L2,lidL);
}
acc=over(acc,L0);
if(h){
  vec3 boxRgb=vec3(0);float boxT=1.;
  if(opq<.999){
    vec3 X=ro+rd*b,lx=(X-c)*Q,cx=vec3(lx.x,lx.y+cy,lx.z)*invS,nbl=nb*Q;
    vec3 roomTint=mix(vec3(.022,.026,.078),vec3(.062,.054,.155),clamp(cx.y*.5+.5,0.,1.));
    vec3 wallRgb=roomTint*.56;float wallT=.68*(1.-.56);
    float e2=edge(X,c,Q,hs);
    if(nbl.y<-.5){
      vec2 fxz=lx.xz*invS;
      float rad2=dot(fxz,fxz),e=.055;
      float fh0=fluxBase(fxz*1.75,T*1.15),fhx=fluxBase((fxz+vec2(e,0.))*1.75,T*1.15),fhy=fluxBase((fxz+vec2(0.,e))*1.75,T*1.15);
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
      wallRgb=floorCol*.94;wallT=.22*(1.-.94);
    } else {
      float coreWash=exp(-dot(cx.xy,cx.xy)*1.35);
      wallRgb+=mix(vec3(.16,.26,.72),vec3(.38,.18,.70),clamp(cx.y*.5+.5,0.,1.))*coreWash*.24;
      float wallAo=mix(.56,1.,smoothstep(0.,.30,e2));
      wallRgb*=wallAo;wallT*=wallAo;
      vec3 camL=normalize((ro-c)*Q);
      bool mainBack=abs(camL.z)>=abs(camL.x)?(nbl.z*(-sign(camL.z))>.5):(nbl.x*(-sign(camL.x))>.5);
      float backGain=smoothstep(.02,.15,abs(abs(camL.z)-abs(camL.x)));
      float upBounce=exp(-(cx.y+1.)*2.2);
      wallRgb+=mix(vec3(.24,.46,.98),vec3(.68,.28,.90),.5+.5*sin(cx.x*2.2+T*.4))*upBounce*.26*(1.-.55*chk*float(mainBack));
      float waveY=-.74+.045*sin(cx.x*4.4+cx.z*4.4+T*1.35)+.02*cos(cx.x*8.-T*.9);
      float subLiquid=1.-smoothstep(waveY-.22,waveY+.12,cx.y);
      float meniscusLine=exp(-abs(cx.y-waveY)*24.);
      vec3 menCol=mix(vec3(.40,.70,1.),vec3(.88,.44,.96),.5+.5*sin(cx.x*2.6+T*.5));
      wallRgb+=menCol*(subLiquid*.24+meniscusLine*.46)*(1.-.6*chk*float(mainBack));
      if(chk>.001&&mainBack&&abs(nbl.y)<.5){
        vec3 ab=abs(nbl);
        vec2 fu=ab.z>.5?vec2(-cx.x*sign(nbl.z),cx.y):vec2(cx.z*sign(nbl.x),cx.y);
        vec2 cu=fu*.5+.5;
        float padMask=smoothstep(.02,.055,min(min(cu.x,1.-cu.x),min(fu.y*.5+.5,.97-(fu.y*.5+.5))));
        float cd=textureLod(C,cu,max(0.,log2(1024./(2.*V.z))-.5)).a;
        float cg=chk*backGain;
        float codeDim=1.-cg*.82*.74;
        wallRgb*=codeDim;wallT*=codeDim;
        wallRgb+=vec3(.74,.92,1.)*cd*cg*padMask*.92;
      }
    }
    wallRgb+=vec3(.38,.48,.88)*((1.-smoothstep(0.,lw*1.2,e2))*.22+.06*exp(-e2*18.))*(1.-.22*OP);
    vec3 midP=(ro+rd*((a+b)*.5)-c)*invS;
    wallRgb+=mix(vec3(.22,.34,.92),vec3(.46,.24,.88),.45)*exp(-dot(midP,midP)*1.65)*(.16+.35*FL)*(1.-opq);
    if(smoke>.001){
      vec3 fr=mix(vec3(.05,.045,.18),vec3(.13,.10,.38),clamp(P0.y*.5+.5,0.,1.))+vec3(.07,.06,.22)*vn(cube*2.2+vec3(0,T*.12,0));
      wallRgb=mix(wallRgb,fr,smoke*.88);wallT*=1.-smoke*.88;
    }
    vec3 O2=(ro-c)*Q,d2=rd*Q;
    float ts=(scan*BS-cy-O2.y)/d2.y;
    if(abs(scan)<1.5&&ts>a&&ts<b){
      vec3 sp3=(ro+rd*ts-c)*Q*invS;
      float sEdge=max(abs(sp3.x),abs(sp3.z));
      wallRgb+=vec3(.32,.56,1.)*(.12+.24*smoothstep(.65,1.,sEdge));
    }
    if(abs(scan)<1.5){wallRgb+=vec3(.42,.66,1.)*exp(-abs(cx.y-scan)*48.)*.38;}
    boxRgb=wallRgb*fadeBox;boxT=mix(1.,wallT,fadeBox);
  }
  boxRgb=boxRgb*(1.-L1.a)+L1.rgb;boxT*=1.-L1.a;
  vec3 frontRgb=boxRgb;float frontT=boxT;
  float e1=edge(P0,c,Q,hs);
  vec3 ec=mix(vec3(.52,.72,1.),vec3(.78,.56,1.),clamp(P0.y*.5+.5,0.,1.))*(1.-.22*OP);
  if(!openTop){
    float ndv=max(-dot(rd,na),0.);
    vec3 rf=reflect(rd,na);
    if(opq<.999){
      float F=.04+.78*pow(1.-ndv,4.2);
      frontRgb=mix(frontRgb,env(rf),F*.68);frontT*=1.-F*.68;
      float rim=pow(1.-ndv,2.8);
      frontRgb+=rim*mix(vec3(.58,.40,1.),vec3(.52,.68,1.),smoothstep(-.4,.6,na.y))*.34*(1.-opq);
      frontRgb+=vec3(.82,.88,1.)*pow(max(dot(rf,Lv),0.),78.)*1.05;
      frontRgb+=ec*((1.-smoothstep(0.,lw,e1))*1.2+.24*exp(-e1*26.));
      if(closed&&abs(nfl.y)<.5){frontRgb+=ec*exp(-abs(cube.y-.45)*95.)*.34*(1.-opq)*(1.-chk);}
      if(abs(scan)<2.){frontRgb+=vec3(.55,.76,1.)*exp(-abs(cube.y-scan)*44.)*.62;}
    }
    if(opq>.001){
      vec3 m=vec3(.022,.025,.084)+.006*vn(l0*vec3(1.4,80.,1.4)+nfl*3.);
      m+=vec3(.22,.28,.75)*pow(.5+.5*sin(cube.x*1.4+cube.y*.9-T*.5),22.)*.34;
      m+=vec3(.34,.40,.92)*pow(max(dot(rf,Lv),0.),18.)*.65;
      m+=vec3(.40,.32,.95)*pow(1.-ndv,3.)*.52;
      {vec3 ab=abs(nfl);vec2 fu=ab.z>.5?vec2(cube.x*sign(nfl.z),cube.y):ab.x>.5?vec2(-cube.z*sign(nfl.x),cube.y):vec2(cube.x,-cube.z*sign(nfl.y));vec2 uv=fu*.5+.5;float lod=max(0.,log2(512./max(1.,2.*V.z*max(ndv,.25)))-.4);float e=smoothstep(.3,.7,textureLod(E,uv,lod).a),e3=textureLod(E,uv+vec2(.006,-.007),lod).a;m*=1.-.7*e3*(1.-e);m=mix(m,vec3(.84,.90,1.),e);}
      m+=ec*((1.-smoothstep(0.,lw,e1))*.85+.14*exp(-e1*28.));
      if(closed&&abs(nfl.y)<.5){float seamPulse=.55+.45*sin(cube.x*2.4+cube.z*2.4-T*1.6);m+=mix(vec3(.46,.72,1.),vec3(1.,.48,.82),seamPulse)*exp(-abs(cube.y-.45)*82.)*.48;}
      frontRgb=opq>=.999?m:mix(frontRgb,m,opq);
      frontT=opq>=.999?0.:frontT*(1.-opq);
    }
    if(burn>0.)frontRgb+=mix(vec3(.45,.66,1.),vec3(1.,.48,.75),clamp(cube.y*.5+.5,0.,1.))*burn*1.2;
  } else {
    frontRgb+=ec*((1.-smoothstep(0.,lw*1.2,e1))*1.1+.18*exp(-e1*24.));
  }
  boxRgb=mix(boxRgb,frontRgb,fadeBox);
  boxT=mix(boxT,frontT,fadeBox);
  vec4 cubeL=vec4(acc.rgb*boxT+boxRgb,1.-(1.-acc.a)*boxT);
  acc=mix(over(acc,L1),cubeL,ch1);
}
acc=over(acc,L2);
o=vec4(clamp(acc.rgb,0.,1.),clamp(acc.a,0.,1.));}`
    const BGF = `#version 300 es
precision highp float;uniform vec2 RS,M;uniform vec3 RP;uniform float T,L;out vec4 o;
#define FAR
${SKY_FN}
void main(){vec2 fc=gl_FragCoord.xy,p=(fc-.5*RS)/min(RS.x,RS.y);o=vec4(sky(p,T,M,RP,fc,.038,.18),1);}`
    function startProg(gl, fs) {
        const mk = (t, s) => {
            const x = gl.createShader(t)
            if (!x) throw Error("createShader failed")
            gl.shaderSource(x, s)
            gl.compileShader(x)
            return x
        }
        const vs = mk(gl.VERTEX_SHADER, VS)
        const fr = mk(gl.FRAGMENT_SHADER, fs)
        const p = gl.createProgram()
        if (!p) {
            gl.deleteShader(vs)
            gl.deleteShader(fr)
            throw Error("createProgram failed")
        }
        gl.attachShader(p, vs)
        gl.attachShader(p, fr)
        gl.linkProgram(p)
        return { p, vs, fr }
    }
    function finishProg(gl, { p, vs, fr }) {
        const linked = gl.getProgramParameter(p, gl.LINK_STATUS)
        if (!linked) {
            const info = gl.getProgramInfoLog(p) || gl.getShaderInfoLog(fr) || gl.getShaderInfoLog(vs) || "link failed"
            gl.deleteShader(vs)
            gl.deleteShader(fr)
            gl.deleteProgram(p)
            throw Error(info)
        }
        gl.deleteShader(vs)
        gl.deleteShader(fr)
        gl.useProgram(p)
        gl.bindVertexArray(gl.createVertexArray())
        const u = {}
        for (let i = 0, n = gl.getProgramParameter(p, gl.ACTIVE_UNIFORMS); i < n; i++) {
            const info = gl.getActiveUniform(p, i)
            if (!info) continue
            const a = info.name.replace("[0]", "")
            u[a] = gl.getUniformLocation(p, info.name)
        }
        return u
    }
    function pollProg(gl, job, ext, isCancelled) {
        return new Promise((resolve, reject) => {
            const poll = () => {
                if (isCancelled?.() || gl.isContextLost()) {
                    gl.deleteShader(job.vs)
                    gl.deleteShader(job.fr)
                    gl.deleteProgram(job.p)
                    resolve(null)
                    return
                }
                if (!gl.getProgramParameter(job.p, ext.COMPLETION_STATUS_KHR)) {
                    requestAnimationFrame(poll)
                    return
                }
                try {
                    resolve(finishProg(gl, job))
                } catch (err) {
                    reject(err)
                }
            }
            requestAnimationFrame(poll)
        })
    }
    const EMPTY_PX = new Uint8Array(4)
    function texPlaceholder(gl, unit) {
        const t = gl.createTexture()
        gl.activeTexture(gl.TEXTURE0 + unit)
        gl.bindTexture(gl.TEXTURE_2D, t)
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, 1, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, EMPTY_PX)
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE)
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE)
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR)
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR)
        return t
    }
    function tex(gl, unit, src, mip) {
        const t = gl.createTexture()
        const isBitmap = typeof ImageBitmap !== "undefined" && src instanceof ImageBitmap
        gl.activeTexture(gl.TEXTURE0 + unit)
        gl.bindTexture(gl.TEXTURE_2D, t)
        gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, !isBitmap)
        gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, !isBitmap)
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
        hits = $("hits"),
        hintEl = $("hint"),
        sayEl = hasHome ? document.querySelector(".h-say") : null
    let pinTop = 0,
        restTop = 0,
        pinStep = 0,
        viewH = 0,
        topBarH = 0,
        lastScrollY = 0,
        layoutMeasured = false
    const stickMetrics = { left: 0, width: 0, height: 0 },
        bgMetrics = { left: 0, topDoc: 0, width: 0, height: 0 }
    function measureLayout() {
        layoutMeasured = true
        const y = scrollY
        lastScrollY = y
        viewH = innerHeight
        topBarH = Math.max(topBar?.offsetHeight || 64, 64)
        if (hasHome) {
            const pinEl = $("pin"),
                pinRect = pinEl.getBoundingClientRect(),
                restRect = $("rest").getBoundingClientRect(),
                stRect = stick.getBoundingClientRect()
            pinTop = pinRect.top + y
            restTop = restRect.top + y
            stickMetrics.left = stRect.left
            stickMetrics.width = stRect.width
            stickMetrics.height = stRect.height
            const travel = restTop - pinTop - stickMetrics.height
            pinStep = travel > 0 ? travel / 3 : stickMetrics.height
        }
        if (root.classList.contains("page")) {
            bgMetrics.left = 0
            bgMetrics.topDoc = 0
            bgMetrics.width = innerWidth
            bgMetrics.height = viewH
        } else {
            const bgRect = $("bg").getBoundingClientRect()
            bgMetrics.left = bgRect.left
            bgMetrics.topDoc = bgRect.top + y
            bgMetrics.width = bgRect.width
            bgMetrics.height = bgRect.height
        }
    }
    const stickViewTop = (y = lastScrollY) =>
        root.classList.contains("page")
            ? Math.min(restTop - stickMetrics.height - y, Math.max(0, pinTop - y))
            : pinTop - y
    const isHeroNearViewport = (y = lastScrollY) => y < restTop + Math.max(viewH, 800) && y + viewH > pinTop - 400
    let act = -1,
        lastActTime = -Infinity,
        sayCheckRaf = 0
    // Preserve SSR step-0 <p class="on"> nodes in #claim and #sub so LCP is never wiped or reset
    if (hasHome) {
        const claimRest = CL.slice(1)
            .map(
                (c, i) =>
                    `<p class="${i + 1 === 4 ? "na4" : ""}">${c[0]
                        .split(" ")
                        .map((w, k) => `<span class="w"><i style="--k:${k}">${w}</i></span>`)
                        .join(" ")}</p>`,
            )
            .join("")
        const subRest = CL.slice(1)
            .map((c, i) => `<p class="${i + 1 === 4 ? "na4" : ""}">${c[1]}</p>`)
            .join("")
        if (claim.children.length === 1) claim.insertAdjacentHTML("beforeend", claimRest)
        else claim.innerHTML = `<p class="on">${CL[0][0]}</p>` + claimRest
        if (sub.children.length === 1) sub.insertAdjacentHTML("beforeend", subRest)
        else sub.innerHTML = `<p class="on">${CL[0][1]}</p>` + subRest
    }
    const HINT = [
        "Scroll to unbox it",
        "Keep scrolling to look closer",
        "One more scroll to pop the lid",
        "Tap any tool, or scroll to see a week in action",
    ]
    function setAct(n, instant = false) {
        if (!hasHome) return
        if (n === act) {
            if (instant) {
                claim.setAttribute("data-instant", "1")
                sub.setAttribute("data-instant", "1")
                ;[claim, sub].forEach((b) => [...b.children].forEach((c) => c.classList.remove("was")))
            }
            return
        }
        const prevAct = act,
            now = performance.now(),
            fast = instant || prevAct < 0 || Math.abs(n - prevAct) > 1 || now - lastActTime < 180
        act = n
        lastActTime = now
        ;[claim, sub].forEach((b) => {
            if (fast) b.setAttribute("data-instant", "1")
            else b.removeAttribute("data-instant")
            ;[...b.children].forEach((c, i) => {
                c.classList.toggle("on", i === n)
                c.classList.toggle("was", !fast && i === prevAct)
            })
        })
        ticks.forEach((b, i) => {
            b.classList.toggle("done", i <= n)
            b.classList.toggle("now", i === n)
            if (i === n) b.setAttribute("aria-current", "step")
            else b.removeAttribute("aria-current")
        })
        if (n < 4 && hintEl && hintEl.textContent !== HINT[n]) hintEl.textContent = HINT[n]
        if (G && G.r && G.r.width < 1024 && !sayCheckRaf) {
            sayCheckRaf = requestAnimationFrame(() => {
                sayCheckRaf = 0
                if (!G || !G.r || G.r.width >= 1024 || !homeOn()) return
                if (!visible) {
                    G.needsSize = true
                    return
                }
                const sb = sayEl ? sayEl.getBoundingClientRect().bottom - stick.getBoundingClientRect().top : null
                if (sb != null && Math.abs(sb - (G.sayB ?? sb)) > 2 && size() && motion) drawHero()
            })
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
    let hitArtRequested = false,
        hitsUnboxing = false,
        glReady = false,
        glOpen = false,
        glReadyRaf = 0,
        glInitializing = false,
        glGen = 0
    const hitImgs = [],
        hitLbls = [],
        hitReady = BOX.map(() => false),
        hitFailed = BOX.map(() => false)
    if (hasHome) {
        const hitFrag = document.createDocumentFragment()
        BOX.forEach((f, i) => {
            const b = document.createElement("button")
            b.className = "hit"
            b.style.transformOrigin = "50% 0"
            b.innerHTML = `<img class="hit-art" alt="" ${artSize(f.k)} decoding="async" aria-hidden="true"><span>${f.n}</span>`
            b.dataset.i = i
            b.tabIndex = -1
            b._on = false
            b._vis = "0"
            b._aop = "0"
            b._lop = "0.00"
            b.addEventListener("click", () => go(featurePath(f)))
            hitFrag.append(b)
            hitImgs.push([b.querySelector(".hit-art"), art(f.k)])
            hitLbls.push(b.lastElementChild)
        })
        hits.append(hitFrag)
    }
    const hb = hits ? [...hits.children] : []
    function syncHitsUnboxing(active) {
        if (!hits || active === hitsUnboxing) return
        hitsUnboxing = active
        hits.classList.toggle("unboxing", active)
    }
    const ensureHitArt = () => {
        if (hitArtRequested) return
        hitArtRequested = true
        hitImgs.forEach(([img, src], i) => {
            const finish = () => {
                if (img.naturalWidth > 0) {
                    hitReady[i] = true
                    if (motion && visible && homeOn() && G && !running) drawHero()
                }
            }
            const readyAfterLoad = () => {
                if (img.decode) img.decode().then(finish, finish)
                else finish()
            }
            img.addEventListener("load", readyAfterLoad, { once: true })
            img.addEventListener(
                "error",
                () => {
                    hitFailed[i] = true
                    if (motion && visible && homeOn() && G && !running) drawHero()
                },
                { once: true },
            )
            img.src = src
            if (img.complete) {
                if (img.naturalWidth > 0) readyAfterLoad()
                else hitFailed[i] = true
            }
        })
    }
    ticks.forEach((b, i) =>
        b.addEventListener("click", () => {
            autoT = null
            jump(i)
        }),
    )
    let heroTarget = 0,
        heroTargetUntil = 0,
        heroTargetArmedAt = 0,
        heroTargetLastY = 0,
        scrollEndTimer = 0,
        scrollSettleTimer = 0
    function armHeroTarget(target, durationMs) {
        const now = performance.now()
        clearTimeout(scrollSettleTimer)
        scrollSettleTimer = 0
        heroTarget = target
        heroTargetArmedAt = now
        heroTargetUntil = now + durationMs
        heroTargetLastY = scrollY
    }
    function jump(i, dir = 0) {
        if (!layoutMeasured) measureLayout()
        const clamped = Math.max(0, Math.min(3, i))
        const targetTop = pinTop + clamped * (pinStep || stickMetrics.height || stick.offsetHeight)
        if (root.classList.contains("page") && dir !== 0) {
            const curY = scrollY
            if (dir < 0 && targetTop >= curY - 2) return false
            if (dir > 0 && targetTop <= curY + 2) return false
        }
        idx = clamped
        tp = STOP[clamped]
        armHeroTarget(clamped, motion ? 900 : 120)
        if (!motion) p = tp
        setAct(NA ? 4 : idx)
        startFrame()
        if (root.classList.contains("page"))
            window.scrollTo({
                top: targetTop,
                behavior: motion ? "smooth" : "auto",
            })
        return true
    }
    let G = null
    const WALL_ROWS = [
        ["Setup", "Clean web dashboard or chat, no code"],
        ["Safety", "Spam, raid and scam guards, test first"],
        ["Moderation", "Every case logged, appeals built in"],
        ["Community", "Welcomes, roles, tickets, events, voice"],
        ["Privacy", "Counts-only stats, members manage data"],
        ["Backups", "Full server backups sent privately"],
    ]
    const WALL_MOMENTS = [
        "14:02  Welcome checklist sent to @Maya",
        "14:05  Scam link caught before chat saw it",
        '14:08  Role "Artist" picked by @Leo',
        "14:11  Personal data export sent to @Sam",
    ]
    function uploadWallTex(targetG = G) {
        if (!targetG || G !== targetG || targetG.wallReady) return
        targetG.wallReady = true
        const { gl } = targetG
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
        if (targetG.ct) gl.deleteTexture(targetG.ct)
        targetG.ct = tex(gl, 3, cc, true)
    }
    function flushDeferredHeroTex(targetG = G) {
        if (!targetG || G !== targetG || !visible || !homeOn()) return false
        let uploaded = false
        if (targetG.atlasPendingSrc && !targetG.atlasUploaded) {
            const src = targetG.atlasPendingSrc
            targetG.atlasPendingSrc = null
            targetG.atlasUploaded = true
            if (targetG.atTex) targetG.gl.deleteTexture(targetG.atTex)
            targetG.atTex = tex(targetG.gl, 1, src, true)
            src.close?.()
            uploaded = true
        }
        if (targetG.wallDeferred && !targetG.wallReady) {
            targetG.wallDeferred = false
            uploadWallTex(targetG)
            uploaded = true
        }
        return uploaded
    }
    function ensureWallTex(targetG = G) {
        if (!targetG || G !== targetG || targetG.wallReady || targetG.wallPending) return
        targetG.wallPending = true
        const loadMono = document.fonts?.load
            ? Promise.all([
                  document.fonts.load("500 24px 'JetBrains Mono'"),
                  document.fonts.load("600 24px 'JetBrains Mono'"),
                  document.fonts.load("700 24px 'JetBrains Mono'"),
              ]).catch(() => {})
            : Promise.resolve()
        void loadMono.then(() => {
            if (!G || G !== targetG || targetG.wallReady) return
            if (!visible || !homeOn()) {
                targetG.wallDeferred = true
                return
            }
            uploadWallTex(targetG)
        })
    }
    function ensureAtlasTex(targetG = G) {
        if (!targetG || G !== targetG || targetG.atlasRequested) return
        targetG.atlasRequested = true
        const at = new Image()
        at.decoding = "async"
        try {
            at.fetchPriority = "low"
        } catch {}
        let started = false
        const commit = (src) => {
            if (!G || G !== targetG || targetG.atlasUploaded) {
                src?.close?.()
                return
            }
            targetG.atlasPendingSrc = src
            if (!visible || !homeOn()) return
            if (flushDeferredHeroTex(targetG) && motion && visible && homeOn() && !running) drawHero()
        }
        const decodeAndCommit = () => {
            if (started) return
            started = true
            if (!G || G !== targetG || targetG.atlasUploaded) return
            if (typeof createImageBitmap === "function") {
                void createImageBitmap(at, { imageOrientation: "flipY", premultiplyAlpha: "premultiply" }).then(
                    commit,
                    () => (at.decode ? at.decode().catch(() => {}) : Promise.resolve()).then(() => commit(at)),
                )
                return
            }
            void (at.decode ? at.decode().catch(() => {}) : Promise.resolve()).then(() => commit(at))
        }
        at.addEventListener("load", decodeAndCommit, { once: true })
        at.addEventListener(
            "error",
            () => {
                if (G === targetG) targetG.atlasRequested = false
            },
            { once: true },
        )
        at.src = "/art/atlas.webp"
        if (at.complete && at.naturalWidth) decodeAndCommit()
    }
    function preloadHeroAssets(targetG = G) {
        if (!targetG || G !== targetG) return
        ensureAtlasTex(targetG)
        ensureWallTex(targetG)
        ensureHitArt()
    }
    function afterTwoRafs() {
        return new Promise((resolve) => {
            requestAnimationFrame(() => {
                requestAnimationFrame(() => {
                    setTimeout(resolve, 0)
                })
            })
        })
    }
    function initGL(deferSync = false) {
        if (!canvas || G || glInitializing) return
        const gl = canvas.getContext("webgl2", {
            antialias: false,
            alpha: true,
            premultipliedAlpha: true,
            preserveDrawingBuffer: true,
        })
        if (!gl) {
            noGL()
            return
        }
        gl.clearColor(0, 0, 0, 0)
        glInitializing = true
        const gen = ++glGen
        const isCancelled = () => gen !== glGen || !motion || !homeOn()
        const ext = gl.getExtension("KHR_parallel_shader_compile")
        // Phase A: overlap async shader compile with Bricolage font load, and defer sync fallback past Frame 0 commit
        let shaderReadyPromise
        if (ext) {
            try {
                const job = startProg(gl, HERO)
                shaderReadyPromise = pollProg(gl, job, ext, isCancelled)
            } catch (err) {
                shaderReadyPromise = Promise.reject(err)
            }
        } else {
            const waitSync = deferSync ? Promise.all([afterTwoRafs(), pageLoaded, bricolageReady]) : bricolageReady
            shaderReadyPromise = waitSync.then(() => {
                if (isCancelled() || gl.isContextLost()) return null
                return finishProg(gl, startProg(gl, HERO))
            })
        }
        // Phase B: once shader compile and Bricolage both resolve, upload textures and render the first hero frame
        void Promise.all([shaderReadyPromise, bricolageReady])
            .then(([u]) => {
                if (gen !== glGen) return
                glInitializing = false
                if (!u || isCancelled() || gl.isContextLost()) return
                G = {
                    gl,
                    u,
                    scale: 0.85,
                    maxScale: 1,
                    prevScale: 0.85,
                    warmup: 6,
                    justUpscaled: 0,
                    rescaleCooldown: 0,
                    rescaleCount: 0,
                    needsSize: false,
                    chkWeight: 0,
                    w: 0,
                    h: 0,
                    cssW: 0,
                    cssH: 0,
                    wordKey: "",
                    layoutKey: "",
                    wbCss: null,
                    wrCss: null,
                    hitBase: new Float32Array(BOX.length),
                    wc: document.createElement("canvas"),
                    ec: document.createElement("canvas"),
                    pBuf: new Float32Array(48),
                    piBuf: new Float32Array(12),
                    wallReady: false,
                    wallPending: false,
                    wallDeferred: false,
                    atlasRequested: false,
                    atlasUploaded: false,
                    atlasPendingSrc: null,
                    atTex: null,
                    ct: null,
                    wt: null,
                }
                const ec = G.ec
                ec.width = 512
                ec.height = 512
                const x = ec.getContext("2d")
                x.font = "800 100px Bricolage, sans-serif"
                x.textAlign = "center"
                x.textBaseline = "middle"
                x.fillStyle = "#fff"
                x.fillText("trust me", 256, 256)
                tex(gl, 2, ec, true)
                G.atTex = texPlaceholder(gl, 1)
                G.ct = texPlaceholder(gl, 3)
                gl.uniform1i(u.W, 0)
                gl.uniform1i(u.A, 1)
                gl.uniform1i(u.E, 2)
                gl.uniform1i(u.C, 3)
                size()
                drawHero()
                const initG = G
                setTimeout(() => {
                    if (G === initG && homeOn()) preloadHeroAssets(initG)
                }, 150)
            })
            .catch(() => {
                if (gen !== glGen) return
                glInitializing = false
                noGL()
            })
    }
    function rescaleGL() {
        if (!G || !G.cssW || !G.wbCss || !G.wrCss) return false
        const { gl, u } = G
        const dpr = Math.min(devicePixelRatio || 1, 1.5) * G.scale,
            w = Math.round(G.cssW * dpr),
            h = Math.round(G.cssH * dpr)
        if (w === G.w && h === G.h) return false
        G.dpr = dpr
        G.w = w
        G.h = h
        canvas.width = w
        canvas.height = h
        gl.viewport(0, 0, w, h)
        gl.uniform2f(u.RS, w, h)
        gl.uniform4f(u.WB, G.wbCss[0] * dpr, h - G.wbCss[1] * dpr, G.wbCss[2] * dpr, h - G.wbCss[3] * dpr)
        gl.uniform4f(u.WR, G.wrCss[0] * dpr, h - G.wrCss[1] * dpr, G.wrCss[2] * dpr, G.wrCss[3] * dpr)
        gl.uniform3f(u.V, G.cx * dpr, h - G.cy * dpr, G.s * dpr)
        return true
    }
    function size(force = false) {
        if (!G) return false
        const r = stick.getBoundingClientRect()
        if (!r.width || !r.height) return false
        const wtDpr = Math.min(devicePixelRatio || 1, 1.5),
            dpr = wtDpr * G.scale,
            w = Math.round(r.width * dpr),
            h = Math.round(r.height * dpr),
            { gl, u } = G
        const hw = $("hword"),
            hr = hw.getBoundingClientRect(),
            cs = getComputedStyle(hw),
            an = $("anchor").getBoundingClientRect(),
            say = sayEl.getBoundingClientRect()
        const wordKey = `${wtDpr.toFixed(4)}|${NA ? 1 : 0}|${cs.fontSize}|${cs.letterSpacing}|${cs.textAlign}|${Math.round(hr.left - r.left)}|${Math.round(hr.top - r.top)}|${Math.round(hr.width)}|${Math.round(hr.height)}`
        const layoutKey = `${Math.round(r.width)}|${Math.round(r.height)}|${Math.round(an.left - r.left)}|${Math.round(an.right - r.left)}|${Math.round(an.top - r.top)}|${Math.round(an.bottom - r.top)}|${Math.round(say.left - r.left)}|${Math.round(say.top - r.top)}|${Math.round(say.right - r.left)}|${Math.round(say.bottom - r.top)}|${Math.round(hr.top - r.top)}|${Math.round(hr.left - r.left)}|${Math.round(hr.right - r.left)}`
        const sizeChanged = w !== G.w || h !== G.h
        const wordChanged = force || wordKey !== G.wordKey
        const layoutChanged = force || sizeChanged || layoutKey !== G.layoutKey
        if (!sizeChanged && !wordChanged && !layoutChanged) return false

        if (sizeChanged) {
            G.w = w
            G.h = h
            canvas.width = w
            canvas.height = h
            gl.viewport(0, 0, w, h)
            gl.uniform2f(u.RS, w, h)
        }
        G.cssW = r.width
        G.cssH = r.height
        G.dpr = dpr
        G.r = r

        if (wordChanged) {
            G.wordKey = wordKey
            const wc = G.wc,
                x = wc.getContext("2d")
            x.setTransform(1, 0, 0, 1, 0, 0)
            x.font = `760 ${cs.fontSize} Bricolage, sans-serif`
            x.textBaseline = "alphabetic"
            try {
                x.letterSpacing = cs.letterSpacing
            } catch {}
            const a = NA ? "Priv" : "Neon",
                bw = NA ? "ate" : "Flux",
                mFull = x.measureText(a + bw),
                tw = mFull.width,
                wa = x.measureText(a).width,
                fs = parseFloat(cs.fontSize),
                ta = cs.textAlign
            let lx = hr.left - r.left
            if (ta === "center") lx = (hr.width - tw) / 2 + (hr.left - r.left)
            const by = hr.top - r.top + hr.height * 0.5 + fs * 0.34
            const asc = Math.max(fs * 0.92, (mFull.actualBoundingBoxAscent || 0) + 4),
                desc = Math.max(fs * 0.28, (mFull.actualBoundingBoxDescent || 0) + 4),
                padPx = Math.ceil(Math.max(48, 36 * wtDpr)),
                xMin = Math.floor(lx * wtDpr) - padPx,
                yMin = Math.floor((by - asc) * wtDpr) - padPx,
                rawW = Math.ceil((lx + tw) * wtDpr) + padPx - xMin,
                rawH = Math.ceil((by + desc) * wtDpr) + padPx - yMin,
                wtW = Math.max(16, Math.ceil(rawW / 16) * 16),
                wtH = Math.max(16, Math.ceil(rawH / 16) * 16),
                yMax = yMin + wtH
            wc.width = wtW
            wc.height = wtH
            x.setTransform(wtDpr, 0, 0, wtDpr, -xMin, -yMin)
            x.font = `760 ${cs.fontSize} Bricolage, sans-serif`
            x.textBaseline = "alphabetic"
            try {
                x.letterSpacing = cs.letterSpacing
            } catch {}
            // Encode material masks in W: white = sculpted Neon chrome, #00ff80 = live semi-liquid Flux
            x.fillStyle = "#ffffff"
            x.fillText(a, lx, by)
            x.fillStyle = "#00ff80"
            x.fillText(bw, lx + wa, by)
            if (G.wt) gl.deleteTexture(G.wt)
            G.wt = tex(gl, 0, wc, true)
            G.wbCss = [lx, by + fs * 0.14, lx + tw, by - fs * 0.78]
            G.wrCss = [xMin / wtDpr, yMax / wtDpr, wtW / wtDpr, wtH / wtDpr]
            gl.uniform4f(u.WB, G.wbCss[0] * dpr, h - G.wbCss[1] * dpr, G.wbCss[2] * dpr, h - G.wbCss[3] * dpr)
            gl.uniform4f(u.WR, G.wrCss[0] * dpr, h - G.wrCss[1] * dpr, G.wrCss[2] * dpr, G.wrCss[3] * dpr)
        } else if (sizeChanged && G.wbCss && G.wrCss) {
            gl.uniform4f(u.WB, G.wbCss[0] * dpr, h - G.wbCss[1] * dpr, G.wbCss[2] * dpr, h - G.wbCss[3] * dpr)
            gl.uniform4f(u.WR, G.wrCss[0] * dpr, h - G.wrCss[1] * dpr, G.wrCss[2] * dpr, G.wrCss[3] * dpr)
        }

        if (layoutChanged) {
            G.layoutKey = layoutKey
            let Lx = an.left,
                Rx = an.right,
                Ty = Math.max(an.top, r.top + 62),
                By = an.bottom
            if (say.right > Lx + 4 && say.bottom > Ty) Ty = say.bottom + 8
            if (r.width < 1024 && hr.right > Lx + 4 && hr.left < Rx && hr.top < By) By = hr.top - 8
            const RW = Math.max(60, Rx - Lx),
                RH = Math.max(60, By - Ty)
            G.s = Math.min(RW / 2 / BOX_MX, RH / 2 / BOX_MY)
            G.cx = Lx - r.left + RW / 2
            G.cy = Ty - r.top + RH / 2
            gl.uniform3f(u.V, G.cx * dpr, h - G.cy * dpr, G.s * dpr)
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
                              sp.width / q < 84
                                  ? 0
                                  : Math.min((sp.width / q) * 0.62, (gridH / Math.ceil(12 / q)) * 0.56)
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
            hits.classList.toggle("compact", compact)
            hits.classList.toggle("tight", tight)
            G.cols = cols
            G.compact = compact
            G.by = By - r.top
            G.sayB = say.bottom - r.top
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
            const maxW = Math.max(48, Math.floor((cw || 116) - 2))
            for (let i = 0; i < hb.length; i++) {
                const b = hb[i],
                    HFinal = G.cell * (compact ? 1 : 0.94 + (i % 3) * 0.04) * G.s,
                    artSizeFinal = HFinal * 2,
                    wFinal = Math.min(maxW, Math.max(compact ? maxW : 112, Math.ceil(artSizeFinal))),
                    hsFinal = artSizeFinal.toFixed(2) + "px"
                G.hitBase[i] = HFinal
                if (b._w !== wFinal) {
                    b.style.width = wFinal + "px"
                    b.style.marginLeft = -wFinal / 2 + "px"
                    b._w = wFinal
                }
                if (b._hs !== hsFinal) {
                    b.style.setProperty("--hs", hsFinal)
                    b._hs = hsFinal
                }
                b._tx = null
                b._ty = null
                b._sc = null
            }
        }
        return sizeChanged || layoutChanged || wordChanged
    }

    const heroItems = BOX.map((_, i) => ({ x: 0, y: 0, z: 0, sc: 0, i, useDom: false }))
    const heroSorted = heroItems.slice()

    function drawHero() {
        if (!G || !G.w || !G.h) return
        flushDeferredHeroTex(G)
        const { gl, u } = G
        knock = Math.max(0, knock - 0.016)
        const heroDt = Math.min(0.05, Math.max(0, T - (G.lastT ?? T)))
        G.lastT = T
        const chkTarget = !NA && idx === 2 && Math.abs(tp - p) < 0.22 ? 1 : 0
        if (!motion) {
            G.chkWeight = chkTarget
        } else if (tp < 0.44 && p > tp + 0.12) {
            G.chkWeight = 0
        } else {
            const curW = G.chkWeight ?? chkTarget
            const rate = chkTarget > curW ? 8 : 14
            G.chkWeight = curW + (chkTarget - curW) * (1 - Math.exp(-rate * heroDt))
            if (Math.abs(G.chkWeight - chkTarget) < 0.005) G.chkWeight = chkTarget
        }
        const rawChk = NA ? 0 : ss(0.44, 0.54, p) * (1 - ss(0.68, 0.76, p)),
            chk = rawChk * (G.chkWeight ?? 0)
        const seal = NA ? 0 : 1 - ss(0.1, 0.27, p),
            scan = NA
                ? knock > 0
                    ? 1.35 - (1 - knock) * 2.7
                    : 9
                : (G.chkWeight ?? 0) > 0.15 && p > 0.45 && p < 0.7
                  ? motion
                      ? 1.25 * Math.sin(T * 0.9)
                      : 0.2
                  : 9,
            PA = NA ? 1 : ss(0.2, 0.3, p),
            open = NA ? 0 : ss(0.7, 0.92, p)
        const smoke = NA ? 0 : 1 - ss(0.42, 0.5, p)
        const settle = NA ? 1 : ss(0.14, 0.3, p)
        if (!G.atlasRequested && (NA || p > 0.06 || tp > 0.06)) ensureAtlasTex(G)
        if (!G.wallReady && !G.wallPending && (p > 0.22 || tp > 0.35)) ensureWallTex(G)
        G.spin = (G.spin ?? 0) + (motion ? heroDt * 0.16 * (1 - open * 0.55) * (1 - chk) : 0)
        const baseYaw = -0.42 + G.spin
        if (chk > 0.02) G.chkSnap ??= Math.round(baseYaw / (Math.PI / 2)) * (Math.PI / 2) + 0.12
        else G.chkSnap = null
        const sh = knock * knock * Math.sin(knock * 38) * 0.16,
            yaw = baseYaw + ((G.chkSnap ?? baseYaw) - baseYaw) * chk * 0.92 + pm[0] * 0.5 + sh,
            pit = 0.46 - settle * 0.26 - pm[1] * 0.28 + open * 0.22 + sh * 0.5
        mulTo(mQ, setRy(mTmp1, yaw), setRx(mTmp2, pit))
        const off = (G.r ? G.r.height / G.s : 6) * 0.72 + 2.4,
            liftY = open * open * off,
            liftZ = open * -0.3
        mulTo(mTmp3, setRz(mTmp1, open * -0.5), setRx(mTmp2, open * 0.7))
        mulTo(mQL, mQ, mTmp3)
        tvTo(vBc, mQ, 0, -0.275, 0)
        tvTo(vLc0, mQ, 0, 0.725 * (1 - open * 0.3), 0)
        gl.uniformMatrix3fv(u.Q, false, mQ)
        gl.uniformMatrix3fv(u.QL, false, mQL)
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
            let topY = Infinity,
                botY = -Infinity
            const bY44 = vBc[1] * 0.44,
                bZ44 = vBc[2] * 0.44 - 0.32
            for (let sx = -1; sx <= 1; sx += 2)
                for (let sy = -1; sy <= 1; sy += 2)
                    for (let sz = -1; sz <= 1; sz += 2) {
                        tvTo(vTmp, mQ, sx * 0.44, sy * 0.725 * 0.44, sz * 0.44)
                        const k = 5 / Math.max(1.2, 5 - (bZ44 + vTmp[2]))
                        const syPx = G.cy - G.s * k * (bY44 + vTmp[1])
                        if (syPx < topY) topY = syPx
                        if (syPx > botY) botY = syPx
                    }
            const span44 = botY - topY
            if (span44 > boxBudgetPx) openBoxS = 0.44 * Math.max(0.14, boxBudgetPx / span44)
            boxS = 1 - open * (1 - openBoxS)
            const bhX = openBoxS,
                bhY = 0.725 * openBoxS,
                bhZ = openBoxS,
                baseY = vBc[1] * openBoxS,
                baseZ = vBc[2] * openBoxS - 0.32
            let maxDropFloor = Infinity,
                minDropGrid = -Infinity
            for (let sx = -1; sx <= 1; sx += 2)
                for (let sy = -1; sy <= 1; sy += 2)
                    for (let sz = -1; sz <= 1; sz += 2) {
                        tvTo(vTmp, mQ, sx * bhX, sy * bhY, sz * bhZ)
                        const wy = baseY + vTmp[1],
                            wz = baseZ + vTmp[2],
                            k = 5 / Math.max(1.2, 5 - wz),
                            allowFloor = wy + (floorLimitPx - G.cy) / (G.s * k),
                            needGrid = wy + (bandTopPx - G.cy) / (G.s * k)
                        if (allowFloor < maxDropFloor) maxDropFloor = allowFloor
                        if (needGrid > minDropGrid) minDropGrid = needGrid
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
        gl.uniform3f(u.BC, vBc[0] * boxS, vBc[1] * boxS - dropY, vBc[2] * boxS + pushZ)
        gl.uniform3f(u.LC, vLc0[0], vLc0[1] + liftY, vLc0[2] + liftZ)
        gl.uniform1f(u.T, T)
        gl.uniform1f(u.WT, motion ? T : 7)
        gl.uniform1f(u.seal, seal)
        gl.uniform1f(u.scan, scan)
        gl.uniform1f(u.OP, open)
        gl.uniform1f(u.smoke, smoke)
        gl.uniform1f(u.chk, chk)
        gl.uniform1f(u.PA, PA * (1 - chk * 0.9))
        gl.uniform1f(u.SHD, NA ? 0.6 : (1 - open * 0.22) * shdScale)
        gl.uniform1f(u.FL, !NA && tp >= p - 0.04 ? ss(0.68, 0.84, p) * (1 - ss(0.84, 0.98, p)) : 0)
        const isOpened = NA || p > 0.08
        if (isOpened !== glOpen) {
            glOpen = isOpened
            stick?.classList.toggle("gl-open", isOpened)
        }
        const count = heroItems.length,
            fastRewindHits = tp < 0.44 && p > tp + 0.12
        for (let i = 0; i < count; i++) {
            const fl = motion ? Math.sin(T * 0.9 + i * 1.3) * 0.022 : 0,
                row = Math.floor(i / 4),
                ang = ((i % 4) * Math.PI) / 2 + (row * Math.PI) / 3 + 0.4,
                rad = 0.56 + chk * 0.3
            tvTo(vTmp, mQ, Math.cos(ang) * rad, 0.34 - row * 0.44 + fl, Math.sin(ang) * rad)
            const st = ss(0.02 * i, 0.5 + 0.02 * i, open),
                g = G.grid[i],
                bob = motion ? Math.sin(T * 1.1 + i) * (G.compact ? 0.008 : 0.02) : 0,
                gz = 1.55 + (i % 3) * 0.18,
                gp = 5 / (5 - gz),
                sc0 = 0.17 * (1 - chk * 0.18),
                item = heroItems[i]
            item.x = vTmp[0] + (g[0] / gp - vTmp[0]) * st
            item.y = vTmp[1] + ((g[1] + bob) / gp - vTmp[1]) * st
            item.z = vTmp[2] + (gz - vTmp[2]) * st
            item.sc = sc0 + ((G.cell * (G.compact ? 1 : 0.94 + (i % 3) * 0.04)) / gp - sc0) * st
            item.useDom = !fastRewindHits && st >= 0.88 && open >= 0.65 && hitReady[i]
            heroSorted[i] = item
        }
        for (let i = 1; i < count; i++) {
            const cur = heroSorted[i]
            let j = i - 1
            while (j >= 0 && heroSorted[j].z > cur.z) {
                heroSorted[j + 1] = heroSorted[j]
                j--
            }
            heroSorted[j + 1] = cur
        }
        for (let k = 0; k < count; k++) {
            const s = heroSorted[k]
            G.pBuf[k * 4] = s.x
            G.pBuf[k * 4 + 1] = s.y
            G.pBuf[k * 4 + 2] = s.z
            G.pBuf[k * 4 + 3] = s.useDom ? 0 : s.sc
            G.piBuf[k] = s.i
        }
        gl.uniform4fv(u.P, G.pBuf)
        gl.uniform1fv(u.PI, G.piBuf)
        syncHitsUnboxing(visible && open > 0.001 && !fastRewindHits)
        const baseLblOp = ss(0.58, 0.96, open).toFixed(2),
            hitsOpen = !fastRewindHits && open > 0.55,
            baseOn = !fastRewindHits && open > 0.82
        for (let i = 0; i < count; i++) {
            const s = heroItems[i],
                b = hb[i],
                artVisible = hitReady[i] || G.atlasUploaded || hitFailed[i],
                showHit = hitsOpen && artVisible,
                on = baseOn,
                btnVis = showHit || on ? "1" : "0",
                artOp = s.useDom ? "1" : "0",
                lblOp = showHit ? baseLblOp : "0.00"
            if (b._on !== on) {
                b.classList.toggle("on", on)
                b.tabIndex = on ? 0 : -1
                b._on = on
            }
            if (b._vis !== btnVis) {
                b.style.opacity = btnVis
                b._vis = btnVis
            }
            if (b._aop !== artOp) {
                hitImgs[i][0].style.opacity = artOp
                b._aop = artOp
            }
            if (b._lop !== lblOp) {
                hitLbls[i].style.opacity = lblOp
                b._lop = lblOp
            }
            if (showHit || on) {
                const ps = 5 / (5 - s.z),
                    px = G.cx + s.x * G.s * ps,
                    py = G.cy - s.y * G.s * ps,
                    H = s.sc * G.s * ps,
                    baseH = G.hitBase[i] || H || 1,
                    scRatio = H / baseH,
                    tx = px.toFixed(2),
                    ty = (py - H).toFixed(2),
                    scStr = Math.abs(scRatio - 1) < 0.002 ? "" : scRatio.toFixed(4)
                if (b._tx !== tx || b._ty !== ty || b._sc !== scStr) {
                    b.style.transform = scStr
                        ? `translate3d(${tx}px,${ty}px,0) scale(${scStr})`
                        : `translate3d(${tx}px,${ty}px,0)`
                    b._tx = tx
                    b._ty = ty
                    b._sc = scStr
                }
            }
        }
        gl.drawArrays(gl.TRIANGLES, 0, 3)
        if (!glReady && !glReadyRaf) {
            const targetG = G
            glReadyRaf = requestAnimationFrame(() => {
                if (!G || G !== targetG || !motion || !homeOn()) {
                    glReadyRaf = 0
                    return
                }
                drawHero()
                glReadyRaf = requestAnimationFrame(() => {
                    glReadyRaf = 0
                    if (!G || G !== targetG || !motion || !homeOn()) return
                    glReady = true
                    drawHero()
                    stick?.classList.add("gl-ready")
                    startFrame()
                })
            })
        }
    }

    /* ---------- unified page background (shared by hero and rest of page) ---------- */
    let B = null,
        bgInitializing = false,
        bgGen = 0,
        bgScheduled = false
    const bgCanvas = $("bg")
    if (canvas) {
        canvas.addEventListener("webglcontextlost", (e) => {
            e.preventDefault()
            glGen++
            glInitializing = false
            if (glReadyRaf) {
                cancelAnimationFrame(glReadyRaf)
                glReadyRaf = 0
            }
            G?.atlasPendingSrc?.close?.()
            G = null
            glReady = false
            glOpen = false
            stick?.classList.remove("gl-ready", "gl-open")
            syncHitsUnboxing(false)
        })
        canvas.addEventListener("webglcontextrestored", () => {
            if (!motion || !homeOn()) return
            initGL()
        })
    }
    if (bgCanvas) {
        bgCanvas.addEventListener("webglcontextlost", (e) => {
            e.preventDefault()
            bgGen++
            bgInitializing = false
            B = null
            nf.classList.remove("bgon")
        })
        bgCanvas.addEventListener("webglcontextrestored", () => {
            ensureBG()
        })
    }
    function ensureBG(deferSync = false) {
        if (B || bgInitializing || !window.WebGL2RenderingContext) return
        const c = bgCanvas,
            gl = c?.getContext("webgl2", { antialias: false, alpha: false, preserveDrawingBuffer: true })
        if (!gl) return
        bgInitializing = true
        const gen = ++bgGen
        const isCancelled = () => gen !== bgGen || gl.isContextLost()
        const ext = gl.getExtension("KHR_parallel_shader_compile")
        let shaderPromise
        if (ext) {
            try {
                shaderPromise = pollProg(gl, startProg(gl, BGF), ext, isCancelled)
            } catch (err) {
                shaderPromise = Promise.reject(err)
            }
        } else {
            const waitSync = deferSync ? Promise.all([afterTwoRafs(), pageLoaded]) : Promise.resolve()
            shaderPromise = waitSync.then(() => {
                if (isCancelled()) return null
                return finishProg(gl, startProg(gl, BGF))
            })
        }
        void shaderPromise
            .then((u) => {
                if (gen !== bgGen) return
                bgInitializing = false
                if (!u || gl.isContextLost()) return
                B = { gl, c, u, cw: 0, ch: 0 }
                sizeBG()
                requestAnimationFrame(() => {
                    if (gen !== bgGen || !B) return
                    drawBG()
                    requestAnimationFrame(() => {
                        if (gen !== bgGen || !B) return
                        drawBG()
                        bgDirty = false
                        lastBgDraw = performance.now()
                        nf.classList.add("bgon")
                        startFrame()
                    })
                })
            })
            .catch(() => {
                if (gen !== bgGen) return
                bgInitializing = false
            })
    }
    function scheduleBG() {
        if (B || bgScheduled || !window.WebGL2RenderingContext) return
        bgScheduled = true
        requestAnimationFrame(() => {
            bgScheduled = false
            ensureBG()
        })
    }
    function sizeBG() {
        if (!B) return
        const page = root.classList.contains("page"),
            w = page ? innerWidth : nf.clientWidth,
            h = page ? innerHeight : nf.scrollHeight,
            sc = Math.min(1, Math.sqrt(220000 / Math.max(1, w * h))),
            cw = Math.max(1, Math.round(w * sc)),
            ch = Math.max(1, Math.round(h * sc))
        if (page) {
            bgMetrics.left = 0
            bgMetrics.topDoc = 0
            bgMetrics.width = w
            bgMetrics.height = h
        }
        if (B.cw === cw && B.ch === ch) return
        B.cw = cw
        B.ch = ch
        B.c.width = cw
        B.c.height = ch
        B.w = w
        B.h = h
        B.gl.viewport(0, 0, cw, ch)
        B.gl.uniform2f(B.u.RS, cw, ch)
        drawBG()
        bgDirty = false
        lastBgDraw = performance.now()
        if (motion) startFrame()
    }
    function drawBG() {
        if (!B || !B.cw || !B.ch) return
        const { gl, u } = B
        gl.uniform1f(u.T, motion && isDesktop ? T : 7)
        gl.uniform1f(u.L, 0)
        gl.uniform2f(u.M, B.mx ?? 9, B.my ?? 9)
        gl.uniform3f(u.RP, rp[0], rp[1], rp[2])
        gl.drawArrays(gl.TRIANGLES, 0, 3)
    }
    function ripple(cx, cy) {
        if (!B || !bgMetrics.width || !bgMetrics.height) return
        const left = bgMetrics.left,
            top = root.classList.contains("page") ? 0 : bgMetrics.topDoc - lastScrollY,
            width = bgMetrics.width,
            height = bgMetrics.height,
            m = Math.min(width, height)
        rp = [(cx - left - width / 2) / m, -(cy - top - height / 2) / m, 0]
        bgDirty = true
        startFrame()
    }
    let ptrRaf = 0,
        ptrX = 0,
        ptrY = 0
    nf.addEventListener(
        "pointermove",
        (e) => {
            if (e.pointerType === "touch" || !motion) return
            ptrX = e.clientX
            ptrY = e.clientY
            if (ptrRaf) return
            ptrRaf = requestAnimationFrame(() => {
                ptrRaf = 0
                if (visible && G && G.r && stickMetrics.width && stickMetrics.height) {
                    const top = stickViewTop()
                    if (top > -stickMetrics.height && top < viewH) {
                        const nx = (ptrX - stickMetrics.left) / stickMetrics.width - 0.5
                        const ny = (ptrY - top) / stickMetrics.height - 0.5
                        pmT = [Math.max(-0.5, Math.min(0.5, nx)), Math.max(-0.5, Math.min(0.5, ny))]
                    }
                }
                if (B && bgMetrics.width && bgMetrics.height) {
                    const top = root.classList.contains("page") ? 0 : bgMetrics.topDoc - lastScrollY,
                        m = Math.min(bgMetrics.width, bgMetrics.height)
                    B.mx = (ptrX - bgMetrics.left - bgMetrics.width / 2) / m
                    B.my = -(ptrY - top - bgMetrics.height / 2) / m
                }
            })
        },
        { passive: true },
    )

    /* ---------- nav, features menu, proof and calm grid ---------- */
    if (!$("fml").children.length) {
        $("fml").innerHTML = FE.map(
            (f) =>
                `<li><a href="${featurePath(f)}" data-k="${f.k}"><span class="fmi" aria-hidden="true"><img src="${art(f.k)}" alt="" ${artSize(f.k)} loading="lazy" decoding="async"></span><span class="fmt"><b>${f.n}<i class="fmh" aria-hidden="true"></i></b><small>${FEATURE_MENU_HINT[f.k]}</small></span></a></li>`,
        ).join("")
    }
    const topBar = document.querySelector(".top")
    const syncTop = (y = lastScrollY) => {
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
        if (e.pointerType === "touch" || !hasHover) return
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
        if (e.key === "Escape" && fmOpen()) {
            e.preventDefault()
            fmSet(false, true)
            return
        }
        if (e.target === fmb && (e.key === "ArrowDown" || e.key === "ArrowUp")) {
            e.preventDefault()
            fmSet(true)
            const items = fmp.querySelectorAll("a")
            items[e.key === "ArrowDown" ? 0 : items.length - 1]?.focus()
            return
        }
        if (
            e.key !== "ArrowDown" &&
            e.key !== "ArrowUp" &&
            e.key !== "ArrowRight" &&
            e.key !== "ArrowLeft" &&
            e.key !== "Home" &&
            e.key !== "End"
        )
            return
        const items = [...fmp.querySelectorAll("a")],
            i = items.indexOf(document.activeElement)
        if (i < 0) return
        const cols =
            e.key === "ArrowDown" || e.key === "ArrowUp"
                ? getComputedStyle($("fml")).gridTemplateColumns.split(" ").length
                : 1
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
    })

    function ensureCalmGrid() {
        const cg = $("cg")
        if (!cg || cg.children.length) return
        cg.innerHTML = FE.map(
            (f) =>
                `<a class="cp" href="${featurePath(f)}"><img src="${art(f.k)}" alt="" ${artSize(f.k)} loading="lazy" decoding="async"><span>${f.n}</span></a>`,
        ).join("")
    }
    if (hasHome && !$("pf").children.length) {
        $("pf").innerHTML = PROOF_CARDS.map(
            (card, i) =>
                `<div class="pfi rv" style="transition-delay:${i * 0.09}s">${lv(card.art)}<h3>${card.title}</h3><p>${card.body}</p><a href="${card.href}">${card.label}</a></div>`,
        ).join("")
    }

    const io = new IntersectionObserver(
        (es) =>
            es.forEach((e) => {
                if (e.isIntersecting) {
                    e.target.classList.add("in")
                    if (e.target._run) e.target._run()
                    else io.unobserve(e.target)
                }
            }),
        { threshold: 0, rootMargin: "0px 0px 220px 0px" },
    )
    const revealVisible = (scope = document) => {
        const limit = viewH + 220
        const els = [...scope.querySelectorAll(".rv:not(.in)")]
        if (!els.length) return
        const hitsRv = []
        for (let i = 0; i < els.length; i++) {
            if (els[i].getBoundingClientRect().top <= limit) hitsRv.push(els[i])
        }
        for (let i = 0; i < hitsRv.length; i++) {
            hitsRv[i].classList.add("in")
            if (!hitsRv[i]._run) io.unobserve(hitsRv[i])
        }
    }
    const watch = (scope = document, checkSync = true) => {
        scope.querySelectorAll(".rv:not(.in),.auto").forEach((e) => io.observe(e))
        if (checkSync) revealVisible(scope)
    }
    // Let IntersectionObserver reveal initially visible elements asynchronously on first paint without forcing startup layout
    watch(document, false)

    function setHeroVisible(next) {
        if (next === visible) return
        visible = next
        stick.classList.toggle("offscreen", !visible)
        if (!visible) {
            pmT = [0, 0]
            pm = [0, 0]
            syncHitsUnboxing(false)
            return
        }
        if (G) {
            G.lastT = T
            if (G.needsSize) {
                G.needsSize = false
                size()
            }
            preloadHeroAssets(G)
        }
        const y = scrollY
        scrollP(y)
        if (!motion || (restTop > 0 && y >= restTop) || Math.abs(tp - p) > 0.3) {
            p = tp
            if (G) G.chkWeight = !NA && idx === 2 ? 1 : 0
            if (homeOn()) setAct(NA ? 4 : idx, true)
        } else if (homeOn()) {
            setAct(NA ? 4 : idx)
        }
        if (motion && homeOn() && G) drawHero()
        startFrame()
    }
    if (hasHome) {
        new IntersectionObserver(
            (es) => {
                const entry = es[es.length - 1]
                if (layoutMeasured && homeOn() && root.classList.contains("page") && restTop > 0) {
                    setHeroVisible(entry.isIntersecting || isHeroNearViewport(scrollY))
                } else {
                    setHeroVisible(entry.isIntersecting)
                }
            },
            { rootMargin: "100% 0px 100% 0px" },
        ).observe(stick)
    }

    /* ---------- pill indicator and link helpers ---------- */
    function unbindPills(scope) {
        if (!scope) return
        scope.querySelectorAll(".dock,.bwt,.seg:not(.multi)").forEach((row) => {
            row._pillCleanup?.()
            row._pillCleanup = null
            row._pill = null
        })
    }
    function bindPills(scope = nf) {
        const rows = [...scope.querySelectorAll(".dock,.bwt,.seg:not(.multi)")].filter((r) => !r._pill)
        if (!rows.length) return
        // Batch all layout reads before mutating DOM
        const measured = rows.map((row) => {
            const on = row.querySelector('button[aria-pressed="true"]')
            const w = on ? on.offsetWidth : 0
            return {
                row,
                on,
                w,
                h: w ? on.offsetHeight : 0,
                l: w ? on.offsetLeft : 0,
                t: w ? on.offsetTop : 0,
            }
        })
        for (let i = 0; i < measured.length; i++) {
            const { row, on, w, h, l, t } = measured[i]
            const pill = document.createElement("i")
            pill.className = "pill"
            pill.setAttribute("aria-hidden", "true")
            let placed = false
            let activeBtn = on
            let lastW = 0,
                lastH = 0,
                lastL = -1,
                lastT = -1
            let goTimer = 0
            if (w) {
                placed = true
                lastW = w
                lastH = h
                lastL = l
                lastT = t
                pill.style.width = w + "px"
                pill.style.height = h + "px"
                pill.style.transform = `translate3d(${l}px,${t}px,0)`
            }
            row.prepend(pill)
            row.classList.toggle("haspill", !!on)
            row._pill = pill
            const place = (animate) => {
                const cur = row.querySelector('button[aria-pressed="true"]')
                if (!cur) {
                    activeBtn = null
                    row.classList.remove("haspill")
                    pill.classList.remove("go")
                    return
                }
                const cw = cur.offsetWidth
                if (!cw) {
                    row.classList.add("haspill")
                    return
                }
                const ch = cur.offsetHeight,
                    cl = cur.offsetLeft,
                    ct = cur.offsetTop
                const moved = cw !== lastW || ch !== lastH || cl !== lastL || ct !== lastT
                const shouldAnimate = animate && placed && cur !== activeBtn && moved
                activeBtn = cur
                row.classList.add("haspill")
                if (!moved && placed) return
                clearTimeout(goTimer)
                if (shouldAnimate) {
                    pill.classList.add("go")
                    goTimer = setTimeout(() => {
                        pill.classList.remove("go")
                    }, 500)
                } else {
                    pill.classList.remove("go")
                }
                placed = true
                lastW = cw
                lastH = ch
                lastL = cl
                lastT = ct
                pill.style.width = cw + "px"
                pill.style.height = ch + "px"
                pill.style.transform = `translate3d(${cl}px,${ct}px,0)`
            }
            const mo = new MutationObserver(() => place(true))
            mo.observe(row, {
                subtree: true,
                attributes: true,
                attributeFilter: ["aria-pressed"],
            })
            const ro = new ResizeObserver(() => place(false))
            ro.observe(row)
            row._pillCleanup = () => {
                clearTimeout(goTimer)
                mo.disconnect()
                ro.disconnect()
            }
        }
    }
    function markLinks(scope = nf) {
        scope.querySelectorAll('a[href^="http"]:not([target])').forEach((l) => {
            l.target = "_blank"
            l.rel = "noopener"
        })
    }
    function enhance(scope = nf) {
        markLinks(scope)
        bindPills(scope)
    }

    /* ---------- lazy chunk loaders: interactive demos, below-fold sections, feature essays ---------- */
    let demosPromise = null,
        demosMod = null
    const loadDemos = () => {
        if (demosMod) return Promise.resolve(demosMod)
        if (!demosPromise) {
            demosPromise = import("./home-demos.js")
                .then((m) => {
                    demosMod = m
                    return m
                })
                .catch((err) => {
                    demosPromise = null
                    throw err
                })
        }
        return demosPromise
    }

    let fullByK = null,
        fullPromise = null
    const loadFullFeatures = () => {
        if (fullByK) return Promise.resolve(fullByK)
        if (!fullPromise) {
            fullPromise = import("../features.js").then((m) => {
                fullByK = Object.fromEntries(m.FE.map((f) => [f.k, f]))
                return fullByK
            })
        }
        return fullPromise
    }

    let deckK = "mod",
        belowCtrl = null,
        belowPromise = null,
        belowObserver = null
    const demoCtx = {
        getMotion: () => motion,
        isScrolling: () => scrolling,
        enhance,
        unbindPills,
        ripple,
        watch,
        startFrame,
        homeOn,
        loadDemos,
        getDeckK: () => deckK,
        setDeckK: (k) => {
            deckK = k
        },
    }
    function ensureBelowFold() {
        if (!hasHome || belowCtrl || belowPromise) return belowPromise ?? Promise.resolve(belowCtrl)
        if (belowObserver) {
            belowObserver.disconnect()
            belowObserver = null
        }
        belowPromise = Promise.all([import("./home-below.js"), loadDemos().catch(() => null)])
            .then(([m]) => {
                belowCtrl = m.initBelowFold(demoCtx)
                return belowCtrl
            })
            .catch(() => {
                belowPromise = null
                return null
            })
        return belowPromise
    }
    if (hasHome) {
        const restEl = $("rest")
        if (restEl && "IntersectionObserver" in window) {
            belowObserver = new IntersectionObserver(
                (entries) => {
                    if (entries.some((entry) => entry.isIntersecting)) ensureBelowFold()
                },
                { rootMargin: "1800px 0px" },
            )
            belowObserver.observe(restEl)
        } else if (restEl) {
            ensureBelowFold()
        }
    }

    /* ---------- feature pages ---------- */
    let featureDemoGen = 0,
        featureDemoCleanup = null,
        slamTimer = 0
    const cleanupFeatureDemo = () => {
        featureDemoCleanup?.()
        featureDemoCleanup = null
    }
    function mountFeatureDemo(k, mount, defer = false) {
        const gen = ++featureDemoGen
        const runMount = () =>
            loadDemos().then((demos) => {
                if (gen !== featureDemoGen || !mount.isConnected || pageFeature() !== k) return
                cleanupFeatureDemo()
                unbindPills(mount)
                mount.innerHTML = `<div class="scnd" style="--tc:${TINT[k]}">${demos.demoMarkup(k)}</div>`
                featureDemoCleanup = demos.initDemo(k, demoCtx) ?? null
                watch(mount)
                enhance(mount)
            })
        if (demosMod || !defer) return runMount()
        return new Promise((resolve) => {
            requestAnimationFrame(() => {
                runMount().then(resolve, resolve)
            })
        })
    }
    function feature(k, instant = false) {
        clearTimeout(slamTimer)
        slamTimer = 0
        const f = fullByK?.[k] ?? byK[k]
        if (!f) return Promise.resolve()
        const v = $("v-f")
        const alreadyRendered = !!v.querySelector(`.fh[data-feature="${k}"]`) && !!$("f-demo")
        if (!alreadyRendered) {
            cleanupFeatureDemo()
            unbindPills(v)
            const i = FE.findIndex((item) => item.k === k),
                nx = FE[(i + 1) % FE.length],
                pv = FE[(i - 1 + FE.length) % FE.length],
                liveArt = FEATURE_LIVE_ART[k]
            const letters = f.n
                .split("")
                .map((c, j) => `<span style="--k:${j}">${c === " " ? "&nbsp;" : c}</span>`)
                .join("")
            const links = [...featureDocs(f), ...featureExtraLinks(f)]
                .map(([href, label]) => `<a href="${href}">${esc(label)}</a>`)
                .join("")
            const footFeats = FE.map(
                (item) =>
                    `<li><a href="${featurePath(item)}"${item.k === k ? ' aria-current="page"' : ""}>${esc(item.n)}</a></li>`,
            ).join("")
            v.innerHTML = `<div class="fh pad ${f.cls || "floaty"}" data-feature="${k}" style="--len:${f.n.length};--tc:${TINT[k]}"><nav class="fcrumb" aria-label="Breadcrumb"><a class="fback" href="/"><svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M19 12H5M11 18l-6-6 6-6"/></svg>Home</a><span class="fsep" aria-hidden="true">/</span><span class="fcur" aria-current="page">${esc(f.n)}</span></nav><h1><span class="sr-only">${esc(f.n)}</span><span aria-hidden="true">${letters}</span></h1><p>${esc(f.l)}</p>${liveArt ? lv(liveArt, "ic", true) : `<img class="ic" src="${art(k)}" alt="" ${artSize(k)} decoding="async">`}</div><section class="sec pad fov"><h2>How ${esc(f.n.toLowerCase())} works</h2><div class="fov-lead">${f.overview.map((paragraph) => `<p>${esc(paragraph)}</p>`).join("")}</div><div class="fgrid">${f.pillars.map(([heading, body]) => `<article class="fcard"><h3>${esc(heading)}</h3><p>${esc(body)}</p></article>`).join("")}</div></section><section class="sec pad fcv"><h2>What it covers</h2><div class="two"><div><ul class="facts">${f.f.map((x, idx) => `<li style="--fi:${idx}">${esc(x)}</li>`).join("")}</ul><div class="src">${links}</div><div class="acts"><a class="main" href="${dashboardUrl}">Open dashboard</a></div></div></div></section><section class="pad fdm"><div id="f-demo" class="fdm-mount" data-demo-k="${k}"></div></section><nav class="nxs pad" aria-label="Other features"><a class="nx" href="${featurePath(pv)}"><img src="${art(pv.k)}" alt="" ${artSize(pv.k)} loading="lazy" decoding="async"><span><small>Previous</small><b>${esc(pv.n)}</b></span></a><a class="nx nt" href="${featurePath(nx)}"><span><small>Next</small><b>${esc(nx.n)}</b></span><img src="${art(nx.k)}" alt="" ${artSize(nx.k)} loading="lazy" decoding="async"></a></nav><footer class="foot pad"><nav class="foot-feats" aria-label="Features"><span class="foot-eyebrow">Features</span><ul class="foot-feat-list">${footFeats}</ul></nav><div class="foot-meta"><strong class="foot-brand"><span class="nf-mark" aria-hidden="true" style="--mark-size:20px"><img src="/brand-mark.webp" alt="" width="20" height="20" decoding="async"></span><span>NeonFlux, open source under Apache 2.0</span></strong><a href="${dashboardUrl}">Dashboard</a><a href="/docs/">Docs</a><a href="https://fluxerly.neontechspace.com/" target="_blank" rel="noopener">Fluxerly.js</a><a href="https://github.com/NeonTechSpace/NeonFlux">GitHub</a><a href="https://github.com/NeonTechSpace/NeonFlux/blob/main/docs/SECURITY.md">Security</a></div><p class="lgl">NeonFlux is an independent project. It is not affiliated with, endorsed by or sponsored by Fluxer</p></footer>`
        }
        const mount = $("f-demo")
        const demoPromise = mount ? mountFeatureDemo(k, mount, instant && alreadyRendered) : Promise.resolve()
        if (!alreadyRendered) {
            watch(v)
            enhance(v)
        } else {
            markLinks(v)
        }
        if (f.cls === "slam" && motion)
            slamTimer = setTimeout(() => {
                slamTimer = 0
                if (pageFeature() !== k) return
                const r = v.querySelector(".ic")?.getBoundingClientRect()
                if (r) ripple(r.left + r.width / 2, r.top + r.height * 0.8)
            }, 800)
        return demoPromise
    }

    const canonical = document.querySelector('link[rel="canonical"]')
    let navLink = false,
        lastPlace = location.pathname + location.hash,
        activeFeature = pageFeature(),
        activeNa = location.hash === "#no-access",
        routeGen = 0
    // Moving inside the page keeps the animation running, while the address stays a real one that can be shared and indexed
    const go = (place) => {
        const target = new URL(place, location.href)
        const next = target.pathname + target.hash
        if (next === location.pathname + location.hash) {
            navLink = false
            fmSet(false)
            if (next === "/" && scrollY > 0) {
                if (hasHome && !NA) {
                    armHeroTarget(0, motion ? 1200 : 120)
                    idx = 0
                    tp = STOP[0]
                    if (!motion || (restTop > 0 && scrollY >= restTop)) {
                        p = tp
                        if (G) G.chkWeight = 0
                    }
                    setAct(0, true)
                    if (motion && visible && homeOn() && G && restTop > 0 && scrollY >= restTop) drawHero()
                    startFrame()
                }
                window.scrollTo({ top: 0, behavior: motion ? "smooth" : "auto" })
            }
            return
        }
        history.pushState(null, "", next)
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
        setHeadingTag(document.querySelector(".calm-h"), still && !NA ? "h1" : "p")
        setHeadingTag(document.querySelector(".calmna-h"), still && NA ? "h1" : "p")
        setHeadingTag($("hword"), still ? "p" : "h1")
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
        const gen = ++routeGen
        const v = $("v-f")
        const needEssays = !!k && !fullByK && !(v.querySelector(`.fh[data-feature="${k}"]`) && $("f-demo"))
        if (needEssays) {
            void Promise.all([loadFullFeatures(), loadDemos().catch(() => null)]).then(
                () => {
                    if (gen === routeGen) commitRoute(instant, h, k, na, link, gen)
                },
                () => {},
            )
            return
        }
        commitRoute(instant, h, k, na, link, gen)
    }
    function commitRoute(instant, h, k, na, link, gen) {
        clearTimeout(slamTimer)
        slamTimer = 0
        heroTargetUntil = 0
        lastPlace = location.pathname + location.hash
        activeFeature = k
        activeNa = na
        const shown = k ? byK[k] : null
        document.title = shown ? featureTitle(shown) : homeTitle
        document.querySelector('meta[name="description"]').content = shown ? featureDescription(shown) : homeDescription
        canonical.href = new URL(location.pathname, canonical.href).href
        const run = async () => {
            const vf = $("v-f"),
                away = NA || vf.classList.contains("on")
            snapState = [!k, !na]
            root.classList.remove("snap")
            topBar.classList.remove("hide")
            fmb.toggleAttribute("data-active", !!k)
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
            vf.classList.toggle("on", !!k)
            if (k) {
                belowCtrl?.cleanupDemo?.()
                const st = $("stage")
                if (st) {
                    unbindPills(st)
                    st.innerHTML = ""
                }
                const demoDone = feature(k, instant)
                if (!instant) {
                    await demoDone.catch(() => {})
                    if (gen !== routeGen) return
                    window.scrollTo(0, 0)
                    $("main")?.focus({ preventScroll: true })
                }
                const finishFeature = () => {
                    measureLayout()
                    if (ready) ensureBG()
                    else scheduleBG()
                    syncTop()
                    snapSync()
                    syncHeroWheel()
                    startFrame()
                }
                if (instant) {
                    syncTop()
                    requestAnimationFrame(() => setTimeout(finishFeature, 0))
                } else {
                    finishFeature()
                }
            } else {
                cleanupFeatureDemo()
                if (vf.firstChild) {
                    unbindPills(vf)
                    vf.innerHTML = ""
                }
                const targetHash = h && h !== "home" && h !== "main" && !na && $(h)
                if (targetHash) ensureBelowFold()
                if (belowCtrl && !$("stage")?.firstChild) {
                    const deckDone = belowCtrl.deckShow(deckK)
                    if (!instant) {
                        await deckDone.catch(() => {})
                        if (gen !== routeGen) return
                    } else {
                        void deckDone.catch(() => {})
                    }
                }
                if (na) window.scrollTo(0, 0)
                else if (h && h !== "home" && h !== "main" && away && !link) window.scrollTo(0, homeY)
                else if (targetHash) targetHash.scrollIntoView()
                else if (!instant && (!h || h === "home")) window.scrollTo(0, homeY)
                if (!instant && (away || na)) $("main")?.focus({ preventScroll: true })
                if (motion && ready && !G && !glInitializing && window.WebGL2RenderingContext) {
                    initGL()
                } else if (G && motion && homeOn()) {
                    if (visible) {
                        G.needsSize = false
                        if (size()) drawHero()
                    } else {
                        G.needsSize = true
                    }
                }
                const finishHome = () => {
                    measureLayout()
                    if (homeOn()) {
                        scrollP()
                        if (hasHome && root.classList.contains("page") && restTop > 0) {
                            setHeroVisible(isHeroNearViewport(lastScrollY))
                        }
                        if (!motion || Math.abs(tp - p) > 0.3) {
                            p = tp
                            if (G) G.chkWeight = !NA && idx === 2 ? 1 : 0
                            setAct(NA ? 4 : idx, true)
                            if (motion && visible && G) drawHero()
                        } else {
                            setAct(NA ? 4 : idx)
                        }
                    }
                    if (B) sizeBG()
                    else if (ready) ensureBG()
                    else scheduleBG()
                    syncTop()
                    snapSync()
                    syncHeroWheel()
                    startFrame()
                }
                if (instant) {
                    if (targetHash) {
                        measureLayout()
                        if (hasHome && homeOn() && root.classList.contains("page") && restTop > 0) {
                            setHeroVisible(isHeroNearViewport(lastScrollY))
                        }
                    }
                    syncTop()
                    snapSync()
                    syncHeroWheel()
                    requestAnimationFrame(() => setTimeout(finishHome, 0))
                } else {
                    finishHome()
                }
            }
        }
        if (!instant && document.startViewTransition && motion) {
            // A quick second move skips the first one's animation, which is fine
            document.startViewTransition(run).ready.catch(() => {})
        } else {
            void run()
        }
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
        startFrame()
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

    /* ---------- demo action flourish without synchronous reflow ---------- */
    const flourishTimers = new WeakMap()
    document.addEventListener(
        "click",
        (e) => {
            if (!motion) return
            const b = e.target.closest(".scnd .main,.scnd .chk2 button,.scnd .rl button")
            if (!b) return
            if (
                b.disabled ||
                b.getAttribute("aria-disabled") === "true" ||
                b.classList.contains("wait") ||
                b.dataset.busy === "true" ||
                b.getAttribute("aria-pressed") === "true"
            )
                return
            const pn = b.closest(".scnd")
            if (!pn || pn.classList.contains("sw")) return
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
            pn.classList.add("sw")
            clearTimeout(flourishTimers.get(pn))
            flourishTimers.set(
                pn,
                setTimeout(() => {
                    pn.classList.remove("sw")
                    flourishTimers.delete(pn)
                }, 440),
            )
            if (
                obj &&
                !obj.classList.contains("act-strike") &&
                !obj.classList.contains("act-swing") &&
                !obj.classList.contains("act-spin") &&
                !obj.classList.contains("act-lift")
            ) {
                const cls = "act-" + kind
                obj.classList.add(cls)
                const clearObj = () => {
                    obj.classList.remove(cls)
                }
                obj.addEventListener("animationend", clearObj, { once: true })
                setTimeout(clearObj, 700)
            }
        },
        true,
    )

    markLinks(nf)

    /* ---------- card tilt spotlight (rAF coalesced, cached rect, GPU --gx-px/--gy-px) ---------- */
    const tog = $("tog")
    const fxSection = $("fluxerly")
    let tiltCard = null,
        tiltRect = null,
        tiltRaf = 0,
        tiltX = 0,
        tiltY = 0,
        tiltPendingCard = null
    function clearTiltCard(card = tiltCard) {
        if (!card) return
        delete card.dataset.tilting
        card.style.removeProperty("--rx")
        card.style.removeProperty("--ry")
        card.style.removeProperty("--tx")
        card.style.removeProperty("--ty")
        card.style.removeProperty("--gx-px")
        card.style.removeProperty("--gy-px")
        card.style.removeProperty("--gx")
        card.style.removeProperty("--gy")
        if (card === tiltCard) {
            tiltCard = null
            tiltRect = null
        }
    }
    if (window.matchMedia?.("(hover: hover) and (pointer: fine)").matches) {
        nf.addEventListener(
            "pointermove",
            (e) => {
                if (!motion || e.pointerType === "touch") return
                tiltPendingCard = e.target.closest?.(".fx-card, #more .tile, .pfi .lv") ?? null
                tiltX = e.clientX
                tiltY = e.clientY
                if (tiltRaf) return
                tiltRaf = requestAnimationFrame(() => {
                    tiltRaf = 0
                    const card = tiltPendingCard
                    if (card !== tiltCard) {
                        clearTiltCard()
                        tiltCard = card
                        tiltRect = card ? card.getBoundingClientRect() : null
                    } else if (card && !tiltRect) {
                        tiltRect = card.getBoundingClientRect()
                    }
                    if (!card || !tiltRect || !tiltRect.width || !tiltRect.height) return
                    const relX = Math.max(0, Math.min(tiltRect.width, tiltX - tiltRect.left)),
                        relY = Math.max(0, Math.min(tiltRect.height, tiltY - tiltRect.top)),
                        px = relX / tiltRect.width,
                        py = relY / tiltRect.height,
                        nx = px * 2 - 1,
                        ny = py * 2 - 1,
                        maxTilt = Math.min(2.6, Math.max(1.2, 620 / Math.max(tiltRect.width, tiltRect.height)))
                    if (card.dataset.tilting !== "on") card.dataset.tilting = "on"
                    card.style.setProperty("--rx", `${(-ny * maxTilt).toFixed(2)}deg`)
                    card.style.setProperty("--ry", `${(nx * maxTilt).toFixed(2)}deg`)
                    card.style.setProperty("--tx", `${(nx * 8).toFixed(2)}px`)
                    card.style.setProperty("--ty", `${(ny * 6).toFixed(2)}px`)
                    if (!card.classList.contains("lv")) {
                        card.style.setProperty("--gx-px", `${relX.toFixed(1)}px`)
                        card.style.setProperty("--gy-px", `${relY.toFixed(1)}px`)
                    }
                })
            },
            { passive: true },
        )
        nf.addEventListener(
            "pointerleave",
            () => {
                if (tiltRaf) {
                    cancelAnimationFrame(tiltRaf)
                    tiltRaf = 0
                }
                tiltPendingCard = null
                clearTiltCard()
            },
            { passive: true },
        )
    }

    /* ---------- Fluxerly.js mascot lazy mount ---------- */
    let fxMascot = null,
        fxNear = false,
        fxInteracted = false,
        fxLoading = false,
        fxMod = null
    function syncFluxerlyMascot() {
        if (!fxSection) return
        if (!motion) {
            fxMascot?.setPaused(true)
            return
        }
        if (fxMascot) {
            fxMascot.setPaused(false)
            return
        }
        if (fxLoading || !fxNear || !fxInteracted) return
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
        const fxEvents = ["pointerdown", "pointermove", "keydown", "touchstart", "wheel"]
        const onFxScroll = () => {
            if (scrollY > 4) unlockFx()
        }
        const unlockFx = () => {
            if (fxInteracted) return
            fxInteracted = true
            fxEvents.forEach((ev) => removeEventListener(ev, unlockFx))
            removeEventListener("scroll", onFxScroll)
            syncFluxerlyMascot()
        }
        fxEvents.forEach((ev) => addEventListener(ev, unlockFx, { passive: true, once: true }))
        addEventListener("scroll", onFxScroll, { passive: true })
        new IntersectionObserver(
            (entries) => {
                fxNear = entries.some((entry) => entry.isIntersecting)
                if (fxNear) syncFluxerlyMascot()
            },
            { rootMargin: "240px 0px" },
        ).observe(fxSection)
    }

    function applyMotion(initial = false) {
        heroTargetUntil = 0
        const home = homeOn(),
            restEl = home && ready ? $("rest") : null,
            rb = restEl ? restEl.getBoundingClientRect().top : 1,
            anc =
                restEl && restEl.offsetHeight && rb <= 0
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
        if (!motion && hasHome) ensureCalmGrid()
        syncHeroHeading()
        syncFluxerlyMascot()
        belowCtrl?.syncMotion()
        bgDirty = true
        if (!motion) {
            if (glInitializing) {
                glGen++
                glInitializing = false
            }
            if (glReadyRaf) {
                cancelAnimationFrame(glReadyRaf)
                glReadyRaf = 0
            }
            autoT = null
            p = tp
            if (B) B.mx = B.my = null
            rp = [0, 0, 9]
            syncHitsUnboxing(false)
            clearTiltCard()
        }
        snapSync()
        syncHeroWheel()
        if (motion && ready && home) {
            if (!G && !glInitializing && document.fonts) initGL()
            else if (G) {
                if (visible) {
                    G.needsSize = false
                    if (size()) drawHero()
                } else {
                    G.needsSize = true
                }
            }
        }
        startFrame()
        if (home && ready) {
            if (anc) {
                const e = anc.c.offsetHeight ? anc.c : anc.c.nextElementSibling
                window.scrollTo(0, e.getBoundingClientRect().top + scrollY + (e === anc.c ? anc.d : 0))
            } else window.scrollTo(0, 0)
            measureLayout()
            snapSync()
            syncHeroWheel()
            lastY = lastScrollY
            topBar.classList.remove("hide")
        } else if (!initial) {
            measureLayout()
            syncHeroWheel()
        }
        if (!initial && !B) {
            if (ready) ensureBG()
            else scheduleBG()
        } else if (!initial && B && !motion) {
            drawBG()
            bgDirty = false
        }
    }
    let ready = false
    tog.addEventListener("click", () => {
        ready = true
        motion = !motion
        store.set(motion ? "on" : "off")
        applyMotion()
    })

    /* ---------- main loop & scrolling ---------- */
    function noGL() {
        glGen++
        glInitializing = false
        if (glReadyRaf) {
            cancelAnimationFrame(glReadyRaf)
            glReadyRaf = 0
        }
        G?.atlasPendingSrc?.close?.()
        motion = false
        glReady = false
        glOpen = false
        stick?.classList.remove("gl-ready", "gl-open")
        syncHitsUnboxing(false)
        $("tog").style.display = "none"
        applyMotion()
    }
    function scrollP(y = lastScrollY) {
        if (!root.classList.contains("page") || NA) return
        const step = pinStep || stickMetrics.height
        if (!step) return
        const endY = heroEndY(),
            now = performance.now()
        if (heroTargetUntil > 0 && now < heroTargetUntil) {
            const targetY = heroTarget > 3 ? restTop : pinTop + heroTarget * step
            const distNow = Math.abs(y - targetY),
                distPrev = Math.abs(heroTargetLastY - targetY)
            if (distNow <= 12) {
                heroTargetUntil = 0
            } else if (distNow <= distPrev - 2) {
                heroTargetLastY = y
                heroTargetUntil = Math.max(heroTargetUntil, now + 600)
                return
            } else if (distNow >= distPrev + 6) {
                heroTargetUntil = 0
            } else {
                return
            }
        } else if (heroTargetUntil > 0) {
            heroTargetUntil = 0
        }
        if (y > endY + 2) {
            idx = 3
            heroTarget = y >= restTop - 2 ? 4 : 3
            tp = STOP[3]
            return
        }
        idx = Math.max(0, Math.min(3, Math.round((y - pinTop) / step)))
        heroTarget = idx
        tp = STOP[idx]
    }
    let scrollRaf = 0,
        scrolling = false,
        lastScrollTime = -Infinity,
        lastBelowRestAt = -Infinity,
        nativeUpFromRest = false
    const hasNativeScrollEnd = "onscrollend" in window
    const settleHeroAfterScroll = () => {
        if (!hasHome || !homeOn() || !root.classList.contains("page")) return
        if (heroTargetUntil > 0) {
            if (performance.now() - heroTargetArmedAt < 100) return
            heroTargetUntil = 0
        }
        const y = scrollY
        lastScrollY = y
        scrollP(y)
        if (!motion) p = tp
        if (act !== (NA ? 4 : idx)) setAct(NA ? 4 : idx)
    }
    const markScrolling = () => {
        scrolling = true
        clearTimeout(scrollEndTimer)
        scrollEndTimer = setTimeout(() => {
            scrolling = false
            startFrame()
        }, 120)
        if (!hasNativeScrollEnd) {
            clearTimeout(scrollSettleTimer)
            scrollSettleTimer = setTimeout(() => {
                settleHeroAfterScroll()
                startFrame()
            }, 450)
        }
    }
    if (hasNativeScrollEnd) {
        addEventListener(
            "scrollend",
            () => {
                scrolling = false
                clearTimeout(scrollEndTimer)
                settleHeroAfterScroll()
                startFrame()
            },
            { passive: true },
        )
    }
    const cancelHeroTarget = (e) => {
        if (heroTargetUntil <= 0 || e.target?.closest?.("#ticks, a[href='/']")) return
        heroTargetUntil = 0
        if (!hasHome || !homeOn() || !root.classList.contains("page")) return
        const y = scrollY
        lastScrollY = y
        scrollP(y)
        if (!motion) p = tp
        if (act !== (NA ? 4 : idx)) setAct(NA ? 4 : idx)
        startFrame()
    }
    addEventListener("pointerdown", cancelHeroTarget, { passive: true })
    addEventListener("touchstart", cancelHeroTarget, { passive: true })
    addEventListener(
        "scroll",
        () => {
            const scrollNow = performance.now()
            lastScrollTime = scrollNow
            if (hasHome && layoutMeasured && scrollY > heroEndY() + 40) lastBelowRestAt = scrollNow
            if (tiltRaf) {
                cancelAnimationFrame(tiltRaf)
                tiltRaf = 0
            }
            tiltPendingCard = null
            if (tiltCard) clearTiltCard()
            else tiltRect = null
            markScrolling()
            if (scrollRaf) return
            scrollRaf = requestAnimationFrame(() => {
                scrollRaf = 0
                const prevY = lastScrollY,
                    wasVisible = visible
                if (!layoutMeasured) measureLayout()
                const y = scrollY
                lastScrollY = y
                lastScrollTime = performance.now()
                if (hasHome && y > heroEndY() + 40) lastBelowRestAt = lastScrollTime
                if (homeOn() && !NA) homeY = y
                syncHeroWheel(y)
                scrollP(y)
                if (hasHome && homeOn() && root.classList.contains("page") && restTop > 0) {
                    setHeroVisible(isHeroNearViewport(y))
                }
                if (!motion) p = tp
                const bigJump = Math.abs(y - prevY) > Math.max(viewH * 0.75, 500)
                if (visible && wasVisible && bigJump) {
                    p = tp
                    if (G) G.chkWeight = !NA && idx === 2 ? 1 : 0
                    if (homeOn()) setAct(NA ? 4 : idx, true)
                    if (motion && homeOn() && G) drawHero()
                } else if (homeOn() && act !== (NA ? 4 : idx)) {
                    setAct(NA ? 4 : idx)
                }
                syncTop(y)
                if (y < 40 || (homeOn() && y <= restTop + 2)) {
                    topBar.classList.remove("hide")
                    lastY = y
                } else if (Math.abs(y - lastY) > 6) {
                    topBar.classList.toggle("hide", y > lastY && y > hideFrom() && !fmOpen())
                    lastY = y
                }
                if (!B) ensureBG()
                startFrame()
            })
        },
        { passive: true },
    )
    let running = false,
        snapState = [true, true],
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
    const heroCovers = (y = lastScrollY) =>
        !NA &&
        homeOn() &&
        motion &&
        (!layoutMeasured ? y <= 2 : y <= restTop - (topBarH || Math.max(topBar?.offsetHeight || 64, 64)) - 8)
    function snapSync() {
        if (root.classList.contains("snap")) root.classList.remove("snap")
    }
    function stepHero(dir) {
        if (!layoutMeasured) measureLayout()
        const y = scrollY,
            ry = restY(),
            endY = heroEndY(),
            step = pinStep || stickMetrics.height,
            now = performance.now()
        if (!step || y > ry + 2) return false
        if (y > endY + 2) {
            if (dir > 0) {
                if (ry <= y + 2) return false
                armHeroTarget(4, motion ? 900 : 120)
                idx = 3
                tp = STOP[3]
                if (!motion) p = tp
                setAct(NA ? 4 : 3)
                window.scrollTo({ top: ry, behavior: motion ? "smooth" : "auto" })
                startFrame()
                return true
            }
            return jump(3, -1)
        }
        const cur = Math.max(0, Math.min(3, Math.round((y - pinTop) / step)))
        let n
        if (now < heroTargetUntil && ((dir > 0 && heroTarget >= cur) || (dir < 0 && heroTarget <= cur))) {
            n = heroTarget + dir
        } else if (dir < 0 && y > pinTop + cur * step + 24) {
            n = cur
        } else if (dir > 0 && y < pinTop + cur * step - 24) {
            n = cur
        } else {
            n = cur + dir
        }
        if (dir < 0) {
            while (n >= 0 && pinTop + n * step >= y - 2) n--
        } else if (dir > 0) {
            while (n <= 3 && pinTop + n * step <= y + 2) n++
        }
        if (n < 0) {
            if (y > pinTop + 2) return jump(0, dir)
            return false
        }
        if (n > 3) {
            if (ry <= y + 2) return false
            armHeroTarget(4, motion ? 900 : 120)
            idx = 3
            tp = STOP[3]
            if (!motion) p = tp
            setAct(NA ? 4 : 3)
            window.scrollTo({ top: ry, behavior: motion ? "smooth" : "auto" })
            startFrame()
            return true
        }
        return jump(n, dir)
    }

    // Passive wheel listener handles closing the Features menu without blocking compositor scrolling
    addEventListener(
        "wheel",
        (e) => {
            if (fmOpen() && !e.target.closest?.(".fmp")) fmSet(false)
            if (e.deltaY > 0 && heroTarget === 0 && performance.now() < heroTargetUntil) heroTargetUntil = 0
        },
        { passive: true },
    )

    function onHeroWheel(e) {
        if (fmOpen() && e.target.closest?.(".fmp")) return
        if (!inHero() || e.ctrlKey || !e.deltaY) return
        if (!layoutMeasured) measureLayout()
        const y = scrollY,
            ry = restY(),
            endY = heroEndY(),
            now = performance.now()
        if (y > endY + 40) lastBelowRestAt = now
        // Below #rest or in the transition zone (heroEndY, restTop): let native scroll glide smoothly without hijacking
        if (y > endY + 2) {
            if (e.deltaY < 0) {
                nativeUpFromRest = true
                heroTargetUntil = 0
                wheelAcc = 0
                wheelGestureLocked = false
                wheelDir = -1
                wlast = now
                wprev = e.deltaY
                return
            }
            nativeUpFromRest = false
            if (y >= ry - 2) {
                if (heroTarget >= 4) heroTargetUntil = 0
                return
            }
            if (heroTarget >= 4 && now < heroTargetUntil) {
                const gap = now - wlast
                if (
                    gap > 160 ||
                    (wheelGestureLocked && now >= wlock && Math.abs(e.deltaY) > Math.abs(wprev) * 2.2 + 12)
                ) {
                    wheelGestureLocked = false
                }
                const sameDownGesture = wheelDir === 1 && gap <= 160 && (wheelGestureLocked || now < wlock)
                if (sameDownGesture) {
                    e.preventDefault()
                    wlast = now
                    wprev = e.deltaY
                    return
                }
                heroTargetUntil = 0
                return
            }
            heroTargetUntil = 0
            return
        }
        // Inside #pin (y <= endY + 2): let continuous upward flings from below #rest glide all the way to top
        if (e.deltaY < 0) {
            const continuingUpFling = (nativeUpFromRest && now - wlast <= 160) || now - lastBelowRestAt <= 450
            if (continuingUpFling) {
                nativeUpFromRest = true
                heroTargetUntil = 0
                wheelAcc = 0
                wheelGestureLocked = false
                wheelDir = -1
                wlast = now
                wprev = e.deltaY
                return
            }
            nativeUpFromRest = false
            if (y <= pinTop + 2) return
        } else {
            nativeUpFromRest = false
        }
        if (heroTarget >= 4 && now < heroTargetUntil && e.deltaY > 0) {
            const gap = now - wlast
            if (gap > 160 || (wheelGestureLocked && now >= wlock && Math.abs(e.deltaY) > Math.abs(wprev) * 2.2 + 12)) {
                wheelGestureLocked = false
            }
            const sameDownGesture = wheelDir === 1 && gap <= 160 && (wheelGestureLocked || now < wlock)
            if (sameDownGesture && y < ry - 2) {
                e.preventDefault()
                wlast = now
                wprev = e.deltaY
                return
            }
            heroTargetUntil = 0
            return
        }
        e.preventDefault()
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
    }

    let heroWheelBound = false
    function syncHeroWheel(y = lastScrollY) {
        const want = inHero() && (!layoutMeasured || y <= restTop + 160)
        if (want === heroWheelBound) return
        heroWheelBound = want
        if (want) addEventListener("wheel", onHeroWheel, { passive: false })
        else removeEventListener("wheel", onHeroWheel)
    }

    addEventListener("keydown", (e) => {
        if (!inHero() || e.target.closest?.("input,textarea,select,[role=application],.fm")) return
        const d = { ArrowDown: 1, PageDown: 1, " ": 1, ArrowUp: -1, PageUp: -1 }[e.key]
        if (!d || (e.key === " " && e.target.closest?.("button,a"))) return
        if (stepHero(e.shiftKey && e.key === " " ? -1 : d)) e.preventDefault()
    })
    topBar.addEventListener("focusin", (e) => e.currentTarget.classList.remove("hide"))

    let resizeRaf = 0,
        lastNfW = 0,
        lastNfH = 0
    const onResize = () => {
        if (resizeRaf) return
        resizeRaf = requestAnimationFrame(() => {
            resizeRaf = 0
            tiltRect = null
            measureLayout()
            sizeBG()
            snapSync()
            syncHeroWheel(lastScrollY)
            scrollP(lastScrollY)
            if (hasHome && homeOn() && root.classList.contains("page") && restTop > 0) {
                setHeroVisible(isHeroNearViewport(lastScrollY))
            }
            if (homeOn() && visible && G) {
                G.needsSize = false
                size()
            } else if (homeOn() && G) {
                G.needsSize = true
            }
            syncTop(lastScrollY)
            if (lastScrollY < 40 || (homeOn() && lastScrollY <= restTop + 2)) {
                topBar.classList.remove("hide")
                lastY = lastScrollY
            }
            const heroDrawing = motion && visible && homeOn() && !!G
            if (heroDrawing) drawHero()
            if (B) {
                drawBG()
                bgDirty = false
                lastBgDraw = performance.now()
            }
        })
    }
    // Only react to horizontal container resizes on full pages; vertical height changes (FAQ, week feed, tabs) never rebuild WebGL
    new ResizeObserver((entries) => {
        const rect = entries[entries.length - 1]?.contentRect
        const w = rect ? Math.round(rect.width) : nf.clientWidth
        const page = root.classList.contains("page")
        if (lastNfW === 0) {
            lastNfW = w
            if (!page) lastNfH = Math.round(rect ? rect.height : nf.scrollHeight)
            return
        }
        if (w === lastNfW) {
            if (page) return
            const h = Math.round(rect ? rect.height : nf.scrollHeight)
            if (h === lastNfH) return
            lastNfH = h
        } else {
            lastNfW = w
            if (!page) lastNfH = Math.round(rect ? rect.height : nf.scrollHeight)
        }
        onResize()
    }).observe(nf)
    addEventListener("resize", onResize, { passive: true })

    const BG_FRAME_MS = 33
    let last = performance.now(),
        lastBgDraw = 0,
        slow = 0,
        okf = 0
    function needsFrame() {
        if (!motion || document.hidden) return false
        if (visible && homeOn() && G) return true
        if (isDesktop && (B || bgInitializing)) return true
        if (!scrolling && belowCtrl?.isActive()) return true
        if (B && bgDirty) return true
        if (knock > 0 || autoT !== null) return true
        return false
    }
    function startFrame() {
        if (running || !needsFrame()) return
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
        const heroDrawing = visible && homeOn() && !!G
        if (heroDrawing) {
            if (G.warmup > 0) {
                G.warmup--
            } else {
                if (G.justUpscaled > 0) G.justUpscaled--
                if (G.rescaleCooldown > 0) {
                    G.rescaleCooldown--
                } else if (now - lastScrollTime >= 350) {
                    if (dt > 0.028) {
                        slow++
                        okf = Math.max(0, okf - 2)
                    } else if (dt <= 0.02) {
                        okf++
                        slow = Math.max(0, slow - 1)
                    }
                    if (slow > 10 && G.scale > 0.55) {
                        const nextScale =
                            G.justUpscaled > 0 && G.prevScale != null
                                ? G.prevScale
                                : Math.max(0.55, +(G.scale - 0.15).toFixed(2))
                        if (G.justUpscaled > 0) G.maxScale = Math.min(G.maxScale, nextScale)
                        G.scale = nextScale
                        G.justUpscaled = 0
                        G.rescaleCooldown = 120
                        G.rescaleCount++
                        slow = 0
                        okf = 0
                        rescaleGL()
                    } else if (okf > 120) {
                        if (G.scale < G.maxScale && G.rescaleCount < 4 && dt <= 0.02) {
                            G.prevScale = G.scale
                            G.scale = Math.min(G.maxScale, +(G.scale + 0.15).toFixed(2))
                            G.justUpscaled = 90
                            G.rescaleCooldown = 120
                            G.rescaleCount++
                            rescaleGL()
                        } else if (G.rescaleCount >= 4) {
                            G.maxScale = G.scale
                        }
                        slow = 0
                        okf = 0
                    }
                }
            }
            drawHero()
        }
        if (B) {
            if (isDesktop) {
                if (bgDirty || now - lastBgDraw >= BG_FRAME_MS) {
                    drawBG()
                    bgDirty = false
                    lastBgDraw = now
                }
            } else if (bgDirty) {
                drawBG()
                bgDirty = false
            }
        }
        if (belowCtrl && !scrolling) belowCtrl.step(dt)
        if (homeOn()) setAct(NA ? 4 : idx)
        if (needsFrame()) requestAnimationFrame(frame)
        else running = false
    }

    const bricolageReady = document.fonts?.load
        ? Promise.all([document.fonts.load("760 1em Bricolage"), document.fonts.load("800 1em Bricolage")]).catch(
              () => {},
          )
        : Promise.resolve()
    const pageLoaded =
        document.readyState === "complete"
            ? Promise.resolve()
            : new Promise((resolve) => {
                  let done = false
                  const finish = () => {
                      if (done) return
                      done = true
                      clearTimeout(timer)
                      removeEventListener("load", finish)
                      resolve()
                  }
                  const timer = setTimeout(finish, 600)
                  addEventListener("load", finish, { once: true })
              })

    if (!window.WebGL2RenderingContext) {
        noGL()
    } else {
        applyMotion(true)
        const kickoffGL = () => {
            ready = true
            ensureBG(true)
            if (!motion || G || glInitializing || !homeOn()) return
            initGL(true)
        }
        // Start WebGL Phase A right after Frame 0 commits so KHR_parallel_shader_compile overlaps font and CSS loading
        requestAnimationFrame(() => setTimeout(kickoffGL, 0))
        if (document.readyState !== "complete") {
            addEventListener(
                "load",
                () => {
                    if (homeOn()) {
                        measureLayout()
                        if (motion && G) {
                            if (visible) {
                                G.needsSize = false
                                if (size()) drawHero()
                            } else {
                                G.needsSize = true
                            }
                        }
                    }
                },
                { once: true },
            )
        }
    }
    setAct(0)
    route(true)
})()
