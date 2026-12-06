/*
 * A picture of a piece of the page, for a shader to bend.
 *
 * A browser will not let a shader read the page, so the element is drawn a
 * second time: its markup is cloned, wrapped in an SVG <foreignObject> with
 * the page's own style sheets beside it, loaded as an image and drawn to a
 * canvas. The cost is paid once, before the effect, and bending the picture
 * after that is a texture read per pixel.
 *
 * Adapted from swipe-to-send's exchange snapshot by Yogi Suria (UImaxxing),
 * used under its licence. Added here: an image cannot fetch anything, so
 * cross-origin style sheets (Google Fonts, Fontshare) are fetched to embed
 * their fonts, and <img>s and the sheets' own url()s are inlined as data;
 * the caller gets the clone to restyle before it is drawn.
 */

const XHTML = "http://www.w3.org/1999/xhtml";

/* What the element inherits from html and body, which the picture has
   neither of. */
const INHERITED = [
  "color",
  "font-family",
  "font-size",
  "font-weight",
  "font-style",
  "font-feature-settings",
  "font-variation-settings",
  "font-kerning",
  "font-optical-sizing",
  "letter-spacing",
  "line-height",
  "text-rendering",
  "-webkit-font-smoothing",
  "-webkit-text-size-adjust",
  "color-scheme",
  "tab-size",
];

