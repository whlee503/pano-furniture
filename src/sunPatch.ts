import { DataTexture, ShaderChunk, Vector2, Vector3, type MeshStandardMaterial, type Texture } from 'three'
import { patchMaterial, replaceOnce } from './patchMaterial'
import bounds from './sunPatch.json'

const size = new Vector2(bounds.maxX - bounds.minX, bounds.maxZ - bounds.minZ)

/** 불러오기 전에는 햇빛이 없다 */
const empty = new DataTexture(new Uint8Array(4), 1, 1)
empty.needsUpdate = true

/** 햇빛 자국을 읽는 셰이더가 함께 쓰는 값. 값은 sunlight.ts가 정한다. */
export const sunPatchUniforms = {
  /** R은 햇빛의 양, G는 바닥 그림자를 그리는 정도 (tools/bake_sun_patch.py) */
  sunPatchMap: { value: empty as Texture },
  /** 가구가 햇빛을 가렸을 때의 바닥 */
  shadedFloorMap: { value: empty as Texture },
  /** 월드의 (x, z)를 텍스처 좌표로 바꾼다 */
  sunPatchScale: { value: new Vector2() },
  sunPatchOffset: { value: new Vector2(-bounds.minX / size.x, -bounds.minZ / size.y) },
  /** 해를 향하는 단위 벡터 (월드) */
  sunPatchDirection: { value: new Vector3(0, 1, 0) },
}

/** 자국은 카메라 높이에 대한 배수로 적혀 있어 높이가 바뀌면 함께 커진다. */
export function scaleSunPatch(cameraHeight: number) {
  sunPatchUniforms.sunPatchScale.value.set(1, 1).divide(size).divideScalar(cameraHeight)
}

export const sunPatchGlsl = /* glsl */ `
  uniform sampler2D sunPatchMap;
  uniform vec2 sunPatchScale;
  uniform vec2 sunPatchOffset;
  uniform vec3 sunPatchDirection;
  // 햇빛은 평행하다. 이 점을 지난 햇빛이 바닥에 닿는 곳이 자국 안이면 이 점도 햇빛을 받는다.
  // 텍스처의 테두리가 0이라 범위 밖에서는 햇빛이 없다
  vec2 sunPatchUv(vec3 world) {
    vec3 landing = world - sunPatchDirection * (world.y / sunPatchDirection.y);
    return landing.xz * sunPatchScale + sunPatchOffset;
  }
`

/** 햇빛의 직접광을 자국 안에서만 받게 한다. 환경광은 그대로 둔다. */
export function limitSunlight(material: MeshStandardMaterial) {
  patchMaterial(material, 'sunPatch', (shader) => {
    Object.assign(shader.uniforms, sunPatchUniforms)
    const getLight = 'getDirectionalLightInfo( directionalLight, directLight );'
    let lights = replaceOnce(
      ShaderChunk.lights_fragment_begin,
      getLight,
      `${getLight}
      // 뷰 공간의 위치를 월드로 되돌린다
      vec3 worldPoint = ((vec4(geometryPosition, 1.0) - viewMatrix[3]) * viewMatrix).xyz;
      directLight.color *= texture2D(sunPatchMap, sunPatchUv(worldPoint)).r;
      // 햇빛이 없으면 그림자맵 읽기와 아래의 반사 계산을 건너뛴다
      directLight.visible = any(greaterThan(directLight.color, vec3(0.0)));`,
    )
    // 같은 호출이 점광원과 집중광에도 있으므로 방향광의 것만 바꾼다
    const start = lights.indexOf(getLight)
    const reflect = 'RE_Direct( directLight,'
    lights = lights.slice(0, start) + replaceOnce(lights.slice(start), reflect, `if (directLight.visible) ${reflect}`)
    shader.fragmentShader = replaceOnce(shader.fragmentShader, '#include <lights_fragment_begin>', lights)
    shader.fragmentShader = replaceOnce(shader.fragmentShader, '#include <common>', `#include <common>\n${sunPatchGlsl}`)
  })
}
