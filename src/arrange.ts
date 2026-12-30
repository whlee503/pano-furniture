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
import type { Furniture, Placement } from './furniture'

/** 끈 거리(px)를 회전(도)으로 바꾸는 비율 */
const DEGREES_PER_PIXEL = 0.5

/**
 * 가구를 골라 바닥 위에서 옮기고 돌린다. 왼쪽 버튼이나 손가락은 이동, 오른쪽이나 가운데 버튼은 회전.
 * 가구를 잡지 않은 포인터는 둘러보기가 쓴다.
 */
export class Arrange {
  selected: Furniture | null = null
  /** 고른 가구를 둘러싼 바닥 선 */
  readonly outline = new LineLoop(
    new BufferGeometry(),
    new LineBasicMaterial({ color: 0xffffff, toneMapped: false }),
  )
  onSelect?: (item: Furniture | null) => void
  /** 고른 가구의 위치나 회전이 바뀌었을 때 */
  onEdit?: () => void

  private readonly camera: PerspectiveCamera
  private readonly element: HTMLElement
  private readonly items: Furniture[]
  private readonly onChange: () => void
  private readonly raycaster = new Raycaster()
  private readonly plane = new Plane(new Vector3(0, 1, 0))
  /** 잡은 점에서 가구 원점까지 */
  private readonly offset = new Vector3()
  private pointerId: number | null = null
  /** 돌리는 중이면 시작할 때의 상태 */
  private turning: { clientX: number; placement: Placement } | null = null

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
    element.addEventListener('pointerdown', this.handleTurnStart)
    element.addEventListener('contextmenu', (event) => event.preventDefault())
    element.addEventListener('pointermove', this.handleMove)
    element.addEventListener('pointerup', this.handleEnd)
    element.addEventListener('pointercancel', this.handleEnd)
  }

  /** 포인터 아래에 가구가 있으면 잡고 true를 돌려준다. */
  grab(event: PointerEvent) {
    if (this.pointerId !== null) return true
    const picked = this.pick(event)
    if (!picked) return false
    const { item, point } = picked
    // 바닥과 나란하고 잡은 점을 지나는 평면. 잡은 점이 포인터를 그대로 따라온다
    this.plane.constant = -point.y
    this.offset.copy(item.position).sub(point)
    this.capture(event, item)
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

  private pick(event: PointerEvent) {
    this.aim(event)
    const [hit] = this.raycaster.intersectObjects(this.items)
    if (!hit) return null
    const item = this.items.find((candidate) => {
      let found = false
      candidate.traverse((object) => (found ||= object === hit.object))
      return found
    })!
    return { item, point: hit.point }
  }

  private capture(event: PointerEvent, item: Furniture) {
    this.pointerId = event.pointerId
    this.element.setPointerCapture(event.pointerId)
    this.select(item)
  }

  private handleTurnStart = (event: PointerEvent) => {
    if (event.button !== 1 && event.button !== 2) return
    // 가운데 버튼의 자동 스크롤을 막는다
    event.preventDefault()
    if (this.pointerId !== null) return
    const picked = this.pick(event)
    if (!picked) return
    this.turning = { clientX: event.clientX, placement: picked.item.placement }
    this.capture(event, picked.item)
  }

  private turn(item: Furniture, clientX: number) {
    const start = this.turning!
    const before = item.placement
    const rotationDeg = start.placement.rotationDeg + (clientX - start.clientX) * DEGREES_PER_PIXEL
    this.change(
      item,
      // 항상 처음 자리에서 돌려, 벽에 밀려난 만큼이 쌓이지 않게 한다
      () => (item.placement = { ...start.placement, rotationDeg }),
      () => (item.placement = before),
    )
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
    if (this.turning) {
      this.turn(item, event.clientX)
      return
    }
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
    if (event.pointerId !== this.pointerId) return
    this.pointerId = null
    this.turning = null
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
    this.onEdit?.()
    this.onChange()
  }
}
