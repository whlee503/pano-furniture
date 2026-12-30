import {
  EquirectangularReflectionMapping,
  MathUtils,
  NeutralToneMapping,
  PerspectiveCamera,
  RepeatWrapping,
  Scene,
  SRGBColorSpace,
  WebGLRenderer,
  type Texture,
} from 'three'
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js'
import { HDRLoader } from 'three/addons/loaders/HDRLoader.js'
import { Arrange } from './arrange'
import { chair, fov, initialView, room, table } from './config'
import { effectLabels, effects, type EffectName } from './effects'
import { Furniture, Table } from './furniture'
import { LookControls } from './lookControls'
import { FloorGrid } from './grid'
import { createPanel } from './panel'
import { Sky } from './sky'
import { Sunlight } from './sunlight'
import './style.css'

const assetBase = import.meta.env.BASE_URL
const canvas = document.querySelector<HTMLCanvasElement>('#view')!
const statusText = document.querySelector<HTMLElement>('#status')!

const renderer = new WebGLRenderer({ canvas, antialias: true, stencil: true })
renderer.toneMapping = NeutralToneMapping
renderer.toneMappingExposure = 1
renderer.outputColorSpace = SRGBColorSpace
renderer.shadowMap.enabled = true

const gridButton = document.querySelector<HTMLButtonElement>('#grid')!
const fovText = document.querySelector<HTMLElement>('#fov')!
const effectButtons = (Object.keys(effects) as EffectName[]).map((name) => {
  const button = document.createElement('button')
  button.type = 'button'
  button.textContent = effectLabels[name]
  button.addEventListener('click', () => {
    effects[name] = !effects[name]
    apply()
  })
  return [name, button] as const
})
gridButton.after(...effectButtons.map(([, button]) => button))

const scene = new Scene()
const camera = new PerspectiveCamera(fov.landscapeDeg, 1, 0.05, 100)
const sky = new Sky()
const sunlight = new Sunlight()
const armchair = new Furniture('의자', chair.placement)
const items = [armchair, new Table('테이블', table.placement, table.size)]
const grid = new FloorGrid()
grid.visible = false
scene.add(sky, sunlight, grid, ...items)

/** 환경광을 껐다 켤 수 있게 따로 들고 있는다 */
let environment: Texture | null = null

function draw() {
  for (const item of items) item.contact.prepare(renderer)
  renderer.render(scene, camera)
}

let renderRequested = false
/** 바뀐 것이 있을 때만 다음 프레임에 한 번 그린다. */
function requestRender() {
  if (renderRequested) return
  renderRequested = true
  requestAnimationFrame(() => {
    renderRequested = false
    draw()
  })
}

/** config의 값을 장면에 반영한다. 배경과 환경광은 항상 같은 각도로 돈다. */
function apply() {
  const rotation = MathUtils.degToRad(room.rotationDeg)
  camera.position.set(0, room.cameraHeight, 0)
  sky.position.copy(camera.position)
  sky.rotation.y = rotation
  scene.environmentRotation.y = rotation
  scene.environment = effects.environment ? environment : null
  sunlight.light.castShadow = effects.sunShadow
  for (const item of items) item.contact.visible = effects.contactShadow
  sunlight.update()
  camera.fov = camera.aspect < 1 ? fov.portraitDeg : fov.landscapeDeg
  camera.updateProjectionMatrix()
  fovText.textContent = `세로 시야각 ${Math.round(camera.fov)}°`
  gridButton.setAttribute('aria-pressed', String(grid.visible))
  for (const [name, button] of effectButtons) {
    button.setAttribute('aria-pressed', String(effects[name]))
  }
  requestRender()
}

function resize() {
  const { clientWidth: width, clientHeight: height } = canvas
  if (width === 0 || height === 0) return
  renderer.setPixelRatio(Math.min(devicePixelRatio, 2))
  renderer.setSize(width, height, false)
  camera.aspect = width / height
  apply()
}

const controls = new LookControls(camera, canvas, requestRender)
controls.set(MathUtils.degToRad(initialView.yawDeg), MathUtils.degToRad(initialView.pitchDeg))

const arrange = new Arrange(camera, canvas, items, requestRender)
scene.add(arrange.outline)
createPanel(document.querySelector<HTMLElement>('#panel')!, arrange)
controls.intercept = (event) => arrange.grab(event)
controls.onTap = () => arrange.select(null)

