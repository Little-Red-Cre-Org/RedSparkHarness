/** Native registry execution with an isolated synthetic window and image. */
import { afterEach, expect, it, vi } from 'vitest'
import { brandString } from '@redspark/rsh-brand'
import { NativeAgentId, NativeAgentRegistry } from '@redspark/rsh-native-agent'
import { NativeScope } from '@redspark/rsh-native-runtime'
import { NativeToolRegistry, type NativeToolApprovalOutcome, type NativeToolApprovalRequest, type NativeToolExecution } from '@redspark/rsh-native-tools'
import { ToolCallId } from '@redspark/rsh-llm/native'
import { Session, SessionId, SESSION_FORMAT_VERSION } from '@redspark/rsh-session/native'
import type { NativeActiveSessionOwner } from '@redspark/rsh-native-session-execution/active-session-protocol'
import type { ImageAttachmentRef } from '@redspark/rsh-attachment/native'
import { ComputerUseTools } from '../src/tools.ts'
import type { ComputerUseDriver, DriverElement } from '../src/types.ts'

const leases: (() => Promise<void>)[] = []

afterEach(async () => {
  for (const release of leases.splice(0).reverse()) await release()
  vi.restoreAllMocks()
})

function fixture(options: { vision?: boolean; unavailable?: boolean } = {}) {
  const scope = new NativeScope()
  const agents = new NativeAgentRegistry({ emit() {} })
  const registry = new NativeToolRegistry(agents, scope)
  const id = SessionId('computer-use-fixture')
  const agent = { scope, id: NativeAgentId(id) }
  const release = agents.register(agent)
  const session = Session.create(id, undefined, { version: SESSION_FORMAT_VERSION, id, createdAt: 0, isSeeded: false })
  if (options.vision === true) {
    const header = {
      config: { model: 'vision-fixture', provider: 'fixture' },
    } as ReturnType<typeof session.requestHeader>
    vi.spyOn(session, 'requestHeader').mockReturnValue(header)
  }
  const owner = { session, agent, invocation: 'root' } as NativeActiveSessionOwner
  const live = vi.fn(() => true)
  const token = brandString<DriverElement>('private-driver-token')
  const window = { pid: 782, id: 184n, app: 'Calculator', title: 'Calculator — fixture' }
  const pixels = Uint8Array.of(1, 2, 3)
  const attachment: ImageAttachmentRef = {
    attachmentId: brandString<ImageAttachmentRef['attachmentId']>('fixture-image'),
    mediaType: 'image/webp', bytes: 3, width: 1, height: 1,
  }
  const saveImage = vi.fn(async () => attachment)
  const driver = {
    discover: vi.fn(async () => [window]),
    pin: vi.fn<ComputerUseDriver['pin']>(async target => target),
    current: vi.fn(async () => true),
    observe: vi.fn<ComputerUseDriver['observe']>(async () => ({
      partial: false, elements: [{ role: 'button', depth: 1, label: 'Add', token }], screenshot: pixels,
    })),
    act: vi.fn<ComputerUseDriver['act']>(async () => 'unverifiable'),
    end: vi.fn(async () => {}),
    close: vi.fn(async () => {}),
  } satisfies ComputerUseDriver
  const open = vi.fn(async () => driver)
  if (options.unavailable === true) open.mockRejectedValueOnce(new Error('fixture platform missing'))
  const active = {
    owner: (candidate: typeof agent, exact: Session) => candidate === agent && exact === session && live() ? owner : undefined,
  }
  const module = new ComputerUseTools(active, {
    imageLimits: { mediaTypes: ['image/png', 'image/webp'], maxImageBytes: 1000, maxMessageImageBytes: 1000,
      maxImagesPerMessage: 1, maxImageDimension: 100, maxImagePixels: 10_000 },
    saveImage,
  }, {
    resolveModel: async (provider, model) => ({ provider, id: model, name: model, inputModalities: ['image'] }),
  }, open)
  const registered = module.contributions().map(tool => registry.registerValueTool(tool, scope))
  leases.push(async () => {
    for (const unregister of registered) await unregister()
    await release()
    await module.close()
  })
  let answer: NativeToolApprovalOutcome = 'allowed-once'
  const request = vi.fn(async (_request: NativeToolApprovalRequest) => answer)
  const authority = { request, authorize: vi.fn(async () => {}) } satisfies NativeToolExecution['approvalAuthority']
  const call = (name: string, args: unknown, override: Partial<NativeToolExecution> = {}) => registry.execute({
    session, agent, callId: ToolCallId('computer-use-call'), name: 'computer_use_' + name, arguments: args,
    signal: new AbortController().signal, turn: 1, approvalAuthority: authority,
    appendEvent: async (type, data, ...opts) => session.append(type, data, ...opts), ...override,
  })
  const discover = async () => {
    const result = await call('discover', { app: 'Calculator' })
    return (result.value as { windows: { window: string }[] }).windows[0]!.window
  }
  return { request, authority, open, driver, window, call, discover, live, registry, registered, module, saveImage, owner,
    setAnswer(value: NativeToolApprovalOutcome) { answer = value } }
}

