"""Gera os BMPs do NSIS. Requer Pillow, apenas para regenerar os recursos."""
from pathlib import Path
from PIL import Image, ImageDraw, ImageFont, ImageFilter

ROOT = Path(__file__).resolve().parent
ICON = ROOT.parent / "assets" / "nexo.png"
S = 4  # supersampling para texto e curvas suaves
WHITE, LAVENDER, MUTED = "#ECEAF8", "#B9A6FA", "#A5A4BC"


def font(size, bold=False):
    names = (
        ["/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf", "C:/Windows/Fonts/segoeuib.ttf"]
        if bold else
        ["/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf", "C:/Windows/Fonts/segoeui.ttf"]
    )
    for name in names:
        if Path(name).exists():
            return ImageFont.truetype(name, size * S)
    return ImageFont.load_default()


def canvas(width, height, upper=(30, 31, 42), lower=(18, 19, 28)):
    im = Image.new("RGB", (width * S, height * S))
    d = ImageDraw.Draw(im)
    for y in range(height * S):
        ratio = y / max(1, height * S - 1)
        color = tuple(int(a + ratio * (b - a)) for a, b in zip(upper, lower))
        d.line((0, y, width * S, y), fill=color)
    return im


def text(draw, x, y, value, size, color, bold=False, spacing=0):
    f = font(size, bold)
    for letter in value:
        draw.text((int(x * S), int(y * S)), letter, font=f, fill=color)
        x += draw.textlength(letter, font=f) / S + spacing


def paste_logo(im, x, y, size):
    logo = Image.open(ICON).convert("RGBA").resize(
        (size * S, size * S), Image.Resampling.LANCZOS
    )
    im.paste(logo, (x * S, y * S), logo)


def make_sidebar():
    im = canvas(164, 314)
    d = ImageDraw.Draw(im)
    for inset in (0, 13, 26):
        d.ellipse(
            ((-80 + inset) * S, (40 + inset) * S,
             (244 - inset) * S, (364 - inset) * S),
            outline="#3C3952", width=2 * S
        )
    d.rounded_rectangle((19 * S, 18 * S, 47 * S, 20 * S), radius=3 * S, fill=LAVENDER)
    text(d, 19, 28, "NEXO", 15, WHITE, True, 1)
    text(d, 20, 49, "SCREEN", 10, LAVENDER, True, 1.4)
    halo = Image.new("RGBA", im.size)
    ImageDraw.Draw(halo).ellipse((27*S, 90*S, 140*S, 203*S), fill=(154, 130, 230, 65))
    im = Image.alpha_composite(im.convert("RGBA"), halo.filter(ImageFilter.GaussianBlur(15*S)))
    paste_logo(im, 27, 92, 110)
    d = ImageDraw.Draw(im)
    d.line((20*S, 230*S, 144*S, 230*S), fill="#494456", width=S)
    text(d, 20, 243, "SUA TELA.", 12, WHITE, True)
    text(d, 20, 264, "SEU ESPAÇO.", 10, LAVENDER, True)
    text(d, 20, 296, "NEXO / 0.4.4", 8, MUTED)
    im = im.convert("RGB").resize((164, 314), Image.Resampling.LANCZOS)
    im.save(ROOT / "installerSidebar.bmp", "BMP")
    im.save(ROOT / "installer-sidebar-preview.png", "PNG")


def make_header():
    im = canvas(150, 57, (31, 32, 44), (23, 25, 35))
    d = ImageDraw.Draw(im)
    d.line((0, 0, 0, 57*S), fill=LAVENDER, width=2*S)
    paste_logo(im, 8, 7, 43)
    text(d, 55, 10, "NEXO", 16, WHITE, True, .4)
    text(d, 55, 33, "SCREEN", 9, LAVENDER, True, .9)
    im = im.resize((150, 57), Image.Resampling.LANCZOS)
    im.save(ROOT / "installerHeader.bmp", "BMP")
    im.save(ROOT / "installer-header-preview.png", "PNG")


if __name__ == "__main__":
    make_sidebar()
    make_header()
