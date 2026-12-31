import {
  BufferGeometry,
  DoubleSide,
  LineBasicMaterial,
  LineSegments,
  MathUtils,
  Mesh,
  MeshBasicMaterial,
  MeshStandardMaterial,
  Plane,
  PlaneGeometry,
  Raycaster,
  SphereGeometry,
  Vector2,
  Vector3,
  type PerspectiveCamera,
  type Scene,
  type WebGLRenderer,
} from 'three'
import GUI from 'three/addons/libs/lil-gui.module.min.js'
import { runBenchmark, type BenchmarkResult } from './benchmark'
import { contact, floorAreas, sun, type fov, type room } from './config'
import { effectLabels, type EffectName } from './effects'
import type { Furniture } from './furniture'
import type { FloorGrid } from './grid'
import { createProbeDisplay } from './probeBalls'
import type { ProbeGrid } from './probes'
import type { Sunlight } from './sunlight'
import bounds from './sunPatch.json'
import { sunPatchUniforms } from './sunPatch'

export interface DebugContext {
  scene: Scene
  camera: PerspectiveCamera
  canvas: HTMLCanvasElement
  room: typeof room
  items: Furniture[]
  grid: FloorGrid
  fov: typeof fov
  sunlight: Sunlight
  /** 불러오기 전에는 null */
  probes: () => ProbeGrid | null
  /** 값을 바꾼 뒤 장면에 반영하고 다시 그린다 */
  apply: () => void
  renderer: WebGLRenderer
  /** 지금 장면을 바로 그린다 */
  draw: () => void
}

/**
 * 바닥 맞추기 도구 (?debug).
 * 누르면 바닥의 한 점을 찍고, Shift를 누른 채 누르면 그 점 바로 위의 높이를 잰다.
 */
