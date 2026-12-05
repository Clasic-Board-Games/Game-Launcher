#!/usr/bin/env python3
"""
Builds the Family Games launcher logo as SVG, with letters converted to outlines (no web fonts needed).

    pip install fonttools brotli
    # fonts (OFL, Google Fonts or the @fontsource npm packages): nunito-latin-900-normal.woff2
    python3 scripts/brand/build.py <font-dir> <out-dir>

The mark is a game-night crest: a hex badge holding a fan of cards and a rolled die,
in the launcher's navy, amber and teal. Original artwork.
"""
import os
import sys

from fontTools.pens.svgPathPen import SVGPathPen
from fontTools.pens.transformPen import TransformPen
from fontTools.ttLib import TTFont

FONT_DIR, OUT = sys.argv[1], sys.argv[2]
os.makedirs(OUT, exist_ok=True)
NUNITO = TTFont(os.path.join(FONT_DIR, 'nunito-latin-900-normal.woff2'))

NAVY, NAVY2, AMBER, AMBER_SOFT, TEAL, CREAM = '#1F2340', '#2E3358', '#F59E0B', '#F5C46B', '#0F766E', '#FFF8EE'


def text_path(font, text, size, x=0.0, y=0.0, track=0.0):
    gs, cmap = font.getGlyphSet(), font.getBestCmap()
    s = size / font['head'].unitsPerEm
    pen, cx = SVGPathPen(gs), 0.0
    for ch in text:
        g = gs[cmap[ord(ch)]]
        if ch != ' ':
            g.draw(TransformPen(pen, (s, 0, 0, -s, x + cx, y)))
        cx += g.width * s + track
    return pen.getCommands(), cx - track


def mark(on_dark=False):
    """120x120 crest."""
    hexagon = 'M60 6 L107 33 L107 87 L60 114 L13 87 L13 33 Z'
    pips = [(0, 0), (-9, -9), (9, -9), (-9, 9), (9, 9)]
    die = (f'<g transform="translate(76 76) rotate(16)"><rect x="-19" y="-19" width="38" height="38" rx="9" fill="#fff" stroke="{NAVY}" stroke-width="4"/>'
           + ''.join(f'<circle cx="{x}" cy="{y}" r="3.6" fill="{NAVY}"/>' for x, y in pips) + '</g>')
    cards = ''
    for a, fill, pip in [(-24, TEAL, CREAM), (-6, AMBER_SOFT, NAVY), (12, CREAM, AMBER)]:
        cards += (f'<g transform="rotate({a} 52 92)"><rect x="34" y="30" width="36" height="52" rx="6" fill="{fill}" stroke="{NAVY}" stroke-width="4"/>'
                  f'<path d="M52 44 l7 12 -7 12 -7 -12z" fill="{pip}"/></g>')
    sparks = (f'<path d="M93 20 l2.6 6.4 6.4 2.6 -6.4 2.6 -2.6 6.4 -2.6 -6.4 -6.4 -2.6 6.4 -2.6z" fill="{AMBER_SOFT}"/>'
              f'<path d="M24 22 l1.8 4.2 4.2 1.8 -4.2 1.8 -1.8 4.2 -1.8 -4.2 -4.2 -1.8 4.2 -1.8z" fill="#5EEAD4"/>')
    return (f'<path d="{hexagon}" fill="{NAVY2 if on_dark else NAVY}" stroke="{AMBER}" stroke-width="7" stroke-linejoin="round"/>'
            f'<path d="M60 16 L98 38 L98 82 L60 104 L22 82 L22 38 Z" fill="none" stroke="#ffffff1a" stroke-width="2" stroke-linejoin="round"/>'
            f'{cards}{die}{sparks}')


def write(name, body, w, h):
    with open(os.path.join(OUT, name), 'w') as f:
        f.write(f'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 {w} {h}" width="{w}" height="{h}">{body}</svg>\n')


write('logo-mark.svg', mark(), 120, 120)
write('logo-mark-dark.svg', mark(True), 120, 120)
write('app-icon.svg', f'<rect width="120" height="120" rx="28" fill="{AMBER}"/><g transform="translate(9 9) scale(.85)">{mark()}</g>', 120, 120)
write('favicon.svg', mark(), 120, 120)

# Horizontal lockups: mark + FAMILY over GAMES
for name, ink, sub in [('logo-horizontal.svg', NAVY, TEAL), ('logo-horizontal-light.svg', CREAM, AMBER_SOFT)]:
    top, tw = text_path(NUNITO, 'FAMILY', 30, 138, 50, track=9)
    big, bw = text_path(NUNITO, 'GAMES', 66, 134, 108, track=2)
    w = int(140 + max(tw, bw) + 16)
    write(name, f'<g>{mark(ink == CREAM)}</g><path d="{top}" fill="{sub}"/><path d="{big}" fill="{ink}"/>', w, 120)
print('wrote', sorted(os.listdir(OUT)))
