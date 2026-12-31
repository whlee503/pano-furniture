import { Color, type MeshStandardMaterial } from 'three'
import { wood } from './config'
import { patchMaterial, replaceOnce } from './patchMaterial'

/** 나뭇결의 값. 디버그나 후보 비교에서 바꾸면 바로 반영된다. */
export const woodUniforms = {
  woodDark: { value: new Color() },
  woodBoardWidth: { value: 0 },
  woodRingSpacing: { value: 0 },
  woodGrain: { value: 0 },
  woodBoardTone: { value: 0 },
}

/** config의 값을 반영한다. 색은 sRGB로 적고 Color가 선형으로 바꾼다. */
export function updateWood() {
  woodUniforms.woodDark.value.set(wood.dark)
  woodUniforms.woodBoardWidth.value = wood.boardWidth
  woodUniforms.woodRingSpacing.value = wood.ringSpacing
  woodUniforms.woodGrain.value = wood.grain
  woodUniforms.woodBoardTone.value = wood.boardTone
}

/**
 * p는 물체 기준 좌표(m), 결은 x축 방향. 판재마다 통나무의 다른 자리에서 켠 것으로 보고
 * 나이테를 3차원으로 만든다. 그래서 윗면과 옆면의 무늬가 저절로 이어지고, 치수를 바꾸면
 * 무늬가 늘어나지 않고 잘리는 자리만 달라진다.
 */
const woodGlsl = /* glsl */ `
  varying vec3 vWoodPosition;
  uniform vec3 woodDark;
  uniform float woodBoardWidth;
  uniform float woodRingSpacing;
  uniform float woodGrain;
  uniform float woodBoardTone;

  // 정수 해시(pcg3d). sin()을 쓰는 해시는 GPU마다 값이 달라 무늬가 바뀐다
  vec3 woodHash(ivec3 cell) {
    uvec3 v = uvec3(cell) * 1664525u + 1013904223u;
    v.x += v.y * v.z; v.y += v.z * v.x; v.z += v.x * v.y;
    v ^= v >> 16u;
    v.x += v.y * v.z; v.y += v.z * v.x; v.z += v.x * v.y;
    return vec3(v >> 8u) / 16777215.0;
  }

  // 격자점의 난수를 부드럽게 이은 값, 0~1
  float woodNoise(vec3 p) {
    ivec3 i = ivec3(floor(p));
    vec3 f = fract(p);
    f = f * f * (3.0 - 2.0 * f);
    vec4 near = vec4(woodHash(i).x, woodHash(i + ivec3(1, 0, 0)).x, woodHash(i + ivec3(0, 1, 0)).x, woodHash(i + ivec3(1, 1, 0)).x);
    vec4 far = vec4(woodHash(i + ivec3(0, 0, 1)).x, woodHash(i + ivec3(1, 0, 1)).x, woodHash(i + ivec3(0, 1, 1)).x, woodHash(i + ivec3(1, 1, 1)).x);
    vec4 z = mix(near, far, f.z);
    vec2 y = mix(z.xy, z.zw, f.y);
    return mix(y.x, y.y, f.x);
  }

  // 무늬 한 주기에 비해 픽셀이 크면 0이 된다. 그 무늬는 평균값으로 바뀐다
  float woodVisible(float pixel, float period) {
    return 1.0 - smoothstep(0.25, 0.7, pixel / period);
  }

  // 한 점의 무늬. across는 이 점이 대표하는 폭(m)으로, 그보다 가는 무늬는 평균값으로 바꾼다.
  // x는 진한 정도 0~1, y는 판재의 밝기, z는 판재 사이 틈
  vec3 woodAt(vec3 p, float across) {
    float board = floor(p.z / woodBoardWidth + 0.5);
    vec3 random = woodHash(ivec3(int(board), 7, 3));
    float fromSeam = (0.5 - abs(p.z / woodBoardWidth - board)) * woodBoardWidth;

    // 판재마다 잡음의 다른 자리를 읽는다
    vec3 q = p + vec3(random.x * 40.0, random.y * 10.0, random.z * 10.0);
    // 통나무의 중심은 판재 아래 어딘가를 지나고, 길이를 따라 조금씩 휜다
    vec2 pith = vec2(-0.02 - 0.05 * random.x, (random.y - 0.5) * woodBoardWidth);
    pith += (vec2(woodNoise(q * vec3(2.0, 1.0, 1.0)), woodNoise(q.zxy * vec3(1.0, 2.0, 1.0) + 17.0)) - 0.5) * vec2(0.05, 0.035);
    float radius = length(vec2(p.y, p.z - board * woodBoardWidth) - pith);
    radius += (woodNoise(q * vec3(7.0, 45.0, 45.0)) - 0.5) * 0.006;

    // 나이테: 안쪽부터 천천히 진해졌다가 끝에서 빠르게 밝아진다
    float ring = radius / woodRingSpacing;
    float phase = fract(ring);
    float late = smoothstep(0.15, 0.85, phase) * (1.0 - smoothstep(0.88, 1.0, phase));
    late *= 0.5 + woodNoise(vec3(floor(ring) * 3.7 + random.z * 50.0, q.x * 1.5, 0.5));
    late = mix(0.43, late, woodVisible(across, woodRingSpacing));

    // 결을 따라 길게 늘어난 섬유(굵기 약 6mm와 2mm)와, 넓게 번진 얼룩
    float coarse = mix(0.5, woodNoise(q * vec3(5.0, 170.0, 170.0)), woodVisible(across, 0.012));
    float fine = mix(0.5, woodNoise(q * vec3(14.0, 520.0, 520.0)), woodVisible(across, 0.004));
    float stain = woodNoise(q * vec3(2.5, 22.0, 22.0));
    // 섬유가 진한 띠를 끊어 매끈한 줄무늬로 보이지 않게 한다
    late *= 0.45 + 1.1 * coarse;
    float dark = 0.36 * late + 0.28 * (coarse - 0.5) + 0.3 * (fine - 0.5) + 0.35 * (stain - 0.5) + 0.16;

    // 틈은 폭 0.8mm. 픽셀이 더 크면 덮는 비율만큼 연해진다
    float width = 0.0008;
    float seam = clamp((width * 0.5 - fromSeam) / max(across, 1e-5) + 0.5, 0.0, 1.0) * min(1.0, width / max(across, 1e-5));
    return vec3(clamp(dark * woodGrain, 0.0, 1.0), 1.0 + (random.z - 0.5) * 2.0 * woodBoardTone, seam);
  }

  // 픽셀이 덮는 범위를 여러 번 읽어 평균한다. 결을 가로로 비스듬히 보면 픽셀 하나가 결을 여러 개
  // 덮는데, 그때 무늬를 통째로 지우면 실제보다 훨씬 흐려진다. 가까이서는 한두 번만 읽는다
  vec3 getWood(vec3 p) {
    // 판재가 바뀌는 곳에서도 이어지는 p로만 미분한다
    vec3 dx = dFdx(p);
    vec3 dy = dFdy(p);
    float across = max(length(vec2(dx.y, dy.y)), length(vec2(dx.z, dy.z)));
    int count = int(clamp(ceil(across / 0.0012), 1.0, 8.0));
    vec3 sum = vec3(0.0);
    for (int i = 0; i < count; i++) {
      // 황금비로 흩어, 결이 화면의 어느 방향이든 표본이 고르게 놓이게 한다
      vec2 offset = vec2((float(i) + 0.5) / float(count), fract(float(i) * 0.618034 + 0.5)) - 0.5;
      sum += woodAt(p + dx * offset.x + dy * offset.y, across / float(count));
    }
    return sum / float(count);
  }
`

