// The conductor of Fluxerly in the open box. His bot runs on it, so he hangs over the light on its floor.
// He is painted flat, and stands in seven planes one behind the other: Whoever looks past him from another side sees them move against each other,
// the thick sides of his head and of his cap, and the stars deep behind his glass
import { EYE, turn } from "./space.js"

const VS = `#version 300 es
uniform vec4 AT;uniform vec2 VIEWPORT;uniform float ROLL;out vec2 uv;
void main(){vec2 c=(vec2(gl_VertexID&1,gl_VertexID>>1)-.5)*1.24;uv=c+.5;vec2 d=c*AT.zw;float s=sin(ROLL),k=cos(ROLL);vec2 px=AT.xy+vec2(d.x*k-d.y*s,d.x*s+d.y*k);gl_Position=vec4(px.x/VIEWPORT.x*2.-1.,1.-px.y/VIEWPORT.y*2.,0,1);}`

// The planes in public/art/figure.avif, four in the first row and three in the second
const [SPACE, MIDDLE, FACE, FRAME, GLASS, CAP, BOW] = Array.from({ length: 7 }, (_, i) => `${i}.`)
// TURNED is how far he looks to a side and down, LOOK where his eyes are, OPEN how far, and LAMP how strongly the light under him shines
const FS = `#version 300 es
precision highp float;in vec2 uv;uniform sampler2D ART;uniform vec2 TURNED,LOOK;uniform float T,OPEN,LAMP,DIM,HERE;out vec4 o;
vec2 gx,gy;
vec4 plane(float n,vec2 p){if(any(greaterThan(abs(p-.5),vec2(.496))))return vec4(0);return textureGrad(ART,(vec2(mod(n,4.),floor(n/4.))+p)/vec2(4.,2.),gx,gy);}
// Where the look through this point meets the plane that is so far before the front of his head, in widths of the picture
vec2 at(float z){return vec2((uv.x-.5)/cos(TURNED.x)+.5,uv.y)-vec2(TURNED.x,TURNED.y*.70)*z;}
vec4 over(vec4 a,vec4 b){return b+a*(1.-b.a);}
// Light from below, on what faces down and on what is near it
vec3 lit(vec3 c,float y,float a){float k=smoothstep(.30,1.05,y);return c+(c*1.1+vec3(.05,.08,.24)*a)*k*k*LAMP;}
void main(){
  gx=dFdx(uv)/vec2(4.,2.)*.8;gy=dFdy(uv)/vec2(4.,2.)*.8;vec4 c=vec4(0);
  // The thick sides, from the back to the front
  for(int i=0;i<9;i++){
    float k=float(i)/8.;vec2 h=at(mix(-.30,-.012,k)),b=at(mix(-.20,.075,k));
    float a=smoothstep(.45,.85,plane(${FRAME},h).a),d=smoothstep(.72,.95,plane(${CAP},b).a);
    vec3 side=mix(vec3(.010,.120,.200),vec3(.120,.030,.260),smoothstep(.15,.85,h.x))*(.45+.75*k)+mix(vec3(.10,.55,.62),vec3(.42,.20,.75),h.x)*pow(k,6.)*.55;
    c=over(c,vec4(lit(side,h.y,1.),1.)*a);
    side=mix(vec3(.012,.060,.170),vec3(.110,.030,.220),smoothstep(.2,.8,b.x))*(.5+.8*k);
    c=over(c,vec4(side,1.)*d);
  }
  vec2 p=at(0.);vec4 f=plane(${FRAME},p);c=over(c,vec4(lit(f.rgb,p.y,f.a),f.a));
  // What is behind his glass shows only in it
  float glass=plane(${SPACE},p).a;
  if(glass>0.){
    vec2 s=at(-.46),m=at(-.27);s=(s-.5)/1.08+.5;m.x=(m.x-.5)/1.10+.5;
    // Past the edge of the stars one sees the wall of his head from the inside
    float rim=1.-min(1.,abs(p.x-.5)/.42);vec4 in_=vec4(mix(vec3(.012,.115,.19),vec3(.105,.035,.215),smoothstep(.2,.8,p.x))*(.55+1.1*(1.-rim)),1.);in_=over(in_,plane(${SPACE},s));
    // The light of the hole he breathes with
    vec2 r=(m-vec2(.516,.795))*vec2(1.,1.43);float beat=.5+.5*sin(T*1.6);in_.rgb+=vec3(.95,.55,.62)*exp(-dot(r,r)*60.)*(.10+.16*beat);
    in_=over(in_,plane(${MIDDLE},m));
    vec2 q=at(-.12),e=q-LOOK;
    // His eyes: Where they are, the picture is pressed together as they shut
    for(int i=0;i<2;i++){vec2 mid=i==0?vec2(.2715,.585):vec2(.6965,.572),d=e-mid;if(all(lessThan(abs(d),vec2(.075,.078)))){q=vec2(e.x,mid.y+d.y/max(OPEN,.06));if(abs(q.y-mid.y)>.078)q=vec2(9.);break;}}
    in_=over(in_,plane(${FACE},q));
    vec4 g=plane(${GLASS},at(.02));in_.rgb+=g.rgb*(1.-in_.rgb);
    c=mix(c,vec4(in_.rgb,1.),glass);
  }
  c=over(c,plane(${CAP},at(.09)));
  for(int i=0;i<3;i++){vec2 b=at(mix(.05,.13,float(i)/3.));c=over(c,vec4(.012,.05,.13,1.)*smoothstep(.6,.9,plane(${BOW},b).a));}
  vec2 b=at(.15);vec4 bow=plane(${BOW},b);c=over(c,vec4(lit(bow.rgb,b.y*.95,bow.a),bow.a));
  c.rgb*=1.-DIM*.5;o=vec4(min(c.rgb,vec3(c.a)),c.a)*HERE;
}`
export const figureSources = { figure: [VS, FS] }

