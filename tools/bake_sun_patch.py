"""바닥에 햇빛이 드는 자국과, 그 자리에서 햇빛을 뺀 바닥을 위에서 본 텍스처로 굽는다.

실행: .venv/Scripts/python tools/bake_sun_patch.py [미리보기.png]
출력: public/sun/sun_patch.png, public/sun/shaded_floor.jpg, src/sunPatch.json

햇빛은 평행하므로, 공중의 점도 햇빛이 나아가는 방향으로 바닥까지 내려가 이 텍스처를 읽으면
햇빛을 받는지 알 수 있다. 길이는 카메라 높이를 1로 둔 값이고, 좌표는 config.ts의
rotationDeg로 돌린 월드의 x, z다.

sun_patch.png
  R: 햇빛의 양. 맨 창으로 드는 햇빛이 1이다. 사진 속 푸프와 침대에 가려진 부분도 창틀
     간격에 맞춰 채운다
  G: 바닥 그림자를 그리는 정도. 사진에서 이미 그늘인 곳(자국 밖, 푸프 그림자)은 0이다

shaded_floor.jpg
  가구가 햇빛을 가렸을 때의 바닥. 그림자 안에 남는 빛의 비율은 환경광 / (환경광 + 햇빛)이므로
  HDR의 바닥을 자국 안과 그늘의 밝기 비율로 나눈다. 사진에서 하얗게 날아간 자리도 HDR에는
  마루 무늬가 남아 있다. 창틀 그림자에 번진 빛도 햇빛에서 온 것이라 함께 걷어낸다.

맨 창 쪽은 바닥 무늬가 섞이지 않게 창틀 칸의 사각형으로 그린다. 커튼 쪽은 주름 때문에 칸
안에서도 세기가 달라 사진의 밝기에서 구한다.
"""

import json
import math
import sys
from pathlib import Path

import numpy as np
from PIL import Image

from bake_background import SOURCE, load_linear, neutral_tone_mapping, srgb_transfer
from light_direction import ROTATION, rotate_y

ROOT = Path(__file__).resolve().parent.parent
LIGHT = ROOT / "src/light.json"
PATCH_OUTPUT = ROOT / "public/sun/sun_patch.png"
FLOOR_OUTPUT = ROOT / "public/sun/shaded_floor.jpg"
METADATA = ROOT / "src/sunPatch.json"

BOUNDS = {"minX": -2.95, "maxX": 2.35, "minZ": 0.45, "maxZ": 1.3}
PIXELS_PER_UNIT = 300
LUMINANCE = np.array([0.2126, 0.7152, 0.0722], dtype=np.float32)
# 자국에서 떨어진 그늘의 바닥 휘도와, 맨 창 자국 안의 바닥 휘도 (HDR의 중앙값에서 어림)
SHADE_LUMINANCE = 0.5
SUN_LUMINANCE = 6.0
# 위를 보는 면이 카메라 자리에서 받는 환경광. 1K HDR을 적분한 값
SKY_IRRADIANCE = 2.44

