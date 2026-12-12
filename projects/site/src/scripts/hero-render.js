export const heroShader = (FLUX_BASE) => `#version 300 es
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

export function createHero({
    BOX,
    stick,
    ensureAtlasTex,
    ensureWallTex,
    ensureHitArt,
    hitReady,
    hitFailed,
    hb,
    hitImgs,
    hitLbls,
    syncHitsUnboxing,
}) {
    const ss = (a, b, x) => {
        x = Math.min(1, Math.max(0, (x - a) / (b - a)))
        return x * x * (3 - 2 * x)
    }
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

    const heroItems = BOX.map((_, i) => ({ x: 0, y: 0, z: 0, sc: 0, i, useDom: false }))
    const heroSorted = heroItems.slice()

    function draw(G, T, motion, NA, idx, tp, p, pm, knock, visible) {
        const { gl, u } = G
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
        if (isOpened !== G.glOpen) {
            G.glOpen = isOpened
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
    }
    return { draw, BOX_MX, BOX_MY }
}
