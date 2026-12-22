import sys, glob, os
from PIL import Image, ImageDraw
out, cols, w, *files = sys.argv[1:]
cols, w = int(cols), int(w)
fs = [f for p in files for f in sorted(glob.glob(p))]
ims = [Image.open(f).convert('RGB') for f in fs]
h = int(w * ims[0].height / ims[0].width)
rows = (len(ims) + cols - 1) // cols
sheet = Image.new('RGB', (cols * w, rows * h))
d = ImageDraw.Draw(sheet)
for i, im in enumerate(ims):
    x, y = (i % cols) * w, (i // cols) * h
    sheet.paste(im.resize((w, h), Image.LANCZOS), (x, y))
    d.text((x + 6, y + 4), os.path.basename(fs[i])[:-4], fill=(255, 255, 0), stroke_width=2, stroke_fill=(0, 0, 0))
sheet.save(out, quality=88)
