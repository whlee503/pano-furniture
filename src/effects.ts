/** 켜고 끌 수 있는 효과. 끄면 화면뿐 아니라 GPU가 하는 일에서도 빠진다. */
export const effects = {
  sunlight: true,
  environment: true,
  probes: true,
  sunShadow: true,
  contactShadow: true,
}

export type EffectName = keyof typeof effects

export const effectLabels: Record<EffectName, string> = {
  sunlight: '직접광',
  environment: '환경광',
  probes: '위치별 간접광',
  sunShadow: '햇빛 그림자',
  contactShadow: '접촉 그림자',
}
