import { join, resolve } from 'node:path'
import { expect, it } from 'vitest'
import { venvInterpreterSegments } from '#shared/editor/notebooks/notebook-venv-location'
import { findWorkspaceInterpreters } from './python-environments'

const windows = process.platform === 'win32'

it('stays inside the workspace root by whole segments, not by a ".." name prefix', async () => {
  const parent = resolve('/orca-notebook-fixture')
  const root = join(parent, 'demo')
  const rootPython = join(root, '.venv', ...venvInterpreterSegments(windows))
  const parentPython = join(parent, '.venv', ...venvInterpreterSegments(windows))
  const exists = async (path: string): Promise<boolean> =>
    path === rootPython || path === parentPython
  const find = (notebook: string): Promise<string[]> =>
    findWorkspaceInterpreters(notebook, root, process.platform, exists)

  expect(await find(join(root, '..notes', 'book.ipynb'))).toEqual([rootPython])
  expect(await find(`${root}/../other/book.ipynb`)).toEqual([])
  expect(
    await findWorkspaceInterpreters(
      join(root, 'notes', 'book.ipynb'),
      `${parent}/x/../demo`,
      process.platform,
      exists
    )
  ).toEqual([rootPython])
})
