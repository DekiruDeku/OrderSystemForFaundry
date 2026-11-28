// Значки «Академии»: символы прототипа с префиксом osa-, чтобы не пересечься со спрайтом листов (osi-*).
const SYMBOLS = `
<symbol id="osa-i-edit" viewBox="0 0 24 24"><path d="M4 20h4L19 9l-4-4L4 16v4z"/><path d="M13 7l4 4"/></symbol>
<symbol id="osa-i-sound" viewBox="0 0 24 24"><path d="M4 9v6h4l5 4V5L8 9H4z"/><path d="M16 9a4 4 0 0 1 0 6"/><path d="M18.5 6.5a8 8 0 0 1 0 11"/></symbol>
<symbol id="osa-i-sound-off" viewBox="0 0 24 24"><path d="M4 9v6h4l5 4V5L8 9H4z"/><path d="M17 10l4 4M21 10l-4 4"/></symbol>
<symbol id="osa-i-close" viewBox="0 0 24 24"><path d="M6 6l12 12M18 6L6 18"/></symbol>
<symbol id="osa-i-x" viewBox="0 0 24 24"><path d="M7 7l10 10M17 7L7 17"/></symbol>
<symbol id="osa-i-plus" viewBox="0 0 24 24"><path d="M12 5v14M5 12h14"/></symbol>
<symbol id="osa-i-minus" viewBox="0 0 24 24"><path d="M5 12h14"/></symbol>
<symbol id="osa-i-check" viewBox="0 0 24 24"><path d="M5 12.5l4.5 4.5L19 7"/></symbol>
<symbol id="osa-i-alert" viewBox="0 0 24 24"><path d="M12 3l10 18H2z"/><path d="M12 10v5M12 18h.01"/></symbol>
<symbol id="osa-i-reload" viewBox="0 0 24 24"><path d="M19 8a7.5 7.5 0 1 0 1 5"/><path d="M19 3v5h-5"/></symbol>
<symbol id="osa-i-image" viewBox="0 0 24 24"><path d="M4 5h16v14H4z"/><path d="M4 16l5-5 4 4 2-2 5 5"/><path d="M15 9h.01"/></symbol>
<symbol id="osa-i-eye" viewBox="0 0 24 24"><path d="M2 12s4-7 10-7 10 7 10 7-4 7-10 7S2 12 2 12z"/><circle cx="12" cy="12" r="3"/></symbol>
<symbol id="osa-i-tray" viewBox="0 0 24 24"><path d="M12 4v10M8 10l4 4 4-4"/><path d="M4 15v5h16v-5"/></symbol>
<symbol id="osa-i-dice" viewBox="0 0 24 24"><path d="M12 2.5l8.5 5v9L12 21.5 3.5 16.5v-9z"/><path d="M12 2.5L7 12h10z"/><path d="M3.5 7.5L7 12l-3.5 4.5M20.5 7.5L17 12l3.5 4.5M7 12l5 9.5 5-9.5"/></symbol>
<symbol id="osa-i-arrow-r" viewBox="0 0 24 24"><path d="M4 12h15M13 6l6 6-6 6"/></symbol>
<symbol id="osa-i-arrow-l" viewBox="0 0 24 24"><path d="M20 12H5M11 6l-6 6 6 6"/></symbol>
<symbol id="osa-i-help" viewBox="0 0 24 24"><path d="M9 9a3 3 0 1 1 4.5 2.6c-.9.5-1.5 1.2-1.5 2.2V15"/><path d="M12 19h.01"/></symbol>
<symbol id="osa-i-lock" viewBox="0 0 24 24"><path d="M6 11h12v9H6z"/><path d="M8.5 11V8a3.5 3.5 0 0 1 7 0v3"/></symbol>
<symbol id="osa-i-skip" viewBox="0 0 24 24"><path d="M5 6l8 6-8 6z"/><path d="M17 6v12"/></symbol>
<symbol id="osa-i-swap" viewBox="0 0 24 24"><path d="M4 8h14l-4-4M20 16H6l4 4"/></symbol>
<symbol id="osa-i-coin" viewBox="0 0 24 24"><path d="M12 3l7 4v10l-7 4-7-4V7z"/><path d="M12 8v8M9.5 10h5M9.5 14h5"/></symbol>
<symbol id="osa-i-folder" viewBox="0 0 24 24"><path d="M3 6h7l2 2h9v11H3z"/></symbol>
<symbol id="osa-i-chevron" viewBox="0 0 24 24"><path d="M9 6l6 6-6 6"/></symbol>
<symbol id="osa-i-rune" viewBox="0 0 24 24"><circle cx="12" cy="12" r="9"/><path d="M12 4l6.5 11h-13z"/></symbol>
<symbol id="osa-i-tech" viewBox="0 0 24 24"><path d="M12 3l2.2 5.8 6.1.4-4.7 3.9 1.5 6L12 15.8 6.9 19.1l1.5-6-4.7-3.9 6.1-.4z"/></symbol>
<symbol id="osa-i-academy" viewBox="0 0 24 24"><path d="M2 9l10-5 10 5-10 5z"/><path d="M6 11v5c3 2.5 9 2.5 12 0v-5"/><path d="M22 9v6"/></symbol>
<symbol id="osa-i-race" viewBox="0 0 24 24"><circle cx="12" cy="8" r="4"/><path d="M4 21c1-4.5 4.5-7 8-7s7 2.5 8 7"/></symbol>
<symbol id="osa-el-fire" viewBox="0 0 24 24"><path d="M12 3c1 4 6 6 6 11a6 6 0 0 1-12 0c0-3 2-4 3-7 1 2 2 3 3 3-1-3-1-5 0-7z"/></symbol>
<symbol id="osa-el-water" viewBox="0 0 24 24"><path d="M12 3c3 5 7 8.5 7 12a7 7 0 0 1-14 0c0-3.5 4-7 7-12z"/></symbol>
<symbol id="osa-el-earth" viewBox="0 0 24 24"><path d="M3 19l6-10 4 6 2-3 6 7z"/></symbol>
<symbol id="osa-el-air" viewBox="0 0 24 24"><path d="M3 9h11a3 3 0 1 0-3-3M3 14h15a3 3 0 1 1-3 3M3 19h7"/></symbol>
<symbol id="osa-el-bolt" viewBox="0 0 24 24"><path d="M13 2L5 13h6l-1 9 8-11h-6z"/></symbol>
<symbol id="osa-el-music" viewBox="0 0 24 24"><path d="M9 18V5l11-2v13"/><circle cx="6.5" cy="18" r="2.5"/><circle cx="17.5" cy="16" r="2.5"/></symbol>
<symbol id="osa-el-tk" viewBox="0 0 24 24"><circle cx="12" cy="12" r="3"/><path d="M12 3v3M12 18v3M3 12h3M18 12h3"/><path d="M6 6l2 2M16 16l2 2M6 18l2-2M16 8l2-2"/></symbol>
<symbol id="osa-el-light" viewBox="0 0 24 24"><circle cx="12" cy="12" r="4"/><path d="M12 2v3M12 19v3M2 12h3M19 12h3M5 5l2 2M17 17l2 2M5 19l2-2M17 7l2-2"/></symbol>
<symbol id="osa-el-dark" viewBox="0 0 24 24"><path d="M15 3a9 9 0 1 0 6 13A7 7 0 0 1 15 3z"/></symbol>
<symbol id="osa-el-hex" viewBox="0 0 24 24"><path d="M12 2l3 7 7 .5-5.5 4.5 2 7.5L12 17l-6.5 4.5 2-7.5L2 9.5 9 9z"/><circle cx="12" cy="12" r="2"/></symbol>
<symbol id="osa-el-chaos" viewBox="0 0 24 24"><path d="M12 2v20M2 12h20M5 5l14 14M19 5L5 19"/><circle cx="12" cy="12" r="3"/></symbol>
<symbol id="osa-el-any" viewBox="0 0 24 24"><circle cx="12" cy="12" r="9"/><path d="M12 3v18M3 12h18"/></symbol>
<symbol id="osa-sig-academy" viewBox="0 0 200 200"><path d="M100 22l78 40-78 40-78-40z"/><path d="M52 78v44c26 22 70 22 96 0V78"/><path d="M178 62v58"/><circle cx="100" cy="150" r="28"/><path d="M100 122v56"/></symbol>
<symbol id="osa-sig-blade" viewBox="0 0 200 200"><path d="M150 18l32 0 0 32-86 86-32-32z"/><path d="M60 98l42 42"/><path d="M52 118l30 30-12 12-30-30z"/><path d="M40 160l-22 22"/><path d="M158 26l16 16"/></symbol>
<symbol id="osa-sig-shield" viewBox="0 0 200 200"><path d="M100 16l70 26v52c0 46-30 76-70 92-40-16-70-46-70-92V42z"/><path d="M100 40l46 18v38c0 32-20 54-46 66-26-12-46-34-46-66V58z"/><path d="M70 96l30 22 30-22"/></symbol>
<symbol id="osa-sig-scope" viewBox="0 0 200 200"><circle cx="100" cy="100" r="70"/><circle cx="100" cy="100" r="30"/><path d="M100 14v50M100 136v50M14 100h50M136 100h50"/></symbol>
<symbol id="osa-sig-eye" viewBox="0 0 200 200"><path d="M14 100s34-56 86-56 86 56 86 56-34 56-86 56-86-56-86-56z"/><circle cx="100" cy="100" r="26"/><path d="M100 20v18M100 162v18"/></symbol>
<symbol id="osa-sig-pulse" viewBox="0 0 200 200"><path d="M100 18l72 41v82l-72 41-72-41V59z"/><path d="M40 104h34l12-30 18 56 14-40 10 14h32"/></symbol>
<symbol id="osa-sig-rune" viewBox="0 0 200 200"><circle cx="100" cy="100" r="82"/><path d="M100 26l64 112H36z"/><path d="M100 174L36 62h128z"/><circle cx="100" cy="100" r="16"/></symbol>
<symbol id="osa-sig-race" viewBox="0 0 200 200"><circle cx="100" cy="70" r="36"/><path d="M34 182c8-44 34-68 66-68s58 24 66 68"/><path d="M100 14v20M58 30l12 14M142 30l-12 14"/></symbol>
<symbol id="osa-die-d20" viewBox="0 0 200 200"><path d="M100 8l80 46v92l-80 46-80-46V54z"/><path d="M100 46l52 90H48z"/><path d="M100 46V8M100 46L20 54M100 46l80 8M152 136l28-82M152 136l28 10M152 136l-52 56M48 136L20 54M48 136l-28 10M48 136l52 56"/></symbol>
<symbol id="osa-sil-cadet" viewBox="0 0 100 100"><circle cx="50" cy="36" r="17"/><path d="M14 100c3-24 18-38 36-38s33 14 36 38z"/><path d="M30 22l20-10 20 10-20 8z"/></symbol>
`;

export function ensureOsaSprite() {
  if (document.getElementById("osa-sprite")) return;
  const host = document.createElement("div");
  host.id = "osa-sprite";
  host.setAttribute("aria-hidden", "true");
  host.style.cssText = "position:absolute;width:0;height:0;overflow:hidden";
  host.innerHTML = `<svg xmlns="http://www.w3.org/2000/svg" width="0" height="0"><defs>${SYMBOLS}</defs></svg>`;
  document.body.appendChild(host);
}

/** <svg class="ic"> со ссылкой на символ спрайта. */
export function ic(name, cls = "") {
  return `<svg class="ic${cls ? " " + cls : ""}" aria-hidden="true" focusable="false"><use href="#osa-${name}"/></svg>`;
}
