/* Иконки режима социалки: один штрих, квадратные концы, как в листе бойца. id с префиксом oso-, чтобы не пересечься с другими модулями. */
export const SYMBOLS = `<svg width="0" height="0" style="position:absolute" aria-hidden="true"><defs>
  <symbol id="oso-i-close" viewBox="0 0 24 24"><path d="M6 6l12 12M18 6L6 18"/></symbol>
  <symbol id="oso-i-sound" viewBox="0 0 24 24"><path d="M3.5 9.2h4l5-4.2v14l-5-4.2h-4z"/><path d="M16 9c.9.8 1.4 1.8 1.4 3s-.5 2.2-1.4 3M18.6 6.4c1.6 1.5 2.4 3.4 2.4 5.6s-.8 4.1-2.4 5.6"/></symbol>
  <symbol id="oso-i-mute" viewBox="0 0 24 24"><path d="M3.5 9.2h4l5-4.2v14l-5-4.2h-4z"/><path d="M16.5 9.5l5 5M21.5 9.5l-5 5"/></symbol>
  <symbol id="oso-i-d20" viewBox="0 0 24 24"><path d="M12 2l9 5v10l-9 5-9-5V7z"/><path d="M12 6.6l6 9.6H6z"/><path d="M12 2v4.6M3 7l3 9.2M21 7l-3 9.2M12 22l-6-5.8M12 22l6-5.8"/></symbol>
  <symbol id="oso-i-check" viewBox="0 0 24 24"><path d="M5 12.5l4.5 4.5L19 7"/></symbol>
  <symbol id="oso-i-plus" viewBox="0 0 24 24"><path d="M12 5v14M5 12h14"/></symbol>
  <symbol id="oso-i-minus" viewBox="0 0 24 24"><path d="M5 12h14"/></symbol>
  <symbol id="oso-i-back" viewBox="0 0 24 24"><path d="M15 5l-7 7 7 7"/></symbol>
  <symbol id="oso-i-next" viewBox="0 0 24 24"><path d="M9 5l7 7-7 7"/></symbol>
  <symbol id="oso-i-pin" viewBox="0 0 24 24"><path d="M12 21s-6.5-6-6.5-11a6.5 6.5 0 0 1 13 0c0 5-6.5 11-6.5 11z"/><circle cx="12" cy="10" r="2.3"/></symbol>
  <symbol id="oso-i-walk" viewBox="0 0 24 24"><circle cx="13" cy="4.5" r="1.8"/><path d="M10 21l2.2-6.2L15 17v4M8 11.5l3-3.8 3.4 1.6 2.6 3.2M12.2 14.8l-1.4-5.4"/></symbol>
  <symbol id="oso-i-cards" viewBox="0 0 24 24"><path d="M8 4h11v15H8z"/><path d="M5 6.5L8 6M5 6.5l2 13.5 1-.2"/></symbol>
  <symbol id="oso-i-train" viewBox="0 0 24 24"><path d="M3 9v6M6 7v10M18 7v10M21 9v6M6 12h12"/></symbol>
  <symbol id="oso-i-spark" viewBox="0 0 24 24"><path d="M12 3l1.8 5.6L19.5 10l-5.7 1.6L12 17l-1.8-5.4L4.5 10l5.7-1.4z"/><path d="M18.5 16l.7 2 2 .7-2 .7-.7 2-.7-2-2-.7 2-.7z"/></symbol>
  <symbol id="oso-i-leaf" viewBox="0 0 24 24"><path d="M5 19c0-8 5-13 14-14 0 9-5 14-13 14z"/><path d="M5 19l7-7"/></symbol>
  <symbol id="oso-i-image" viewBox="0 0 24 24"><path d="M4 5h16v14H4z"/><path d="M4 15l4.5-4 4 3.5 2.5-2 5 4"/><circle cx="15.5" cy="9" r="1.4"/></symbol>
  <symbol id="oso-i-crop" viewBox="0 0 24 24"><path d="M7 2.5V17h14.500M2.500 7H17v14.500"/></symbol>
  <symbol id="oso-i-cal" viewBox="0 0 24 24"><path d="M4 6h16v14H4zM4 10.500h16M8.500 3.500v4M15.500 3.500v4"/></symbol>
  <symbol id="oso-i-shuffle" viewBox="0 0 24 24"><path d="M3 7h4l10 10h4M3 17h4l3-3M14 10l3-3h4M18 4l3 3-3 3M18 14l3 3-3 3"/></symbol>
  <symbol id="oso-i-user" viewBox="0 0 24 24"><circle cx="12" cy="8" r="3.6"/><path d="M4.5 20.5c.8-4 3.8-6 7.5-6s6.7 2 7.5 6"/></symbol>
  <symbol id="oso-i-globe" viewBox="0 0 24 24"><circle cx="12" cy="12" r="9"/><path d="M3 12h18M12 3c2.800 2.600 4.200 5.600 4.200 9s-1.400 6.400-4.200 9c-2.800-2.600-4.200-5.600-4.200-9S9.200 5.600 12 3z"/></symbol>
  <symbol id="oso-i-users" viewBox="0 0 24 24"><circle cx="9" cy="8.5" r="3"/><path d="M3 20c.6-3.4 3-5 6-5s5.4 1.6 6 5M15.5 5.8a3 3 0 0 1 0 5.6M17.5 15.2c2 .6 3.2 2.2 3.6 4.8"/></symbol>
  <symbol id="oso-i-warn" viewBox="0 0 24 24"><path d="M12 3.5l9.5 17h-19z"/><path d="M12 10v4.5M12 17.4v.1"/></symbol>
  <symbol id="oso-i-lock" viewBox="0 0 24 24"><path d="M6 11h12v10H6zM8.5 11V7.5a3.5 3.5 0 0 1 7 0V11"/></symbol>
  <symbol id="oso-i-eye" viewBox="0 0 24 24"><path d="M2.5 12S6 5.5 12 5.5 21.5 12 21.5 12 18 18.5 12 18.5 2.5 12 2.5 12z"/><circle cx="12" cy="12" r="2.8"/></symbol>
  <symbol id="oso-i-eyeoff" viewBox="0 0 24 24"><path d="M4 4l16 16M9.6 6c.8-.3 1.6-.5 2.4-.5 6 0 9.500 6.500 9.500 6.500s-1 1.900-3 3.600M14.800 17.900c-.9.4-1.800.6-2.800.6C6 18.500 2.500 12 2.500 12s1.100-2.100 3.300-3.900M9.900 9.900a2.900 2.900 0 0 0 4.100 4.100"/></symbol>
  <symbol id="oso-i-hand" viewBox="0 0 24 24"><path d="M8 12V5.500a1.500 1.500 0 0 1 3 0V11M11 11V4.500a1.500 1.500 0 0 1 3 0V11M14 11V6a1.500 1.500 0 0 1 3 0v8.500c0 3.600-2.400 6-5.500 6S6 18.700 6 16v-3a1.400 1.400 0 0 1 2-1.300"/></symbol>
  <symbol id="oso-i-door" viewBox="0 0 24 24"><path d="M6 21V3h9v18M3 21h18M15 6l4 1v14"/><path d="M11.500 12v1"/></symbol>
  <symbol id="oso-i-edit" viewBox="0 0 24 24"><path d="M4 20h4L19 9l-4-4L4 16zM13 7l4 4"/></symbol>
  <symbol id="oso-i-trash" viewBox="0 0 24 24"><path d="M4 7h16M9 7V4h6v3M6.500 7l1 13h9l1-13M10 11v6M14 11v6"/></symbol>
  <symbol id="oso-i-chat" viewBox="0 0 24 24"><path d="M4 5h16v11H10l-5 4v-4H4z"/></symbol>
  <symbol id="oso-i-play" viewBox="0 0 24 24"><path d="M7 4l12 8-12 8z"/></symbol>
  <symbol id="oso-i-flag" viewBox="0 0 24 24"><path d="M5 21V4M5 5h12l-2.500 4L17 13H5"/></symbol>
  <symbol id="oso-i-book" viewBox="0 0 24 24"><path d="M4 5c3-1.200 5.500-1 8 .500 2.500-1.500 5-1.700 8-.500v14c-3-1.200-5.500-1-8 .500-2.500-1.500-5-1.700-8-.500zM12 5.500V20"/></symbol>
  <symbol id="oso-i-swap" viewBox="0 0 24 24"><path d="M4 8h14l-3-3M20 16H6l3 3"/></symbol>
  <symbol id="oso-i-tool" viewBox="0 0 24 24"><path d="M14.500 5.500a4 4 0 0 0 4.800 5.200l-9.500 9.500a2 2 0 0 1-2.800-2.800l9.500-9.500A4 4 0 0 1 14.500 5.500z"/></symbol>
  <symbol id="oso-p-morning" viewBox="0 0 24 24"><path d="M3 17h18M6.5 17a5.5 5.5 0 0 1 11 0M12 6v2.5M5.2 9.6l1.7 1.7M18.800 9.600l-1.700 1.700M8 20.500h8"/></symbol>
  <symbol id="oso-p-day" viewBox="0 0 24 24"><circle cx="12" cy="12" r="4.2"/><path d="M12 2.5v2.500M12 19v2.500M2.500 12H5M19 12h2.500M5.300 5.300l1.800 1.800M16.900 16.900l1.800 1.800M5.300 18.700l1.800-1.800M16.900 7.100l1.800-1.800"/></symbol>
  <symbol id="oso-p-evening" viewBox="0 0 24 24"><path d="M3 15h18M7 15a5 5 0 0 1 10 0M5 19h14M8.500 22h7M12 5v4M9.500 7.500L12 10l2.500-2.500"/></symbol>
  <symbol id="oso-p-night" viewBox="0 0 24 24"><path d="M19.500 14.500A8 8 0 0 1 9.500 4.500a8 8 0 1 0 10 10z"/><path d="M16.500 4l.600 1.700 1.700.600-1.700.600-.600 1.700-.600-1.700-1.700-.600 1.700-.600z"/></symbol>
  <symbol id="oso-sigil" viewBox="0 0 100 150"><path d="M50 22l30 53-30 53-30-53z"/><path d="M50 40l19 35-19 35-19-35z"/> <path d="M50 58v34M50 66c-5 4-9 5-14 5M50 66c5 4 9 5 14 5M50 78c-4 4-7 6-11 7M50 78c4 4 7 6 11 7M50 92c-2 5-5 8-8 10M50 92c2 5 5 8 8 10"/> <path d="M8 8h18M8 8v18M92 8H74M92 8v18M8 142h18M8 142v-18M92 142H74M92 142v-18"/></symbol>
</defs></svg>`;

export const ic = (id, cls = "") => `<svg class="ic ${cls}" aria-hidden="true"><use href="#oso-${id}"/></svg>`;
