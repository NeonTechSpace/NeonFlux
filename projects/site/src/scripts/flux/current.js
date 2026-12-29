// The current: Semi-liquid neon light that flows down the page along a path and circles the opened box.
// It is drawn a little smaller than the screen and scaled up softly. Everything is measured in CSS pixels from the top left of the screen
import { FULL_VS } from "./gl.js"

const ROWS = 96

/** The slow folds that all of NeonFlux's liquid light shares */
export const FOLDS = `float folds(vec2 p,float t){vec2 q=p*1.45;q+=.48*vec2(sin(q.y*1.25+t*.18),cos(q.x*1.15-t*.15));q+=.26*vec2(sin(q.y*2.35-t*.14+q.x*.65),cos(q.x*2.15+t*.16-q.y*.55));vec2 w=q+.34*vec2(cos(q.y*1.9+t*.11),sin(q.x*1.8-t*.12));return sin(w.x*1.35+w.y*.65+t*.07)+.72*cos(w.y*1.55-w.x*.55-t*.06)+.38*sin(w.x*2.4+w.y*2.1);}`

const CURRENT = `#version 300 es
precision highp float;precision highp sampler2D;
uniform vec2 SIZE;uniform float T,PX,UNIT,TOP;uniform vec4 POINTER;uniform vec3 RIPPLE;uniform vec4 DISC;uniform vec4 DISCK;uniform vec3 DISCA,DISCB;uniform vec4 GLOW;uniform vec3 GLOWC;uniform float STARS;uniform sampler2D ROWS;out vec4 o;
${FOLDS}
const vec3 GROUND=vec3(.0275,.031,.066);
float hash(vec2 p){vec3 q=fract(vec3(p.xyx)*.1031);q+=dot(q,q.yzx+33.33);return fract((q.x+q.y)*q.z);}
// Far stars, each with its own pace, as small as the picture can hold them
float star(vec2 p,float cell,float lit){p/=cell;vec2 i=floor(p),f=p-i-.5;float k=hash(i),j=hash(i+19.7),r=max(.9/cell,PX*1.05/cell);float d=length(f-(vec2(j,hash(i+7.3))-.5)*.8);return step(1.-lit,k)*(.55+.45*sin(T*(.5+j*1.6)+k*60.))*exp(-d*d/(r*r));}
// A bright line, never thinner than what the picture can hold: sharp is how narrow it wants to be, and by is how far the angle moves from
// one pixel to the next. Where it has to widen it gets weaker, so it stays one smooth line and does not break up into dots
float line(float angle,float sharp,float by){float n=clamp(.8/max(by,.001),.7,sharp);return pow(clamp(1.-abs(sin(angle)),0.,1.),n)*n/sharp;}
// The angle's own step, also across the seam where a turn starts over
float stepOf(float angle){return length(fwidth(vec2(sin(angle),cos(angle))));}
// Light in the folds: a body, bright threads that run along the flow, and a wet highlight on every crest
vec3 liquid(float th,float fine,float hx,float hy,float body,vec3 a,vec3 b,float tone){
  vec3 N=normalize(vec3(-hx,-hy,1.));
  float st=stepOf(th),crest=.5+.5*sin(th*2.),thread=line(th,5.,st),core=line(th,10.,st);
  vec3 L1=normalize(vec3(-.48,-.68,.55)),L2=normalize(vec3(.62,.32,.71));
  float d1=max(dot(N,L1),0.),d2=max(dot(N,L2),0.);
  float s1=pow(max(dot(reflect(vec3(0,0,-1),N),L1),0.),18.),s2=pow(max(dot(reflect(vec3(0,0,-1),N),L2),0.),12.);
  // Shadows lean to blue, so no hue ever turns red in the dark
  vec3 hue=mix(a,b,tone),deep=hue*mix(vec3(.13,.13,.42),hue,.42)*.46;
  float hair=line(fine,7.,stepOf(fine))*(.35+.65*crest);
  vec3 c=deep*(.26+crest*crest*.86+d1*.40);
  c+=hue*(thread*.60+hair*.30+d2*.10)*(.30+.70*body);
  c+=mix(hue,vec3(1.),.5)*(s1*.40+s2*.10+core*.42)*body;
  return c*body;
}
void main(){
  vec2 q=vec2(gl_FragCoord.x,SIZE.y/PX-gl_FragCoord.y)*PX;q.y=clamp(q.y,0.,SIZE.y);vec2 raw=q;
  // The pointer parts the light, and a click sends one ring through it
  vec2 m=(q-POINTER.xy)/(230.*UNIT);float near=exp(-dot(m,m)*1.5)*POINTER.z;q+=m*near*88.*UNIT;
  vec2 e=(q-RIPPLE.xy)/(420.*UNIT);float er=length(e);
  q+=e/max(er,.001)*sin(er*15.-RIPPLE.z*9.)*exp(-RIPPLE.z*1.9)*exp(-er*1.5)*46.*UNIT;
  // The sky has its place in the page, like everything else here
  vec2 sky=vec2(raw.x,raw.y+TOP),far=sky/(720.*UNIT);
  float haze=folds(far*.5+vec2(1.9,T*.004),T*.4);
  vec3 c=GROUND+vec3(.010,.012,.036)*smoothstep(-.6,1.6,haze);
  if(STARS>.004){c+=mix(vec3(.62,.74,1.),vec3(.95,.78,1.),.5+.5*haze)*(star(sky,64.,.30)*.62+star(sky+311.,29.,.20)*.34)*STARS;}
  // The stream
  float ry=clamp(q.y/SIZE.y,0.,1.)*float(${ROWS - 1}),r0=floor(ry),rf=ry-r0;int i0=int(r0),i1=min(i0+1,${ROWS - 1});
  vec4 A=mix(texelFetch(ROWS,ivec2(i0,0),0),texelFetch(ROWS,ivec2(i1,0),0),rf);
  vec4 B=mix(texelFetch(ROWS,ivec2(i0,1),0),texelFetch(ROWS,ivec2(i1,1),0),rf);
  if(A.z>.004){
    float lean=1./sqrt(1.+B.w*B.w),dx=q.x-A.x,d=dx*lean/A.y;
    if(abs(d)<2.6){
      float along=(A.w+dx*B.w*lean*lean)/(300.*UNIT),wide=A.y/(170.*UNIT);
      vec2 p=vec2(d*(.62+.4*wide),along*.40-T*.085);
      float ep=.03,k=1.25+.55*wide;
      float h0=folds(p,T)+d*k,hx=folds(p+vec2(ep,0.),T)+(d+ep)*k,hy=folds(p+vec2(0.,ep),T)+d*k;
      float edge=.16*sin(along*2.1-T*.5+1.3)+.10*sin(along*4.3-T*.8);
      float body=smoothstep(1.,.12,abs(d+edge*.8)),aura=exp(-d*d*1.15);
      float pulse=.82+.18*sin(along*1.7-T*.9);
      vec3 second=mix(B.rgb,vec3(.62,.36,1.),.38);
      float tone=.5+.5*sin(p.y*3.1+d*1.6+h0*.5);
      float th=h0*1.9+.5,fine=h0*4.6+d*2.2+sin(along*1.3-T*.35)*.7;
      c+=liquid(th,fine,(hx-h0)/ep*.34,(hy-h0)/ep*.34,body,B.rgb,second,tone)*A.z*pulse;
      c+=mix(B.rgb,vec3(.42,.34,1.),.5)*aura*.075*A.z;
    }
  }
  // The same light around the box: It leaves the box in arms and runs on as rings that carry the things
  if(DISCK.x>.004){
    vec2 v=(q-DISC.xy)/DISC.zw;float rho=length(v);
    if(rho<1.7){
      float a=atan(v.y,v.x),front=.5+.5*v.y/max(rho,.001),grow=DISCK.y;
      float turn=T*.10;vec2 w=mat2(cos(turn),-sin(turn),sin(turn),cos(turn))*v;
      vec2 p=w*1.25;float ep=.03;
      float k=9.2,arm=a+turn;
      float h0=folds(p,T*.8)*.62,hx=folds(p+vec2(ep,0.),T*.8)*.62,hy=folds(p+vec2(0.,ep),T*.8)*.62;
      vec2 dir=v/max(rho,.001);
      float th=rho*k+h0*1.35-arm,fine=rho*k*2.6+h0*3.4-arm*2.;
      float reach=smoothstep(grow*1.12+.02,grow*1.12-.30,rho+h0*.05),hole=smoothstep(.10,.30,rho);
      float lanes=.34+.66*pow(.5+.5*cos(rho*k*2.+h0*2.7-arm*2.),1.3);
      float body=reach*hole*(1.-smoothstep(.92,1.26,rho+h0*.06))*lanes*mix(.34,1.,smoothstep(.0,.95,front));
      float tone=.5+.5*sin(a*1.+turn*2.+rho*2.6);
      float run=.72+.28*sin(a*3.-T*.55+h0*1.2);
      vec2 g=dir*k*.16+vec2(hx-h0,hy-h0)/ep*.42;
      c+=liquid(th,fine,g.x,g.y*1.3,body,DISCA,DISCB,tone)*DISCK.x*run*1.15;
      float lip=exp(-pow((rho-grow*1.02)*9.,2.))*(1.-smoothstep(.72,1.,grow))*hole;
      c+=mix(DISCA,DISCB,tone)*lip*.55*DISCK.x*mix(.4,1.,front);
      c+=mix(DISCA,DISCB,.5)*.10*exp(-rho*rho*1.7)*DISCK.x*grow;
    }
  }
  // The light that stands over the opening
  if(GLOW.w>.003){vec2 g=(raw-GLOW.xy)/GLOW.z;g.y*=g.y<0.?.52:1.25;float lift=exp(-dot(g,g)*2.1);float beam=exp(-g.x*g.x*(5.5+2.*sin(T*.7)))*smoothstep(.12,-.1,g.y)*exp(g.y*.95);float shim=.8+.2*sin(folds(vec2(g.x*2.4,g.y*.9+T*.22),T)*2.4);c+=GLOWC*(lift*.34+beam*.42*shim)*GLOW.w;}
  c+=mix(B.rgb,vec3(.62,.5,1.),.4)*near*.05;
  c=c/(1.+max(max(c.r,c.g),c.b)*.22);
  o=vec4(c+(hash(gl_FragCoord.xy+fract(T)*61.)-.5)/200.,1.);
}`

