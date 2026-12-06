"""A gallery card's picture: the design's overview (a PNG some 2,300 px wide, ~250 KB) as a WebP at most 1,200 px wide
(~25 KB), the size the gallery shows it at on a 2x screen (BRI-124: the gallery's first load was mostly these pictures).

usage: card_picture.py <in.png> <out.webp>
"""
import sys
from pathlib import Path

from PIL import Image

WIDTH = 1200


def main():
    if len(sys.argv) != 3:
        print(__doc__, file=sys.stderr)
        sys.exit(2)
    src, out = Path(sys.argv[1]), Path(sys.argv[2])
    img = Image.open(src).convert("RGB")
    if img.width > WIDTH:
        img = img.resize((WIDTH, round(img.height * WIDTH / img.width)), Image.LANCZOS)
    out.parent.mkdir(parents=True, exist_ok=True)
    # No metadata: the file carries the pixels only.
    img.save(out, "WEBP", quality=80, method=6)
    print(out.name)


if __name__ == "__main__":
    main()
