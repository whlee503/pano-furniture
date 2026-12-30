import type { Material, WebGLProgramParametersWithUniforms } from 'three'

type Shader = WebGLProgramParametersWithUniforms

/**
 * three.js가 만든 셰이더의 일부를 바꾼다. 같은 머티리얼에 여러 번 불러 겹쳐 쓸 수 있다.
 *
 * name은 프로그램 캐시의 키가 된다. 바꾸는 내용이 다르면 이름도 달라야 한다. three.js는
 * 설정과 키가 같은 머티리얼끼리 컴파일한 셰이더를 함께 쓰기 때문이다.
 */
export function patchMaterial(material: Material, name: string, patch: (shader: Shader) => void) {
  const previousPatch = material.onBeforeCompile
  // 처음이면 three.js의 기본 키(빈 함수의 문자열)라 이름만 남긴다
  const previousKey = Object.hasOwn(material, 'customProgramCacheKey') ? material.customProgramCacheKey() : ''
  material.onBeforeCompile = (shader, renderer) => {
    previousPatch.call(material, shader, renderer)
    patch(shader)
  }
  material.customProgramCacheKey = () => `${previousKey}|${name}`
  material.needsUpdate = true
}

/** 정확히 한 번 나오는 문자열을 바꾼다. three.js 버전이 달라져 찾지 못하면 바로 오류를 낸다. */
export function replaceOnce(source: string, search: string, replacement: string) {
  const count = source.split(search).length - 1
  if (count !== 1) throw new Error(`셰이더에서 바꿀 곳이 ${count}곳입니다 (1곳이어야 함): ${search}`)
  return source.replace(search, () => replacement)
}
