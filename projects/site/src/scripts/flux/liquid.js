// The magnetic liquid: black, thick and glossy, so all that shows of it is what it mirrors. The portal is made of it, and the box comes out of it
/** How it looks where its surface points along `n`, with z towards the eye. It mirrors a blue and a violet lamp at its sides, a pink one above and
 *  a small bright one, whose share is `spark` */
export const LIQUID = `
vec3 liquid(vec3 n,float spark){
  vec2 r=2.*max(n.z,0.)*n.xy;float rim=1.-max(n.z,0.),up=smoothstep(-.75,.65,r.y);
  vec3 c=vec3(.008,.010,.030)+vec3(.050,.060,.24)*up*up;
  float blue=(r.x+.60)/.24,violet=(r.x-.64)/.27,pink=(r.y-.74)/.13;
  c+=vec3(.12,.60,1.)*exp(-blue*blue)*(.10+.52*up)+vec3(.50,.18,1.)*exp(-violet*violet)*(.16+.38*up)+vec3(1.,.34,.80)*exp(-pink*pink)*.34;
  c+=vec3(.88,.96,1.)*pow(max(dot(n,normalize(vec3(-.40,.52,.75))),0.),220.)*1.1*spark;
  return c+mix(vec3(.14,.30,1.),vec3(.48,.18,1.),n.x*.5+.5)*rim*rim*rim*.40;
}`
