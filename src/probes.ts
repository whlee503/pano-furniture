import { DataUtils, FileLoader, Ray, ShaderChunk, Vector3, type MeshStandardMaterial } from 'three'
import { room } from './config'
import type { Furniture } from './furniture'
import { patchMaterial, replaceOnce } from './patchMaterial'

/** SH(구면 조화 함수) L2의 계수 개수. 계수마다 RGB가 하나씩이라 Vector3로 다룬다 */
const COEFFICIENTS = 9
const VALUES_PER_PROBE = COEFFICIENTS * 3
/** 햇빛 자국 조각 하나의 값: x, z, 그리고 (밝기 x 넓이)의 RGB */
const VALUES_PER_CELL = 5

export const createCoefficients = () => Array.from({ length: COEFFICIENTS }, () => new Vector3())

/** probes.json의 내용 (tools/bake_probes.py) */
interface Metadata {
  cameraHeight: number
  rotationDeg: number
  x: number[]
  y: number[]
  z: number[]
  camera: number[]
}

/** 축에서 value를 둘러싼 두 프로브의 번호와 가중치. 범위 밖이면 가장 가까운 프로브만 쓴다. */
function surrounding(axis: number[], value: number) {
  let index = 0
  while (index < axis.length - 2 && value > axis[index + 1]) index++
  const t = (value - axis[index]) / (axis[index + 1] - axis[index])
  const weight = Math.min(Math.max(t, 0), 1)
  return [
    [index, 1 - weight],
    [index + 1, weight],
  ]
}

const toFloats = (data: ArrayBuffer) => Float32Array.from(new Uint16Array(data), DataUtils.fromHalfFloat)

/**
 * 방 안에 격자로 놓은 라이트 프로브. 프로브마다 그 자리에 들어오는 빛을 SH 계수로 담고 있다.
 *
 * 바닥의 햇빛 자국에서 올라오는 빛은 프로브에 없고 조각으로 나눠 따로 더한다. 가구가 햇빛을
 * 막으면 자국의 그 부분이 꺼지기 때문이다.
 */
export class ProbeGrid {
  readonly axes: [number[], number[], number[]]
  /** 카메라 자리의 계수. 여기서는 위치별 간접광이 IBL과 같아야 한다 */
  readonly camera: Vector3[]
  private readonly values: Float32Array
  private readonly patch: Float32Array
  /** 조각마다 가구에 가려졌으면 1 */
  private readonly blocked: Uint8Array
  private state = ''

  constructor(metadata: Metadata, data: ArrayBuffer, patch: ArrayBuffer) {
    const { x, y, z, camera } = metadata
    this.axes = [x, y, z]
    this.camera = createCoefficients().map((target, index) => target.fromArray(camera, index * 3))
    this.values = toFloats(data)
    this.patch = toFloats(patch)
    this.blocked = new Uint8Array(this.patch.length / VALUES_PER_CELL)
    if (this.values.length !== x.length * y.length * z.length * VALUES_PER_PROBE) {
      throw new Error('프로브 파일의 크기가 메타데이터와 다릅니다')
    }
    for (const key of ['cameraHeight', 'rotationDeg'] as const) {
      if (metadata[key] !== room[key]) {
        console.warn(
          `프로브는 ${key} ${metadata[key]}로 계산했지만 config.ts는 ${room[key]}입니다. tools/bake_probes.py를 다시 실행하세요`,
        )
      }
    }
  }

  static async load(base: string) {
    const [metadata, data, patch] = await Promise.all([
      new FileLoader().setResponseType('json').loadAsync(`${base}probes.json`),
      new FileLoader().setResponseType('arraybuffer').loadAsync(`${base}probes.bin`),
      new FileLoader().setResponseType('arraybuffer').loadAsync(`${base}patch.bin`),
    ])
    return new ProbeGrid(metadata as unknown as Metadata, data as ArrayBuffer, patch as ArrayBuffer)
  }

  /** 가구마다 받는 간접광을 다시 구한다. 옮기거나 돌리거나 치수를 바꿨을 때만 계산한다. */
  update(items: Furniture[], sunDirection: Vector3) {
    const state = JSON.stringify([sunDirection, items.map((item) => [item.placement, item.occluders])])
    if (state === this.state) return
    this.state = state
    this.castShadows(items, sunDirection)
    for (const item of items) this.sample(item.getCenter(new Vector3()), item.indirect)
  }

  /** 자국의 조각마다 해 쪽으로 선을 그어 가구에 막히는지 본다. */
  private castShadows(items: Furniture[], sunDirection: Vector3) {
    this.blocked.fill(0)
    const ray = new Ray()
    const hit = new Vector3()
    const up = new Vector3(0, 1, 0)
    for (const { position, rotation, occluders } of items) {
      // 상자는 가구 기준이므로 선을 가구의 좌표로 옮긴다
      ray.direction.copy(sunDirection).applyAxisAngle(up, -rotation.y)
      for (let cell = 0; cell < this.blocked.length; cell++) {
        if (this.blocked[cell]) continue
        const at = cell * VALUES_PER_CELL
        ray.origin.set(this.patch[at] - position.x, 0, this.patch[at + 1] - position.z).applyAxisAngle(up, -rotation.y)
        if (occluders.some((box) => ray.intersectBox(box, hit))) this.blocked[cell] = 1
      }
    }
  }

