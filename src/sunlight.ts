import {
  DirectionalLight,
  AlwaysStencilFunc,
  Group,
  MathUtils,
  Mesh,
  ReplaceStencilOp,
  ShadowMaterial,
  ShapeGeometry,
  Vector3,
} from 'three'
import { room, sun } from './config'
import { FLOOR_STENCIL } from './contactShadow'
import { floorShape } from './floor'
import light from './light.json'
import { patchMaterial, replaceOnce } from './patchMaterial'
import { scaleSunPatch, sunPatchGlsl, sunPatchUniforms } from './sunPatch'

const DISTANCE = 10
/** 방 전체가 들어가는 그림자 카메라의 반폭 (카메라 높이에 대한 배수) */
const HALF_SIZE = 3.9

/**
 * 창으로 들어오는 햇빛과, 그 그림자만 받는 투명한 바닥.
 *
 * 태양은 파노라마에 찍히지 않아 환경광에 들어 있지 않다. 그래서 환경맵은 그대로 두고
 * 햇빛만 더한다. 햇빛은 사진 속 바닥에 햇빛이 든 자국으로 이어지는 공간에만 비친다.
 */
export class Sunlight extends Group {
  readonly light = new DirectionalLight(0xffffff, sun.intensity)
  /** 해를 향하는 단위 벡터 (월드) */
  readonly direction = new Vector3()

  private readonly material = new ShadowMaterial()
  private readonly skyShadow = {
    skyShadowStrength: { value: 0 },
    /** 그림자맵의 UV로 바꾼 반지름 */
    skyShadowRadius: { value: 0 },
  }
  private readonly floor = new Mesh(undefined, this.material)
  private floorHeight = 0

  constructor() {
    super()
    this.light.castShadow = true
    this.light.shadow.mapSize.set(2048, 2048)
    // 면이 자기 자신에게 그림자를 드리우는 얼룩을 막는다
    this.light.shadow.normalBias = 0.02
    this.add(this.light, this.light.target)

    this.material.depthWrite = false
    // 그림자의 색으로 쓰는 바닥 이미지는 이미 톤매핑한 것이다
    this.material.toneMapped = false
    this.showShadedFloor()
    // 화면에서 바닥으로 보이는 픽셀을 표시해 접촉 그림자가 그 안에만 그려지게 한다
    this.material.stencilWrite = true
    this.material.stencilFunc = AlwaysStencilFunc
    this.material.stencilRef = FLOOR_STENCIL
    this.material.stencilZPass = ReplaceStencilOp
    this.floor.renderOrder = 1
    this.floor.receiveShadow = true
    this.add(this.floor)
  }

  /** config의 값을 반영한다. 방향은 파노라마와 같은 각도로 돌린다. */
  update() {
    const h = room.cameraHeight
    this.direction
      .fromArray(light.sun)
      .applyAxisAngle(new Vector3(0, 1, 0), MathUtils.degToRad(room.rotationDeg))
    this.light.position.copy(this.direction).multiplyScalar(DISTANCE)
    this.light.intensity = sun.intensity
    this.light.shadow.radius = sun.shadowRadius

    const shadowCamera = this.light.shadow.camera
    shadowCamera.left = shadowCamera.bottom = -HALF_SIZE * h
    shadowCamera.right = shadowCamera.top = HALF_SIZE * h
    shadowCamera.near = 0.5
    shadowCamera.far = DISTANCE * 2
    shadowCamera.updateProjectionMatrix()

    this.skyShadow.skyShadowStrength.value = sun.skyShadowStrength
    this.skyShadow.skyShadowRadius.value = sun.skyShadowRadius / (HALF_SIZE * h * 2)
    scaleSunPatch(h)
    sunPatchUniforms.sunPatchDirection.value.copy(this.direction)

    if (this.floorHeight !== h) {
      this.floorHeight = h
      this.floor.geometry.dispose()
      this.floor.geometry = new ShapeGeometry(floorShape()).rotateX(-Math.PI / 2)
    }
  }

