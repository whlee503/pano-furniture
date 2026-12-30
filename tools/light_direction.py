"""파노라마에서 주광원(햇빛)의 방향을 구해 src/light.json에 저장한다.

실행: python tools/light_direction.py   (표준 라이브러리만 사용)

태양이 사진에 직접 찍히지 않았고 가장 밝은 픽셀은 햇빛을 받은 창턱이라, 밝기만으로는
햇빛 방향을 알 수 없다. 그래서 두 가지를 구한다.
  1. window: 수평선 위 밝은 영역의 평균 방향. 픽셀이 차지하는 입체각에 비례해 가중한다.
  2. sun: 창틀 교차점과 바닥에 생긴 그 그림자를 이은 방향. 그림자에는 이 값을 쓴다.

방향은 파노라마를 돌리기 전 좌표로 저장한다. 배경을 돌리는 각도로 함께 돌리면 된다.
"""

import json
import math
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
HDR = ROOT / "public/hdri/brown_photostudio_04_1k.hdr"
OUTPUT = ROOT / "src/light.json"

# config.ts의 rotationDeg. 이 각도로 돌리면 창 쪽 벽이 z축에 수직이 된다
ROTATION = math.radians(-36)
CLICK_SIZE = (4096, 2048)
# (창틀 교차점, 바닥에 생긴 그 그림자)의 4K 이미지 픽셀 좌표
FRAME_SHADOWS = [
    ((2367, 889), (2122, 1517)),
    ((2247, 903), (1971, 1413)),
]


def read_hdr(path):
    """RLE로 압축된 Radiance HDR을 읽어 줄마다 (R, G, B, E) 바이트열을 돌려준다."""
    data = path.read_bytes()
    start = data.index(b"\n\n") + 2
    end = data.index(b"\n", start)
    _, height, _, width = data[start:end].split()
    width, height = int(width), int(height)
    pos = end + 1
    rows = []
    for _ in range(height):
        pos += 4
        channels = []
        for _ in range(4):
            line = bytearray()
            while len(line) < width:
                count = data[pos]
                if count > 128:
                    line += data[pos + 1 : pos + 2] * (count - 128)
                    pos += 2
                else:
                    line += data[pos + 1 : pos + 1 + count]
                    pos += 1 + count
            channels.append(line)
        rows.append(channels)
    return width, height, rows


def pixel_direction(x, y, width, height):
    """픽셀을 방향으로 바꾼다. three.js equirectUv()의 역함수 (v는 위가 1)."""
    longitude = (x / width - 0.5) * 2 * math.pi
    latitude = (0.5 - y / height) * math.pi
    c = math.cos(latitude)
    return (c * math.cos(longitude), math.sin(latitude), c * math.sin(longitude))


def rotate_y(v, angle):
    """three.js의 rotation.y와 같은 방향으로 돌린다."""
    c, s = math.cos(angle), math.sin(angle)
    return (c * v[0] + s * v[2], v[1], -s * v[0] + c * v[2])


def normalize(v):
    length = math.sqrt(sum(a * a for a in v))
    return tuple(a / length for a in v)


def window_direction(share=0.2):
    """수평선 위에서 빛의 share만큼을 내는 가장 밝은 픽셀들의 평균 방향."""
    width, height, rows = read_hdr(HDR)
    pixels = []
    for y in range(height // 2):
        weight = math.cos((0.5 - (y + 0.5) / height) * math.pi)
        r, g, b, e = rows[y]
        for x in range(width):
            if e[x]:
                value = 0.2126 * r[x] + 0.7152 * g[x] + 0.0722 * b[x]
                pixels.append((math.ldexp(value, e[x] - 136), weight, x, y))
    pixels.sort(reverse=True)
    limit = share * sum(p[0] * p[1] for p in pixels)
    total = [0.0, 0.0, 0.0]
    light = 0.0
    for luminance, weight, x, y in pixels:
        amount = luminance * weight
        light += amount
        direction = pixel_direction(x + 0.5, y + 0.5, width, height)
        for i in range(3):
            total[i] += amount * direction[i]
        if light >= limit:
            break
    return normalize(total)


def sun_direction():
    """창까지의 거리를 바꿔 가며, 두 교차점의 그림자를 한 방향으로 가장 잘 설명하는 값을 찾는다.

    길이는 카메라 높이를 1로 둔 값이다. 방향은 높이와 무관하다.
    """
    pairs = []
    for frame, shadow in FRAME_SHADOWS:
        f = rotate_y(pixel_direction(*frame, *CLICK_SIZE), ROTATION)
        s = rotate_y(pixel_direction(*shadow, *CLICK_SIZE), ROTATION)
        pairs.append((f, (s[0] / -s[1], s[2] / -s[1])))

    best = None
    for step in range(1500, 2500):
        depth = step / 1000
        points = [(f[0] / f[2] * depth, f[1] / f[2] * depth + 1, depth) for f, _ in pairs]
        # 높이 1만큼 내려올 때의 수평 이동량. 두 교차점의 평균
        slopes = [((p[0] - s[0]) / p[1], (p[2] - s[1]) / p[1]) for p, (_, s) in zip(points, pairs)]
        kx = sum(k[0] for k in slopes) / len(slopes)
        kz = sum(k[1] for k in slopes) / len(slopes)
        error = max(
            math.hypot(p[0] - p[1] * kx - s[0], p[2] - p[1] * kz - s[1])
            for p, (_, s) in zip(points, pairs)
        )
        if best is None or error < best[0]:
            best = (error, depth, kx, kz)
    error, depth, kx, kz = best
    print(f"창틀까지 거리 {depth:.3f}h, 그림자 위치 오차 {error:.4f}h")
    return normalize(rotate_y((kx, 1, kz), -ROTATION))


def describe(name, direction):
    x, y, z = rotate_y(direction, ROTATION)
    print(
        f"{name}: 높이 {math.degrees(math.asin(y)):.1f}도, "
        f"창 정면(+z)에서 +x 쪽으로 {math.degrees(math.atan2(x, z)):.1f}도"
    )


def main():
    window = window_direction()
    sun = sun_direction()
    describe("window", window)
    describe("sun", sun)
    result = {
        "window": [round(v, 5) for v in window],
        "sun": [round(v, 5) for v in sun],
    }
    OUTPUT.write_text(json.dumps(result, indent=2) + "\n", encoding="utf-8", newline="\n")
    print(f"저장: {OUTPUT.relative_to(ROOT)}")


if __name__ == "__main__":
    main()
