import {
  Group,
  Mesh,
  MeshStandardMaterial,
  ShaderMaterial,
  SphereGeometry,
  Vector3,
  type Scene,
} from 'three'
import { limitSunlight } from './sunPatch'
import { createCoefficients, probeGlsl, useProbes, type ProbeGrid } from './probes'

/** 프로브마다 흰 공을 띄워 가구가 없을 때 그 자리의 조도를 보여준다. 햇빛과 반사광은 넣지 않는다. */
export function createProbeBalls(probes: ProbeGrid) {
  const group = new Group()
  const geometry = new SphereGeometry(0.05, 24, 12)
  const [xs, ys, zs] = probes.axes
  for (const z of zs) {
    for (const y of ys) {
      for (const x of xs) {
        const position = new Vector3(x, y, z)
        const coefficients = createCoefficients()
        probes.sample(position, coefficients, false)
        const ball = new Mesh(
          geometry,
          new ShaderMaterial({
            uniforms: { probeSH: { value: coefficients } },
            vertexShader: /* glsl */ `
              varying vec3 vNormal;
              void main() {
                // 공은 돌리지 않으므로 물체 공간의 법선이 곧 월드의 법선이다
                vNormal = normal;
                gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
              }
            `,
            fragmentShader: /* glsl */ `
              #include <common>
              varying vec3 vNormal;
              ${probeGlsl}
              void main() {
                gl_FragColor = vec4(getProbeIrradiance(normalize(vNormal)) * RECIPROCAL_PI, 1.0);
                #include <tonemapping_fragment>
                #include <colorspace_fragment>
              }
            `,
          }),
        )
        ball.position.copy(position)
        group.add(ball)
      }
    }
  }
  return group
}

/**
 * 가구와 같은 셰이더를 쓰고 카메라 자리의 프로브를 받는 흰 공.
 * 위치별 간접광을 껐다 켜도 밝기가 거의 같아야 한다. 다르면 단위, 회전, 좌표 중 하나가 틀린 것이다.
 */
export function createReferenceBall(probes: ProbeGrid) {
  const material = new MeshStandardMaterial({ roughness: 1 })
  limitSunlight(material)
  useProbes(material, probes.camera)
  const ball = new Mesh(new SphereGeometry(0.3, 64, 32), material)
  ball.position.set(0, 0.6, -1.6)
  return ball
}

/** 처음 켤 때 만들고, 그 뒤로는 보이기만 바꾼다. */
export function createProbeDisplay(scene: Scene, probes: () => ProbeGrid | null) {
  const makers = { grid: createProbeBalls, reference: createReferenceBall }
  const shown: Partial<Record<keyof typeof makers, Group | Mesh>> = {}
  const toggle = (name: keyof typeof makers, visible: boolean) => {
    const loaded = probes()
    if (!loaded) return
    shown[name] ??= makers[name](loaded)
    shown[name].visible = visible
    scene.add(shown[name])
  }
  return {
    get grid() {
      return shown.grid?.visible ?? false
    },
    set grid(value: boolean) {
      toggle('grid', value)
    },
    get reference() {
      return shown.reference?.visible ?? false
    },
    set reference(value: boolean) {
      toggle('reference', value)
    },
  }
}
