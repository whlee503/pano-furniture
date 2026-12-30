import type { WebGLRenderer } from 'three'

/** @types에 없는 WebGL 확장의 상수 */
interface TimerExtension {
  TIME_ELAPSED_EXT: number
  GPU_DISJOINT_EXT: number
}

/** 재기 전에 미리 그리는 횟수 */
const SPIN_UP = 40

/**
 * GPU가 실제로 일한 시간을 잰다. 화면 주사율에 묶이는 프레임 시간과 달리 작은 차이도 보인다.
 * OpenGL의 GL_TIME_ELAPSED 쿼리와 같다.
 */
export class GpuTimer {
  private readonly gl: WebGL2RenderingContext
  private readonly extension: TimerExtension | null

  constructor(renderer: WebGLRenderer) {
    this.gl = renderer.getContext() as WebGL2RenderingContext
    this.extension = this.gl.getExtension('EXT_disjoint_timer_query_webgl2')
  }

  get supported() {
    return this.extension !== null
  }

  /**
   * draw 한 번에 걸린 GPU 시간(ms)을 돌려준다. 믿을 수 없으면 null.
   *
   * 여러 장을 한꺼번에 재면 GPU가 앞 장과 다음 장을 겹쳐 처리해 일부 비용이 숨고, 쉬던 GPU에서
   * 한 장만 재면 클럭이 낮아 값이 흔들린다. 그래서 같은 것을 여러 번 그려 클럭을 올리고,
   * 모두 끝나기를 기다린 뒤 바로 한 장만 잰다.
   */
  async time(draw: () => void): Promise<number | null> {
    const { gl, extension } = this
    if (!extension) return null
    for (let i = 0; i < SPIN_UP; i++) draw()
    // 픽셀을 읽으면 앞에서 시킨 일이 모두 끝날 때까지 기다리게 된다
    gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array(4))
    const query = gl.createQuery()
    // 지난 측정에서 남은 표시를 지운다
    gl.getParameter(extension.GPU_DISJOINT_EXT)
    gl.beginQuery(extension.TIME_ELAPSED_EXT, query)
    draw()
    gl.endQuery(extension.TIME_ELAPSED_EXT)
    gl.flush()
    while (!gl.getQueryParameter(query, gl.QUERY_RESULT_AVAILABLE)) {
      await new Promise((resolve) => setTimeout(resolve, 1))
    }
    const nanoseconds = gl.getQueryParameter(query, gl.QUERY_RESULT) as number
    // 클럭이 바뀌는 등 측정이 끊겼으면 버린다
    const disjoint = gl.getParameter(extension.GPU_DISJOINT_EXT) as boolean
    gl.deleteQuery(query)
    return disjoint ? null : nanoseconds / 1e6
  }
}

export function median(values: number[]) {
  const sorted = [...values].sort((a, b) => a - b)
  const middle = sorted.length >> 1
  return sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2
}

/** 가운데 절반이 들어가는 범위 */
export function quartiles(values: number[]): [number, number] {
  const sorted = [...values].sort((a, b) => a - b)
  const at = (ratio: number) => sorted[Math.round((sorted.length - 1) * ratio)]
  return [at(0.25), at(0.75)]
}