# 창 한 칸의 자국 (z = 1에서 x의 양 끝, z의 양 끝). 옆변은 해의 수평 방향으로 기운다.
# 밝기가 바뀌는 자리를 재서 적었고, 정확한 위치와 흐린 폭은 fit_edges()가 맞춘다
BARE_PANES = [
    (0.372, 0.800, 0.537, 0.675),
    (0.857, 1.2935, 0.537, 0.675),
    (1.3625, 1.765, 0.537, 0.675),
    (0.405, 0.755, 0.773, 1.2085),
    (0.851, 1.296, 0.757, 1.2085),
    # 오른쪽 아래가 푸프에 가려져 보이는 부분에서 잰 경계를 이어서 채운다
    (1.355, 1.765, 0.757, 1.2085),
]
# 침대에 가려 바닥이 보이지 않는 칸. 왼쪽 끝은 창틀 간격, 오른쪽 끝은 담요에 든 햇빛에서 어림했다
HIDDEN_PANES = [
    (1.842, 2.19, 0.537, 0.675),
    (1.897, 2.19, 0.773, 1.2085),
]
CURTAIN_PANES = [
    (-2.80, -2.32, 0.530, 0.685),
    (-2.285, -1.82, 0.530, 0.685),
    (-1.755, -1.295, 0.600, 0.683),
    (-1.275, -0.82, 0.600, 0.683),
    (-2.77, -2.335, 0.765, 1.217),
    (-2.295, -1.86, 0.757, 1.217),
    (-1.79, -1.285, 0.750, 1.217),
    (-1.20, -0.845, 0.755, 1.217),
]
DEFAULT_EDGE = 0.018
# 푸프와 그 그림자가 있는 쪽 (x가 더 크고 z가 더 큰 부분)
POUF_AREA = (1.42, 0.77)


def floor_color(image, x, z):
    """바닥의 점 (x, z)를 카메라에서 본 색. image가 휘도면 휘도. 이웃한 네 픽셀을 섞는다."""
    height, width = image.shape[:2]
    lx, _, lz = rotate_y((x, 0, z), -ROTATION)
    u = (np.arctan2(lz, lx) / (2 * math.pi) + 0.5) * width - 0.5
    v = (0.5 + np.arcsin(1 / np.sqrt(lx**2 + lz**2 + 1)) / math.pi) * height - 0.5
    u0, v0 = np.floor(u).astype(int), np.floor(v).astype(int)
    fu, fv = u - u0, v - v0
    if image.ndim == 3:
        fu, fv = fu[..., None], fv[..., None]

    def read(du, dv):
        return image[np.clip(v0 + dv, 0, height - 1), (u0 + du) % width]

    top = read(0, 0) * (1 - fu) + read(1, 0) * fu
    bottom = read(0, 1) * (1 - fu) + read(1, 1) * fu
    return top * (1 - fv) + bottom * fv


def smoothstep(low, high, value):
    t = np.clip((value - low) / (high - low), 0, 1)
    return t * t * (3 - 2 * t)


def fit_edges(luminance, pane, shear):
    """네 변에서 밝기가 절반이 되는 자리와 흐린 폭을 사진에서 찾는다.

    햇빛이 창틀에서 멀리 온 변일수록 태양의 크기(0.53도) 때문에 더 흐리다.
    """
    x0, x1, z0, z1 = pane
    offsets = np.arange(-0.03, 0.0301, 0.001)
    # 푸프에 가려지지 않는 왼쪽 위만 쓴다
    beside_pouf = pane == BARE_PANES[5]
    result = []
    for name in ("x0", "x1", "z0", "z1"):
        side = -1 if name.endswith("0") else 1
        if name[0] == "x":
            along = np.linspace(z0 + 0.03, 0.86 if beside_pouf else z1 - 0.03, 120)
            d, z = np.meshgrid(offsets, along)
            position = x0 if side < 0 else x1
            profile = np.median(floor_color(luminance, position + side * d + shear * (z - 1), z), axis=0)
        else:
            along = np.linspace(x0 + 0.03, x0 + 0.1 if beside_pouf else x1 - 0.03, 120)
            x, d = np.meshgrid(along, offsets)
            position = z0 if side < 0 else z1
            z = position + side * d
            profile = np.median(floor_color(luminance, x + shear * (z - 1), z), axis=1)
        # d가 커질수록 칸 밖이다
        inside, outside = profile[:6].mean(), profile[-6:].mean()
        level = np.minimum.accumulate((profile - outside) / (inside - outside))
        at = lambda value: float(np.interp(-value, -level, offsets))
        # smoothstep은 폭의 0.287과 0.713에서 0.2와 0.8을 지난다
        width = float(np.clip((at(0.2) - at(0.8)) / 0.426, 0.008, 0.04))
        result.append((position + side * at(0.5), width))
    return result


