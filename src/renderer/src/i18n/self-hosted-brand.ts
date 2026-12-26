import type { PostProcessorModule } from 'i18next'

const BRAND_PATTERN = /(?<![A-Za-z0-9_./:-])Orca(?![A-Za-z0-9_/-])/g
const UPPER_BRAND_PATTERN = /(?<![A-Za-z0-9_./:-])ORCA(?![A-Za-z0-9_/-])/g

export function brandSelfHostedText(text: string): string {
  let result = text.includes('Orca') ? text.replace(BRAND_PATTERN, 'Mygorca') : text
  if (result.includes('ORCA')) {
    result = result.replace(UPPER_BRAND_PATTERN, 'MYGORCA')
  }
  return result
}

export const MYGORCA_BRAND_POST_PROCESSOR_NAME = 'mygorcaBrand'
export const MYGORCA_GITHUB_URL = 'https://github.com/zbl-jerry/mygorca'

export const mygorcaBrandPostProcessor: PostProcessorModule = {
  type: 'postProcessor',
  name: MYGORCA_BRAND_POST_PROCESSOR_NAME,
  process(value: string): string {
    return typeof value === 'string' ? brandSelfHostedText(value) : value
  }
}
