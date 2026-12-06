/*
 * The light and lens for the Place order button: one WebGL2 canvas laid over
 * the order panel (fixed, pointer-events none), drawing, back to front:
 *
 *   a picture of the panel's contents and of the button, bent by a gentle
 *   pull centred on the button (the button shrinks a little and its label
 *   splits into its colours, the content round it is drawn in with it and
 *   smeared along the pull) or, on the rebound, by the same field pushed
 *   out;
 *   the ring that runs out from the button on the rebound, bending that
 *   picture as it passes;
 *   the pull and the ring fade out before the panel's edges, so the panel
 *   itself (its frame, background and outline, which stay the page's own)
 *   never moves;
 *   the green glow that gathers round the button on hover and while held,
 *   looked up in the bent space so it is pulled in with everything else.
 *
 * Built on the send CTA light from swipe-to-send by Yogi Suria (UImaxxing),
 * used under its licence: the integer-hash noise, the nebula and chrome
 * light, the press glow, and the ring with its lens are that code's,
 * retuned from violet to the trade green. Coordinates are CSS pixels of
 * the canvas, origin top left, y down.
 *
 * Output is premultiplied light, alpha the brightest channel, so where
 * nothing is drawn the canvas is not there at all and over the dark panel
 * it lands within a hair of a screen blend.
 */

export type OrderLightFrame = {
  time: number;
  /** The button on screen: centre x, y, half width, half height. */
  btn: [number, number, number, number];
  /** Half size of the button picture, its clear border included. */
  pic: [number, number];
  /** The order panel: left, top, right, bottom. */
  scope: [number, number, number, number];
  /** Glow round the button: ~0.55 hovered, 1 held, up to 1.6. */
  press: number;
  /** How much of the button picture shows (0: the page's own button does). */
  show: number;
  /** How much of the panel picture shows. */
  scene: number;
  /** The button's own colour split, px at its ends. */
  chroma: number;
  /** A colour split in the button's label alone, px; the button's edges
      and everything round it keep their colours. */
  label: number;
  /** A shimmer on the button while it waits, px. */
  wobble: number;
  /** The pull: 1 drawn all the way in, negative pushed out. */
  suck: number;
  /** The ring: radius, strength. */
  ring: [number, number];
  /** Fades the pictures (not the light) on the way back to the page. */
  fade: number;
};

/** The glow fades to nothing this far from the button, CSS px. */
export const GLOW_REACH = 90;

const VERT = `#version 300 es
void main() {
  vec2 p = vec2(float((gl_VertexID << 1) & 2), float(gl_VertexID & 2));
  gl_Position = vec4(p * 2.0 - 1.0, 0.0, 1.0);
}`;

