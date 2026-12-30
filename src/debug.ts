import {
  BufferGeometry,
  Float32BufferAttribute,
  Group,
  LineBasicMaterial,
  LineLoop,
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
} from 'three'
import GUI from 'three/addons/libs/lil-gui.module.min.js'
import { floorAreas, sun, type fov, type room } from './config'
import { floorOutline } from './floor'
import type { Furniture } from './furniture'
import type { Sunlight } from './sunlight'

const BORDER_WIDTH = 0.03

export interface DebugContext {
  scene: Scene
  camera: PerspectiveCamera
  canvas: HTMLCanvasElement
  room: typeof room
  items: Furniture[]
  fov: typeof fov
  sunlight: Sunlight
  /** 값을 바꾼 뒤 장면에 반영하고 다시 그린다 */
  apply: () => void
}

/**
 * 바닥 맞추기 도구 (?debug).
 * 누르면 바닥의 한 점을 찍고, Shift를 누른 채 누르면 그 점 바로 위의 높이를 잰다.
 */
export function createDebug({ scene, camera, canvas, room, items, fov, sunlight, apply }: DebugContext) {
  const grid = new Group()
  grid.position.y = 0.001
  const gridLines = new LineSegments(
    new BufferGeometry(),
    new LineBasicMaterial({ color: 0x00e0ff, toneMapped: false }),
  )
  const border = new Group()
  const borderMaterial = new MeshBasicMaterial({ color: 0xff7a00, toneMapped: false })
  // 그림자를 그리고 가구를 놓는 범위
  const visibleOutline = new LineLoop(
    new BufferGeometry(),
    new LineBasicMaterial({ color: 0xff30c0, toneMapped: false }),
  )
  grid.add(gridLines, border, visibleOutline)
  scene.add(grid)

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

  /** 벽 안쪽에만 1m 격자를 그린다. 방의 크기(m)는 카메라 높이에 비례한다. */
  function updateGrid() {
    const h = room.cameraHeight
    const points: number[] = []
    border.clear()
    const addBorder = (x0: number, z0: number, x1: number, z1: number) => {
      const strip = new Mesh(unitPlane, borderMaterial)
      strip.scale.set(Math.abs(x1 - x0) + BORDER_WIDTH, 1, Math.abs(z1 - z0) + BORDER_WIDTH)
      strip.position.set((x0 + x1) / 2, 0.001, (z0 + z1) / 2)
      border.add(strip)
    }
    const areas = floorAreas.map((area) => ({
      minX: area.minX * h,
      maxX: area.maxX * h,
      minZ: area.minZ * h,
      maxZ: area.maxZ * h,
    }))
    areas.forEach(({ minX, maxX, minZ, maxZ }, index) => {
      for (let x = Math.ceil(minX); x <= maxX; x++) points.push(x, 0, minZ, x, 0, maxZ)
      for (let z = Math.ceil(minZ); z <= maxZ; z++) points.push(minX, 0, z, maxX, 0, z)
      addBorder(minX, minZ, maxX, minZ)
      addBorder(minX, maxZ, maxX, maxZ)
      const next = areas[index + 1]
      // 구역이 맞닿은 곳은 벽이 꺾인 만큼만 긋는다
      if (next) addBorder(maxX, minZ, maxX, next.minZ)
      else addBorder(maxX, minZ, maxX, maxZ)
      if (index === 0) addBorder(minX, minZ, minX, maxZ)
    })
    visibleOutline.geometry.setFromPoints(floorOutline().map((p) => new Vector3(p.x, 0.001, p.y)))
    visibleOutline.geometry.computeBoundingSphere()
    gridLines.geometry.dispose()
    gridLines.geometry = new BufferGeometry()
    gridLines.geometry.setAttribute('position', new Float32BufferAttribute(points, 3))
  }
  const unitPlane = new PlaneGeometry(1, 1).rotateX(-Math.PI / 2)
  updateGrid()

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

  const gui = new GUI({ title: '바닥 맞추기' })
  const applyScale = () => {
    updateGrid()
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
  gui.add(grid, 'visible').name('1m 격자와 벽 경계').onChange(apply)
  gui.add(mirror, 'visible').name('거울 공').onChange(apply)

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
  sunFolder.add(sun, 'intensity', 0, 15, 0.1).name('세기').onChange(apply)
  sunFolder.add(sun, 'shadowRadius', 0, 12, 0.5).name('그림자 흐림').onChange(apply)
  sunFolder.add(sunLine, 'visible').name('누른 점에서 해 방향').onChange(apply)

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

  return { measure, grid, mirror, marker, sunLine, gui }
}
