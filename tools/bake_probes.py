"""방 안의 위치마다 다른 간접광을 라이트 프로브로 미리 계산하고, 결과를 수치로 검증한다.

실행: .venv/Scripts/python tools/bake_probes.py
출력: public/probes/probes.bin, public/probes/probes.json, public/probes/patch.bin
준비: tools/bake_sun_patch.py를 먼저 실행해 둔다 (바닥의 햇빛 자국을 읽는다)

파노라마는 카메라 한 자리에서 본 빛이라, 그대로 쓰면 빛이 무한히 먼 곳에서 오는 것과 같아
방 어디서나 밝기가 같다. 그래서 방을 상자로 보고 파노라마를 벽, 바닥, 천장에 투영한다.
프로브에서 어느 방향을 보면 상자의 어느 점이 보이는지 찾고, 카메라에서 그 점을 향하는
방향으로 파노라마를 읽는다. 벽과 바닥이 모든 방향으로 같은 밝기를 낸다고 가정한다.

바닥의 햇빛 자국은 따로 다룬다. 그늘보다 12배쯤 밝아 주변을 비추는 조명과 같은데, 가구를 놓으면
그 가구가 햇빛을 막아 일부가 꺼지기 때문이다. 프로브는 자국을 그늘 밝기로 바꾼 방에서 구하고,
자국은 작은 조각으로 나눠 저장한다. 데모는 가구에 가려지지 않은 조각의 빛만 더한다.

저장하는 값은 SH(구면 조화 함수) L2의 방사휘도 계수 9개 x RGB다. 순서와 상수는 three.js
0.188의 SphericalHarmonics3와 같아서, getIrradianceAt()이나 lightprobes_pars_fragment의
L2 식에 그대로 넣으면 조도(π가 곱해진 값)가 나온다.

좌표는 config.ts의 rotationDeg로 돌린 월드(m)이고 바닥이 y = 0이다. 검증의 기준은 이 상자
모델을 직접 적분한 값이지, 실제 방에서 잰 빛이 아니다.
"""

import json
import math
import re
from pathlib import Path

import numpy as np
from PIL import Image

from bake_background import load_linear
from bake_sun_patch import BOUNDS, PATCH_OUTPUT, SHADE_LUMINANCE, SKY_IRRADIANCE, floor_color
from light_direction import HDR, ROTATION, rotate_y

ROOT = Path(__file__).resolve().parent.parent
CONFIG = ROOT / "src/config.ts"
OUTPUT = ROOT / "public/probes/probes.bin"
PATCH = ROOT / "public/probes/patch.bin"
METADATA = ROOT / "public/probes/probes.json"

# 카메라 높이에 대한 배수. 사진에서 창 쪽 벽이 천장과 만나는 높이는 3.15~3.19m, 천장 텍스를
# 600mm로 보고 구한 높이는 3.11~3.16m였다 (카메라 높이 1.47m일 때)
CEILING = 3.15 / 1.47
DIRECTIONS = 40000
SPACING = 0.5
WALL_MARGIN = 0.2
HEIGHTS = (0.05, 0.5, 1.0)
# 햇빛 자국을 나누는 조각의 한 변 (카메라 높이에 대한 배수)
PATCH_CELL = 0.035
# 검증에 쓰는 무작위 위치의 수
SAMPLES = 600

LUMINANCE = np.array([0.2126, 0.7152, 0.0722], dtype=np.float32)
AXES = {"위": (0, 1, 0), "아래": (0, -1, 0), "+x": (1, 0, 0), "-x": (-1, 0, 0), "+z": (0, 0, 1), "-z": (0, 0, -1)}


def read_config():
    """config.ts에서 카메라 높이, 회전, 바닥 범위를 읽는다."""
    text = CONFIG.read_text(encoding="utf-8")
    number = r"(-?[\d.]+)"
    height = re.search(rf"cameraHeight: {number}", text)
    rotation = re.search(rf"rotationDeg: {number}", text)
    areas = re.findall(rf"minX: {number}, maxX: {number}, minZ: {number}, maxZ: {number}", text)
    if not height or not rotation or len(areas) != 2:
        raise SystemExit("config.ts에서 방 치수를 읽지 못했습니다")
    if not math.isclose(math.radians(float(rotation[1])), ROTATION):
        raise SystemExit("config.ts의 rotationDeg가 light_direction.py의 ROTATION과 다릅니다")
    return float(height[1]), float(rotation[1]), np.array(areas, dtype=float)


