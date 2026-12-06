import { describe, expect, it } from 'vitest'
import { shareThroughTempFile, type TempFiles } from './temp-share.ts'

function fakeFiles(): TempFiles & { files: Map<string, string> } {
  const files = new Map<string, string>()
  return {
    files,
    async write(name, text) {
      files.set(name, text)
      return `file:///cache/${name}`
    },
    remove(name) {
      files.delete(name)
    },
  }
}

describe('sharing an export through a temporary file', () => {
  it('deletes the file (all training data) once the share sheet closes', async () => {
    const files = fakeFiles()
    const shared: string[] = []
    await shareThroughTempFile(
      files,
      async (uri) => {
        shared.push(uri)
        expect(files.files.get('export.json')).toBe('{"all":"data"}')
      },
      'export.json',
      '{"all":"data"}',
    )
    expect(shared).toEqual(['file:///cache/export.json'])
    expect(files.files.size).toBe(0)
  })

  it('deletes the file even when sharing fails, and still reports the failure', async () => {
    const files = fakeFiles()
    await expect(
      shareThroughTempFile(
        files,
        async () => {
          throw new Error('share sheet failed')
        },
        'export.json',
        '{}',
      ),
    ).rejects.toThrow('share sheet failed')
    expect(files.files.size).toBe(0)
  })
})
