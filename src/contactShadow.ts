import {
  Box3,
  DoubleSide,
  EqualStencilFunc,
  HalfFloatType,
  Matrix4,
  Mesh,
  OrthographicCamera,
  PlaneGeometry,
  Scene,
  ShaderMaterial,
  Vector2,
  WebGLRenderTarget,
  type Object3D,
  type WebGLRenderer,
} from 'three'
import { FullScreenQuad } from 'three/addons/postprocessing/Pass.js'
import { contact } from './config'

const TEXTURE_SIZE = 512
/** 가구 외곽보다 넓게 잡는 여유 (m). 흐려진 그림자가 잘리지 않을 만큼 둔다 */
const MARGIN = 0.35
/** 바닥 영역을 표시하는 스텐실 값. sunlight.ts의 바닥이 써 둔다 */
export const FLOOR_STENCIL = 1

const passVertex = /* glsl */ `
  varying vec2 vUv;
  void main() {
    vUv = uv;
    gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
  }
`

/** 1단계: 바닥에서 올려다본 가장 낮은 면의 높이를 어두운 정도로 바꿔 적는다. */
const heightMaterial = new ShaderMaterial({
  name: 'ContactHeight',
  uniforms: { nearRange: { value: 0 }, wideRange: { value: 0 } },
  vertexShader: /* glsl */ `
    varying float vHeight;
    void main() {
      vec4 local = modelMatrix * vec4(position, 1.0);
      vHeight = local.y;
      gl_Position = projectionMatrix * viewMatrix * local;
    }
  `,
  fragmentShader: /* glsl */ `
    uniform float nearRange;
    uniform float wideRange;
    varying float vHeight;
    void main() {
      // R: 바닥에 거의 닿은 부분, G: 떠 있는 부분까지 넓게. 둘 다 바닥에 가까울수록 1
      float near = 1.0 - smoothstep(0.0, nearRange, vHeight);
      float wide = 1.0 - clamp(vHeight / wideRange, 0.0, 1.0);
      gl_FragColor = vec4(near, wide, 0.0, 1.0);
    }
  `,
  side: DoubleSide,
})

/** 2단계: 가로와 세로로 나눈 가우시안 블러. 두 채널을 서로 다른 폭으로 흐린다. */
const blurMaterial = new ShaderMaterial({
  name: 'ContactBlur',
  uniforms: { map: { value: null }, nearStep: { value: new Vector2() }, wideStep: { value: new Vector2() } },
  vertexShader: passVertex,
  fragmentShader: /* glsl */ `
    #define TAPS 24
    uniform sampler2D map;
    // 표준편차만큼 떨어진 거리 (UV)
    uniform vec2 nearStep;
    uniform vec2 wideStep;
    varying vec2 vUv;
    void main() {
      vec2 sum = vec2(0.0);
      float total = 0.0;
      for (int i = -TAPS; i <= TAPS; i++) {
        float x = 2.5 * float(i) / float(TAPS);
        float weight = exp(-0.5 * x * x);
        sum.r += weight * texture2D(map, vUv + x * nearStep).r;
        sum.g += weight * texture2D(map, vUv + x * wideStep).g;
        total += weight;
      }
      gl_FragColor = vec4(sum / total, 0.0, 1.0);
    }
  `,
  depthTest: false,
  depthWrite: false,
})

const blurQuad = new FullScreenQuad(blurMaterial)
const createTarget = () =>
  new WebGLRenderTarget(TEXTURE_SIZE, TEXTURE_SIZE, { type: HalfFloatType, depthBuffer: true })
/** 가로로 흐린 중간 결과. 가구들이 번갈아 쓴다 */
const pingTarget = createTarget()

/**
 * 가구가 바닥에 닿거나 가까운 곳의 그림자.
 *
 * 가구의 자식이라 옮기고 돌리면 함께 움직인다. 텍스처는 형상이 바뀔 때만 다시 만든다.
 */
export class ContactShadow extends Mesh<PlaneGeometry, ShaderMaterial> {
  private readonly target = createTarget()
  private readonly captureScene = new Scene()
  private readonly captureCamera = new OrthographicCamera()
  private readonly size = new Vector2(1, 1)
  private dirty = false