/** 머티리얼의 단색을 나뭇결로 바꾼다. material.color는 결 사이의 밝은 색이 된다. */
export function useWood(material: MeshStandardMaterial) {
  updateWood()
  patchMaterial(material, 'wood', (shader) => {
    Object.assign(shader.uniforms, woodUniforms)
    shader.vertexShader = replaceOnce(
      shader.vertexShader,
      '#include <common>',
      '#include <common>\nvarying vec3 vWoodPosition;',
    )
    shader.vertexShader = replaceOnce(
      shader.vertexShader,
      '#include <begin_vertex>',
      '#include <begin_vertex>\nvWoodPosition = position;',
    )
    shader.fragmentShader = replaceOnce(shader.fragmentShader, '#include <common>', `#include <common>\n${woodGlsl}`)
    shader.fragmentShader = replaceOnce(
      shader.fragmentShader,
      '#include <color_fragment>',
      `#include <color_fragment>
      vec3 wood = getWood(vWoodPosition);
      diffuseColor.rgb = mix(diffuseColor.rgb, woodDark, wood.x) * wood.y * (1.0 - 0.6 * wood.z);`,
    )
    // 진한 결은 조금 더 거칠다
    shader.fragmentShader = replaceOnce(
      shader.fragmentShader,
      '#include <roughnessmap_fragment>',
      '#include <roughnessmap_fragment>\nroughnessFactor = clamp(roughnessFactor + 0.16 * (wood.x - 0.3) + 0.2 * wood.z, 0.0, 1.0);',
    )
  })
}
