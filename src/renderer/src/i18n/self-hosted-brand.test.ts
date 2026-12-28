import { describe, expect, it } from 'vitest'
import { brandSelfHostedText } from './self-hosted-brand'

describe('brandSelfHostedText', () => {
  it('replaces standalone brand occurrences across Latin and CJK copy', () => {
    expect(brandSelfHostedText('Orca')).toBe('Mygorca')
    expect(brandSelfHostedText('ORCA')).toBe('MYGORCA')
    expect(brandSelfHostedText('Welcome to Orca')).toBe('Welcome to Mygorca')
    expect(brandSelfHostedText('欢迎使用 Orca')).toBe('欢迎使用 Mygorca')
    expect(brandSelfHostedText('欢迎使用Orca工作区')).toBe('欢迎使用Mygorca工作区')
    expect(brandSelfHostedText("Orca's server and Orca’s settings")).toBe(
      "Mygorca's server and Mygorca’s settings"
    )
    expect(brandSelfHostedText('Remote Orca Servers · Orca Dark')).toBe(
      'Remote Mygorca Servers · Mygorca Dark'
    )
    expect(brandSelfHostedText('Non-Orca worktrees and Orca-created branches')).toBe(
      'Non-Mygorca worktrees and Mygorca-created branches'
    )
    expect(brandSelfHostedText('Orca-managed Codex account · Orca-线性')).toBe(
      'Mygorca-managed Codex account · Mygorca-线性'
    )
    expect(brandSelfHostedText('Mygorca')).toBe('Mygorca')
  })

  it('preserves lowercase technical identifiers, CLI commands, schemes and domains', () => {
    expect(brandSelfHostedText('Run `orca auth login` on orcad')).toBe(
      'Run `orca auth login` on orcad'
    )
    expect(brandSelfHostedText('Open orca://pair or https://login.onorca.dev')).toBe(
      'Open orca://pair or https://login.onorca.dev'
    )
    expect(brandSelfHostedText('Set ORCA_USER_DATA in ~/.orca-remote/orca-data.json')).toBe(
      'Set ORCA_USER_DATA in ~/.orca-remote/orca-data.json'
    )
  })
})
