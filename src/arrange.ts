import {
  BufferGeometry,
  LineBasicMaterial,
  LineLoop,
  Plane,
  Raycaster,
  Vector2,
  Vector3,
  type PerspectiveCamera,
} from 'three'
import { isFree } from './floor'
import type { Furniture } from './furniture'

/** 가구를 골라 바닥 위에서 옮긴다. 가구를 잡지 않은 포인터는 둘러보기가 쓴다. */
export class Arrange {
  selected: Furniture | null = null
  /** 고른 가구를 둘러싼 바닥 선 */
  readonly outline = new LineLoop(
    new BufferGeometry(),
    new LineBasicMaterial({ color: 0xffffff, toneMapped: false }),
  )
  onSelect?: (item: Furniture | null) => void

  private readonly camera: PerspectiveCamera
  private readonly element: HTMLElement
  private readonly items: Furniture[]
  private readonly onChange: () => void
  private readonly raycaster = new Raycaster()
  private readonly plane = new Plane(new Vector3(0, 1, 0))
  /** 잡은 점에서 가구 원점까지 */
  private readonly offset = new Vector3()
  private pointerId: number | null = null

  constructor(
    camera: PerspectiveCamera,
    element: HTMLElement,
    items: Furniture[],
    onChange: () => void,
  ) {
    this.camera = camera
    this.element = element
    this.items = items
    this.onChange = onChange
    this.outline.visible = false
    element.addEventListener('pointermove', this.handleMove)
    element.addEventListener('pointerup', this.handleEnd)
    element.addEventListener('pointercancel', this.handleEnd)
  }

  /** 포인터 아래에 가구가 있으면 잡고 true를 돌려준다. */
  grab(event: PointerEvent) {
    if (this.pointerId !== null) return true
    this.aim(event)
    const [hit] = this.raycaster.intersectObjects(this.items)
    if (!hit) return false
    const item = this.items.find((candidate) => {
      let found = false
      candidate.traverse((object) => (found ||= object === hit.object))
      return found
    })!
    // 바닥과 나란하고 잡은 점을 지나는 평면. 잡은 점이 포인터를 그대로 따라온다
    this.plane.constant = -hit.point.y
    this.offset.copy(item.position).sub(hit.point)
    this.pointerId = event.pointerId
    this.element.setPointerCapture(event.pointerId)
    this.select(item)
    return true
  }

  select(item: Furniture | null) {
    if (item !== this.selected) {
      this.selected = item
      this.onSelect?.(item)
    }
    this.refresh()
  }

  /** 고른 가구를 바꾼다. 놓을 수 없는 자리가 되면 가까운 빈자리로 옮기고, 없으면 되돌린다. */
  change(item: Furniture, edit: () => void, undo: () => void) {
    edit()
    if (!this.fits(item) && !this.moveToNearest(item)) undo()
    this.refresh()
  }

  private aim(event: PointerEvent) {
    const rect = this.element.getBoundingClientRect()
    this.raycaster.setFromCamera(
      new Vector2(
        ((event.clientX - rect.left) / rect.width) * 2 - 1,
        1 - ((event.clientY - rect.top) / rect.height) * 2,
      ),
      this.camera,
    )
  }

  private handleMove = (event: PointerEvent) => {
    const item = this.selected
    if (event.pointerId !== this.pointerId || !item) return
    this.aim(event)
    const point = this.raycaster.ray.intersectPlane(this.plane, new Vector3())
    if (!point) return
    const { x: startX, z: startZ } = item.position
    const x = point.x + this.offset.x
    const z = point.z + this.offset.z
    // 막히면 한 축으로만 움직여 벽을 따라 미끄러지게 한다
    for (const [nextX, nextZ] of [
      [x, z],
      [x, startZ],
      [startX, z],
    ]) {
      item.position.set(nextX, 0, nextZ)
      if (this.fits(item)) {
        this.refresh()
        return
      }
    }
    item.position.set(startX, 0, startZ)
  }

  private handleEnd = (event: PointerEvent) => {
    if (event.pointerId === this.pointerId) this.pointerId = null
  }

  private fits(item: Furniture) {
    const others = this.items.filter((other) => other !== item).map((other) => other.footprint())
    return isFree(item.footprint(), others)
  }

  private moveToNearest(item: Furniture) {
    const { x, z } = item.position
    for (let radius = 0.02; radius <= 1; radius += 0.02) {
      for (let step = 0; step < 24; step++) {
        const angle = (step / 24) * Math.PI * 2
        item.position.set(x + Math.cos(angle) * radius, 0, z + Math.sin(angle) * radius)
        if (this.fits(item)) return true
      }
    }
    item.position.set(x, 0, z)
    return false
  }

  private refresh() {
    this.outline.visible = this.selected !== null
    if (this.selected) {
      this.outline.geometry.setFromPoints(
        this.selected.footprint().map((corner) => new Vector3(corner.x, 0.002, corner.y)),
      )
      // 처음 위치로 계산한 경계를 계속 쓰면 화면 밖으로 판단해 그리지 않을 수 있다
      this.outline.geometry.computeBoundingSphere()
    }
    this.onChange()
  }
}