const SCALE_UP = `#version 300 es
precision highp float;uniform sampler2D SOFT;uniform vec2 RS;out vec4 o;
float hash(vec2 p){vec3 q=fract(vec3(p.xyx)*.1031);q+=dot(q,q.yzx+33.33);return fract((q.x+q.y)*q.z);}
// Sixteen neighbors in four reads, weighted along a smooth curve. Two neighbors alone would show the small picture's squares
vec3 soft(vec2 uv){
  vec2 size=vec2(textureSize(SOFT,0)),at=uv*size-.5,f=fract(at),i=at-f;
  vec2 f2=f*f,f3=f2*f,a=(1.-3.*f+3.*f2-f3)/6.,b=(4.-6.*f2+3.*f3)/6.,d=f3/6.,c=1.-a-b-d;
  vec2 g0=a+b,g1=c+d,h0=(i-.5+b/g0)/size,h1=(i+1.5+d/g1)/size;
  return (texture(SOFT,vec2(h0.x,h0.y)).rgb*g0.x+texture(SOFT,vec2(h1.x,h0.y)).rgb*g1.x)*g0.y+(texture(SOFT,vec2(h0.x,h1.y)).rgb*g0.x+texture(SOFT,vec2(h1.x,h1.y)).rgb*g1.x)*g1.y;
}
void main(){o=vec4(soft(gl_FragCoord.xy/RS)+(hash(gl_FragCoord.xy)-.5)/220.,1.);}`