const FRAG = `#version 300 es
precision highp float;
precision highp int;
out vec4 frag;

uniform vec2 uRes;
uniform vec2 uDpr;
uniform float uTime;
uniform vec4 uBtn;
uniform vec2 uPic;
uniform vec4 uScope;
uniform float uPress;
uniform float uShow;
uniform float uScene;
uniform float uChroma;
uniform float uLabel;
uniform float uWobble;
uniform float uSuck;
uniform vec2 uRing;
uniform float uFade;
uniform float uTaps;
uniform sampler2D uPanel;
uniform sampler2D uButton;

/* The pull: how far it reaches, how much wider than tall, how hard it draws
   in the button (its heart shrinks to 1 / (1 + PULL)) and the panel's
   contents round it (they slide up to SUCTION x 42px toward it, most at
   about 75px out), and how far the rebound pushes out at full strength. */
#define REACH 130.0
#define WIDE 1.25
#define PULL 0.0072
#define SUCTION 0.016
#define PUSH 0.3
/* How far in from the panel's edge the pull and the ring have faded to
   nothing, so the panel itself stays exactly where it is. */
#define PIN 56.0
/* How far the ring pushes the picture out as it passes, px at full
   strength. */
#define BEND 5.0
/* How far out from the button the ring takes to come in, so none of it
   shows on the button. */
#define CLEAR 14.0
/* How far in from the button's edge the label's split has come in full:
   more than it ever moves a colour, so no colour is looked up past the
   edge. */
#define LABEL_IN 8.0
#define GLOW_REACH ${GLOW_REACH.toFixed(1)}

float hash(vec2 p) {
  uvec2 q = uvec2(ivec2(floor(p)));
  uint h = q.x * 1597334677u ^ q.y * 3812015801u;
  h ^= h >> 16;
  h *= 2246822519u;
  h ^= h >> 13;
  return float(h >> 8) / 16777216.0;
}
float noise(vec2 p) {
  vec2 i = floor(p), f = fract(p);
  f = f * f * f * (f * (f * 6.0 - 15.0) + 10.0);
  return mix(mix(hash(i), hash(i + vec2(1.0, 0.0)), f.x),
             mix(hash(i + vec2(0.0, 1.0)), hash(i + vec2(1.0, 1.0)), f.x), f.y);
}
float fbm(vec2 p) {
  float a = 0.5, s = 0.0;
  for (int i = 0; i < 3; i++) { s += a * noise(p); p = mat2(0.8, -0.6, 0.6, 0.8) * p * 2.03 + 7.1; a *= 0.5; }
  return clamp((s - 0.4375) * 1.45 + 0.4375, 0.0, 1.0);
}
float fbm2(vec2 p) {
  float s = 0.5 * noise(p);
  s += 0.25 * noise(mat2(0.8, -0.6, 0.6, 0.8) * p * 2.03 + 7.1);
  return clamp((s * 1.1667 - 0.4375) * 1.45 + 0.4375, 0.0, 1.0);
}

/* Round the greens and back: the trade green, mint, a turn through cyan,
   the deeper long green. Washed with white in slow swells it is chrome. */
vec3 iri(float t) {
  t = fract(t) * 4.0;
  float k = smoothstep(0.0, 1.0, fract(t));
  vec3 g0 = vec3(0.063, 0.929, 0.749);
  vec3 g1 = vec3(0.62, 1.0, 0.88);
  vec3 g2 = vec3(0.16, 0.74, 0.95);
  vec3 g3 = vec3(0.18, 0.72, 0.65);
  return t < 1.0 ? mix(g0, g1, k) : t < 2.0 ? mix(g1, g2, k) : t < 3.0 ? mix(g2, g3, k) : mix(g3, g0, k);
}
vec3 chrome(float t) {
  float sheen = 0.5 + 0.5 * sin(t * 12.57 + 1.0);
  return mix(iri(t), vec3(1.0), min(0.3 * sheen * sheen, 1.0));
}
vec3 nebula(vec2 p, float z) {
  vec2 q = p * z;
  float d1 = fbm(q * 0.005 + vec2(uTime * 0.07, 3.0));
  float d2 = fbm(q * 0.009 - vec2(uTime * 0.05, uTime * 0.06) + 7.0);
  vec3 tone = mix(vec3(0.0, 0.26, 0.2), vec3(0.01, 0.4, 0.42), smoothstep(0.35, 0.8, d1) * 0.5);
  tone = mix(tone, chrome(d1 * 1.5 + d2 * 0.5 + dot(q, vec2(0.0009, 0.0006)) + uTime * 0.04), 0.62);
  return tone * (0.78 + 0.45 * d2);
}

/* 1 at the button's centre, falling away over the pull's reach. Shaped
   1 / (1 + x^2)^2 rather than a bell: what the heart gives up in size has
   to be made up round it, and this spreads that stretch evenly where a
   bell crowds it into one thin ring that smears whatever lies there. */
float reachAt(vec2 d) {
  vec2 e = d / vec2(WIDE, 1.0);
  float u = 1.0 + dot(e, e) / (REACH * REACH);
  return 1.0 / (u * u);
}

/* Where the picture is looked up for p: drawn in straight toward the button
   (or pushed out, when the pull is negative). k scales the pull, so colours
   and taps can each take a slightly different share of it; pin takes it
   down to nothing toward the panel's edges; amt is how hard it draws in. */
vec2 pull(vec2 p, float k, float pin, float amt) {
  vec2 d = p - uBtn.xy;
  float s = clamp(uSuck * k, -1.0, 1.05);
  return uBtn.xy + d * (1.0 + s * (s > 0.0 ? amt : PUSH) * reachAt(d) * pin);
}

vec4 panelAt(vec2 q) {
  vec2 uv = (q - uScope.xy) / (uScope.zw - uScope.xy);
  vec2 in_ = step(vec2(0.0), uv) * step(uv, vec2(1.0));
  return texture(uPanel, uv) * in_.x * in_.y;
}
/* The picture has a clear border, so clamping at its edge is clear too. */
vec4 buttonAt(vec2 q) {
  return texture(uButton, (q - uBtn.xy) / (2.0 * uPic) + 0.5);
}

/* One colour's look at everything the lens bends: the button (at qb, its
   colours parted along the line from its centre) over the panel's
   contents (at qp, which stay pinned at its edges). Neither is darkened. */
vec4 sceneAt(vec2 qb, vec2 qp, float side, vec2 haze) {
  vec4 b = vec4(0.0);
  if (uShow > 0.003) {
    vec2 d = qb - uBtn.xy;
    float r = length(d);
    vec2 dir = d / max(r, 1e-3);
    vec2 split = dir * uChroma * (0.4 + 0.6 * min(r / max(uBtn.z, 1.0), 1.0)) * side;
    if (uLabel > 0.003) {
      /* The label's split is let through only well inside the button,
         where the face round the letters is one plain colour: there it
         parts nothing but the letters, and the button's edges keep still.
         Nothing at the very centre, growing outward, as a lens does. */
      vec2 bq = abs(d) - uBtn.zw;
      float deep = -(length(max(bq, 0.0)) + min(max(bq.x, bq.y), 0.0));
      split += dir * uLabel * smoothstep(2.0, LABEL_IN, deep) * min(r / 12.0, 1.0) * side;
    }
    b = buttonAt(qb + split + haze) * uShow;
  }
  vec4 pn = uScene > 0.003 ? panelAt(qp) * uScene : vec4(0.0);
  return b + pn * (1.0 - b.a);
}

void main() {
  vec2 p = vec2(gl_FragCoord.x, uRes.y - gl_FragCoord.y) / uDpr;
  vec2 d0 = p - uBtn.xy;
  float r0 = length(d0);
  /* Distance in from the panel's edge (negative outside it), and how much
     of the bending is let through here: none at the edge itself. */
  vec2 e = min(p - uScope.xy, uScope.zw - p);
  float edgeIn = min(e.x, e.y);
  float pin = smoothstep(0.0, PIN, edgeIn);
  /* The ring runs out from the button's outline, not its centre, so it is
     the same distance out all the way round at any moment: out is the
     outline's own outward direction (square off its sides, round at its
     corners). It keeps off the button: none of it over the button's box,
     and it comes in over the few px round it. */
  vec2 bx = abs(d0) - uBtn.zw;
  float fromBtn = length(max(bx, 0.0)) + min(max(bx.x, bx.y), 0.0);
  vec2 out_ = sign(d0) * normalize(max(bx, vec2(1e-3)));
  float offBtn = smoothstep(0.0, CLEAR, fromBtn);

  /* The ring's lens: as it passes, the picture is pushed out once and
     settles back, one swell with no pull back behind it. */
  vec2 off = vec2(0.0);
  if (uRing.y > 0.003) {
    float t = (fromBtn - uRing.x) / 54.0;
    off = -out_ * exp(-t * t) * BEND * uRing.y * offBtn;
  }

  /* ---- the pictures, bent ---- */
  vec4 scene = vec4(0.0);
  float inBox = clamp(edgeIn * uDpr.x + 0.5, 0.0, 1.0);
  if ((uShow > 0.003 || uScene > 0.003) && inBox > 0.0) {
    vec2 haze = uWobble > 0.003
      ? (vec2(fbm2(p * 0.05 + vec2(uTime * 0.8, 0.0)), fbm2(p * 0.05 + vec2(5.2, -uTime * 0.7))) - 0.5) * uWobble
      : vec2(0.0);
    /* How far the pull moves what is seen here, in the picture's px. It
       is smeared along that, held to a most; its colours stay together. */
    float moved = abs(uSuck) * (uSuck > 0.0 ? SUCTION : PUSH) * reachAt(d0) * r0 * pin;
    float smear = min(0.2 * abs(uSuck), 40.0 / max(moved, 1.0));
    /* About one tap per 2.5px of smear: short smears take few. */
    int n = moved > 0.01 ? int(clamp(1.0 + smear * moved / 2.5, 1.0, uTaps)) : 1;
    vec3 rgb = vec3(0.0);
    float alpha = 0.0;
    for (int c = 0; c < 3; c++) {
      float side = float(c) - 1.0;
      vec2 o = off;
      vec4 sum = vec4(0.0);
      for (int j = 0; j < 8; j++) {
        if (j >= n) break;
        float f = n > 1 ? float(j) / float(n - 1) - 0.5 : 0.0;
        float k = 1.0 + f * smear;
        /* The button goes wherever the pull takes it; the panel's contents
           follow it only away from the panel's edges. */
        sum += sceneAt(pull(p + o, k, 1.0, PULL), pull(p + o * pin, k, pin, SUCTION), side, haze);
      }
      sum /= float(n);
      rgb[c] = sum[c];
      alpha = max(alpha, sum.a);
    }
    scene = vec4(rgb, alpha) * inBox * uFade;
  }

  /* ---- the light ---- */
  vec3 light = vec3(0.0);
  if (uPress > 0.003) {
    /* Looked up where the button is, so the pull takes it in too. */
    vec2 q = pull(p + off, 1.0, 1.0, PULL);
    vec2 bq = abs(q - uBtn.xy) - uBtn.zw;
    float sd = length(max(bq, 0.0)) + min(max(bq.x, bq.y), 0.0);
    float bd = max(sd, 0.0);
    float pr = min(uPress, 1.6);
    float near = (exp(-pow(bd / (9.0 * pr + 2.0), 1.3)) + 0.4 * exp(-bd / (16.0 + 20.0 * pr))) * uPress;
    /* Inside the button only a rim of it, as an inner glow. */
    near *= exp(min(sd, 0.0) / 2.2) * smoothstep(GLOW_REACH, GLOW_REACH * 0.6, bd);
    if (near > 0.003) {
      float swell = 0.75 + 0.5 * fbm2(q * 0.02 + vec2(uTime * 0.5, -uTime * 0.3));
      light += nebula(q, 1.6) * 0.8 * swell * near;
    }
  }
  if (uRing.y > 0.003) {
    /* Even all the way round: the colour moves on slowly as it goes out
       and only drifts a little with the noise. */
    float drift = fbm2(p * 0.005 + vec2(uTime * 0.07, 3.0));
    float band = exp(-pow((fromBtn - uRing.x) / 48.0, 2.0));
    /* Kept inside the panel, fading before its edge, so it never lights
       the panel's outline. */
    light += chrome(fromBtn * 0.0035 + drift * 0.25) * 0.25 * band * uRing.y * smoothstep(0.0, 28.0, edgeIn) * offBtn;
  }
  /* It thins out before the edge of the canvas rather than being cut. */
  vec2 fe = min(p, uRes / uDpr - p);
  light *= smoothstep(0.0, 70.0, min(fe.x, fe.y));

  light = clamp(light, 0.0, 1.0);
  float la = max(light.r, max(light.g, light.b));
  vec4 col = vec4(light, la) + scene * (1.0 - la);
  /* A grain finer than one step of eight bits, so soft falls of light do
     not come out as stairs. */
  col.rgb += (hash(gl_FragCoord.xy + floor(uTime * 60.0) * vec2(37.0, 17.0)) - 0.5) / 160.0 * step(0.004, col.a);
  frag = vec4(clamp(col.rgb, vec3(0.0), vec3(col.a)), col.a);
}`;