export function createDebug({ scene, camera, canvas, room, items, grid, fov, sunlight, probes, apply, renderer, draw }: DebugContext) {
  // 사진에서 잰 값. 되돌리기에 쓴다
  const measuredAreas = floorAreas.map((area) => ({ ...area }))
  const [west, east] = floorAreas
  /** 카메라 바로 아래 바닥에서 각 벽까지의 거리 (m). 저장은 카메라 높이에 대한 배수로 한다. */
  const walls = {
    get kitchen() {
      return -west.minX * room.cameraHeight
    },
    set kitchen(value: number) {
      west.minX = -value / room.cameraHeight
    },
    get bed() {
      return east.maxX * room.cameraHeight
    },
    set bed(value: number) {
      east.maxX = value / room.cameraHeight
    },
    get window() {
      return west.maxZ * room.cameraHeight
    },
    set window(value: number) {
      west.maxZ = east.maxZ = value / room.cameraHeight
    },
    get plaster() {
      return -east.minZ * room.cameraHeight
    },
    set plaster(value: number) {
      east.minZ = -value / room.cameraHeight
    },
    get shutter() {
      return -west.minZ * room.cameraHeight
    },
    set shutter(value: number) {
      west.minZ = -value / room.cameraHeight
    },
  }
  /** 마주 보는 두 벽을 카메라를 중심으로 함께 늘리거나 줄인다. 두 변은 서로 독립이다. */
  const roomSize = {
    get length() {
      return walls.kitchen + walls.bed
    },
    set length(value: number) {
      const scale = value / this.length
      for (const area of floorAreas) {
        area.minX *= scale
        area.maxX *= scale
      }
    },
    get width() {
      return walls.window + walls.plaster
    },
    set width(value: number) {
      const scale = value / this.width
      for (const area of floorAreas) {
        area.minZ *= scale
        area.maxZ *= scale
      }
    },
    get ratio() {
      return `${(this.length / this.width).toFixed(2)} : 1`
    },
  }

  const marker = new Mesh(
    new SphereGeometry(0.03),
    new MeshBasicMaterial({ color: 0xffff00, toneMapped: false }),
  )
  marker.visible = false
  scene.add(marker)

  // 누른 바닥 점에서 해를 향해 긋는 선. 그림자 끝을 누르면 그림자를 만든 물체에 닿아야 한다
  const sunLine = new LineSegments(
    new BufferGeometry(),
    new LineBasicMaterial({ color: 0xffff00, toneMapped: false, depthTest: false }),
  )
  sunLine.visible = false
  scene.add(sunLine)

  // 완전한 거울 공. 비친 모습이 배경과 이어지면 환경광의 방향이 맞는 것이다
  const mirror = new Mesh(
    new SphereGeometry(0.4, 64, 32),
    new MeshStandardMaterial({ metalness: 1, roughness: 0 }),
  )
  mirror.position.set(0, 0.4, -2)
  mirror.visible = false
  scene.add(mirror)

  // 햇빛 자국 텍스처를 바닥에 겹친다. 사진 속 자국과 맞아야 한다. 노랑은 자국, 초록은 빛이 번진 그늘, 빨강은 가려져서 채운 부분
  const patchOverlay = new Mesh(
    new PlaneGeometry(1, 1).rotateX(-Math.PI / 2),
    new MeshBasicMaterial({ transparent: true, opacity: 0.6, toneMapped: false, depthTest: false }),
  )
  patchOverlay.visible = false
  scene.add(patchOverlay)
  const updateOverlay = () => {
    const h = room.cameraHeight
    const { minX, maxX, minZ, maxZ } = bounds
    // 첫 줄이 z가 가장 작은 쪽이라 평면을 뒤집는다
    patchOverlay.scale.set((maxX - minX) * h, 1, -(maxZ - minZ) * h)
    patchOverlay.position.set(((minX + maxX) / 2) * h, 0.001, ((minZ + maxZ) / 2) * h)
    patchOverlay.material.map = sunPatchUniforms.sunPatchMap.value
    patchOverlay.material.needsUpdate = true
  }
  patchOverlay.material.side = DoubleSide

  const gui = new GUI({ title: '바닥 맞추기' })
  const applyScale = () => {
    updateOverlay()
    grid.update()
    apply()
  }
  gui
    .add(room, 'cameraHeight', 0.5, 2.5, 0.01)
    .name('카메라 높이 h (m)')
    .onChange(applyScale)
  gui
    .add(roomSize, 'length', 3, 20, 0.05)
    .name('방 긴 쪽 (m)')
    .decimals(2)
    .onChange(applyScale)
    .listen()
  gui
    .add(roomSize, 'width', 2, 12, 0.05)
    .name('방 짧은 쪽 (m)')
    .decimals(2)
    .onChange(applyScale)
    .listen()
  gui.add(roomSize, 'ratio').name('긴 쪽 : 짧은 쪽').disable().listen()
  gui.add(room, 'rotationDeg', -180, 180, 0.1).name('파노라마 회전 (°)').onChange(apply)
  gui.add(grid, 'visible').name('1m 격자와 벽 경계').onChange(apply).listen()
  gui.add(mirror, 'visible').name('거울 공').onChange(apply)

  const probeDisplay = createProbeDisplay(scene, probes)
  const probeFolder = gui.addFolder('위치별 간접광')
  probeFolder.add(probeDisplay, 'grid').name('프로브의 빛 (흰 공)').onChange(apply).listen()
  probeFolder.add(probeDisplay, 'reference').name('카메라 자리의 빛 (흰 공)').onChange(apply).listen()

  const wallFolder = gui.addFolder('카메라에서 벽까지 (m)')
  const wallNames = {
    kitchen: '부엌 벽',
    bed: '침대 쪽 벽',
    window: '창 쪽 벽',
    plaster: '회벽',
    shutter: '흰 문',
  }
  for (const [key, name] of Object.entries(wallNames)) {
    wallFolder
      .add(walls, key as keyof typeof walls, 0.5, 10, 0.01)
      .name(name)
      .decimals(2)
      .onChange(applyScale)
      .listen()
  }
  const wallActions = {
    reset() {
      floorAreas.forEach((area, index) => Object.assign(area, measuredAreas[index]))
      applyScale()
    },
  }
  wallFolder.add(wallActions, 'reset').name('벽 위치 되돌리기')

  const sunFolder = gui.addFolder('햇빛')
  sunFolder.add(sun, 'intensity', 0, 60, 0.5).name('세기').onChange(apply)
  sunFolder.add(sun, 'shadowRadius', 0, 12, 0.5).name('그림자 흐림').onChange(apply)
  sunFolder.add(sun, 'skyShadowStrength', 0, 1, 0.01).name('연한 그림자 진하기').onChange(apply)
  sunFolder.add(sun, 'skyShadowRadius', 0.02, 0.6, 0.01).name('연한 그림자 흐림 (m)').onChange(apply)
  sunFolder.add(patchOverlay, 'visible').name('바닥에 자국 겹치기').onChange(applyScale)
  sunFolder.add(sunLine, 'visible').name('누른 점에서 해 방향').onChange(apply)

  const rebuildContact = () => {
    for (const item of items) {
      item.contact.refresh()
      item.contact.prepare(renderer)
    }
  }
  const contactFolder = gui.addFolder('접촉 그림자').close()
  const contactRows = [
    ['nearStrength', '닿은 곳 진하기', 0, 3, 0.05],
    ['nearRange', '닿은 곳 높이 (m)', 0.01, 0.3, 0.01],
    ['nearBlur', '닿은 곳 흐림 (m)', 0.002, 0.05, 0.001],
    ['wideStrength', '주변 진하기', 0, 1.5, 0.05],
    ['wideRange', '주변 높이 (m)', 0.1, 1.2, 0.01],
    ['wideBlur', '주변 흐림 (m)', 0.01, 0.2, 0.005],
  ] as const
  for (const [key, name, min, max, step] of contactRows) {
    contactFolder.add(contact, key, min, max, step).name(name).onChange(() => {
      rebuildContact()
      apply()
    })
  }

  function describe(result: BenchmarkResult) {
    const ms = (value: number) => `${value.toFixed(3)}ms`
    return [
      `전체 ${ms(result.frame.all)}, 모두 끔 ${ms(result.frame.none)}`,
      ...(Object.keys(effectLabels) as EffectName[]).map((name) => `${effectLabels[name]} ${ms(result.cost[name])} (${result.spread[name].map((value) => value.toFixed(3)).join('~')})`),
      `접촉 그림자 다시 만들기 ${ms(result.contactRebuild)}`,
      `${result.resolution}, ${result.browser}, 중앙값 ${result.rounds}회`,
      result.gpu,
    ].join('\n')
  }
  async function measureGpu() {
    output.textContent = 'GPU 시간 재는 중…'
    try {
      const result = await runBenchmark({
        renderer,
        apply,
        draw,
        rebuildContact,
        onProgress: (text) => (output.textContent = text),
      })
      output.textContent = result ? describe(result) : 'GPU 시간: 이 기기에서는 측정 불가'
      return result
    } catch (error) {
      output.textContent = String(error)
      return null
    }
  }
  gui.add({ measureGpu }, 'measureGpu').name('GPU 시간 재기')

  // 지금 화면 방향(가로 또는 세로)에 쓰는 값을 바꾼다
  const view = {
    get fov() {
      return camera.aspect < 1 ? fov.portraitDeg : fov.landscapeDeg
    },
    set fov(value: number) {
      if (camera.aspect < 1) fov.portraitDeg = value
      else fov.landscapeDeg = value
    },
    get horizontal() {
      const halfHeight = Math.tan(MathUtils.degToRad(this.fov) / 2)
      const degrees = MathUtils.radToDeg(2 * Math.atan(halfHeight * camera.aspect))
      return `${degrees.toFixed(0)}°`
    },
  }
  const viewFolder = gui.addFolder('시야각')
  viewFolder.add(view, 'fov', 15, 90, 1).name('세로 fov (°)').onChange(apply).listen()
  viewFolder.add(view, 'horizontal').name('가로로 환산').disable().listen()

  const output = document.createElement('p')
  output.id = 'measure'
  output.textContent = '바닥을 누르면 위치, Shift+누르면 그 위의 높이'
  document.body.append(output)

  const copyActions = {
    async copy() {
      const m = (value: number) => value.toFixed(2)
      const text = [
        `h ${m(room.cameraHeight)}, 회전 ${room.rotationDeg}`,
        `방 ${m(roomSize.length)} x ${m(roomSize.width)}`,
        ...Object.entries(wallNames).map(([key, name]) => `${name} ${m(walls[key as keyof typeof walls])}`),
        `세로 fov ${view.fov}`,
        ...items.map(({ label, placement: { x, z, rotationDeg } }) => `${label} x ${m(x)}, z ${m(z)}, 회전 ${rotationDeg.toFixed(0)}`),
      ].join('\n')
      try {
        await navigator.clipboard.writeText(text)
        output.textContent = `복사했습니다\n${text}`
      } catch {
        output.textContent = `복사하지 못했습니다. 아래 값을 직접 옮겨 적어 주세요\n${text}`
      }
    },
  }
  gui.add(copyActions, 'copy').name('지금 값 복사')

  const raycaster = new Raycaster()
  const floor = new Plane(new Vector3(0, 1, 0), 0)
  const base = new Vector3()
  const previous = new Vector3()
  let hasBase = false

  /** 화면 좌표(CSS 픽셀)로 잰다. */
  function measure(clientX: number, clientY: number, vertical: boolean) {
    const rect = canvas.getBoundingClientRect()
    const ndc = new Vector2(
      ((clientX - rect.left) / rect.width) * 2 - 1,
      1 - ((clientY - rect.top) / rect.height) * 2,
    )
    camera.updateMatrixWorld()
    raycaster.setFromCamera(ndc, camera)
    const { origin, direction } = raycaster.ray

    if (vertical) {
      if (!hasBase) return output.textContent
      // 밑점까지의 수평 거리에서 시선이 지나는 높이
      const distance = Math.hypot(base.x - origin.x, base.z - origin.z)
      const height = origin.y + (distance * direction.y) / Math.hypot(direction.x, direction.z)
      output.textContent = `밑점 거리 ${distance.toFixed(2)}m, 높이 ${height.toFixed(3)}m`
    } else {
      const hit = new Vector3()
      if (!raycaster.ray.intersectPlane(floor, hit)) return output.textContent
      previous.copy(base)
      base.copy(hit)
      const dx = base.x - previous.x
      const dz = base.z - previous.z
      const angle = MathUtils.radToDeg(Math.atan2(dz, dx))
      output.textContent =
        `바닥 x ${base.x.toFixed(2)}, z ${base.z.toFixed(2)}` +
        (hasBase ? `\n앞 점에서 ${Math.hypot(dx, dz).toFixed(3)}m, 방향 ${angle.toFixed(1)}°` : '')
      hasBase = true
      marker.position.copy(base)
      marker.visible = true
      sunLine.geometry.setFromPoints([
        base,
        base.clone().addScaledVector(sunlight.direction, 6),
      ])
      apply()
    }
    return output.textContent
  }

  return { measure, grid, mirror, marker, sunLine, patchOverlay, updateOverlay, probeDisplay, gui, measureGpu }
}
