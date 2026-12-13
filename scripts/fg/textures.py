# Texture conversion for scripts/fg/convert.mjs: reads a JSON job list on stdin
# [{src, dst (no extension), max}] and writes JPEG (opaque) or PNG (with alpha).
# Prints [{ok, file, mime, alpha: none|mask|blend}].
import json, sys
from PIL import Image

out = []
for job in json.load(sys.stdin):
    try:
        im = Image.open(job['src'])
        im.load()
        if im.mode in ('P', 'LA', 'L', 'I', 'I;16', 'F', 'CMYK', '1'):
            im = im.convert('RGBA' if ('A' in im.mode or 'transparency' in im.info) else 'RGB')
        if im.mode not in ('RGB', 'RGBA'):
            im = im.convert('RGBA')
        m = job['max']
        if max(im.size) > m:
            k = m / max(im.size)
            im = im.resize((max(1, round(im.size[0] * k)), max(1, round(im.size[1] * k))), Image.LANCZOS)
        alpha = 'none'
        if im.mode == 'RGBA':
            a = im.getchannel('A')
            h = a.histogram()
            n = sum(h)
            if h[255] < n * 0.995:
                mid = sum(h[16:240])
                alpha = 'mask' if mid < n * 0.01 else 'blend'
        if alpha == 'none':
            f = job['dst'] + '.jpg'
            im.convert('RGB').save(f, 'JPEG', quality=86, optimize=True)
            out.append({'ok': True, 'file': f, 'mime': 'image/jpeg', 'alpha': alpha})
        else:
            f = job['dst'] + '.png'
            im.save(f, 'PNG', optimize=True)
            out.append({'ok': True, 'file': f, 'mime': 'image/png', 'alpha': alpha})
    except Exception as e:
        out.append({'ok': False, 'err': str(e)})
print(json.dumps(out))
