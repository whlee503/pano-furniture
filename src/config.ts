/** 파노라마 한 장에 묶인 값. 1 단위 = 1m, 바닥은 y = 0. */
export const room = {
  /** 파노라마를 찍은 카메라의 높이 (m) */
  cameraHeight: 1.47,
  /** 파노라마를 y축으로 돌리는 각도 (도). 바닥 직선이 x, z축과 나란해지게 맞춘다 */
  rotationDeg: -36,
}

/**
 * 벽 아랫선의 위치. 사진에서는 거리의 비율만 알 수 있으므로 카메라 높이에 대한 배수로 적는다.
 * -z 쪽 벽은 한 번 꺾여서 두 구역으로 나눈다.
 */
export const floorAreas = [
  { minX: -3.305, maxX: -0.185, minZ: -2.06, maxZ: 1.728 },
  { minX: -0.185, maxX: 3.149, minZ: -1.879, maxZ: 1.728 },
]

export const chair = {
  x: -2.9,
  z: 0.95,
  rotationDeg: 100,
}

/** 세로 시야각 (도). 세로 화면에서는 좌우가 너무 좁아지지 않게 더 넓게 잡는다 */
export const fov = {
  landscapeDeg: 50,
  portraitDeg: 70,
}

/** 처음 바라보는 방향 (도) */
export const initialView = {
  yawDeg: 101,
  pitchDeg: -18,
}
