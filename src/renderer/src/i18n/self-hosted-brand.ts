import type { PostProcessorModule } from 'i18next'

const BRAND_PATTERN = /(?<![A-Za-z0-9_./:-])Orca(?![A-Za-z0-9_/-])/g

export function brandSelfHostedText(text: string): string {
  return text.includes('Orca') ? text.replace(BRAND_PATTERN, 'Mygorca') : text
}

export const MYGORCA_BRAND_POST_PROCESSOR_NAME = 'mygorcaBrand'

export const mygorcaBrandPostProcessor: PostProcessorModule = {
  type: 'postProcessor',
  name: MYGORCA_BRAND_POST_PROCESSOR_NAME,
  process(value: string): string {
    return typeof value === 'string' ? brandSelfHostedText(value) : value
  }
}