export type OrderLight = {
  /** The panel's contents, the size of the panel; null for none. */
  setPanel(picture: HTMLCanvasElement | null): void;
  /** The button with a clear border round it. */
  setButton(picture: HTMLCanvasElement): void;
  /**
   * Draws a frame. `clip` (CSS px, canvas space: x, y, w, h) keeps the work
   * to a box when only the button and its glow are lit.
   */
  draw(f: OrderLightFrame, clip?: [number, number, number, number]): void;
  /** Leaves the canvas empty. */
  clear(): void;
  dispose(): void;
};

/** Null without WebGL2; the button then falls back to its CSS glow. */
export function createOrderLight(canvas: HTMLCanvasElement): OrderLight | null {
  const gl = canvas.getContext("webgl2", {
    alpha: true,
    premultipliedAlpha: true,
    antialias: false,
    powerPreference: "high-performance",
  });
  if (!gl) return null;

  const prog = gl.createProgram();
  if (!prog) return null;
  for (const [type, src] of [
    [gl.VERTEX_SHADER, VERT],
    [gl.FRAGMENT_SHADER, FRAG],
  ] as const) {
    const sh = gl.createShader(type);
    if (!sh) return null;
    gl.shaderSource(sh, src);
    gl.compileShader(sh);
    if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS)) {
      console.warn("order light:", gl.getShaderInfoLog(sh));
      return null;
    }
    gl.attachShader(prog, sh);
  }
  gl.linkProgram(prog);
  if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) {
    console.warn("order light:", gl.getProgramInfoLog(prog));
    return null;
  }
  gl.useProgram(prog);

  const U = Object.fromEntries(
    [
      "uRes",
      "uDpr",
      "uTime",
      "uBtn",
      "uPic",
      "uScope",
      "uPress",
      "uShow",
      "uScene",
      "uChroma",
      "uLabel",
      "uWobble",
      "uSuck",
      "uRing",
      "uFade",
      "uTaps",
      "uPanel",
      "uButton",
    ].map((n) => [n, gl.getUniformLocation(prog, n)]),
  );

  gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, true);
  const texture = (unit: number, name: string) => {
    const tex = gl.createTexture();
    gl.activeTexture(gl.TEXTURE0 + unit);
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, 1, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array(4));
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.uniform1i(U[name], unit);
    return tex;
  };
  const panelTex = texture(0, "uPanel");
  const buttonTex = texture(1, "uButton");
  gl.clearColor(0, 0, 0, 0);

  const upload = (unit: number, tex: WebGLTexture | null, picture: HTMLCanvasElement | null) => {
    gl.activeTexture(gl.TEXTURE0 + unit);
    gl.bindTexture(gl.TEXTURE_2D, tex);
    if (picture) gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, picture);
    else gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, 1, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array(4));
  };

  return {
    setPanel(picture) {
      upload(0, panelTex, picture);
    },
    setButton(picture) {
      upload(1, buttonTex, picture);
    },
    draw(f, clip) {
      const W = canvas.width;
      const H = canvas.height;
      const cssW = canvas.clientWidth || W;
      const cssH = canvas.clientHeight || H;
      const sx = W / cssW;
      const sy = H / cssH;
      gl.viewport(0, 0, W, H);
      gl.disable(gl.SCISSOR_TEST);
      gl.clear(gl.COLOR_BUFFER_BIT);
      if (clip) {
        const x = Math.max(0, Math.floor(clip[0] * sx));
        const y = Math.max(0, Math.floor(H - (clip[1] + clip[3]) * sy));
        gl.enable(gl.SCISSOR_TEST);
        gl.scissor(x, y, Math.ceil(clip[2] * sx), Math.ceil(clip[3] * sy));
      }
      gl.uniform2f(U.uRes, W, H);
      gl.uniform2f(U.uDpr, sx, sy);
      gl.uniform1f(U.uTime, f.time);
      gl.uniform4f(U.uBtn, f.btn[0], f.btn[1], f.btn[2], f.btn[3]);
      gl.uniform2f(U.uPic, f.pic[0], f.pic[1]);
      gl.uniform4f(U.uScope, f.scope[0], f.scope[1], f.scope[2], f.scope[3]);
      gl.uniform1f(U.uPress, f.press);
      gl.uniform1f(U.uShow, f.show);
      gl.uniform1f(U.uScene, f.scene);
      gl.uniform1f(U.uChroma, f.chroma);
      gl.uniform1f(U.uLabel, f.label);
      gl.uniform1f(U.uWobble, f.wobble);
      gl.uniform1f(U.uSuck, f.suck);
      gl.uniform2f(U.uRing, f.ring[0], f.ring[1]);
      gl.uniform1f(U.uFade, f.fade);
      gl.uniform1f(U.uTaps, 7);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
    },
    clear() {
      gl.disable(gl.SCISSOR_TEST);
      gl.clear(gl.COLOR_BUFFER_BIT);
    },
    dispose() {
      gl.deleteTexture(panelTex);
      gl.deleteTexture(buttonTex);
      gl.deleteProgram(prog);
      gl.getExtension("WEBGL_lose_context")?.loseContext();
    },
  };
}