it('detaches an unrelated owner without waiting for the pending driver open', async () => {
  const f = fixture()
  const unrelated = fixture().owner
  const entered = Promise.withResolvers<undefined>()
  const opening = Promise.withResolvers<typeof f.driver>()
  f.open.mockImplementationOnce(() => {
    entered.resolve(undefined)
    return opening.promise
  })
  const discover = f.discover()
  await entered.promise
  let settled = false
  const detached = f.module.release(unrelated).then(() => { settled = true })
  try {
    await new Promise<void>(resolve => setImmediate(resolve))
    expect(settled).toBe(true)
  } finally {
    opening.resolve(f.driver)
    await Promise.all([detached, discover])
  }
  expect(f.driver.end).not.toHaveBeenCalled()
})

it('requires an exact owner and one-call owner authority before loading the platform', async () => {
  const f = fixture({ unavailable: true })
  f.setAnswer('rejected')
  await expect(f.call('discover', { app: 'Calculator' })).resolves.toMatchObject({ isError: true })
  expect(f.open).not.toHaveBeenCalled()
  expect(f.request).toHaveBeenCalledWith(expect.objectContaining({
    authority: 'session-owner', reason: 'List visible desktop windows in "Calculator".',
  }))
  expect(f.request.mock.calls[0]?.[0]).not.toHaveProperty('sessionGrant')
  expect(f.authority.authorize).not.toHaveBeenCalled()
  f.setAnswer('allowed-once')
  f.live.mockReturnValueOnce(false)
  await expect(f.call('discover', { app: 'Calculator' })).resolves.toMatchObject({ isError: true })
  expect(f.open).not.toHaveBeenCalled()
  await expect(f.call('discover', { app: 'Calculator' })).resolves.toMatchObject({ value: { status: 'refused' } })
  await expect(f.discover()).resolves.toEqual(expect.any(String))
  expect(f.open).toHaveBeenCalledTimes(2)
})

it('aborts an action already in the driver when its owner detaches', async () => {
  const f = fixture()
  const window = await f.discover()
  const observed = await f.call('observe', { window })
  const element = (observed.value as { elements: { element: string }[] }).elements[0]!.element
  const entered = Promise.withResolvers<AbortSignal>()
  const finish = Promise.withResolvers<'refused'>()
  f.driver.act.mockImplementationOnce(async (_window, _lease, _token, _action, signal) => {
    entered.resolve(signal)
    return finish.promise
  })
  const action = f.call('act', { window, element, action: 'click' })
  const active = await entered.promise
  const detached = f.module.release(f.owner)
  try {
    expect(active.aborted).toBe(true)
    expect(f.driver.end).not.toHaveBeenCalled()
  } finally {
    finish.resolve('refused')
    await Promise.all([action, detached])
  }
  expect(f.driver.end).toHaveBeenCalledOnce()
})

