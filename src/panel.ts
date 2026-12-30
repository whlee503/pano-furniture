import type { Arrange } from './arrange'
import { Table, type Furniture, type TableSize } from './furniture'

const tableRows: { key: keyof TableSize; name: string; min: number; max: number; step: number }[] = [
  { key: 'width', name: '폭', min: 0.4, max: 2, step: 0.01 },
  { key: 'depth', name: '깊이', min: 0.3, max: 1.2, step: 0.01 },
  { key: 'height', name: '높이', min: 0.25, max: 1.1, step: 0.01 },
  { key: 'legThickness', name: '다리 굵기', min: 0.02, max: 0.12, step: 0.005 },
]

/** 고른 가구의 회전과 치수를 바꾸는 패널. */
export function createPanel(element: HTMLElement, arrange: Arrange) {
  /** 슬라이더를 실제 값에 맞추는 함수들 */
  let syncs: (() => void)[] = []
  arrange.onEdit = () => syncs.forEach((sync) => sync())

  function addSlider(
    name: string,
    range: { min: number; max: number; step: number },
    read: () => number,
    write: (value: number) => void,
    format: (value: number) => string,
  ) {
    const label = document.createElement('label')
    const title = document.createElement('span')
    const input = document.createElement('input')
    const output = document.createElement('output')
    title.textContent = name
    input.type = 'range'
    input.min = String(range.min)
    input.max = String(range.max)
    input.step = String(range.step)
    const sync = () => {
      input.value = String(read())
      output.textContent = format(read())
    }
    sync()
    syncs.push(sync)
    input.addEventListener('input', () => {
      write(Number(input.value))
      // 놓을 수 없어 되돌려졌을 수 있으므로 실제 값을 다시 읽는다
      sync()
    })
    label.append(title, input, output)
    element.append(label)
  }

  arrange.onSelect = (item: Furniture | null) => {
    syncs = []
    element.replaceChildren()
    element.hidden = item === null
    if (!item) return

    const heading = document.createElement('h2')
    heading.textContent = item.label
    element.append(heading)

    addSlider(
      '회전',
      { min: 0, max: 359, step: 1 },
      () => ((Math.round(item.placement.rotationDeg) % 360) + 360) % 360,
      (rotationDeg) => {
        const before = item.placement
        arrange.change(
          item,
          () => (item.placement = { ...before, rotationDeg }),
          () => (item.placement = before),
        )
      },
      (value) => `${value}°`,
    )

    if (item instanceof Table) {
      for (const { key, name, ...range } of tableRows) {
        addSlider(
          name,
          range,
          () => item.size[key],
          (value) => {
            const before = item.size[key]
            const resize = (next: number) => {
              item.size[key] = next
              item.rebuild()
            }
            arrange.change(item, () => resize(value), () => resize(before))
          },
          (value) => `${(value * 100).toFixed(key === 'legThickness' ? 1 : 0)}cm`,
        )
      }
    }
  }
}
