"""배경용 4K HDR 파노라마를 톤매핑까지 마친 JPG로 굽는다.

준비: python -m venv .venv
      .venv/Scripts/python -m pip install numpy pillow
실행: .venv/Scripts/python tools/bake_background.py

원본은 커서(25MB) 저장소에 넣지 않는다. SOURCE_URL에서 받아 SOURCE에 두면 된다.

배경은 화면에 보이기만 하면 되므로 밝기 범위가 넓을 필요가 없다. three.js가 화면에
그릴 때 하던 톤매핑과 sRGB 변환을 여기서 미리 한다. 그래서 src/sky.ts는 톤매핑을
다시 적용하지 않는다. 조명에는 1K HDR을 그대로 쓴다.
"""

import hashlib
import io
import sys
from pathlib import Path

import numpy as np
from PIL import Image

from light_direction import read_hdr

ROOT = Path(__file__).resolve().parent.parent
SOURCE_URL = "https://dl.polyhaven.org/file/ph-assets/HDRIs/hdr/4k/brown_photostudio_04_4k.hdr"
SOURCE_MD5 = "c183ed09d3bcd3ac262e9bb752c31c65"
SOURCE = ROOT / "tools/source/brown_photostudio_04_4k.hdr"
OUTPUT = ROOT / "public/background/brown_photostudio_04_4k.jpg"

# main.ts의 renderer.toneMappingExposure와 같아야 한다
EXPOSURE = 1.0
QUALITY = 90


def load_linear(path):
    """HDR을 선형 RGB (높이, 너비, 3)로 읽는다. 배율은 three.js HDRLoader와 같다."""
    width, height, rows = read_hdr(path)
    rgbe = np.frombuffer(b"".join(bytes(c) for row in rows for c in row), dtype=np.uint8)
    rgbe = rgbe.reshape(height, 4, width).transpose(0, 2, 1)
    scale = np.exp2(rgbe[..., 3:].astype(np.float32) - 128) / 255
    return rgbe[..., :3].astype(np.float32) * scale


def neutral_tone_mapping(color):
    """three.js 0.188 tonemapping_pars_fragment의 NeutralToneMapping()."""
    start_compression = 0.8 - 0.04
    desaturation = 0.15

    color = color * EXPOSURE
    x = color.min(axis=-1, keepdims=True)
    offset = np.where(x < 0.08, x - 6.25 * x * x, 0.04)
    color = color - offset

    peak = color.max(axis=-1, keepdims=True)
    d = 1 - start_compression
    # 압축하지 않는 픽셀은 아래에서 쓰지 않는다. 0으로 나누는 것만 막는다
    high = np.maximum(peak, start_compression)
    new_peak = 1 - d * d / (high + d - start_compression)
    g = 1 - 1 / (desaturation * (high - new_peak) + 1)
    compressed = color * new_peak / high
    compressed = compressed + (new_peak - compressed) * g
    return np.where(peak < start_compression, color, compressed)


def srgb_transfer(color):
    """three.js colorspace_pars_fragment의 sRGBTransferOETF()."""
    color = np.clip(color, 0, 1)
    return np.where(color <= 0.0031308, color * 12.92, 1.055 * color**0.41666 - 0.055)


def main():
    if not SOURCE.exists():
        sys.exit(f"원본이 없습니다. 아래 주소에서 받아 {SOURCE}에 두세요.\n{SOURCE_URL}")
    if hashlib.md5(SOURCE.read_bytes()).hexdigest() != SOURCE_MD5:
        sys.exit(f"원본 파일이 다릅니다 (MD5 불일치): {SOURCE}")

    encoded = srgb_transfer(neutral_tone_mapping(load_linear(SOURCE)))
    pixels = np.round(encoded * 255).astype(np.uint8)

    buffer = io.BytesIO()
    Image.fromarray(pixels).save(buffer, "JPEG", quality=QUALITY, optimize=True, progressive=True)
    OUTPUT.parent.mkdir(parents=True, exist_ok=True)
    OUTPUT.write_bytes(buffer.getvalue())

    decoded = np.asarray(Image.open(OUTPUT).convert("RGB"), dtype=np.float32)
    error = decoded - pixels
    psnr = 10 * np.log10(255**2 / np.mean(error**2))
    print(f"{OUTPUT.relative_to(ROOT)}: {pixels.shape[1]}x{pixels.shape[0]}, "
          f"{OUTPUT.stat().st_size / 1e6:.2f}MB, 압축 전 대비 PSNR {psnr:.1f}dB")


if __name__ == "__main__":
    main()
