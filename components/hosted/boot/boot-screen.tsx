import { paintBoot, prefersLiteMotion, watchFrames } from "./paint";
import { BootOverlay } from "./boot-overlay";

/**
 * UUAIS loading concept A, "Your map assembles", at the app's first paint.
 *
 * Hosted builds only (app/layout.tsx mounts it when UUAIS_HOSTED=1). The
 * overlay is plain server HTML plus one classic script that paints the cached
 * map shape BEFORE the first frame, so the gateway's unlock animation carries
 * straight on across the navigation (the gateway leaves a timing handoff in
 * sessionStorage["uuais.boot"]). BootOverlay dismisses it once React has
 * hydrated: never later, and never with an artificial minimum.
 */

const STATUS = {
	en: { opening: "Opening your notebook…", opened: "Notebook opened" },
	sv: { opening: "Öppnar din anteckningsbok…", opened: "Anteckningsboken öppnad" },
};

const MARKUP =
	'<div class="uuais-boot-rule" aria-hidden="true"></div>' +
	'<svg class="uuais-boot-map" aria-hidden="true" focusable="false"></svg>' +
	'<div class="uuais-boot-lock" aria-hidden="true"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round">' +
	'<path class="uuais-boot-shackle" d="M8 11V8a4 4 0 0 1 8 0v3"/><rect x="5.5" y="11" width="13" height="9.5" rx="2"/><path d="M12 15v2"/></svg></div>' +
	'<p class="uuais-boot-status" role="status" aria-live="polite"><span></span></p>';

// The painter's own source, inlined: it runs before React, during parsing.
export const BOOT_SCRIPT = `(function(){
var root=document.getElementById("uuais-boot");if(!root)return;
var paint=${paintBoot.toString()};
var watch=${watchFrames.toString()};
var lite=(${prefersLiteMotion.toString()})();
var h=null;try{h=JSON.parse(sessionStorage.getItem("uuais.boot")||"null");sessionStorage.removeItem("uuais.boot")}catch(e){}
var elapsed=0,handoff=false;
if(h&&typeof h.t==="number"){var age=(Date.now()-h.t)/1000;if(age>=0&&age<8){elapsed=age;handoff=true}}
if(handoff){root.classList.add("is-open");root.classList.add("is-done")}else root.classList.add("no-lock");
var r=paint(root,{elapsed:elapsed,lite:lite});
root.classList.add("is-play");
var lang="";try{lang=localStorage.getItem("uuais.lang")||""}catch(e){}
if(lang!=="sv"&&lang!=="en")lang=(navigator.language||"").toLowerCase().indexOf("sv")===0?"sv":"en";
root.setAttribute("data-lang",lang);
var s=root.querySelector(".uuais-boot-status span");if(s)s.textContent=${JSON.stringify(Object.fromEntries(Object.entries(STATUS).map(([k, v]) => [k, v.opening])))}[lang];
if(!lite&&r.total>elapsed)watch((r.total-elapsed)*1000,function(){root.classList.add("is-settled")},false);
})();`;

export function BootScreen() {
	return <BootOverlay markup={MARKUP} script={BOOT_SCRIPT} opened={{ en: STATUS.en.opened, sv: STATUS.sv.opened }} />;
}