export const currentSources = { current: [FULL_VS, CURRENT], scaleUp: [FULL_VS, SCALE_UP] }

/** The value of `key` at `y`, on a smooth curve through points sorted by `y` and held past both ends */
export function along(points, y, key) {
    const last = points.length - 1
    if (y <= points[0].y) return points[0][key]
    if (y >= points[last].y) return points[last][key]
    let i = 0
    while (y > points[i + 1].y) i++
    const [before, a, b, after] = [points[Math.max(0, i - 1)], points[i], points[i + 1], points[Math.min(last, i + 2)]]
    const span = b.y - a.y,
        t = (y - a.y) / span,
        // The ends of the curve level out, everything between leans the way its neighbors do
        leanA = ((b[key] - before[key]) / Math.max(1, b.y - before.y)) * span,
        leanB = ((after[key] - a[key]) / Math.max(1, after.y - a.y)) * span
    return (
        a[key] * (1 + 2 * t) * (1 - t) ** 2 +
        leanA * t * (1 - t) ** 2 +
        b[key] * t * t * (3 - 2 * t) +
        leanB * t * t * (t - 1)
    )
}

/**
 * Fills the table the shader reads: For every row of the screen where the stream is, how wide, how strong and which color.
 * Points are `{ y, x, wide, strong, r, g, b }` in CSS pixels of the page
 */
export function fillRows(rows, points, top, height) {
    const step = height / (ROWS - 1)
    for (let i = 0; i < ROWS; i++) {
        const y = top + i * step,
            slope = (along(points, y + 6, "x") - along(points, y - 6, "x")) / 12
        rows.set([along(points, y, "x"), along(points, y, "wide"), Math.max(0, along(points, y, "strong")), y], i * 4)
        rows.set([along(points, y, "r"), along(points, y, "g"), along(points, y, "b"), slope], (ROWS + i) * 4)
    }
    return rows
}