function toggleGrid() {
  grid.visible = !grid.visible
  apply()
}
gridButton.addEventListener('click', toggleGrid)
addEventListener('keydown', (event) => {
  if (event.code === 'KeyG' && !event.repeat && !event.ctrlKey && !event.metaKey) toggleGrid()
})

/** 휠로 세로 시야각을 바꾼다. 가로 화면과 세로 화면의 값은 따로 둔다. */
canvas.addEventListener(
  'wheel',
  (event) => {
    event.preventDefault()
    if (event.deltaY === 0) return
    const key = camera.aspect < 1 ? 'portraitDeg' : 'landscapeDeg'
    // 마우스 휠 한 칸이 2도. 트랙패드는 작은 값을 여러 번 보내므로 크기에 비례해 바꾼다
    const notch = event.deltaMode === WheelEvent.DOM_DELTA_PIXEL ? 100 : 3
    const step = MathUtils.clamp(event.deltaY / notch, -1, 1) * 2
    fov[key] = MathUtils.clamp(fov[key] + step, 20, 90)
    apply()
  },
  { passive: false },
)

// 휴대폰에서 다른 앱에 다녀오면 GPU 자원이 사라질 수 있다. 나머지는 three.js가 다시 올리지만
// 직접 그려 둔 접촉 그림자 텍스처는 다시 만들어야 하고, 화면도 다시 그려야 한다
canvas.addEventListener('webglcontextrestored', () => {
  for (const item of items) item.contact.refresh()
  apply()
})

new ResizeObserver(resize).observe(canvas)
apply()

let loadFailed = false

async function loadPanorama(resolution: '1k' | '4k', onProgress?: (event: ProgressEvent) => void) {
  const url = `${assetBase}hdri/brown_photostudio_04_${resolution}.hdr`
  const texture = await new HDRLoader().loadAsync(url, onProgress)
  texture.mapping = EquirectangularReflectionMapping
  // 좌우 끝이 이어지는 이미지라 경계에서 반대쪽 픽셀과 섞는다
  texture.wrapS = RepeatWrapping
  return texture
}

async function loadLighting() {
  const texture = await loadPanorama('1k')
  // 렌더러가 처음 쓸 때 PMREM(거칠기별로 미리 흐린 큐브맵)으로 바꾼다
  environment = texture
  // 4K가 올 때까지 배경으로도 쓴다
  if (!sky.visible) sky.setMap(texture)
  apply()
}

async function loadBackground() {
  const texture = await loadPanorama('4k', (event) => {
    // 다른 파일이 실패했으면 오류 문구를 덮지 않는다
    if (event.lengthComputable && !loadFailed) {
      const percent = Math.round((event.loaded / event.total) * 100)
      statusText.textContent = `배경 불러오는 중… ${percent}%`
    }
  })
  sky.setMap(texture)
  requestRender()
}

async function loadChair() {
  const gltf = await new GLTFLoader().loadAsync(
    `${assetBase}models/modern_arm_chair_01/modern_arm_chair_01_1k.gltf`,
  )
  gltf.scene.scale.setScalar(chair.scale)
  armchair.setModel(gltf.scene)
  requestRender()
}

const params = new URLSearchParams(location.search)
if (params.has('debug')) {
  const { createDebug } = await import('./debug')
  grid.visible = true
  const debug = createDebug({ scene, camera, canvas, room, items, grid, fov, sunlight, apply, renderer, draw })
  controls.onTap = (event) => {
    arrange.select(null)
    debug.measure(event.clientX, event.clientY, event.shiftKey)
  }
  apply()
  // 개발 서버에서 콘솔로 값을 확인할 때 쓴다
  if (import.meta.env.DEV) {
    Object.assign(window, { demo: { scene, camera, renderer, controls, room, items, arrange, fov, sunlight, apply, debug } })
  }
}

try {
  await Promise.all([loadLighting(), loadBackground(), loadChair()])
  statusText.textContent = '가구를 끌어서 옮기고, 눌러서 돌려 보세요'
  // 패널과 겹치지 않게 처음 누를 때 치운다
  canvas.addEventListener('pointerdown', () => (statusText.hidden = true), { once: true })
} catch (error) {
  console.error(error)
  loadFailed = true
  statusText.textContent = '불러오지 못했습니다. 새로고침해 주세요.'
}