const norm = (s: string) => s.replace(/["'\s]/g, "").toLowerCase();

const dataUrls = new Map<string, Promise<string | null>>();
function asDataUrl(url: string): Promise<string | null> {
  let found = dataUrls.get(url);
  if (!found) {
    found = (async () => {
      try {
        const res = await fetch(url);
        if (!res.ok) return null;
        const blob = await res.blob();
        return await new Promise<string | null>((resolve) => {
          const r = new FileReader();
          r.onload = () => resolve(typeof r.result === "string" ? r.result : null);
          r.onerror = () => resolve(null);
          r.readAsDataURL(blob);
        });
      } catch {
        return null;
      }
    })();
    dataUrls.set(url, found);
  }
  return found;
}

/** Whether a unicode-range takes in plain Latin (tested on "A"). */
function coversLatin(range: string) {
  if (!range.trim()) return true;
  return range.split(",").some((part) => {
    const m = /u\+([0-9a-f?]+)(?:-([0-9a-f]+))?/i.exec(part.trim());
    if (!m) return false;
    const lo = parseInt(m[1].replace(/\?/g, "0"), 16);
    const hi = m[2] ? parseInt(m[2], 16) : parseInt(m[1].replace(/\?/g, "f"), 16);
    return lo <= 0x41 && 0x41 <= hi;
  });
}

type Found = { rule: CSSRule; base: string };

/** A sheet's rules, imports followed. Cross-origin sheets the page may not
    read are fetched and parsed afresh. */
async function rulesOf(sheet: CSSStyleSheet, seen: Set<string>): Promise<Found[]> {
  const base = sheet.href ?? location.href;
  let list: CSSRule[];
  try {
    list = Array.from(sheet.cssRules);
  } catch {
    if (!sheet.href || seen.has(sheet.href)) return [];
    seen.add(sheet.href);
    try {
      const res = await fetch(sheet.href);
      if (!res.ok) return [];
      const parsed = new CSSStyleSheet();
      parsed.replaceSync((await res.text()).replace(/@import[^;]*;/g, ""));
      list = Array.from(parsed.cssRules);
    } catch {
      return [];
    }
  }
  const out: Found[] = [];
  for (const rule of list) {
    if (rule instanceof CSSImportRule) {
      if (rule.styleSheet) out.push(...(await rulesOf(rule.styleSheet, seen)));
      continue;
    }
    out.push({ rule, base });
  }
  return out;
}

/** Every rule the page holds, with the fonts it has actually loaded
    embedded. Built once and kept. */
let sheets: Promise<string> | null = null;
function pageCss(): Promise<string> {
  if (sheets) return sheets;
  sheets = (async () => {
    const loaded = new Set<string>();
    const families = new Set<string>();
    document.fonts.forEach((face) => {
      if (face.status !== "loaded") return;
      loaded.add(norm(face.family) + "|" + norm(face.unicodeRange));
      families.add(norm(face.family));
    });
    const parts: string[] = [];
    const faces: Promise<string>[] = [];
    const seen = new Set<string>();
    for (const sheet of Array.from(document.styleSheets)) {
      for (const { rule, base } of await rulesOf(sheet, seen)) {
        if (!(rule instanceof CSSFontFaceRule)) {
          parts.push(rule.cssText);
          continue;
        }
        const family = norm(rule.style.getPropertyValue("font-family"));
        const range = rule.style.getPropertyValue("unicode-range");
        /* Matched on family and range where the two agree on how a range is
           written, and otherwise any Latin face of a family in use. */
        const used =
          loaded.has(family + "|" + norm(range || "U+0-10FFFF")) ||
          (families.has(family) && coversLatin(range));
        if (!used) continue;
        const text = rule.cssText;
        const found = /url\((["']?)([^"')]+)\1\)/.exec(text);
        if (!found) continue;
        const abs = new URL(found[2], base).href;
        faces.push(asDataUrl(abs).then((data) => (data ? text.replace(found[0], `url("${data}")`) : "")));
      }
    }
    const fonts = await Promise.all(faces);
    let css = parts.join("\n");
    /* Pictures the sheets point at on this site (a select's caret). */
    const refs = new Set<string>();
    for (const m of css.matchAll(/url\("(\/(?!\/)[^"]*)"\)/g)) refs.add(m[1]);
    for (const ref of refs) {
      const data = await asDataUrl(new URL(ref, location.href).href);
      if (data) css = css.split(`url("${ref}")`).join(`url("${data}")`);
    }
    /* The picture is one still frame: an entrance animation caught at its
       first frame would be a blank where the element should be. */
    return (
      fonts.join("\n") +
      "\n" +
      css +
      "\n*,*::before,*::after{animation:none!important;transition:none!important}"
    );
  })();
  return sheets;
}

/** Gets the style sheets and fonts ready ahead of the first picture. */
export function warmSnapshot() {
  void pageCss().catch(() => {
    sheets = null;
  });
}

async function inlineImages(root: HTMLElement) {
  await Promise.all(
    Array.from(root.querySelectorAll("img")).map(async (img) => {
      const src = img.src;
      if (!src || src.startsWith("data:")) return;
      img.removeAttribute("srcset");
      img.removeAttribute("loading");
      const data = await asDataUrl(src);
      if (data) img.setAttribute("src", data);
    }),
  );
}

const WEBKIT =
  typeof navigator !== "undefined" &&
  /AppleWebKit/.test(navigator.userAgent) &&
  !/Chrome|Chromium|Edg\//.test(navigator.userAgent);

/**
 * Draws `el` as it stands now to a canvas `scale` device pixels per CSS
 * pixel. `prepare` may restyle the clone first (it is not on the page).
 * Resolves to null when the browser will not have it, and the caller goes
 * without.
 */
export async function snapshot(
  el: HTMLElement,
  scale: number,
  prepare?: (clone: HTMLElement) => void,
): Promise<HTMLCanvasElement | null> {
  try {
    const css = await pageCss();
    /* Laid-out size, not the box on screen: the picture is of it flat. */
    const W = el.offsetWidth;
    const H = el.offsetHeight;
    if (W < 1 || H < 1) return null;

    const clone = el.cloneNode(true) as HTMLElement;
    /* Typed values live on the element, not in its markup. */
    const from = el.querySelectorAll("input, textarea");
    clone.querySelectorAll("input, textarea").forEach((node, i) => {
      const src = from[i] as HTMLInputElement | undefined;
      if (src) node.setAttribute("value", src.value);
    });
    clone.style.margin = "0";
    clone.style.width = W + "px";
    clone.style.filter = "none";
    clone.style.transform = "none";
    clone.style.clipPath = "none";
    clone.style.opacity = "1";
    clone.style.visibility = "visible";
    prepare?.(clone);
    await inlineImages(clone);

    const wrap = document.createElementNS(XHTML, "div") as HTMLElement;
    const inherited = getComputedStyle(el.parentElement ?? document.body);
    let own = `width:${W}px;height:${H}px;overflow:hidden;margin:0;`;
    for (const prop of INHERITED) {
      const v = inherited.getPropertyValue(prop);
      if (v) own += `${prop}:${v};`;
    }
    wrap.setAttribute("style", own);
    const style = document.createElementNS(XHTML, "style");
    style.textContent = css;
    wrap.appendChild(style);
    wrap.appendChild(clone);

    /* The svg stands in for <html>: ":root" matches it, so the tokens and
       the theme land where the sheets expect them. */
    const root = document.documentElement;
    const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/"/g, "&quot;");
    const attrs = Array.from(root.attributes)
      .filter((a) => a.name === "class" || a.name.startsWith("data-"))
      .map((a) => `${a.name}="${esc(a.value)}"`)
      .join(" ");
    const svg =
      `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" ${attrs}>` +
      `<foreignObject x="0" y="0" width="${W}" height="${H}">` +
      new XMLSerializer().serializeToString(wrap) +
      `</foreignObject></svg>`;

    const img = new Image();
    img.decoding = "async";
    /* A data URL, not a blob: a canvas stays readable after drawing one. */
    img.src = "data:image/svg+xml;charset=utf-8," + encodeURIComponent(svg);
    await img.decode();
    /* WebKit reports the picture ready a beat before it has laid out the
       fonts embedded in it. */
    if (WEBKIT) await new Promise((r) => setTimeout(r, 70));

    const canvas = document.createElement("canvas");
    canvas.width = Math.round(W * scale);
    canvas.height = Math.round(H * scale);
    const ctx = canvas.getContext("2d");
    if (!ctx) return null;
    ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
    return canvas;
  } catch {
    return null;
  }
}