def room_box(height, areas, ceiling):
    """방 상자의 두 모서리 (m). -z 쪽 벽은 두 구역으로 꺾여 있어 평균한 평면 하나로 본다."""
    low = np.array([areas[:, 0].min(), 0, areas[:, 2].mean()]) * height
    high = np.array([areas[:, 1].max(), ceiling, areas[:, 3].max()]) * height
    return low, high


def sphere_directions(count):
    """구면에 고르게 퍼진 방향 (피보나치 나선)."""
    i = np.arange(count) + 0.5
    y = 1 - 2 * i / count
    radius = np.sqrt(1 - y * y)
    angle = math.pi * (1 + math.sqrt(5)) * i
    return np.stack([radius * np.cos(angle), y, radius * np.sin(angle)], axis=-1)


def read_panorama(image, direction):
    """월드 방향으로 파노라마를 읽는다. 방향을 UV로 바꾸는 식은 three.js equirectUv()와 같다."""
    height, width = image.shape[:2]
    x, y, z = rotate_y(np.moveaxis(direction, -1, 0), -ROTATION)
    length = np.sqrt(x * x + y * y + z * z)
    u = (np.arctan2(z, x) / (2 * math.pi) + 0.5) * width - 0.5
    v = (0.5 - np.arcsin(np.clip(y / length, -1, 1)) / math.pi) * height - 0.5
    u0, v0 = np.floor(u).astype(int), np.floor(v).astype(int)
    fu, fv = (u - u0)[..., None], (v - v0)[..., None]

    def read(du, dv):
        return image[np.clip(v0 + dv, 0, height - 1), (u0 + du) % width]

    top = read(0, 0) * (1 - fu) + read(1, 0) * fu
    bottom = read(0, 1) * (1 - fu) + read(1, 1) * fu
    return top * (1 - fv) + bottom * fv


def radiance(image, box, camera, position, directions):
    """상자 안의 position에서 각 방향으로 보이는 빛."""
    low, high = box
    with np.errstate(divide="ignore"):
        distance = np.where(directions > 0, high - position, low - position) / directions
    hit = position + directions * distance.min(axis=-1, keepdims=True)
    return read_panorama(image, hit - camera)


def sh_basis(directions):
    x, y, z = np.moveaxis(directions, -1, 0)
    return np.stack(
        [
            np.full_like(x, 0.282095),
            0.488603 * y,
            0.488603 * z,
            0.488603 * x,
            1.092548 * x * y,
            1.092548 * y * z,
            0.315392 * (3 * z * z - 1),
            1.092548 * x * z,
            0.546274 * (x * x - y * y),
        ],
        axis=-1,
    )


# 코사인으로 가중해 반구를 적분할 때 각 차수에 곱해지는 값
COSINE_LOBE = np.array([math.pi] + [2 * math.pi / 3] * 3 + [math.pi / 4] * 5)


def sh_irradiance(coefficients, normals):
    """계수 (..., 9, 3)에서 법선마다의 조도 (..., 법선 수, 3)."""
    return np.maximum((sh_basis(normals) * COSINE_LOBE) @ coefficients, 0)


def bake(image, box, camera, positions, count=DIRECTIONS):
    """위치마다 방사휘도의 SH 계수 (위치 수, 9, 3)를 구한다."""
    directions = sphere_directions(count)
    weights = sh_basis(directions).T * (4 * math.pi / count)
    return np.stack([weights @ radiance(image, box, camera, p, directions) for p in positions])


class DirectIntegral:
    """SH를 거치지 않고 반구를 직접 적분한다. 검증의 기준이므로 프로브와 다른 방향들을 쓴다."""

    def __init__(self, normals, count=60000):
        self.directions = sphere_directions(count)
        self.weights = np.maximum(normals @ self.directions.T, 0) * (4 * math.pi / count)

    def __call__(self, image, box, camera, positions):
        return np.stack([self.weights @ radiance(image, box, camera, p, self.directions) for p in positions])


