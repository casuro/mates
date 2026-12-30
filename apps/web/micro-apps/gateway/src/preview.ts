// What the gateway adds to a builder's preview: a few lines that tell the
// builder page, which frames the preview from Casuro's own origin and so
// cannot look into it, where the preview is and whether its own history has
// anywhere to go back or forward to (the Navigation API). The builder page
// does the going itself, with its own history.back(): the frame is
// sandboxed, and a sandboxed frame may not traverse history. The script
// only speaks, to Casuro's origin, and does nothing outside a frame.
//
// While the builder is at work Next's error box is not drawn: the page stays
// as it last worked while a file is half written. The page names the frame
// BUILDING_FRAME (components/apps/logic.ts) for as long as that lasts, and
// the script looks at its own name, so it still listens to nobody.

/** The script for a preview page. `casuroOrigin` is the web app's origin (CASURO_WEB_URL). */
export function previewScript(casuroOrigin: string): string {
  const origin = JSON.stringify(casuroOrigin);
  return `<script data-casuro-preview>(function(){if(window.parent===window)return;var P=${origin},b=document.createElement("style");b.textContent="nextjs-portal{display:none!important}";function hide(on){if(on!==b.isConnected){if(on)document.head.append(b);else b.remove()}}hide(window.name==="casuro-building");setInterval(function(){hide(window.name==="casuro-building")},1000);var n=window.navigation;function say(){try{parent.postMessage({source:"casuro-preview",path:location.pathname+location.search,canBack:!!(n&&n.canGoBack),canForward:!!(n&&n.canGoForward)},P)}catch(e){}}if(n)n.addEventListener("currententrychange",say);addEventListener("popstate",say);addEventListener("pageshow",say);say()})()</script>`;
}

/** A preview's HTML page with the script; anything else unchanged. */
export function decoratePreviewPage(response: Response, casuroWebUrl: string): Response {
  const type = response.headers.get("content-type") ?? "";
  if (!type.includes("text/html") || !response.body) return response;
  let origin: string;
  try {
    origin = new URL(casuroWebUrl).origin;
  } catch {
    return response;
  }
  const script = previewScript(origin);
  return new HTMLRewriter()
    .on("head", {
      element(head) {
        head.append(script, { html: true });
      },
    })
    .transform(response);
}
