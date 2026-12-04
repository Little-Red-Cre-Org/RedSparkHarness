import { afterEach, expect, it } from 'vitest'
import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { plugin as attachmentPlugin } from '@redspark/rsh-attachment-local/native'
import type { AttachmentOperations } from '@redspark/rsh-attachment/native'
import type {} from '@redspark/rsh-native-model-execution/native'
import type { NativePlugin } from '@redspark/rsh-native-runtime'
import { formatImageReadOutput, imageMediaTypeForPath, sniffImageMediaType } from '../src/read-image-core.ts'
import { resultText, startFileTools } from './native-fixture.ts'

const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGP4z8AAAAMBAQDJ/pLvAAAAAElFTkSuQmCC', 'base64')
const GIF = Buffer.from('R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7', 'base64')
const close: Array<() => Promise<void>> = []
afterEach(async () => { for (const release of close.splice(0)) await release() })

async function start(config: { maxMessageImageBytes?: number; maxImagePixels?: number; normalizedImageMaxDimension?: number } = {}) {
  let attachments!: AttachmentOperations
  const capture: NativePlugin = {
    apiVersion: 1, name: 'file-image-test', targets: ['host'], requires: ['attachments'], provides: ['model'],
    resolve: () => (context) => {
      attachments = context.require('attachments')
      context.provide('model', {
        stream() { throw new Error('Image route lookup must not start model generation') },
        async resolveModel(provider, id) {
          return { provider, id, name: id, inputModalities: id === 'vision' ? ['text', 'image'] : ['text'] }
        },
      })
    },
  }
  const test = await startFileTools(undefined, cwd => [
    { plugin: attachmentPlugin, config: { ...config, rshHome: join(cwd, '.rsh-test') } },
    { plugin: capture, config: undefined },
  ])
  close.push(() => test.close())
  const route = (model: string) => {
    const session = test.withSession(`read-image-${model}`)
    session.append('request/header', { header: { config: { provider: 'fake', model } }, reason: 'initial' })
    return session
  }
  return {
    ...test, attachments, route, vision: route('vision'),
    file: (name: string, bytes: Uint8Array | string) => writeFile(join(test.cwd, name), bytes),
  }
}

it('identifies image formats by supported extensions and complete container signatures', () => {
  expect(imageMediaTypeForPath('file.JPEG')).toBe('image/jpeg')
  expect(imageMediaTypeForPath('file.PNG')).toBe('image/png')
  expect(imageMediaTypeForPath('file.webp')).toBe('image/webp')
  expect(imageMediaTypeForPath('file.gif')).toBe('image/gif')
  expect(imageMediaTypeForPath('file.png.')).toBeUndefined()
  expect(sniffImageMediaType(PNG)).toBe('image/png')
  expect(sniffImageMediaType(GIF)).toBe('image/gif')
  expect(sniffImageMediaType(Uint8Array.from([0xff, 0xd8, 0xff]))).toBe('image/jpeg')
  expect(sniffImageMediaType(Buffer.from('RIFFxxxxWEBP'))).toBe('image/webp')
  expect(sniffImageMediaType(Buffer.from('RIFFxxxxWAVE'))).toBeUndefined()
  expect(sniffImageMediaType(PNG.subarray(0, 7))).toBeUndefined()
})

it('includes independent coordinate scales when a normalized image rounds differently on each axis', () => {
  expect(formatImageReadOutput('source.png', { attachmentId: 'picture', mediaType: 'image/png', bytes: 24,
    height: 2, width: 3, originalDimensions: { width: 5, height: 4 },
  })).toContain('multiply x coordinates by 1.67 and y coordinates by 2.00')
})

it('stores PNG and extensionless GIF and renders the verified reference alongside text', async () => {
  const test = await start()
  for (const [name, bytes, mediaType] of [['scene.png', PNG, 'image/png'], ['scene', GIF, 'image/webp']] as const) {
    await test.file(name, bytes)
    const result = await test.call('read_image', { file_path: name }, test.vision)
    const image = result.content.find(block => block.type === 'image')
    if (image === undefined) throw new Error('Expected an image from the file tool')
    expect(image.attachment).toMatchObject({ mediaType, width: 1, height: 1, name })
    expect(result.value).toMatchObject({ image: image.attachment })
    expect(resultText(result)).toContain(`${mediaType} image, 1x1 px`)
    expect((await test.attachments.readImage(image.attachment)).data.byteLength).toBeGreaterThan(0)
  }
  await expect(test.call('read', { file_path: 'scene.png' }, test.vision)).rejects.toMatchObject({ code: 'FS_NOT_TEXT' })
})

it('rejects unknown routes, text-only models, non-images, and mismatched types', async () => {
  const test = await start()
  await test.file('scene.png', PNG)
  await expect(test.call('read_image', { file_path: 'scene.png' }, test.session)).rejects.toThrow('current model route could not be resolved')
  await expect(test.call('read_image', { file_path: 'scene.png' }, test.route('text'))).rejects.toThrow('does not declare image input')
  await expect(test.call('read_image', { file_path: 'scene.png.' }, test.vision)).rejects.toThrow('does not declare a supported image format')
  await expect(test.call('read_image', { file_path: 'missing.png' }, test.vision)).rejects.toMatchObject({ code: 'FS_NOT_FOUND' })
  await test.file('bad', 'unrecognized bytes')
  await expect(test.call('read_image', { file_path: 'bad' }, test.vision)).rejects.toThrow('file content is not a supported image format')
  await test.file('wrong.jpg', PNG)
  await expect(test.call('read_image', { file_path: 'wrong.jpg' }, test.vision)).rejects.toThrow('bytes use a different image format')
  await test.file('truncated', PNG.subarray(0, 12))
  await expect(test.call('read_image', { file_path: 'truncated' }, test.vision)).rejects.toThrow('bytes do not decode as a supported')
})

it('checks the smaller aggregate limit before sniffing an extensionless file', async () => {
  const test = await start({ maxMessageImageBytes: 32 })
  await test.file('scene', PNG)
  await expect(test.call('read_image', { file_path: 'scene' }, test.vision)).rejects.toThrow(/32/u)
})
