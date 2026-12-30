// What the gateway adds to a public app:
// limits on anonymous visitors, a check that an anonymous change comes from a
// person, and the "Built with Casuro" mark (Casuro's logo). Members signed in through Casuro
// are known and pass untouched by the limits and the check.

import { BADGE_HTML } from "./mark";
import { hmacHex, hmacHexVerify } from "./encoding.ts";
import type { Env, Route } from "./types.ts";

export const HUMAN_COOKIE_NAME = "__Host-casuro_human";
export const HUMAN_PATH = "/_casuro/human";
const HUMAN_TTL_MS = 12 * 60 * 60 * 1000;
const TURNSTILE_VERIFY = "https://challenges.cloudflare.com/turnstile/v0/siteverify";

/** Whether the human check is set up on this gateway. */
export function humanCheckOn(env: Env): boolean {
  return Boolean(env.TURNSTILE_SITE_KEY && env.TURNSTILE_SECRET);
}

/** The cookie an anonymous visitor gets once Turnstile says they are a person: one app, twelve hours. */
export async function humanCookie(appId: string, secret: string, now: number): Promise<string> {
  const payload = `${appId}.${now + HUMAN_TTL_MS}`;
  const value = `${payload}.${await hmacHex(secret, `human.${payload}`)}`;
  return `${HUMAN_COOKIE_NAME}=${value}; Max-Age=${HUMAN_TTL_MS / 1000}; Path=/; Secure; HttpOnly; SameSite=Lax`;
}

export async function isHuman(value: string | null, appId: string, secret: string, now: number): Promise<boolean> {
  if (!value || !secret) return false;
  const [cookieAppId, exp, mac, ...rest] = value.split(".");
  if (rest.length || !cookieAppId || !exp || !mac) return false;
  if (cookieAppId !== appId || !/^\d+$/.test(exp) || Number(exp) <= now) return false;
  return await hmacHexVerify(secret, `human.${cookieAppId}.${exp}`, mac);
}

/** Asks Turnstile whether a token the page got is a person's. */
export async function verifyTurnstile(env: Env, token: string, ip: string | null): Promise<boolean> {
  if (!env.TURNSTILE_SECRET || !token || token.length > 4096) return false;
  const form = new FormData();
  form.set("secret", env.TURNSTILE_SECRET);
  form.set("response", token);
  if (ip) form.set("remoteip", ip);
  try {
    const res = await fetch(TURNSTILE_VERIFY, { method: "POST", body: form });
    const body = (await res.json()) as { success?: boolean };
    return body.success === true;
  } catch {
    return false;
  }
}

/** False when this visitor of this app has gone over `limiter`'s rate; true when there is no limiter. */
export async function withinLimit(limiter: Env["ANON_REQUESTS"], route: Route, ip: string | null): Promise<boolean> {
  if (!limiter) return true;
  try {
    const { success } = await limiter.limit({ key: `${route.appId}:${ip ?? "unknown"}` });
    return success;
  } catch {
    // A limiter that fails lets the request through rather than taking the app down.
    return true;
  }
}

// Markup put straight into the page is thrown away when a React app
// hydrates its body, so the gateway adds a script instead: once the page
// has loaded it adds the mark, puts it back whenever the app's own
// rendering removes it, and starts the human check.
function pageScript(siteKey: string | null): string {
  const human = siteKey
    ? `var k=${JSON.stringify(siteKey)};window.__casuroHuman=function(){var d=document.createElement("div");d.style.cssText="position:fixed;left:-9999px;top:0";document.documentElement.appendChild(d);window.turnstile.render(d,{sitekey:k,size:"invisible",callback:function(t){fetch(${JSON.stringify(HUMAN_PATH)},{method:"POST",credentials:"same-origin",headers:{"content-type":"application/json"},body:JSON.stringify({token:t})})}})};var s=document.createElement("script");s.src="https://challenges.cloudflare.com/turnstile/v0/api.js?onload=__casuroHuman&render=explicit";s.async=true;document.head.appendChild(s);`
    : "";
  const badge = JSON.stringify(BADGE_HTML);
  // Two quiet looks, by how light the page is: a faint dark tile on a light
  // page, a faint light tile on a dark one. The page's colour is its body's,
  // else its root's, else white. No "<" in it: the whole script has every
  // "<" escaped (below).
  const tone = `function tone(){var e=[document.body,document.documentElement];for(var i=0;e.length>i;i++){var m=e[i]&&getComputedStyle(e[i]).backgroundColor.match(/[0-9.]+/g);if(m&&(m.length==3||+m[3]>0.5)){var l=0.2126*m[0]+0.7152*m[1]+0.0722*m[2];return l>140?"light":"dark"}}return"light"}`;
  const mark = BADGE_HTML
    ? `var t=document.createElement("template");t.innerHTML=${badge};var b=t.content.firstChild;${tone};if(tone()=="dark")b.querySelector("path").setAttribute("fill","rgba(255,255,255,0.24)");function put(){if(document.body&&!document.body.contains(b))document.body.appendChild(b)}put();new MutationObserver(put).observe(document.body,{childList:true});`
    : "";
  const body = `${mark}${human}`;
  if (!body) return "";
  // "<" never appears unescaped inside the script, so it cannot close early.
  return `<script data-casuro>(function(){function go(){${body}}if(document.readyState==="complete")go();else addEventListener("load",go)})()</script>`.replace(
    /<(?!\/?script)/g,
    "\\u003c",
  );
}

/**
 * A public app's page with the mark, and for an anonymous visitor not yet
 * known to be a person, the human check. Anything that is not an HTML page
 * passes unchanged.
 */
export function decoratePublicPage(response: Response, options: { checkHuman: string | null }): Response {
  const type = response.headers.get("content-type") ?? "";
  if (!type.includes("text/html") || response.status >= 400 || !response.body) return response;
  const extra = pageScript(options.checkHuman);
  return new HTMLRewriter()
    .on("body", {
      element(body) {
        body.append(extra, { html: true });
      },
    })
    .transform(response);
}
