import { MathUtils, type PerspectiveCamera } from 'three'
import { lookSpeed } from './config'

const MAX_PITCH = MathUtils.degToRad(85)
const TAP_DISTANCE = 5

/**
 * 제자리 둘러보기. 카메라 위치는 바꾸지 않고 yaw와 pitch만 바꾼다.
 * 포인터 이벤트를 써서 마우스와 터치를 같은 코드로 처리한다.
 */
export class LookControls {
  yaw = 0
  pitch = 0
  /** 끌지 않고 눌렀다 뗐을 때 */
  onTap?: (event: PointerEvent) => void
  /** true를 돌려주면 이 포인터로는 둘러보지 않는다 */
  intercept?: (event: PointerEvent) => boolean

  private readonly camera: PerspectiveCamera
  private readonly element: HTMLElement
  private readonly onChange: () => void
  private pointerId: number | null = null
  private lastX = 0
  private lastY = 0
  private moved = 0

  constructor(camera: PerspectiveCamera, element: HTMLElement, onChange: () => void) {
    this.camera = camera
    this.element = element
    this.onChange = onChange
    // 위아래로 고개를 든 뒤 옆으로 돌아도 화면이 기울지 않는 순서
    camera.rotation.order = 'YXZ'
    element.addEventListener('pointerdown', this.handleDown)
    element.addEventListener('pointermove', this.handleMove)
    element.addEventListener('pointerup', this.handleUp)
    element.addEventListener('pointercancel', this.handleCancel)
  }

  set(yaw: number, pitch: number) {
    this.yaw = yaw
    this.pitch = MathUtils.clamp(pitch, -MAX_PITCH, MAX_PITCH)
    this.camera.rotation.set(this.pitch, this.yaw, 0)
    this.onChange()
  }

  private handleDown = (event: PointerEvent) => {
    // 두 번째 손가락은 무시한다
    if (this.pointerId !== null || event.button !== 0) return
    if (this.intercept?.(event)) return
    this.pointerId = event.pointerId
    this.element.setPointerCapture(event.pointerId)
    this.lastX = event.clientX
    this.lastY = event.clientY
    this.moved = 0
  }

  private handleMove = (event: PointerEvent) => {
    if (event.pointerId !== this.pointerId) return
    const dx = event.clientX - this.lastX
    const dy = event.clientY - this.lastY
    this.lastX = event.clientX
    this.lastY = event.clientY
    this.moved += Math.hypot(dx, dy)
    // 시야각이 좁을수록 천천히 돌아 화면에서 느끼는 속도가 같다
    const radiansPerPixel =
      (lookSpeed * 2 * Math.tan(MathUtils.degToRad(this.camera.fov) / 2)) / this.element.clientHeight
    this.set(this.yaw + dx * radiansPerPixel, this.pitch + dy * radiansPerPixel)
  }

  private handleUp = (event: PointerEvent) => {
    if (event.pointerId !== this.pointerId) return
    this.pointerId = null
    if (this.moved < TAP_DISTANCE) this.onTap?.(event)
  }

  private handleCancel = (event: PointerEvent) => {
    if (event.pointerId === this.pointerId) this.pointerId = null
  }
}