def coverage(edges, x, z, shear):
    """칸 안에서 1, 밖에서 0."""
    sx = x - shear * (z - 1)
    total = 1
    for (position, width), value, side in zip(edges, (sx, sx, z, z), (1, -1, 1, -1)):
        total = total * smoothstep(-width / 2, width / 2, side * (value - position))
    return total


def blur(image, sigma):
    """가로와 세로로 나눈 가우시안 블러. sigma는 픽셀."""
    radius = math.ceil(sigma * 2.5)
    kernel = np.exp(-((np.arange(-radius, radius + 1) / sigma) ** 2) / 2)
    kernel /= kernel.sum()
    for axis in (0, 1):
        pad = [(radius, radius) if a == axis else (0, 0) for a in range(image.ndim)]
        padded = np.pad(image, pad, mode="edge")
        size = image.shape[axis]
        image = sum(
            weight * padded.take(range(i, i + size), axis=axis) for i, weight in enumerate(kernel)
        )
    return image


def curtain_color(image, pane, x, z, shear):
    """커튼 쪽 바닥을 해의 수평 방향으로 길게 흐린다. 주름의 줄은 남고 마룻장 무늬는 옅어진다."""
    _, _, z0, z1 = pane
    total, weights = 0, 0
    for t in np.linspace(-0.12, 0.12, 25):
        # 그 칸의 z 범위 안에서만 흐려야 창틀 그림자가 섞이지 않는다
        inside = (z + t > z0 + 0.012) & (z + t < z1 - 0.012)
        weight = (np.exp(-((t / 0.05) ** 2) / 2) * inside)[..., None]
        total = total + weight * floor_color(image, x + shear * t, z + t)
        weights = weights + weight
    return total / np.maximum(weights, 1e-6)


def to_bytes(values):
    return np.round(np.clip(values, 0, 1) * 255).astype(np.uint8)


