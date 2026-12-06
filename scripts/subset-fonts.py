"""Subsets the Geist fonts to the characters the profile uses and writes
fonts/metrics.json (advance widths per character, in em) so the Node build
can measure text without a font library.

Run once after changing fonts:  python3 scripts/subset-fonts.py <geist-package-dir>
The geist package is on npm (npm pack geist); fonts are SIL OFL 1.1.
"""
import json
import sys
from pathlib import Path

from fontTools import subset
from fontTools.ttLib import TTFont

SRC = Path(sys.argv[1]) / "dist" / "fonts"
OUT = Path(__file__).resolve().parent.parent / "fonts"
FONTS = {
    "geist": SRC / "geist-sans" / "Geist-Variable.woff2",
    "geist-mono": SRC / "geist-mono" / "GeistMono-Regular.woff2",
    "geist-pixel": SRC / "geist-pixel" / "GeistPixel-Square.woff2",
}
UNICODES = [*range(0x20, 0x7F), *range(0xA0, 0x100), 0x2013, 0x2014, 0x2018, 0x2019,
            0x201C, 0x201D, 0x2022, 0x2026, 0x2190, 0x2191, 0x2192, 0x2193, 0x2197]

metrics = {}
for name, path in FONTS.items():
    options = subset.Options()
    options.flavor = "woff2"
    options.layout_features = ["kern", "liga", "calt", "tnum"]
    options.name_IDs = ["*"]
    font = subset.load_font(str(path), options)
    subsetter = subset.Subsetter(options)
    subsetter.populate(unicodes=UNICODES)
    subsetter.subset(font)
    subset.save_font(font, str(OUT / f"{name}.woff2"), options)

    full = TTFont(str(path))
    upm = full["head"].unitsPerEm
    cmap = full.getBestCmap()
    hmtx = full["hmtx"]
    widths = {chr(u): round(hmtx[cmap[u]][0] / upm, 4) for u in UNICODES if u in cmap}
    metrics[name] = {"fallback": round(sum(widths.values()) / len(widths), 4), "widths": widths}
    print(f"{name}: {(OUT / f'{name}.woff2').stat().st_size} bytes, {len(widths)} glyphs")

(OUT / "metrics.json").write_text(json.dumps(metrics, ensure_ascii=False, separators=(",", ":")) + "\n")
