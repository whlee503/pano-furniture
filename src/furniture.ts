import {
  Box3,
  Group,
  MathUtils,
  Mesh,
  MeshStandardMaterial,
  Vector2,
  Vector3,
  type Object3D,
} from 'three'
import { RoundedBoxGeometry } from 'three/addons/geometries/RoundedBoxGeometry.js'
import { wood } from './config'
import { ContactShadow } from './contactShadow'
import { createCoefficients, useProbes } from './probes'
import { limitSunlight } from './sunPatch'
import { useWood } from './wood'

export interface Placement {
  x: number
  z: number
  rotationDeg: number
}

/** 바닥에 놓는 가구 하나. 원점은 바닥 높이에 있다. */
export class Furniture extends Group {
  readonly label: string
  readonly contact = new ContactShadow()
  /** 회전하지 않았을 때의 크기 */
  protected readonly bounds = new Box3()
  /** 가구가 있는 자리에 들어오는 빛 (SH 계수). 머티리얼들이 유니폼으로 함께 읽는다 */
  readonly indirect = createCoefficients()
  /** 햇빛을 가리는 부분을 어림한 상자들. 가구 기준 좌표 */
  occluders: Box3[] = []

  constructor(label: string, placement: Placement) {
    super()
    this.label = label
    this.placement = placement
    this.contact.visible = false
    this.add(this.contact)
  }

  get placement(): Placement {
    return {
      x: this.position.x,
      z: this.position.z,
      rotationDeg: MathUtils.radToDeg(this.rotation.y),
    }
  }

  set placement({ x, z, rotationDeg }: Placement) {
    this.position.set(x, 0, z)
    this.rotation.y = MathUtils.degToRad(rotationDeg)
  }

  /** 햇빛은 자국 안에서만, 간접광은 가구가 있는 자리의 것을 받게 한다. */
  protected setupMaterial(material: MeshStandardMaterial) {
    limitSunlight(material)
    useProbes(material, this.indirect)
  }

  /** 가구 중심의 월드 좌표 */
  getCenter(target: Vector3) {
    this.updateWorldMatrix(true, false)
    return this.localToWorld(this.bounds.getCenter(target))
  }

  setModel(model: Object3D) {
    // 여러 메시가 같은 머티리얼을 쓸 수 있어 한 번씩만 고친다
    const materials = new Set<MeshStandardMaterial>()
    model.traverse((object) => {
      if (!(object instanceof Mesh)) return
      object.castShadow = object.receiveShadow = true
      for (const material of [object.material].flat()) materials.add(material)
    })
    materials.forEach((material) => this.setupMaterial(material))
    this.add(model)
    // 부모에 붙은 채로 재면 위치와 회전이 섞이므로 원점에서 잰다
    const { placement } = this
    this.placement = { x: 0, z: 0, rotationDeg: 0 }
    this.updateWorldMatrix(true, true)
    this.bounds.setFromObject(model, true)
    this.placement = placement
    this.contact.setSource(this, this.bounds)
  }

  /** 위에서 본 외곽 사각형의 네 꼭짓점 (x, z) */
  footprint() {
    const { min, max } = this.bounds
    const c = Math.cos(this.rotation.y)
    const s = Math.sin(this.rotation.y)
    return [
      [min.x, min.z],
      [max.x, min.z],
      [max.x, max.z],
      [min.x, max.z],
    ].map(([x, z]) => new Vector2(this.position.x + c * x + s * z, this.position.z - s * x + c * z))
  }
}

export interface TableSize {
  width: number
  depth: number
  height: number
  legThickness: number
}

const TOP_THICKNESS = 0.03

/** 치수로 만드는 테이블. 상판 하나와 다리 네 개로 이루어진다. */
export class Table extends Furniture {
  readonly size: TableSize
  private readonly top = new Mesh(undefined, new MeshStandardMaterial({ color: wood.light, roughness: wood.roughness }))
  private readonly legs: Mesh[]

  constructor(label: string, placement: Placement, size: TableSize) {
    super(label, placement)
    this.size = { ...size }
    const legMaterial = new MeshStandardMaterial({ color: 0x26241f, roughness: 0.5 })
    this.setupMaterial(this.top.material)
    useWood(this.top.material)
    this.setupMaterial(legMaterial)
    this.legs = Array.from({ length: 4 }, () => new Mesh(undefined, legMaterial))
    for (const mesh of [this.top, ...this.legs]) {
      mesh.castShadow = mesh.receiveShadow = true
      this.add(mesh)
    }
    this.rebuild()
  }

  /** size대로 형상을 다시 만든다. 다리 길이는 높이에서 정해져 항상 바닥에 닿는다. */
  rebuild() {
    const { width, depth, height, legThickness } = this.size
    const legHeight = height - TOP_THICKNESS

    this.top.geometry.dispose()
    this.top.geometry = new RoundedBoxGeometry(width, TOP_THICKNESS, depth, 3, 0.006)
    this.top.position.y = height - TOP_THICKNESS / 2

    this.legs[0].geometry.dispose()
    const legGeometry = new RoundedBoxGeometry(legThickness, legHeight, legThickness, 2, 0.003)
    // 상판 모서리에서 조금 안쪽
    const x = width / 2 - legThickness / 2 - 0.02
    const z = depth / 2 - legThickness / 2 - 0.02
    this.legs.forEach((leg, index) => {
      leg.geometry = legGeometry
      leg.position.set(index % 2 ? x : -x, legHeight / 2, index < 2 ? z : -z)
    })

    this.bounds.min.set(-width / 2, 0, -depth / 2)
    this.bounds.max.set(width / 2, height, depth / 2)
    this.occluders = [this.top, ...this.legs].map(({ geometry, position }) => {
      geometry.computeBoundingBox()
      return geometry.boundingBox!.clone().translate(position)
    })
    this.contact.setSource(this, this.bounds)
  }
}