def panorama_irradiance(image, normals):
    """상자를 거치지 않고 원본의 모든 픽셀을 입체각으로 가중해 더한 조도."""
    height, width = image.shape[:2]
    longitude = ((np.arange(width) + 0.5) / width - 0.5) * 2 * math.pi
    latitude = (0.5 - (np.arange(height) + 0.5) / height) * math.pi
    lon, lat = np.meshgrid(longitude, latitude)
    local = (np.cos(lat) * np.cos(lon), np.sin(lat), np.cos(lat) * np.sin(lon))
    directions = np.stack(rotate_y(local, ROTATION), axis=-1).reshape(-1, 3)
    solid_angle = (np.cos(lat) * (2 * math.pi / width) * (math.pi / height)).reshape(-1, 1)
    light = image.reshape(-1, 3) * solid_angle
    return np.stack([np.maximum(directions @ n, 0) @ light for n in normals])


def split_sun_patch(image):
    """바닥의 햇빛 자국을 그늘 밝기로 바꾼 파노라마와, 거기서 뺀 빛을 돌려준다."""
    height, width = image.shape[:2]
    x, y = np.meshgrid((np.arange(width) + 0.5) / width, (np.arange(height) + 0.5) / height)
    longitude, latitude = (x - 0.5) * 2 * math.pi, (0.5 - y) * math.pi
    local = (np.cos(latitude) * np.cos(longitude), np.sin(latitude), np.cos(latitude) * np.sin(longitude))
    dx, dy, dz = rotate_y(local, ROTATION)
    down = np.maximum(-dy, 1e-6)
    sunlit = np.asarray(Image.open(PATCH_OUTPUT).convert("RGB"), dtype=np.float32)[..., 1] / 255
    rows, columns = sunlit.shape
    column = np.floor((dx / down - BOUNDS["minX"]) / (BOUNDS["maxX"] - BOUNDS["minX"]) * columns)
    row = np.floor((dz / down - BOUNDS["minZ"]) / (BOUNDS["maxZ"] - BOUNDS["minZ"]) * rows)
    inside = (dy < 0) & (column >= 0) & (column < columns) & (row >= 0) & (row < rows)
    amount = np.zeros((height, width), dtype=np.float32)
    amount[inside] = sunlit[row[inside].astype(int), column[inside].astype(int)]
    shade = np.minimum(SHADE_LUMINANCE / np.maximum(image @ LUMINANCE, 1e-6), 1)
    extra = image * (amount * (1 - shade))[..., None]
    return image - extra, extra


def patch_cells(extra, height):
    """햇빛 자국의 조각마다 x, z (m)와, 햇빛 때문에 더 밝은 만큼의 빛 x 넓이 (RGB)."""
    columns = round((BOUNDS["maxX"] - BOUNDS["minX"]) / PATCH_CELL)
    rows = round((BOUNDS["maxZ"] - BOUNDS["minZ"]) / PATCH_CELL)
    x, z = np.meshgrid(
        BOUNDS["minX"] + (np.arange(columns) + 0.5) * PATCH_CELL,
        BOUNDS["minZ"] + (np.arange(rows) + 0.5) * PATCH_CELL,
    )
    offsets = ((np.arange(4) + 0.5) / 4 - 0.5) * PATCH_CELL
    light = np.mean([floor_color(extra, x + a, z + b) for a in offsets for b in offsets], axis=0)
    # 줄을 맞춰 두면 가구의 모서리가 한 줄을 한꺼번에 가려 밝기가 튄다
    jitter = np.random.default_rng(0).uniform(-0.5, 0.5, (2, *x.shape)) * PATCH_CELL
    position = np.stack([x + jitter[0], z + jitter[1]], axis=-1) * height
    cells = np.concatenate([position, light * (PATCH_CELL * height) ** 2], axis=-1).reshape(-1, 5)
    return cells[light.reshape(-1, 3) @ LUMINANCE > 0.02]


def patch_coefficients(cells, positions):
    """조각들이 각 위치로 보내는 빛의 SH 계수. 가구에 가려진 조각이 없을 때의 값이다."""
    result = []
    for position in positions:
        offset = np.stack([cells[:, 0], np.zeros(len(cells)), cells[:, 1]], axis=-1) - position
        distance = np.linalg.norm(offset, axis=-1)
        # 바닥 조각이 차지하는 입체각은 넓이 x cos / 거리^2이고 cos는 높이 / 거리다
        light = cells[:, 2:] * (position[1] / distance**3)[:, None]
        result.append(sh_basis(offset / distance[:, None]).T @ light)
    return np.stack(result)