  /**
   * 그림자를 검정 대신, 햇빛이 들지 않았을 때의 바닥 이미지로 덮는다.
   *
   * 햇빛이 든 바닥은 사진에서 하얗게 날아가 있어, 검정을 섞으면 무늬 없는 회색이 된다.
   * 사진에서 이미 그늘인 곳에는 그리지 않으므로 창틀 그림자와 겹쳐도 두 번 어두워지지 않는다.
   *
   * 햇빛이 없는 바닥에도 창 반대쪽으로 넓고 연한 그림자가 진다. 창으로 들어온 하늘빛이 가려지기
   * 때문이다. 햇빛의 그림자맵을 넓게 흐려 근사한다. 햇빛이 직접 드는 곳에서는 하늘빛의 몫이
   * 작아 그리지 않는다.
   */
  private showShadedFloor() {
    patchMaterial(this.material, 'shadedFloor', (shader) => {
      Object.assign(shader.uniforms, sunPatchUniforms, this.skyShadow)
      shader.vertexShader = replaceOnce(shader.vertexShader, '#include <common>', '#include <common>\nvarying vec3 vFloor;')
      shader.vertexShader = replaceOnce(
        shader.vertexShader,
        '#include <begin_vertex>',
        '#include <begin_vertex>\nvFloor = (modelMatrix * vec4(position, 1.0)).xyz;',
      )
      shader.fragmentShader = replaceOnce(
        shader.fragmentShader,
        '#include <common>',
        `#include <common>
        varying vec3 vFloor;
        uniform sampler2D shadedFloorMap;
        uniform float skyShadowStrength;
        uniform float skyShadowRadius;
        ${sunPatchGlsl}`,
      )
      shader.fragmentShader = replaceOnce(
        shader.fragmentShader,
        '#include <shadowmask_pars_fragment>',
        /* glsl */ `
        #include <shadowmask_pars_fragment>
        #define SKY_TAPS 12
        /** 그림자맵을 넓은 원 안에서 읽어 가려진 비율을 구한다. 가운데일수록 무겁게 센다 */
        float getSkyBlocked() {
          #if defined( USE_SHADOWMAP ) && NUM_DIR_LIGHT_SHADOWS > 0
            vec3 coord = vDirectionalShadowCoord[0].xyz / vDirectionalShadowCoord[0].w;
            coord.z += directionalLightShadows[0].shadowBias;
            // 픽셀마다 돌려 읽어 겹친 윤곽이 보이지 않게 한다
            float phi = interleavedGradientNoise(gl_FragCoord.xy) * PI2;
            float lit = 0.0;
            float total = 0.0;
            for (int i = 0; i < SKY_TAPS; i++) {
              vec2 offset = vogelDiskSample(i, SKY_TAPS, phi);
              float weight = exp(-2.0 * dot(offset, offset));
              lit += weight * texture(directionalShadowMap[0], vec3(coord.xy + offset * skyShadowRadius, coord.z));
              total += weight;
            }
            return 1.0 - lit / total;
          #else
            return 0.0;
          #endif
        }`,
      )
      // 아래에서 화면에 나갈 값으로 직접 섞으므로 색공간을 바꾸지 않는다
      shader.fragmentShader = replaceOnce(shader.fragmentShader, '#include <colorspace_fragment>', '')
      shader.fragmentShader = replaceOnce(
        shader.fragmentShader,
        'gl_FragColor = vec4( color, opacity * ( 1.0 - getShadowMask() ) );',
        /* glsl */ `
        vec2 floorUv = sunPatchUv(vFloor);
        float sunlit = texture2D(sunPatchMap, floorUv).g;
        float shaded = sunlit * (1.0 - getShadowMask());
        float remaining = 1.0 - skyShadowStrength * getSkyBlocked() * (1.0 - sunlit + shaded);
        // 섞기가 sRGB로 바뀐 색에서 일어나므로 남는 빛의 비율도 바꿔 준다
        remaining = pow(remaining, 1.0 / 2.2);
        // 원하는 결과는 (사진 * (1 - shaded) + 그늘진 바닥 * shaded) * remaining
        float alpha = 1.0 - (1.0 - shaded) * remaining;
        vec3 floorColor = texture2D(shadedFloorMap, floorUv).rgb;
        gl_FragColor = vec4(floorColor * shaded * remaining / max(alpha, 1e-4), alpha);`,
      )
    })
  }
}