export function createCurrent(gl, { current, scaleUp }) {
    const rows = new Float32Array(ROWS * 2 * 4),
        table = gl.createTexture(),
        soft = gl.createTexture(),
        target = gl.createFramebuffer()
    let width = 0,
        height = 0,
        px = 2
    gl.bindTexture(gl.TEXTURE_2D, table)
    gl.texStorage2D(gl.TEXTURE_2D, 1, gl.RGBA32F, ROWS, 2)
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST)
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST)
    return {
        /** As fine as the canvas up to a full HD screen's worth of pixels. `detail` is below 1 on a machine that cannot keep up */
        resize(w, h, density, detail) {
            width = w
            height = h
            px = Math.max(1.15 / density, Math.sqrt((w * h) / 1.9e6) / detail)
            gl.bindTexture(gl.TEXTURE_2D, soft)
            gl.texImage2D(
                gl.TEXTURE_2D,
                0,
                gl.RGBA8,
                Math.ceil(w / px),
                Math.ceil(h / px),
                0,
                gl.RGBA,
                gl.UNSIGNED_BYTE,
                null,
            )
            for (const [key, value] of [
                [gl.TEXTURE_MIN_FILTER, gl.LINEAR],
                [gl.TEXTURE_MAG_FILTER, gl.LINEAR],
                [gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE],
                [gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE],
            ])
                gl.texParameteri(gl.TEXTURE_2D, key, value)
            gl.bindFramebuffer(gl.FRAMEBUFFER, target)
            gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, soft, 0)
            gl.bindFramebuffer(gl.FRAMEBUFFER, null)
        },
        /** `clip` leaves out what is above and below two heights of the canvas */
        draw({ time, points, top, unit = 1, pointer, ripple, disc, glow, stars = 0, clip }) {
            const u = current.u
            gl.disable(gl.BLEND)
            gl.bindFramebuffer(gl.FRAMEBUFFER, target)
            gl.viewport(0, 0, Math.ceil(width / px), Math.ceil(height / px))
            const cut = (scale, spare) => {
                const from = Math.max(0, Math.floor((height - clip[1]) * scale) - spare),
                    to = Math.ceil((height - clip[0]) * scale) + spare
                gl.scissor(0, from, Math.ceil(width * scale), Math.max(0, to - from))
            }
            if (clip) {
                gl.enable(gl.SCISSOR_TEST)
                cut(1 / px, 3)
            }
            current.use()
            gl.activeTexture(gl.TEXTURE0)
            gl.bindTexture(gl.TEXTURE_2D, table)
            gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, ROWS, 2, gl.RGBA, gl.FLOAT, fillRows(rows, points, top, height))
            gl.uniform1i(u.ROWS, 0)
            gl.uniform2f(u.SIZE, width, height)
            gl.uniform1f(u.PX, px)
            gl.uniform1f(u.UNIT, unit)
            gl.uniform1f(u.T, time)
            gl.uniform4f(u.POINTER, pointer?.x ?? 0, pointer?.y ?? 0, pointer?.on ?? 0, 0)
            gl.uniform3f(u.RIPPLE, ripple?.x ?? 0, ripple?.y ?? 0, ripple?.age ?? 9)
            gl.uniform4f(u.DISC, disc?.x ?? 0, disc?.y ?? 0, disc?.rx ?? 1, disc?.ry ?? 1)
            gl.uniform4f(u.DISCK, disc?.strong ?? 0, disc?.grow ?? 0, 0, 0)
            gl.uniform3fv(u.DISCA, disc?.a ?? [0, 0, 0])
            gl.uniform3fv(u.DISCB, disc?.b ?? [0, 0, 0])
            gl.uniform4f(u.GLOW, glow?.x ?? 0, glow?.y ?? 0, glow?.size ?? 1, glow?.strong ?? 0)
            gl.uniform3fv(u.GLOWC, glow?.color ?? [0, 0, 0])
            gl.uniform1f(u.TOP, top)
            gl.uniform1f(u.STARS, stars)
            gl.drawArrays(gl.TRIANGLES, 0, 3)
            gl.bindFramebuffer(gl.FRAMEBUFFER, null)
            gl.viewport(0, 0, gl.drawingBufferWidth, gl.drawingBufferHeight)
            scaleUp.use()
            gl.bindTexture(gl.TEXTURE_2D, soft)
            gl.uniform1i(scaleUp.u.SOFT, 0)
            gl.uniform2f(scaleUp.u.RS, gl.drawingBufferWidth, gl.drawingBufferHeight)
            if (clip) cut(gl.drawingBufferHeight / height, 0)
            gl.drawArrays(gl.TRIANGLES, 0, 3)
            gl.disable(gl.SCISSOR_TEST)
        },
    }
}
