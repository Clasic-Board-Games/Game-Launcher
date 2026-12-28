/* Animated player avatars (docs/PROGRESS.md). Shared by the browser (window.LvAvatars) and the server
   (server/avatar.js makes the picture games show). Generated from the player-levels mockup; edit with care. */
(function (root) {
  'use strict';
  var BODIES = {
"frog": [
"#BBF7D0",
"<g class=\"lv-a-bob\"><ellipse cx=\"50\" cy=\"62\" rx=\"30\" ry=\"22\" fill=\"#22C55E\"/><circle cx=\"36\" cy=\"42\" r=\"11\" fill=\"#22C55E\"/><circle cx=\"64\" cy=\"42\" r=\"11\" fill=\"#22C55E\"/><circle cx=\"36\" cy=\"42\" r=\"6.5\" fill=\"#fff\"/><circle cx=\"64\" cy=\"42\" r=\"6.5\" fill=\"#fff\"/><g class=\"lv-a-blink\"><circle cx=\"36\" cy=\"42\" r=\"3.4\" fill=\"#1F2340\"/><circle cx=\"64\" cy=\"42\" r=\"3.4\" fill=\"#1F2340\"/></g><path d=\"M38 66q12 8 24 0\" stroke=\"#14532D\" stroke-width=\"3\" fill=\"none\" stroke-linecap=\"round\"/><circle cx=\"30\" cy=\"62\" r=\"3\" fill=\"#F9A8D4\"/><circle cx=\"70\" cy=\"62\" r=\"3\" fill=\"#F9A8D4\"/></g>"
],
"fox": [
"#FDE68A",
"<path class=\"lv-a-wag\" d=\"M70 78q22-4 20-26-10 10-22 14z\" fill=\"#EA580C\"/><path class=\"lv-a-wag\" d=\"M86 56q2-4 4-4 0 6-3 9z\" fill=\"#fff\"/><g class=\"lv-a-bob\"><path d=\"M24 26l12 22-14 2zM76 26l-12 22 14 2z\" fill=\"#EA580C\"/><path d=\"M28 32l6 12-7 1zM72 32l-6 12 7 1z\" fill=\"#7C2D12\"/><path d=\"M50 84c-18 0-28-12-28-30 0-10 12-16 28-16s28 6 28 16c0 18-10 30-28 30z\" fill=\"#F97316\"/><path d=\"M50 84c-10 0-18-8-20-18 8 0 14 2 20 6 6-4 12-6 20-6-2 10-10 18-20 18z\" fill=\"#fff\"/><g class=\"lv-a-blink\"><circle cx=\"39\" cy=\"56\" r=\"4.2\" fill=\"#1F2340\"/><circle cx=\"61\" cy=\"56\" r=\"4.2\" fill=\"#1F2340\"/></g><circle cx=\"50\" cy=\"70\" r=\"3.6\" fill=\"#1F2340\"/></g>"
],
"penguin": [
"#BAE6FD",
"<g class=\"lv-a-wobble\"><ellipse cx=\"50\" cy=\"58\" rx=\"26\" ry=\"30\" fill=\"#1F2340\"/><ellipse cx=\"50\" cy=\"64\" rx=\"17\" ry=\"22\" fill=\"#fff\"/><circle cx=\"50\" cy=\"44\" r=\"16\" fill=\"#fff\"/><g class=\"lv-a-blink\"><circle cx=\"44\" cy=\"42\" r=\"3\" fill=\"#1F2340\"/><circle cx=\"56\" cy=\"42\" r=\"3\" fill=\"#1F2340\"/></g><path d=\"M45 49l5 5 5-5z\" fill=\"#F59E0B\"/><path d=\"M40 86h8M52 86h8\" stroke=\"#F59E0B\" stroke-width=\"4\" stroke-linecap=\"round\"/></g>"
],
"owl": [
"#E9D5FF",
"<path class=\"lv-a-flapl\" d=\"M26 50q-10 14 2 30l8-4z\" fill=\"#78350F\"/><path class=\"lv-a-flapr\" d=\"M74 50q10 14-2 30l-8-4z\" fill=\"#78350F\"/><g class=\"lv-a-bob\"><path d=\"M28 30l8 8M72 30l-8 8\" stroke=\"#92400E\" stroke-width=\"5\" stroke-linecap=\"round\"/><ellipse cx=\"50\" cy=\"58\" rx=\"25\" ry=\"28\" fill=\"#B45309\"/><ellipse cx=\"50\" cy=\"68\" rx=\"15\" ry=\"16\" fill=\"#FDE68A\"/><circle cx=\"40\" cy=\"48\" r=\"10\" fill=\"#fff\"/><circle cx=\"60\" cy=\"48\" r=\"10\" fill=\"#fff\"/><g class=\"lv-a-blink\"><circle cx=\"40\" cy=\"48\" r=\"5\" fill=\"#1F2340\"/><circle cx=\"60\" cy=\"48\" r=\"5\" fill=\"#1F2340\"/></g><path d=\"M46 56l4 6 4-6z\" fill=\"#F59E0B\"/></g>"
],
"robot": [
"#CBD5E1",
"<g class=\"lv-a-bob\"><path d=\"M50 22v-8\" stroke=\"#475569\" stroke-width=\"3\"/><circle class=\"lv-a-pulse\" cx=\"50\" cy=\"12\" r=\"5\" fill=\"#F43F5E\"/><rect x=\"24\" y=\"24\" width=\"52\" height=\"44\" rx=\"12\" fill=\"#64748B\"/><rect x=\"31\" y=\"34\" width=\"38\" height=\"16\" rx=\"8\" fill=\"#0F172A\"/><g class=\"lv-a-scan\"><circle cx=\"44\" cy=\"42\" r=\"3.6\" fill=\"#5EEAD4\"/><circle cx=\"56\" cy=\"42\" r=\"3.6\" fill=\"#5EEAD4\"/></g><rect x=\"40\" y=\"56\" width=\"20\" height=\"4\" rx=\"2\" fill=\"#CBD5E1\"/><rect x=\"32\" y=\"72\" width=\"36\" height=\"16\" rx=\"6\" fill=\"#475569\"/><circle cx=\"50\" cy=\"80\" r=\"3\" fill=\"#FACC15\"/></g>"
],
"ghost": [
"#C7D2FE",
"<g class=\"lv-a-float\"><path d=\"M26 86V48a24 24 0 0 1 48 0v38l-8-6-8 6-8-6-8 6-8-6z\" fill=\"#fff\"/><g class=\"lv-a-blink\"><circle cx=\"41\" cy=\"50\" r=\"4.5\" fill=\"#1F2340\"/><circle cx=\"59\" cy=\"50\" r=\"4.5\" fill=\"#1F2340\"/></g><ellipse cx=\"50\" cy=\"64\" rx=\"5\" ry=\"6\" fill=\"#1F2340\"/><circle cx=\"34\" cy=\"58\" r=\"3.5\" fill=\"#FBCFE8\"/><circle cx=\"66\" cy=\"58\" r=\"3.5\" fill=\"#FBCFE8\"/></g>"
],
"octopus": [
"#FBCFE8",
"<g class=\"lv-a-bob\"><g class=\"lv-a-wave\"><path d=\"M30 64q-8 14-2 24M40 68q-4 14 2 22M60 68q4 14-2 22M70 64q8 14 2 24\" stroke=\"#9333EA\" stroke-width=\"7\" fill=\"none\" stroke-linecap=\"round\"/></g><ellipse cx=\"50\" cy=\"50\" rx=\"26\" ry=\"24\" fill=\"#A855F7\"/><g class=\"lv-a-blink\"><circle cx=\"41\" cy=\"50\" r=\"4.5\" fill=\"#1F2340\"/><circle cx=\"59\" cy=\"50\" r=\"4.5\" fill=\"#1F2340\"/></g><path d=\"M44 60q6 5 12 0\" stroke=\"#3B0764\" stroke-width=\"3\" fill=\"none\" stroke-linecap=\"round\"/><circle cx=\"38\" cy=\"36\" r=\"3\" fill=\"#D8B4FE\"/><circle cx=\"60\" cy=\"32\" r=\"2.4\" fill=\"#D8B4FE\"/></g>"
],
"rocket": [
"#1E293B",
"<circle class=\"lv-a-twinkle\" cx=\"20\" cy=\"24\" r=\"2\" fill=\"#FDE68A\"/><circle class=\"lv-a-twinkle lv-d2\" cx=\"80\" cy=\"30\" r=\"2.4\" fill=\"#FDE68A\"/><circle class=\"lv-a-twinkle lv-d3\" cx=\"76\" cy=\"76\" r=\"1.8\" fill=\"#FDE68A\"/><g class=\"lv-a-bob\"><path class=\"lv-a-flick\" d=\"M42 72q8 22 16 0z\" fill=\"#F97316\"/><path class=\"lv-a-flick\" d=\"M46 72q4 12 8 0z\" fill=\"#FDE68A\"/><path d=\"M50 14c12 10 16 26 14 48H36c-2-22 2-38 14-48z\" fill=\"#F1F5F9\"/><path d=\"M36 50l-10 16 12-2zM64 50l10 16-12-2z\" fill=\"#E11D48\"/><circle cx=\"50\" cy=\"40\" r=\"7\" fill=\"#38BDF8\" stroke=\"#0F172A\" stroke-width=\"3\"/><rect x=\"38\" y=\"62\" width=\"24\" height=\"8\" rx=\"2\" fill=\"#94A3B8\"/></g>"
],
"comet": [
"#0F172A",
"<circle class=\"lv-a-twinkle\" cx=\"24\" cy=\"70\" r=\"2\" fill=\"#fff\"/><circle class=\"lv-a-twinkle lv-d2\" cx=\"74\" cy=\"22\" r=\"1.6\" fill=\"#fff\"/><g class=\"lv-a-spin\"><path d=\"M50 18q-22 6-28 30\" stroke=\"#5EEAD4\" stroke-width=\"6\" fill=\"none\" stroke-linecap=\"round\" opacity=\".55\"/><path d=\"M50 18q-14 4-20 16\" stroke=\"#A7F3D0\" stroke-width=\"4\" fill=\"none\" stroke-linecap=\"round\"/><circle cx=\"52\" cy=\"18\" r=\"8\" fill=\"#F0FDFA\"/></g><circle cx=\"50\" cy=\"54\" r=\"18\" fill=\"#2DD4BF\"/><g class=\"lv-a-blink\"><circle cx=\"44\" cy=\"52\" r=\"3\" fill=\"#1F2340\"/><circle cx=\"56\" cy=\"52\" r=\"3\" fill=\"#1F2340\"/></g><path d=\"M45 60q5 4 10 0\" stroke=\"#134E4A\" stroke-width=\"2.6\" fill=\"none\" stroke-linecap=\"round\"/>"
],
"dragon": [
"#FED7AA",
"<path class=\"lv-a-flapl\" d=\"M28 44q-18-6-20 12 10-6 18 2z\" fill=\"#15803D\"/><path class=\"lv-a-flapr\" d=\"M72 44q18-6 20 12-10-6-18 2z\" fill=\"#15803D\"/><g class=\"lv-a-bob\"><path d=\"M36 26l4 12M64 26l-4 12\" stroke=\"#FACC15\" stroke-width=\"5\" stroke-linecap=\"round\"/><path d=\"M50 84c-18 0-26-12-26-28 0-14 10-22 26-22s26 8 26 22c0 16-8 28-26 28z\" fill=\"#22C55E\"/><ellipse cx=\"50\" cy=\"70\" rx=\"15\" ry=\"11\" fill=\"#BBF7D0\"/><circle cx=\"44\" cy=\"68\" r=\"2\" fill=\"#14532D\"/><circle cx=\"56\" cy=\"68\" r=\"2\" fill=\"#14532D\"/><g class=\"lv-a-blink\"><circle cx=\"40\" cy=\"50\" r=\"4.5\" fill=\"#1F2340\"/><circle cx=\"60\" cy=\"50\" r=\"4.5\" fill=\"#1F2340\"/></g><g class=\"lv-a-puff\"><circle cx=\"70\" cy=\"70\" r=\"4\" fill=\"#E2E8F0\"/><circle cx=\"78\" cy=\"64\" r=\"5\" fill=\"#E2E8F0\"/></g></g>"
],
"moon": [
"#1F2340",
"<circle class=\"lv-a-twinkle\" cx=\"24\" cy=\"26\" r=\"2.4\" fill=\"#FDE68A\"/><circle class=\"lv-a-twinkle lv-d2\" cx=\"78\" cy=\"78\" r=\"2\" fill=\"#FDE68A\"/><circle class=\"lv-a-twinkle lv-d3\" cx=\"80\" cy=\"24\" r=\"1.8\" fill=\"#fff\"/><g class=\"lv-a-rock\"><path d=\"M62 16a34 34 0 1 0 22 46A27 27 0 0 1 62 16z\" fill=\"#F5C46B\"/><path d=\"M36 52q4 4 8 0M30 64q5 4 10 0\" stroke=\"#92400E\" stroke-width=\"2.6\" fill=\"none\" stroke-linecap=\"round\"/><circle cx=\"34\" cy=\"38\" r=\"3\" fill=\"#E6A93A\"/><circle cx=\"46\" cy=\"76\" r=\"4\" fill=\"#E6A93A\"/></g>"
],
"snowfox": [
"#DBEAFE",
"<circle class=\"lv-a-snow\" cx=\"20\" cy=\"20\" r=\"2.4\" fill=\"#fff\"/><circle class=\"lv-a-snow lv-d2\" cx=\"78\" cy=\"14\" r=\"2\" fill=\"#fff\"/><circle class=\"lv-a-snow lv-d3\" cx=\"64\" cy=\"26\" r=\"1.6\" fill=\"#fff\"/><path class=\"lv-a-wag\" d=\"M70 78q22-4 20-26-10 10-22 14z\" fill=\"#E2E8F0\"/><g class=\"lv-a-bob\"><path d=\"M24 26l12 22-14 2zM76 26l-12 22 14 2z\" fill=\"#F1F5F9\"/><path d=\"M28 32l6 12-7 1zM72 32l-6 12 7 1z\" fill=\"#93C5FD\"/><path d=\"M50 84c-18 0-28-12-28-30 0-10 12-16 28-16s28 6 28 16c0 18-10 30-28 30z\" fill=\"#fff\"/><g class=\"lv-a-blink\"><circle cx=\"39\" cy=\"56\" r=\"4.2\" fill=\"#1F2340\"/><circle cx=\"56\" cy=\"56\" r=\"4.2\" fill=\"#1F2340\"/></g><circle cx=\"61\" cy=\"56\" r=\"4.2\" fill=\"#1F2340\"/><circle cx=\"50\" cy=\"70\" r=\"3.6\" fill=\"#1F2340\"/><path d=\"M30 76q20 10 40 0v6q-20 10-40 0z\" fill=\"#DC2626\"/></g>"
],
"bear": [
"#FFE4E6",
"<g class=\"lv-a-bob\"><circle cx=\"30\" cy=\"32\" r=\"10\" fill=\"#92400E\"/><circle cx=\"70\" cy=\"32\" r=\"10\" fill=\"#92400E\"/><circle cx=\"50\" cy=\"56\" r=\"28\" fill=\"#B45309\"/><ellipse cx=\"50\" cy=\"66\" rx=\"13\" ry=\"10\" fill=\"#FDE68A\"/><g class=\"lv-a-blink\"><circle cx=\"40\" cy=\"52\" r=\"4\" fill=\"#1F2340\"/><circle cx=\"60\" cy=\"52\" r=\"4\" fill=\"#1F2340\"/></g><circle cx=\"50\" cy=\"62\" r=\"4\" fill=\"#1F2340\"/><path d=\"M46 70q4 3 8 0\" stroke=\"#1F2340\" stroke-width=\"2.4\" fill=\"none\" stroke-linecap=\"round\"/></g>"
]
};
  var CSS = "svg .lv-a-bob,svg .lv-a-wobble,svg .lv-a-float,svg .lv-a-wag,svg .lv-a-flapl,svg .lv-a-flapr,svg .lv-a-blink,svg .lv-a-spin,svg .lv-a-scan,svg .lv-a-wave,svg .lv-a-flick,svg .lv-a-twinkle,svg .lv-a-rock,svg .lv-a-puff,svg .lv-a-snow,svg .lv-a-pulse{transform-box:fill-box;transform-origin:center}.lv-a-bob{animation:lvbob 2.6s ease-in-out infinite}.lv-a-float{animation:lvbob 3.2s ease-in-out infinite}.lv-a-wobble{animation:lvwob 1.6s ease-in-out infinite;transform-origin:50% 100%!important}.lv-a-wag{animation:lvwag 1.4s ease-in-out infinite;transform-origin:0% 100%!important}.lv-a-flapl{animation:lvflapl .9s ease-in-out infinite;transform-origin:100% 0%!important}.lv-a-flapr{animation:lvflapr .9s ease-in-out infinite;transform-origin:0% 0%!important}.lv-a-blink{animation:lvblink 4s infinite}.lv-a-spin{animation:lvspin 6s linear infinite;transform-box:view-box!important;transform-origin:50% 50%!important}.lv-a-scan{animation:lvscan 2.4s ease-in-out infinite}.lv-a-wave{animation:lvwob 2s ease-in-out infinite}.lv-a-flick{animation:lvflick .3s ease-in-out infinite alternate;transform-origin:50% 0%!important}.lv-a-twinkle{animation:lvtw 1.8s ease-in-out infinite}.lv-d2{animation-delay:.6s}.lv-d3{animation-delay:1.2s}.lv-a-rock{animation:lvrock 4s ease-in-out infinite}.lv-a-puff{animation:lvpuff 2.4s ease-out infinite}.lv-a-snow{animation:lvsnow 3s linear infinite}.lv-a-pulse{animation:lvtw 1.2s ease-in-out infinite}@keyframes lvbob{0%,100%{transform:translateY(0)}50%{transform:translateY(-5%)}}@keyframes lvwob{0%,100%{transform:rotate(-5deg)}50%{transform:rotate(5deg)}}@keyframes lvwag{0%,100%{transform:rotate(0)}50%{transform:rotate(-14deg)}}@keyframes lvflapl{0%,100%{transform:rotate(0)}50%{transform:rotate(16deg)}}@keyframes lvflapr{0%,100%{transform:rotate(0)}50%{transform:rotate(-16deg)}}@keyframes lvblink{0%,90%,100%{transform:scaleY(1)}94%{transform:scaleY(.1)}}@keyframes lvspin{to{transform:rotate(360deg)}}@keyframes lvscan{0%,100%{transform:translateX(-4px)}50%{transform:translateX(4px)}}@keyframes lvflick{to{transform:scaleY(1.35)}}@keyframes lvtw{0%,100%{opacity:.35}50%{opacity:1}}@keyframes lvrock{0%,100%{transform:rotate(-6deg)}50%{transform:rotate(6deg)}}@keyframes lvpuff{0%{transform:translate(0,0) scale(.6);opacity:.9}100%{transform:translate(8px,-14px) scale(1.3);opacity:0}}@keyframes lvsnow{from{transform:translateY(-20px)}to{transform:translateY(90px)}}.lv-still *{animation:none!important}@media (prefers-reduced-motion: reduce){.lv-av *{animation:none!important}}";
  var GEMS = { ruby: '#E11D48', emerald: '#059669', sapphire: '#2563EB', amethyst: '#9333EA' };
  var n = 0;
  function esc(s) { return String(s).replace(/[&<>"']/g, function (c) { return '&#' + c.charCodeAt(0) + ';'; }); }
  function textOn(hex) {
    var m = /^#?([0-9a-f]{6})$/i.exec(String(hex || ''));
    if (!m) return '#FFFFFF';
    var v = parseInt(m[1], 16);
    return (((v >> 16) * 299 + ((v >> 8) & 255) * 587 + (v & 255) * 114) / 1000) > 170 ? '#1F2340' : '#FFFFFF';
  }
  function ring(frame, color) {
    if (!frame) return '';
    if (frame === 'bronze') return '<circle cx="50" cy="50" r="47" fill="none" stroke="#C2410C" stroke-width="5"/>';
    if (frame === 'silver') return '<circle cx="50" cy="50" r="47" fill="none" stroke="#94A3B8" stroke-width="5"/><circle class="lv-a-spin" cx="50" cy="50" r="47" fill="none" stroke="#F1F5F9" stroke-width="5" stroke-dasharray="14 280"/>';
    if (frame === 'gold') return '<circle cx="50" cy="50" r="47" fill="none" stroke="#F59E0B" stroke-width="6"/><circle class="lv-a-spin" cx="50" cy="50" r="47" fill="none" stroke="#FEF3C7" stroke-width="6" stroke-dasharray="10 40"/>';
    if (frame === 'sparkle') return '<circle cx="50" cy="50" r="47" fill="none" stroke="#F472B6" stroke-width="5"/><circle class="lv-a-spin" cx="50" cy="50" r="47" fill="none" stroke="#FDE68A" stroke-width="5" stroke-dasharray="3 12"/>';
    if (frame === 'diamond') return '<circle cx="50" cy="50" r="47" fill="none" stroke="#67E8F9" stroke-width="6"/><circle class="lv-a-spin" cx="50" cy="50" r="47" fill="none" stroke="#fff" stroke-width="6" stroke-dasharray="6 22"/>';
    var c = /^#[0-9a-f]{3,8}$/i.test(String(color || '')) ? color : (GEMS[frame] || '#9333EA');
    // Ranked tiers: a thick metal ring in the tier's colour with a crest at the bottom.
    if (frame === 'rank') return '<circle cx="50" cy="50" r="46" fill="none" stroke="#1F2340" stroke-width="8"/><circle cx="50" cy="50" r="46" fill="none" stroke="' + c + '" stroke-width="5.5"/><circle class="lv-a-spin" cx="50" cy="50" r="46" fill="none" stroke="#fff" stroke-width="5.5" stroke-dasharray="26 263" opacity=".6"/><path d="M50 76l12 7-3 11-9 5-9-5-3-11z" fill="' + c + '" stroke="#1F2340" stroke-width="2.5" stroke-linejoin="round"/><path d="M50 80l7 4.5-7 10-7-10z" fill="#fff" opacity=".75"/>';
    return '<circle cx="50" cy="50" r="47" fill="none" stroke="' + c + '" stroke-width="6"/><circle class="lv-a-spin" cx="50" cy="50" r="47" fill="none" stroke="#fff" stroke-width="3" stroke-dasharray="4 30" opacity=".8"/>';
  }
  /**
   * SVG markup for a player's avatar. person: { name, color }. look: { avatar, frame, frameColor } or null.
   * opts.standalone adds the animation CSS inside the SVG (for <img src="data:...">) and the xmlns.
   */
  function svg(person, look, opts) {
    opts = opts || {};
    var kind = look && look.avatar && BODIES[look.avatar] ? look.avatar : 'letter';
    var color = /^#[0-9a-f]{3,8}$/i.test(String(person && person.color || '')) ? person.color : '#1D4ED8';
    var inner;
    if (kind === 'letter') {
      var ch = (Array.from(String((person && person.name) || '?').trim())[0] || '?').toUpperCase();
      inner = '<circle cx="50" cy="50" r="50" fill="' + color + '"/><text x="50" y="52" text-anchor="middle" dominant-baseline="central" font-family="Fredoka,Nunito,system-ui,sans-serif" font-size="46" font-weight="700" fill="' + textOn(color) + '">' + esc(ch) + '</text>';
    } else {
      var id = 'lvc' + (opts.standalone ? 's' : (++n));
      inner = '<clipPath id="' + id + '"><circle cx="50" cy="50" r="50"/></clipPath><g clip-path="url(#' + id + ')"><rect width="100" height="100" fill="' + BODIES[kind][0] + '"/>' + BODIES[kind][1] + '</g>';
    }
    var fr = ring(look && look.frame, look && look.frameColor);
    var still = opts.still ? ' lv-still' : '';
    var size = opts.size ? ' width="' + opts.size + '" height="' + opts.size + '"' : '';
    return '<svg' + (opts.standalone ? ' xmlns="http://www.w3.org/2000/svg"' : '') + size + ' viewBox="0 0 100 100" class="lv-av' + still + '" aria-hidden="true">'
      + (opts.standalone && (kind !== 'letter' || fr) ? '<style>' + CSS + '</style>' : '') + inner + fr + '</svg>';
  }
  function dataUrl(person, look) { return 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(svg(person, look, { standalone: true })); }
  var api = { svg: svg, dataUrl: dataUrl, css: CSS, kinds: Object.keys(BODIES) };
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.LvAvatars = api;
})(typeof window !== 'undefined' ? window : globalThis);
