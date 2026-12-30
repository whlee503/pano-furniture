import { WebGLRenderer } from 'three'
import { effects, type EffectName } from './effects'
import { GpuTimer, median, quartiles } from './gpuTimer'

const ROUNDS = 80
const WARMUP = 10

export interface Benchmark {
  renderer: WebGLRenderer
  /** effects를 장면에 반영한다 */
  apply: () => void
  draw: () => void
  /** 접촉 그림자 텍스처를 모두 다시 만든다 */
  rebuildContact: () => void
  onProgress: (text: string) => void
}

export interface BenchmarkResult {
  resolution: string
  gpu: string
  browser: string
  rounds: number
  /** 한 장을 그리는 시간의 중앙값 (ms) */
  frame: Record<'all' | EffectName | 'none', number>
  /** 효과를 끄면 줄어드는 시간의 중앙값 (ms) */
  cost: Record<EffectName, number>
  /** 위 값의 사분위 범위 (ms). 0을 걸치면 차이를 가려낼 수 없다는 뜻이다 */
  spread: Record<EffectName, [number, number]>
  contactRebuild: number
}

/** 효과를 하나씩 끄고 GPU 시간을 비교한다. 확장이 없으면 null. */
export async function runBenchmark(options: Benchmark): Promise<BenchmarkResult | null> {
  const { renderer, apply, draw, rebuildContact, onProgress } = options
  const timer = new GpuTimer(renderer)
  if (!timer.supported) return null

  const names = Object.keys(effects) as EffectName[]
  const saved = { ...effects }
  /** 하나를 끄거나(name), 모두 끄거나('none'), 모두 켠다('all') */
  const use = (name: 'all' | 'none' | EffectName) => {
    for (const effect of names) effects[effect] = name !== 'none' && name !== effect
    apply()
  }
  const cases = [...names, 'none'] as const
  const samples: Record<string, number[]> = { all: [] }
  const costs: Record<string, number[]> = {}
  for (const name of cases) {
    samples[name] = []
    costs[name] = []
  }
  const rebuilds: number[] = []

  try {
    // 셰이더 컴파일이 섞이지 않고 GPU 클럭이 올라오도록 먼저 그려 둔다
    for (let i = 0; i < WARMUP; i++) {
      for (const name of ['all', ...cases] as const) {
        use(name)
        await timer.time(draw)
      }
      await timer.time(rebuildContact)
    }
    let failures = 0
    const measure = async (work: () => void) => {
      for (;;) {
        const time = await timer.time(work)
        if (time !== null) return time
        if (++failures > ROUNDS) throw new Error('측정이 자꾸 끊겨 끝내지 못했습니다')
      }
    }
    for (let round = 0; round < ROUNDS; round++) {
      // 켬-끔-끔-켬으로 재면 GPU 클럭이 서서히 변해도 켬과 끔에 똑같이 섞인다.
      // 앞에 무엇을 그렸는지도 한쪽에 치우치지 않게 효과의 순서를 바퀴마다 바꾼다
      for (let i = 0; i < cases.length; i++) {
        const name = cases[(i + round) % cases.length]
        use('all')
        const on1 = await measure(draw)
        use(name)
        const off1 = await measure(draw)
        const off2 = await measure(draw)
        use('all')
        const on2 = await measure(draw)
        samples.all.push((on1 + on2) / 2)
        samples[name].push((off1 + off2) / 2)
        costs[name].push((on1 + on2 - off1 - off2) / 2)
      }
      rebuilds.push(await measure(rebuildContact))
      onProgress(`GPU 시간 재는 중… ${round + 1}/${ROUNDS}`)
    }
  } finally {
    Object.assign(effects, saved)
    apply()
  }

  const gl = renderer.getContext()
  const info = gl.getExtension('WEBGL_debug_renderer_info')
  const medians = (source: Record<string, number[]>) =>
    Object.fromEntries(Object.entries(source).map(([name, values]) => [name, median(values)]))
  return {
    resolution: `${gl.drawingBufferWidth}x${gl.drawingBufferHeight}`,
    gpu: info ? gl.getParameter(info.UNMASKED_RENDERER_WEBGL) : '알 수 없음',
    browser: navigator.userAgent.match(/Chrome\/[\d.]+/)?.[0] ?? navigator.userAgent,
    rounds: ROUNDS,
    frame: medians(samples) as BenchmarkResult['frame'],
    cost: medians(costs) as BenchmarkResult['cost'],
    spread: Object.fromEntries(names.map((name) => [name, quartiles(costs[name])])) as BenchmarkResult['spread'],
    contactRebuild: median(rebuilds),
  }
}
