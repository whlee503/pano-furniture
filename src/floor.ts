import { Shape, Vector2 } from 'three'
import { room, visibleFloor } from './config'

/** 사진에 보이는 바닥의 윤곽 (m). 3차원의 (x, z)를 Vector2에 담는다. */
export function floorOutline() {
  return visibleFloor.map(([x, z]) => new Vector2(x, z).multiplyScalar(room.cameraHeight))
}

/** 윤곽을 채운 도형. x축으로 -90도 눕히면 y가 -z가 되므로 부호를 뒤집어 넣는다. */
export function floorShape() {
  return new Shape(floorOutline().map((p) => new Vector2(p.x, -p.y)))
}

function contains(polygon: Vector2[], point: Vector2) {
  let inside = false
  for (let i = 0, j = polygon.length - 1; i < polygon.length; j = i++) {
    const a = polygon[i]
    const b = polygon[j]
    if (a.y > point.y !== b.y > point.y) {
      const x = a.x + ((point.y - a.y) / (b.y - a.y)) * (b.x - a.x)
      if (point.x < x) inside = !inside
    }
  }
  return inside
}

function side(a: Vector2, b: Vector2, p: Vector2) {
  return (b.x - a.x) * (p.y - a.y) - (b.y - a.y) * (p.x - a.x)
}

function edgesCross(first: Vector2[], second: Vector2[]) {
  return first.some((a, i) => {
    const b = first[(i + 1) % first.length]
    return second.some((c, j) => {
      const d = second[(j + 1) % second.length]
      return side(a, b, c) * side(a, b, d) < 0 && side(c, d, a) * side(c, d, b) < 0
    })
  })
}

/** 가구의 바닥 자국이 보이는 바닥 안에 있고 다른 가구와 겹치지 않는지 본다. */
export function isFree(footprint: Vector2[], others: Vector2[][]) {
  const outline = floorOutline()
  if (!footprint.every((corner) => contains(outline, corner))) return false
  if (edgesCross(footprint, outline)) return false
  return others.every(
    (other) =>
      !edgesCross(footprint, other) &&
      !contains(other, footprint[0]) &&
      !contains(footprint, other[0]),
  )
}