  /** 그 자리에 들어오는 빛의 계수. 둘러싼 프로브 8개를 섞고 햇빛 자국의 빛을 더한다. */
  sample(position: Vector3, target: Vector3[], withFurniture = true) {
    const [xs, ys, zs] = this.axes
    for (const coefficient of target) coefficient.set(0, 0, 0)
    for (const [iz, wz] of surrounding(zs, position.z)) {
      for (const [iy, wy] of surrounding(ys, position.y)) {
        for (const [ix, wx] of surrounding(xs, position.x)) {
          const weight = wx * wy * wz
          const start = ((iz * ys.length + iy) * xs.length + ix) * VALUES_PER_PROBE
          target.forEach((coefficient, index) => {
            const at = start + index * 3
            coefficient.x += weight * this.values[at]
            coefficient.y += weight * this.values[at + 1]
            coefficient.z += weight * this.values[at + 2]
          })
        }
      }
    }
    this.addPatch(position, target, withFurniture)
  }

  private addPatch({ x, y, z }: Vector3, target: Vector3[], withFurniture: boolean) {
    const { patch, blocked } = this
    for (let cell = 0; cell < blocked.length; cell++) {
      if (withFurniture && blocked[cell]) continue
      const at = cell * VALUES_PER_CELL
      const dx = patch[at] - x
      const dz = patch[at + 1] - z
      const distance = Math.hypot(dx, y, dz)
      const nx = dx / distance
      const ny = -y / distance
      const nz = dz / distance
      // 조각이 차지하는 입체각은 넓이 x cos / 거리^2이고 cos는 높이 / 거리다
      const scale = y / distance ** 3
      // SphericalHarmonics3.getBasisAt()과 같은 순서와 상수
      const basis = [
        0.282095,
        0.488603 * ny,
        0.488603 * nz,
        0.488603 * nx,
        1.092548 * nx * ny,
        1.092548 * ny * nz,
        0.315392 * (3 * nz * nz - 1),
        1.092548 * nx * nz,
        0.546274 * (nx * nx - ny * ny),
      ]
      for (let index = 0; index < COEFFICIENTS; index++) {
        const weight = basis[index] * scale
        target[index].x += weight * patch[at + 2]
        target[index].y += weight * patch[at + 3]
        target[index].z += weight * patch[at + 4]
      }
    }
  }
}

/** 끄면 확산광을 원래의 IBL에서 읽는다. 모든 머티리얼이 함께 쓴다. */
export const probeEnabled = { value: false }

/** 조도(π가 곱해진 값)를 돌려준다. 식은 three.js SphericalHarmonics3.getIrradianceAt()과 같다. */
export const probeGlsl = /* glsl */ `
  uniform vec3 probeSH[9];
  vec3 getProbeIrradiance(vec3 n) {
    vec3 result = probeSH[0] * 0.886227;
    result += 1.023328 * (probeSH[1] * n.y + probeSH[2] * n.z + probeSH[3] * n.x);
    result += 0.858086 * (probeSH[4] * n.x * n.y + probeSH[5] * n.y * n.z + probeSH[7] * n.x * n.z);
    result += probeSH[6] * (0.743125 * n.z * n.z - 0.247708);
    result += probeSH[8] * 0.429043 * (n.x * n.x - n.y * n.y);
    // 계수 9개로 줄이면서 어두운 쪽이 음수가 될 수 있다
    return max(result, vec3(0.0));
  }
`

/**
 * IBL의 확산광을 프로브의 조도로 바꾼다. 반사광은 그대로 IBL에서 읽는다.
 * 환경맵이 없으면 이 부분이 컴파일되지 않으므로 환경광을 끄면 함께 꺼진다.
 */
export function useProbes(material: MeshStandardMaterial, coefficients: Vector3[]) {
  patchMaterial(material, 'probes', (shader) => {
    shader.uniforms.probeSH = { value: coefficients }
    shader.uniforms.probeEnabled = probeEnabled
    const maps = replaceOnce(
      ShaderChunk.lights_fragment_maps,
      'irradiance += getIBLIrradiance( geometryNormal );',
      `if (probeEnabled) {
        // geometryNormal은 뷰 공간, SH 계수는 월드 공간이다
        irradiance += getProbeIrradiance(transformNormalByInverseViewMatrix(geometryNormal, viewMatrix)) * envMapIntensity;
      } else {
        irradiance += getIBLIrradiance(geometryNormal);
      }`,
    )
    shader.fragmentShader = replaceOnce(shader.fragmentShader, '#include <lights_fragment_maps>', maps)
    shader.fragmentShader = replaceOnce(
      shader.fragmentShader,
      '#include <common>',
      `#include <common>\nuniform bool probeEnabled;\n${probeGlsl}`,
    )
  })
}