it('persists only the screenshot reference and consumes the observed element after one background action', async () => {
  const f = fixture({ vision: true })
  expect(f.registry.sdkSchemas().map(schema => schema.name)).toEqual([
    'computer_use_discover', 'computer_use_observe', 'computer_use_act',
  ])
  const window = await f.discover()
  const observed = await f.call('observe', { window, screenshot: true })
  expect(observed).toMatchObject({ content: [{ type: 'text' }, { type: 'image', attachment: { attachmentId: 'fixture-image', mediaType: 'image/webp' } }],
    meta: { windowTitle: 'Calculator — fixture' }, value: { status: 'confirmed', screenshot: 'attached' } })
  expect(JSON.stringify(observed)).not.toContain('private-driver-token')
  expect(f.saveImage).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ mediaType: 'image/png' }))
  const element = (observed.value as { elements: { element: string }[] }).elements[0]!.element
  await expect(f.call('act', { window, element, action: 'click' })).resolves.toMatchObject({ value: { status: 'unverifiable' } })
  await expect(f.call('act', { window, element, action: 'click' })).resolves.toMatchObject({ value: { status: 'refused' } })
  expect(f.driver.act).toHaveBeenCalledTimes(1)
  expect(f.request).toHaveBeenCalledWith(expect.objectContaining({ reason: 'Click "Add" in "Calculator — fixture" in "Calculator".' }))
})

it('keeps AX available for a text route, rechecks the target and removes registered tools on release', async () => {
  const f = fixture()
  const window = await f.discover()
  const observed = await f.call('observe', { window, screenshot: true })
  const element = (observed.value as { elements: { element: string }[] }).elements[0]!.element
  expect(observed).toMatchObject({ content: [{ type: 'text' }], value: { screenshot: 'unavailable', status: 'unverifiable' } })
  expect(f.driver.observe).toHaveBeenCalledWith(f.window, expect.any(String), 0, expect.any(AbortSignal))
  expect(f.saveImage).not.toHaveBeenCalled()
  f.driver.current.mockResolvedValueOnce(false)
  await expect(f.call('act', { window, element, action: 'click' })).resolves.toMatchObject({ value: { status: 'refused' } })
  expect(f.driver.act).not.toHaveBeenCalled()
  f.live.mockReturnValue(false)
  await expect(f.call('observe', { window })).resolves.toMatchObject({ value: { status: 'refused' } })
  for (const unregister of f.registered) await unregister()
  expect(f.registry.modelSchemas()).toEqual([])
})

it('keeps controls beyond row 48 by pruning blank layout rows only in dense observations', async () => {
  const f = fixture()
  const window = await f.discover()
  const blank = { role: 'panel', depth: 2 }
  const layout = [blank, { role: 'section', depth: 3, label: ' \uFFFC\t\uFFFC ', value: '' }]
  const meaningful = [
    { role: 'section', depth: 2, label: 'Changes' },
    { role: 'panel', depth: 3, label: '', value: '2 changed files' },
    ...Array.from({ length: 38 }, (_, i) => ({ role: 'button', depth: 4, label: `Control ${i}` })),
    { role: 'button', depth: 16, label: 'Commit', token: brandString<DriverElement>('fixture-commit-token') },
    ...Array.from({ length: 7 }, (_, i) => ({ role: 'button', depth: 4, label: `After ${i}` })),
  ]
  const layouts = Array.from({ length: 8 }, () => layout).flat()
  f.driver.observe.mockResolvedValueOnce({ partial: false, elements: [...layouts, ...meaningful] })
  const observed = await f.call('observe', { window })
  const result = observed.value as { partial: boolean; status: string; elements: { label?: string; element?: string }[] }
  expect(result).toMatchObject({ partial: true, status: 'unverifiable' })
  expect(result.elements.map(row => row.label)).toEqual(meaningful.map(row => row.label))
  expect(result.elements).toHaveLength(48)
  expect(result.elements[40]?.element).toBeTypeOf('string')

  f.driver.observe.mockResolvedValueOnce({ partial: false, elements: [blank, ...meaningful.slice(0, 47)] })
  const compact = (await f.call('observe', { window })).value as typeof result
  expect(compact).toMatchObject({ partial: false, status: 'confirmed' })
  expect(compact.elements[0]).toEqual(blank)
})