  constructor() {
    super(
      new PlaneGeometry(1, 1).rotateX(-Math.PI / 2),
      new ShaderMaterial({
        name: 'ContactShadow',
        uniforms: { map: { value: null }, nearStrength: { value: 0 }, wideStrength: { value: 0 } },
        vertexShader: passVertex,
        fragmentShader: /* glsl */ `
          uniform sampler2D map;
          uniform float nearStrength;
          uniform float wideStrength;
          varying vec2 vUv;
          void main() {
            // 아래에서 올려다본 이미지라 위에서 볼 때와 앞뒤가 반대다
            vec2 amount = texture2D(map, vec2(vUv.x, 1.0 - vUv.y)).rg;
            vec2 blocked = min(vec2(nearStrength, wideStrength) * amount, 0.95);
            float remaining = (1.0 - blocked.r) * (1.0 - blocked.g);
            // 섞기가 sRGB로 바뀐 색에서 일어나므로 남는 빛의 비율도 바꿔 준다
            gl_FragColor = vec4(0.0, 0.0, 0.0, 1.0 - pow(remaining, 1.0 / 2.2));
          }
        `,
        transparent: true,
        depthWrite: false,
        // 사진 속 가구 위에 그리지 않도록 바닥으로 표시된 픽셀에만 그린다
        stencilWrite: true,
        stencilFunc: EqualStencilFunc,
        stencilRef: FLOOR_STENCIL,
      }),
    )
    this.renderOrder = 2
    this.material.uniforms.map.value = this.target.texture
    // 카메라를 바닥에 두고 위를 보게 한다. 이미지의 오른쪽은 +x, 위쪽은 +z가 된다
    this.captureCamera.rotation.x = Math.PI / 2
  }

  /** 가구를 고를 때 그림자 평면은 잡히지 않게 한다. */
  raycast() {}

  /** 그림자를 만들 형상을 정한다. 좌표는 가구의 원점 기준이다. */
  setSource(owner: Object3D, bounds: Box3) {
    owner.updateWorldMatrix(true, true)
    const toLocal = new Matrix4().copy(owner.matrixWorld).invert()
    this.captureScene.clear()
    owner.traverse((object) => {
      if (!(object instanceof Mesh) || object === this) return
      const copy = new Mesh(object.geometry, heightMaterial)
      copy.matrixAutoUpdate = false
      copy.matrix.multiplyMatrices(toLocal, object.matrixWorld)
      this.captureScene.add(copy)
    })

    const { min, max } = bounds
    this.size.set(max.x - min.x + MARGIN * 2, max.z - min.z + MARGIN * 2)
    this.position.set((min.x + max.x) / 2, 0, (min.z + max.z) / 2)
    this.scale.set(this.size.x, 1, this.size.y)
    this.refresh()
  }

  /** 다음 prepare()에서 텍스처를 다시 만들게 한다. */
  refresh() {
    this.dirty = true
  }

  /** 형상이나 설정이 바뀌었으면 텍스처를 다시 만든다. 장면을 그리기 전에 부른다. */
  prepare(renderer: WebGLRenderer) {
    if (!this.dirty) return
    this.dirty = false
    const { x: width, y: depth } = this.size
    const previousTarget = renderer.getRenderTarget()

    const camera = this.captureCamera
    camera.left = -width / 2
    camera.right = width / 2
    camera.top = depth / 2
    camera.bottom = -depth / 2
    camera.near = 0
    camera.far = contact.wideRange + 0.01
    // 바닥에 놓인 면이 근평면에 걸리지 않게 조금 아래에 둔다
    camera.position.set(this.position.x, -0.01, this.position.z)
    camera.updateProjectionMatrix()
    heightMaterial.uniforms.nearRange.value = contact.nearRange
    heightMaterial.uniforms.wideRange.value = contact.wideRange
    renderer.setRenderTarget(this.target)
    renderer.render(this.captureScene, camera)

    const { map, nearStep, wideStep } = blurMaterial.uniforms
    map.value = this.target.texture
    nearStep.value.set(contact.nearBlur / width, 0)
    wideStep.value.set(contact.wideBlur / width, 0)
    renderer.setRenderTarget(pingTarget)
    blurQuad.render(renderer)

    map.value = pingTarget.texture
    nearStep.value.set(0, contact.nearBlur / depth)
    wideStep.value.set(0, contact.wideBlur / depth)
    renderer.setRenderTarget(this.target)
    blurQuad.render(renderer)

    renderer.setRenderTarget(previousTarget)
    this.material.uniforms.nearStrength.value = contact.nearStrength
    this.material.uniforms.wideStrength.value = contact.wideStrength
  }
}
