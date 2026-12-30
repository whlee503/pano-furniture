import {
  BackSide,
  BoxGeometry,
  Mesh,
  ShaderMaterial,
  type Texture,
} from 'three'

/**
 * equirect 파노라마를 직접 읽어 그리는 배경.
 *
 * scene.background에 equirect 텍스처를 넣으면 three.js가 한 면이 (이미지 높이)인
 * 큐브맵으로 다시 그려 메모리를 약 3배 쓴다. 여기서는 원본을 그대로 샘플링한다.
 * 방향을 UV로 바꾸는 equirectUv()는 three.js의 것을 쓰므로 환경광과 방향이 같다.
 *
 * 이미지는 tools/bake_background.py가 톤매핑까지 마친 sRGB JPG다. 그래서 여기서는 톤매핑을
 * 하지 않고, 텍스처를 읽을 때 선형으로 풀린 값을 다시 sRGB로 바꾸기만 한다.
 * renderer.toneMappingExposure를 바꾸면 가구만 바뀌고 배경은 그대로다. 노출을 바꾸려면
 * 스크립트의 EXPOSURE도 함께 바꿔 다시 구워야 한다.
 */
export class Sky extends Mesh<BoxGeometry, ShaderMaterial> {
  constructor() {
    super(
      new BoxGeometry(2, 2, 2),
      new ShaderMaterial({
        name: 'EquirectSky',
        uniforms: { map: { value: null } },
        vertexShader: /* glsl */ `
          varying vec3 vDirection;
          void main() {
            // 회전 전의 방향. 메시를 돌리면 파노라마가 함께 돈다
            vDirection = position;
            gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
          }
        `,
        fragmentShader: /* glsl */ `
          #include <common>
          uniform sampler2D map;
          varying vec3 vDirection;
          void main() {
            gl_FragColor = vec4(texture2D(map, equirectUv(normalize(vDirection))).rgb, 1.0);
            #include <colorspace_fragment>
          }
        `,
        side: BackSide,
        toneMapped: false,
        depthTest: false,
        depthWrite: false,
      }),
    )
    this.renderOrder = -1
    this.frustumCulled = false
    this.visible = false
  }

  setMap(texture: Texture) {
    this.material.uniforms.map.value = texture
    this.visible = true
  }
}