def probe_axes(box, spacing):
    """x, y, z축마다 프로브가 놓이는 좌표. 벽에서 WALL_MARGIN만큼 띄운다."""
    low, high = box

    def spread(a, b):
        return np.linspace(a, b, round((b - a) / spacing) + 1)

    return [
        spread(low[0] + WALL_MARGIN, high[0] - WALL_MARGIN),
        np.array(HEIGHTS),
        spread(low[2] + WALL_MARGIN, high[2] - WALL_MARGIN),
    ]


def grid_positions(axes):
    """x가 가장 빨리, 그다음 y, z 순서로 바뀐다."""
    z, y, x = np.meshgrid(axes[2], axes[1], axes[0], indexing="ij")
    return np.stack([x, y, z], axis=-1).reshape(-1, 3)


def interpolate(axes, coefficients, positions):
    """둘러싼 프로브 8개를 거리에 따라 섞는다."""
    nx, ny, nz = (len(a) for a in axes)
    grid = coefficients.reshape(nz, ny, nx, 9, 3)
    result = 0
    cells = []
    for axis, values in zip(axes, positions.T):
        index = np.clip(np.searchsorted(axis, values) - 1, 0, len(axis) - 2)
        fraction = np.clip((values - axis[index]) / (axis[index + 1] - axis[index]), 0, 1)
        cells.append(((index, 1 - fraction), (index + 1, fraction)))
    for ix, wx in cells[0]:
        for iy, wy in cells[1]:
            for iz, wz in cells[2]:
                result = result + (wx * wy * wz)[:, None, None] * grid[iz, iy, ix]
    return result


def relative_rmse(value, reference):
    """휘도의 RMSE를 기준의 평균으로 나눈 값."""
    value, reference = value @ LUMINANCE, reference @ LUMINANCE
    return math.sqrt(np.mean((value - reference) ** 2)) / reference.mean()