def main():
    sun = rotate_y(json.loads(LIGHT.read_text())["sun"], ROTATION)
    shear = sun[0] / sun[2]
    image = load_linear(SOURCE)
    luminance = image @ LUMINANCE

    width = round((BOUNDS["maxX"] - BOUNDS["minX"]) * PIXELS_PER_UNIT)
    height = round((BOUNDS["maxZ"] - BOUNDS["minZ"]) * PIXELS_PER_UNIT)
    x, z = np.meshgrid(
        BOUNDS["minX"] + (np.arange(width) + 0.5) / PIXELS_PER_UNIT,
        BOUNDS["minZ"] + (np.arange(height) + 0.5) / PIXELS_PER_UNIT,
    )
    color = floor_color(image, x, z)
    brightness = color @ LUMINANCE
    # 두 창의 자국 사이에 있는 그늘의 색을, 휘도만 SHADE_LUMINANCE로 맞춘 것
    shade = np.median(color[(x > -0.6) & (x < 0.1)], axis=0)
    shade *= SHADE_LUMINANCE / (shade @ LUMINANCE)

    # 푸프 그림자(휘도 0.3)를 뺀, 햇빛이 실제로 든 부분. 햇빛이 든 어두운 무늬도 2.7 이상이다
    lit = smoothstep(1.0, 2.2, blur(brightness, 1.5))
    # 다른 칸에서는 자국의 흐린 가장자리까지 깎이므로 푸프 주변에서만 쓴다
    lit[(x < POUF_AREA[0]) | (z < POUF_AREA[1])] = 1
    light = np.zeros_like(x)
    covered = np.zeros_like(x)
    sunlit = np.zeros_like(color)
    for pane in BARE_PANES + HIDDEN_PANES:
        visible = pane in BARE_PANES
        edges = fit_edges(luminance, pane, shear) if visible else [(p, DEFAULT_EDGE) for p in pane]
        area = coverage(edges, x, z, shear)
        light = np.maximum(light, area)
        if visible:
            ratio = np.median(color[(area > 0.99) & (lit > 0.99)], axis=0) / shade
            covered += area * lit
            sunlit += (area * lit)[..., None] * ratio

    sun_to_shade = SUN_LUMINANCE / SHADE_LUMINANCE - 1
    curtain = []
    for pane in CURTAIN_PANES:
        area = coverage([(p, DEFAULT_EDGE) for p in pane], x, z, shear)
        # 칸을 둘러싼 사각형만 계산한다
        rows, columns = np.nonzero(area)
        part = np.s_[rows.min() : rows.max() + 1, columns.min() : columns.max() + 1]
        folds = curtain_color(image, pane, x[part], z[part], shear)
        amount = np.clip((folds @ LUMINANCE / SHADE_LUMINANCE - 1) / sun_to_shade, 0, 1)
        light[part] = np.maximum(light[part], amount * area[part])
        curtain.append(amount[area[part] > 0.99])
        covered[part] += area[part]
        sunlit[part] += area[part][..., None] * np.maximum(folds / shade, 1)

    # 칸 밖에 번진 빛. 칸 안의 픽셀을 빼고 흐려서 구한다
    outside = (covered < 0.02).astype(np.float32)[..., None]
    glare = blur(color * outside, 8) / np.maximum(blur(outside, 8), 1e-3)
    border = np.minimum.reduce([x - BOUNDS["minX"], BOUNDS["maxX"] - x, z - BOUNDS["minZ"], BOUNDS["maxZ"] - z])
    inner = smoothstep(0, 0.08, border)[..., None]
    glare = 1 + (np.maximum(glare / shade, 1) - 1) * inner
    gain = sunlit + (1 - np.clip(covered, 0, 1))[..., None] * glare
    shaded = srgb_transfer(neutral_tone_mapping(color / gain))
    # 바닥이 아닌 푸프와 침대에는 그림자가 그려지지 않으므로 그 자리의 값은 쓰이지 않는다
    shadow = smoothstep(1.0, 1.25, gain @ LUMINANCE) * inner[..., 0]

    PATCH_OUTPUT.parent.mkdir(parents=True, exist_ok=True)
    patch = np.stack([light, shadow, np.zeros_like(light)], axis=-1)
    Image.fromarray(to_bytes(patch)).save(PATCH_OUTPUT, optimize=True)
    Image.fromarray(to_bytes(shaded)).save(FLOOR_OUTPUT, quality=90, optimize=True)
    METADATA.write_text(json.dumps(BOUNDS, indent=2) + "\n", encoding="utf-8", newline="\n")

    for path in (PATCH_OUTPUT, FLOOR_OUTPUT):
        print(f"{path.relative_to(ROOT)}: {width}x{height}, {path.stat().st_size / 1e3:.0f}KB")
    amounts = np.concatenate(curtain)
    print(f"커튼 쪽 세기 (맨 창 = 1): 평균 {amounts.mean():.3f}, 상위 5% {np.percentile(amounts, 95):.3f}")
    # 마루에 비친 빛이 섞여 실제보다 크다. config.ts의 sun.intensity는 담요의 밝기로 정했다
    print(f"바닥에서 구한 맨 창 햇빛의 세기 (상한): {SKY_IRRADIANCE * sun_to_shade / sun[1]:.1f}")

    if len(sys.argv) > 1:
        photo = srgb_transfer(neutral_tone_mapping(color))
        gray = lambda value: np.repeat(value[..., None] ** 0.45, 3, axis=-1)
        # 위에서부터 사진, 햇빛을 뺀 바닥, R, G. R은 커튼 쪽도 보이게 밝혔다
        Image.fromarray(to_bytes(np.concatenate([photo, shaded, gray(light), gray(shadow)]))).save(sys.argv[1])


if __name__ == "__main__":
    main()
