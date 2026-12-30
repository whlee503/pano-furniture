import {
  BufferGeometry,
  Float32BufferAttribute,
  Group,
  LineBasicMaterial,
  LineLoop,
  LineSegments,
  Mesh,
  MeshBasicMaterial,
  PlaneGeometry,
  Vector3,
} from 'three'
import { floorAreas, room } from './config'
import { floorOutline } from './floor'

const BORDER_WIDTH = 0.03
const unitPlane = new PlaneGeometry(1, 1).rotateX(-Math.PI / 2)

/** 벽 안쪽의 1m 격자(하늘색), 벽 아랫선(주황색), 가구를 놓을 수 있는 범위(분홍색). */
export class FloorGrid extends Group {
  private readonly lines = new LineSegments(
    new BufferGeometry(),
    new LineBasicMaterial({ color: 0x00e0ff, toneMapped: false }),
  )
  private readonly border = new Group()
  private readonly borderMaterial = new MeshBasicMaterial({ color: 0xff7a00, toneMapped: false })
  private readonly visibleOutline = new LineLoop(
    new BufferGeometry(),
    new LineBasicMaterial({ color: 0xff30c0, toneMapped: false }),
  )

  constructor() {
    super()
    this.position.y = 0.001
    this.add(this.lines, this.border, this.visibleOutline)
    this.update()
  }

  /** 방의 크기(m)는 카메라 높이에 비례하므로 높이나 벽 위치가 바뀌면 다시 만든다. */
  update() {
    const h = room.cameraHeight
    const points: number[] = []
    this.border.clear()
    const areas = floorAreas.map((area) => ({
      minX: area.minX * h,
      maxX: area.maxX * h,
      minZ: area.minZ * h,
      maxZ: area.maxZ * h,
    }))
    areas.forEach(({ minX, maxX, minZ, maxZ }, index) => {
      for (let x = Math.ceil(minX); x <= maxX; x++) points.push(x, 0, minZ, x, 0, maxZ)
      for (let z = Math.ceil(minZ); z <= maxZ; z++) points.push(minX, 0, z, maxX, 0, z)
      this.addBorder(minX, minZ, maxX, minZ)
      this.addBorder(minX, maxZ, maxX, maxZ)
      const next = areas[index + 1]
      // 구역이 맞닿은 곳은 벽이 꺾인 만큼만 긋는다
      if (next) this.addBorder(maxX, minZ, maxX, next.minZ)
      else this.addBorder(maxX, minZ, maxX, maxZ)
      if (index === 0) this.addBorder(minX, minZ, minX, maxZ)
    })
    this.lines.geometry.dispose()
    this.lines.geometry = new BufferGeometry()
    this.lines.geometry.setAttribute('position', new Float32BufferAttribute(points, 3))
    this.visibleOutline.geometry.setFromPoints(
      floorOutline().map((p) => new Vector3(p.x, 0.001, p.y)),
    )
    this.visibleOutline.geometry.computeBoundingSphere()
  }

  private addBorder(x0: number, z0: number, x1: number, z1: number) {
    const strip = new Mesh(unitPlane, this.borderMaterial)
    strip.scale.set(Math.abs(x1 - x0) + BORDER_WIDTH, 1, Math.abs(z1 - z0) + BORDER_WIDTH)
    strip.position.set((x0 + x1) / 2, 0.001, (z0 + z1) / 2)
    this.border.add(strip)
  }
}