def main():
    height, rotation, areas = read_config()
    camera = np.array([0, height, 0])
    box = room_box(height, areas, CEILING)
    image = load_linear(HDR)

    shaded, extra = split_sun_patch(image)

    axes = probe_axes(box, SPACING)
    coefficients = bake(shaded, box, camera, grid_positions(axes))
    stored = coefficients.astype("<f2")
    cells = patch_cells(extra, height).astype("<f2")
    OUTPUT.parent.mkdir(parents=True, exist_ok=True)
    OUTPUT.write_bytes(stored.tobytes())
    PATCH.write_bytes(cells.tobytes())
    metadata = {
        "cameraHeight": height,
        "rotationDeg": rotation,
        "roomMin": [round(float(v), 4) for v in box[0]],
        "roomMax": [round(float(v), 4) for v in box[1]],
        "x": [round(float(v), 4) for v in axes[0]],
        "y": [round(float(v), 4) for v in axes[1]],
        "z": [round(float(v), 4) for v in axes[2]],
        # 카메라 자리의 계수. 데모의 디버그에서 IBL과 같은지 비교하는 데 쓴다
        "camera": [round(float(v), 4) for v in bake(image, box, camera, [camera]).ravel()],
        "format": "float16 little-endian, [z][y][x][SH 9][RGB]",
        "patchFormat": "float16 little-endian, [cell][x, z, RGB radiance * area]",
        "coefficients": "radiance SH L2, world space, three.js SphericalHarmonics3 order",
    }
    METADATA.write_text(json.dumps(metadata, indent=2) + "\n", encoding="utf-8", newline="\n")
    size = " x ".join(f"{b - a:.2f}" for a, b in zip(*box))
    print(f"방 상자 {size}m (x, y, z), 프로브 {' x '.join(str(len(a)) for a in axes)}개")
    print(f"{OUTPUT.relative_to(ROOT)}: {OUTPUT.stat().st_size / 1000:.1f}KB, 계수 최댓값 {np.abs(coefficients).max():.2f}")
    print(f"{PATCH.relative_to(ROOT)}: {PATCH.stat().st_size / 1000:.1f}KB, 자국 조각 {len(cells)}개")

    # 이 아래는 검증. 저장한 float16 값을 다시 읽어 쓴다
    stored, cells = stored.astype(np.float64), cells.astype(np.float64)

    def with_patch(grid_axes, grid, points):
        return sh_irradiance(interpolate(grid_axes, grid, points) + patch_coefficients(cells, points), normals)

    print("\n1. 카메라 위치의 조도/π (휘도)")
    normals = np.array(list(AXES.values()), dtype=float)
    original = panorama_irradiance(image, normals) @ LUMINANCE / math.pi
    projected = DirectIntegral(normals)(image, box, camera, [camera])[0] @ LUMINANCE / math.pi
    restored = sh_irradiance(bake(image, box, camera, [camera]), normals)[0] @ LUMINANCE / math.pi
    split = bake(shaded, box, camera, [camera]) + patch_coefficients(cells, [camera])
    split = sh_irradiance(split, normals)[0] @ LUMINANCE / math.pi
    print("  방향   원본 적분   상자 투영   SH 복원   SH (자국을 나눔)")
    for name, a, b, c, d in zip(AXES, original, projected, restored, split):
        print(f"  {name:<4}  {a:9.4f}  {b:9.4f}  {c:9.4f}  {d:9.4f}")
    print(f"  위를 보는 면의 조도 {original[0] * math.pi:.3f} (bake_sun_patch.py는 {SKY_IRRADIANCE})")

    random = np.random.default_rng(0)
    samples = random.uniform([a[0] for a in axes], [a[-1] for a in axes], (SAMPLES, 3))
    normals = sphere_directions(100)
    integrate = DirectIntegral(normals)
    reference = integrate(image, box, camera, samples)
    few = samples[:60]

    print("\n2. SH 근사와 방향 수 (무작위 위치 60곳, 상대 RMSE)")
    exact = sh_irradiance(bake(image, box, camera, few), normals)
    doubled = sh_irradiance(bake(image, box, camera, few, 2 * DIRECTIONS), normals)
    print(f"  SH 복원과 직접 적분의 차이        {relative_rmse(exact, reference[:60]):.2%}")
    print(f"  방향을 {DIRECTIONS}개에서 두 배로 늘릴 때   {relative_rmse(exact, doubled):.2%}")

    # 햇빛 자국 바로 위의 몇 곳이 RMSE를 좌우해 60곳으로는 뽑는 위치에 따라 값이 흔들린다.
    # 그래서 위치를 늘리고, 위치마다 구한 상대 RMSE의 중앙값과 높이별 값을 함께 본다
    print(f"\n3. 위치에 따른 차이 (무작위 위치 {SAMPLES}곳, 직접 적분 대비 상대 RMSE)")
    fixed = np.broadcast_to(integrate(image, box, camera, [camera]), reference.shape)
    wide_axes = probe_axes(box, 2 * SPACING)
    wide = bake(shaded, box, camera, grid_positions(wide_axes))
    whole_grid = bake(image, box, camera, grid_positions(axes))
    rows = {
        "A 위치와 무관한 IBL": fixed,
        f"B 프로브 + 자국 조각, 간격 {SPACING}m": with_patch(axes, stored, samples),
        f"B 프로브 + 자국 조각, 간격 {2 * SPACING}m": with_patch(wide_axes, wide, samples),
        f"(참고) 자국을 나누지 않은 프로브, 간격 {SPACING}m": sh_irradiance(interpolate(axes, whole_grid, samples), normals),
    }
    y = samples[:, 1]
    bands = [np.ones(SAMPLES, bool), y < 0.25, (y >= 0.25) & (y < 0.5), y >= 0.5]
    print("  전체 | 위치별 중앙값 | 높이 0.25m 아래 | 0.25~0.5m | 0.5m 위")
    for name, value in rows.items():
        median = np.median([relative_rmse(v, r) for v, r in zip(value, reference)])
        whole, *parts = (relative_rmse(value[band], reference[band]) for band in bands)
        print(f"  {whole:.1%} | {median:.1%} | " + " | ".join(f"{part:.1%}" for part in parts) + f"  {name}")

    print("\n4. 천장 높이를 바꿀 때 (무작위 위치 60곳, 상대 RMSE)")
    for offset in (-0.3, 0.3):
        other = room_box(height, areas, CEILING + offset / height)
        moved = integrate(image, other, camera, few)
        ratio = (moved @ LUMINANCE).mean() / (reference[:60] @ LUMINANCE).mean() - 1
        print(f"  {offset:+.1f}m  {relative_rmse(moved, reference[:60]):.1%} (평균 밝기 {ratio:+.1%})")


if __name__ == "__main__":
    main()