/** How high he is, in halves of the box, and how wide for that */
const HIGH = 1.44,
    WIDE = 372 / 531

/**
 * Where he is while the box opens, by how far it has come: He rises out of the hole on its floor. He follows the box as it turns, only less, and looks
 * at the pointer
 */
export function figureAt({ risen, pose, yaw, pointer, time }) {
    const [x, y, z] = turn(pose.q, [0, -0.98 + risen * 1.4 + Math.sin(time * 1.1) * 0.028 * risen, 0]),
        near = EYE / (EYE - z)
    return {
        x: x * near,
        y: y * near,
        size: near * HIGH * (0.22 + 0.78 * risen),
        roll: Math.sin(time * 0.83) * 0.022,
        turned: [
            Math.max(-0.62, Math.min(0.62, yaw * 0.62 + pointer.shiftX * 0.7 + Math.sin(time * 0.46) * 0.07)),
            0.13 + pointer.shiftY * 0.3 + Math.sin(time * 0.61) * 0.02,
        ],
        look: [pointer.shiftX * 0.035 + Math.sin(time * 0.37) * 0.004, pointer.shiftY * 0.026],
        // He blinks every few seconds, twice every now and then
        open: Math.min(
            1,
            Math.abs(((time * 0.21 + 0.35) % 1) - 0.5) / 0.018,
            Math.abs(((time * 0.07 + 0.31) % 1) - 0.5) / 0.006,
        ),
    }
}

/** Draws him. `view` is where the box stands on the screen */
export function drawFigure(gl, { u, use }, { texture, view, size, state, time, lamp, dim, here }) {
    use()
    gl.activeTexture(gl.TEXTURE0)
    gl.bindTexture(gl.TEXTURE_2D, texture)
    gl.uniform1i(u.ART, 0)
    const high = state.size * view.scale
    gl.uniform4f(u.AT, view.x + state.x * view.scale, view.y - state.y * view.scale, high * WIDE, high)
    gl.uniform2f(u.VIEWPORT, size.width, size.height)
    gl.uniform1f(u.ROLL, state.roll)
    gl.uniform2fv(u.TURNED, state.turned)
    gl.uniform2fv(u.LOOK, state.look)
    gl.uniform1f(u.OPEN, state.open)
    gl.uniform1f(u.T, time)
    gl.uniform1f(u.LAMP, lamp)
    gl.uniform1f(u.DIM, dim)
    gl.uniform1f(u.HERE, here)
    gl.enable(gl.BLEND)
    gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA)
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4)
}
