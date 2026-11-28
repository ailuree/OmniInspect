"""Build reproducible public fixtures from geometric shapes and real ArUco markers."""

from pathlib import Path
import sys

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import cv2
from PIL import Image, ImageDraw
from backend.vision import DICTIONARY

OUT = Path(__file__).resolve().parents[1] / "fixtures"


def marker(canvas, code, x, y, size):
    data = cv2.aruco.generateImageMarker(DICTIONARY, code, size)
    ImageDraw.Draw(canvas).rectangle(
        (x - 7, y - 7, x + size + 6, y + size + 6), fill="#faf9ee"
    )
    canvas.paste(Image.fromarray(data).convert("RGB"), (x, y))


def board(kind):
    im = Image.new("RGB", (840, 560), "#718987")
    draw = ImageDraw.Draw(im)
    draw.rounded_rectangle(
        (25, 22, 815, 538), radius=25, fill="#293b3d", outline="#adbcac", width=4
    )
    for x, y in [(68, 67), (424, 67), (68, 282), (424, 282)]:
        draw.rounded_rectangle(
            (x, y, x + 345, y + 202),
            radius=18,
            fill="#536669",
            outline="#758584",
            width=3,
        )
    for idx, (x, y) in enumerate([(38, 34), (764, 34), (764, 478), (38, 478)]):
        if kind != "uncalibrated" or idx:
            marker(im, idx, x, y, 38)
    # Camera body, battery, coiled lead and the detachable receiver pouch.
    draw.rounded_rectangle(
        (105, 113, 291, 198), radius=12, fill="#182429", outline="#b6c4b8", width=3
    )
    draw.rectangle((129, 100, 190, 120), fill="#1d2d2e")
    draw.ellipse((177, 117, 253, 193), fill="#435453", outline="#8d9d94", width=5)
    draw.ellipse((190, 130, 240, 180), fill="#20333d", outline="#697c83", width=4)
    draw.rounded_rectangle(
        (495, 110, 572, 211), radius=9, fill="#273337", outline="#aeb9a8", width=3
    )
    for x in (507, 523, 539):
        draw.rectangle((x, 119, x + 9, 127), fill="#c7b16f")
    for i in range(4):
        draw.ellipse(
            (121 + 6 * i, 319 + 4 * i, 267 - 6 * i, 407 - 4 * i),
            outline="#212c31",
            width=4,
        )
    px, py = (292, 140) if kind == "misplaced" else (553, 337)
    draw.rounded_rectangle(
        (px, py, px + 90, py + 82),
        radius=10,
        fill="#aba68f",
        outline="#d7d2bb",
        width=2,
    )
    draw.line((px + 5, py + 15, px + 85, py + 15), fill="#626457", width=3)
    for code, x, y in [
        (11, 122, 140),
        (12, 510, 149),
        (13, 211, 364),
        (17, px + 22, py + 22),
    ]:
        if kind == "occluded" and code == 17:
            continue
        marker(im, code, x, y, 43)
    return im


if __name__ == "__main__":
    OUT.mkdir(exist_ok=True)
    for name in ["aligned", "misplaced", "occluded", "uncalibrated"]:
        board(name).save(OUT / f"{name}.png")
    board("aligned").transpose(Image.Transpose.ROTATE_90).save(OUT / "rotated.png")
    sheet = Image.new("RGB", (850, 460), "white")
    for index, code in enumerate([0, 1, 2, 3, 11, 12, 13, 17]):
        x, y = 40 + (index % 4) * 200, 30 + (index // 4) * 215
        marker(sheet, code, x, y, 132)
        ImageDraw.Draw(sheet).text(
            (x, y + 148), f"ID {code:02}", fill="black", font_size=24
        )
    sheet.save(OUT / "print-markers.png")
