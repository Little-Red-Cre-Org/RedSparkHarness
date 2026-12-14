import { setImmediate } from 'node:timers/promises'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { NativeScope, RuntimeEvents } from '@redspark/rsh-native-runtime'
import { NativeSkillRegistry, plugin } from '../src/native.ts'
import { isModelInvocable, isUserInvocable, renderSkillContent } from '../src/shared.ts'
import type {
  SkillCandidate, SkillDefinition, SkillInvocationPolicy, SkillLookupOptions, SkillProvider, SkillProviderObservation,
} from '../src/types.ts'

function memorySkill(name: string, description: string, rank: number, body = `${name} body.`): SkillCandidate {
  return {
    name,
    description,
    invocation: { modelInvocable: true, userInvocable: true },
    provider: 'memory',
    source: 'memory',
    rank,
    locator: { content: body },
  }
}

class MemoryProvider implements SkillProvider {
  readonly name = 'memory'
  listCalls = 0

  constructor(private candidates: SkillCandidate[]) {}

  async list(_options: SkillLookupOptions): Promise<SkillCandidate[]> {
    this.listCalls += 1
    return this.candidates
  }

  async get(candidate: SkillCandidate): Promise<SkillDefinition | undefined> {
    const locator = candidate.locator as { content: string }
    return { ...candidate, content: locator.content }
  }

  replace(candidates: SkillCandidate[]): void {
    this.candidates = candidates
  }
}

const registries: { skills: NativeSkillRegistry; events: RuntimeEvents }[] = []
afterEach(async () => {
  try {
    await Promise.all(registries.splice(0).map(async ({ skills, events }) => {
      await skills.dispose()
      await events.close()
    }))
  } finally {
    vi.restoreAllMocks()
  }
})

function makeRegistry(cacheEntries = 32) {
  const root = new NativeScope()
  const events = new RuntimeEvents()
  const skills = new NativeSkillRegistry(root, cacheEntries, events)
  registries.push({ skills, events })
  return { skills, root, events }
}

function registerProvider(ctx: ReturnType<typeof makeRegistry>, provider: SkillProvider) {
  return ctx.skills.registerProvider(ctx.root, () => provider)
}

describe('Native skill registry', () => {
  it('registers providers, resolves duplicates first-wins, and disposes providers', async () => {
    const ctx = makeRegistry()
    const provider = new MemoryProvider([
      memorySkill('z-skill', 'Z skill', 20),
      memorySkill('a-skill', 'A skill', 10),
      memorySkill('shadowed', 'Lower priority', 20),
    ])
    const overrideProvider: SkillProvider = {
      name: 'override',
      async list() {
        return [{
          name: 'shadowed',
          description: 'Higher priority',
          invocation: { modelInvocable: true, userInvocable: true },
          provider: 'override',
          source: 'override',
          rank: 5,
          locator: { content: 'Override body.' },
        }]
      },
      async get(candidate) {
        return { ...candidate, content: (candidate.locator as { content: string }).content }
      },
    }
    const disposeMemory = registerProvider(ctx, provider)
    registerProvider(ctx, overrideProvider)

    expect((await ctx.skills.list({ scope: ctx.root })).map(skill => [skill.name, skill.description, skill.provider])).toEqual([
      ['a-skill', 'A skill', 'memory'],
      ['shadowed', 'Higher priority', 'override'],
      ['z-skill', 'Z skill', 'memory'],
    ])
    expect((await ctx.skills.get('shadowed', { scope: ctx.root }))?.content).toBe('Override body.')
    const sameRankProvider: SkillProvider = {
      name: 'same-rank',
      async list() {
        return [{
          name: 'same-rank-skill',
          description: 'Same rank',
          invocation: { modelInvocable: true, userInvocable: true },
          provider: 'same-rank',
          source: 'same-rank',
          rank: 10,
          locator: { content: 'Same rank body.' },
        }]
      },
      async get(candidate) {
        return { ...candidate, content: (candidate.locator as { content: string }).content }
      },
    }
    registerProvider(ctx, sameRankProvider)
    expect((await ctx.skills.list({ scope: ctx.root })).find(skill => skill.name === 'same-rank-skill')?.provider).toBe('same-rank')
    expect(() => registerProvider(ctx, new MemoryProvider([]))).toThrow('already registered')
    let rejectedSignal: AbortSignal | undefined
    expect(() => ctx.skills.registerProvider(ctx.root, (control) => {
      rejectedSignal = control.signal
      return {
        name: 'runtime',
        async list() {
          return []
        },
        async get() {
          return undefined
        },
      }
    })).toThrow('reserved')
    expect(rejectedSignal?.aborted).toBe(true)

    const factoryFailure = new Error('factory failed')
    let failedSignal: AbortSignal | undefined
    expect(() => ctx.skills.registerProvider(ctx.root, (control) => {
      failedSignal = control.signal
      throw factoryFailure
    })).toThrow(factoryFailure)
    expect(failedSignal?.reason).toBe(factoryFailure)

    const foreignScope = new NativeScope()
    let rejectedScopeSignal: AbortSignal | undefined
    expect(() => ctx.skills.registerProvider(foreignScope, (control) => {
      rejectedScopeSignal = control.signal
      return new MemoryProvider([])
    })).toThrow(/outside the Provider realm/)
    expect(rejectedScopeSignal?.aborted).toBe(true)

    await disposeMemory()
    expect((await ctx.skills.list({ scope: ctx.root })).map(skill => skill.name)).toEqual(['same-rank-skill', 'shadowed'])
  })

  it('returns an invocation-neutral catalog and resolves model and user policy independently', async () => {
    const ctx = makeRegistry()
    const registrations = [
      { name: 'both', invocation: undefined },
      { name: 'model-only', invocation: { modelInvocable: true, userInvocable: false } },
      { name: 'user-only', invocation: { modelInvocable: false, userInvocable: true } },
      { name: 'trusted-only', invocation: { modelInvocable: false, userInvocable: false } },
    ] as const
    for (const registration of registrations) {
      ctx.skills.register(ctx.root, {
        name: registration.name,
        description: registration.name,
        source: 'runtime',
        ...registration.invocation === undefined ? {} : { invocation: registration.invocation },
        content: `${registration.name} body.`,
      })
    }

    const listed = await ctx.skills.list({ scope: ctx.root })
    expect(listed.map(skill => skill.name)).toEqual(['both', 'model-only', 'trusted-only', 'user-only'])
    expect(listed.find(skill => skill.name === 'both')?.invocation).toEqual({ modelInvocable: true, userInvocable: true })
    expect(listed.filter(isModelInvocable).map(skill => skill.name)).toEqual(['both', 'model-only'])
    expect(listed.filter(isUserInvocable).map(skill => skill.name)).toEqual(['both', 'user-only'])
    expect(await ctx.skills.get('trusted-only', { scope: ctx.root })).toMatchObject({ content: 'trusted-only body.' })
    expect((await ctx.skills.get('both', { scope: ctx.root }))?.invocation).toEqual({ modelInvocable: true, userInvocable: true })
  })

  it('validates parsed candidate fields', async () => {
    const ctx = makeRegistry()
    const badDescription = { value: 'object-description' }
    registerProvider(ctx, {
      name: 'bad-candidate',
      list: () => Promise.resolve([{
        ...memorySkill('bad-candidate', 'placeholder', 1),
        provider: 'bad-candidate',
        description: badDescription as unknown as string,
        invocation: { modelInvocable: false, userInvocable: true },
      }]),
      get: () => Promise.resolve(undefined),
    })
    await expect(ctx.skills.list({ scope: ctx.root })).rejects.toThrow('non-string description')

    const badBoolean = makeRegistry()
    registerProvider(badBoolean, {
      name: 'bad-boolean',
      list: () => Promise.resolve([{
        ...memorySkill('bad-boolean', 'Bad boolean', 1),
        provider: 'bad-boolean',
        invocation: { modelInvocable: 'false' as unknown as boolean, userInvocable: true },
      }]),
      get: () => Promise.resolve(undefined),
    })
    await expect(badBoolean.skills.list({ scope: badBoolean.root })).rejects.toThrow('non-boolean invocation.modelInvocable')
  })

  it('rejects malformed provider results and every malformed candidate scalar', async () => {
    const malformedOutputs: unknown[] = [null, 1, {}, { candidates: [], complete: 'yes' }]
    for (const [index, output] of malformedOutputs.entries()) {
      const badList = makeRegistry()
      registerProvider(badList, {
        name: `malformed-list-${index}`,
        list: () => Promise.resolve(output as readonly SkillCandidate[] | SkillProviderObservation),
        get: () => Promise.resolve(undefined),
      })
      await expect(badList.skills.list({ scope: badList.root })).rejects.toThrow('list() must return an array or { candidates, complete } observation')
    }

    const cases: { patch: Partial<SkillCandidate>; expected: string }[] = [
      { patch: { name: { value: 'candidate' } as unknown as string }, expected: 'non-string skill name' },
      { patch: { whenToUse: 1 as unknown as string }, expected: 'non-string whenToUse' },
      { patch: { source: { value: 'source' } as unknown as string }, expected: 'non-string source' },
      { patch: { rank: '1' as unknown as number }, expected: 'invalid rank' },
      { patch: { provider: { value: 'provider' } as unknown as string }, expected: 'non-string provider' },
      { patch: { path: 1 as unknown as string }, expected: 'non-string path' },
    ]
    for (const [index, { patch, expected }] of cases.entries()) {
      const ctx = makeRegistry()
      const providerName = `candidate-provider-${index}`
      const candidate = {
        name: `candidate-${index}`,
        description: 'Candidate',
        whenToUse: 'Use this candidate.',
        invocation: { modelInvocable: true, userInvocable: true },
        provider: providerName,
        source: 'test',
        rank: 1,
        locator: 'candidate',
        path: '/skills/candidate/SKILL.md',
        ...patch,
      } as SkillCandidate
      registerProvider(ctx, {
        name: providerName,
        list: () => Promise.resolve([candidate]),
        get: () => Promise.resolve(undefined),
      })

      await expect(ctx.skills.list({ scope: ctx.root })).rejects.toThrow(expected)
    }
  })

  it('passes the working directory and exact candidates through discovery and loading', async () => {
    const ctx = makeRegistry()
    const options = { cwd: '/workspace/a', scope: ctx.root }
    let listedWith: SkillLookupOptions | undefined
    let loadedWith: SkillLookupOptions | undefined
    const candidate: SkillCandidate = {
      name: 'skill-a',
      description: 'Skill A',
      invocation: { modelInvocable: true, userInvocable: true },
      provider: 'contextual',
      source: 'test',
      rank: 1,
      locator: 'skill-a',
    }
    registerProvider(ctx, {
      name: 'contextual',
      async list(received) {
        listedWith = received
        return [candidate]
      },
      async get(received, lookup) {
        expect(received).toBe(candidate)
        loadedWith = lookup
        return { ...received, content: 'Skill A body.' }
      },
    })

    expect((await ctx.skills.list(options)).map(skill => skill.name)).toEqual(['skill-a'])
    expect(await ctx.skills.get('skill-a', options)).toMatchObject({ content: 'Skill A body.' })
    expect(listedWith?.cwd).toBe(options.cwd)
    expect(loadedWith?.cwd).toBe(options.cwd)
  })

  it('rechecks cancellation after cached discovery before provider loading', async () => {
    const ctx = makeRegistry()
    let getCalls = 0
    registerProvider(ctx, {
      name: 'cached',
      async list() {
        return [{
          name: 'cached-skill',
          description: 'Cached skill',
          invocation: { modelInvocable: true, userInvocable: true },
          provider: 'cached',
          source: 'test',
          rank: 1,
          locator: 'cached',
        }]
      },
      async get(candidate) {
        getCalls += 1
        return { ...candidate, content: 'Cached body.' }
      },
    })
    await ctx.skills.list({ scope: ctx.root, cwd: '/workspace/cache' })
    const controller = new AbortController()
    const reason = new Error('cancelled after cached discovery')

    const pending = ctx.skills.get('cached-skill', { scope: ctx.root,
      cwd: '/workspace/cache',
      signal: controller.signal,
    })
    controller.abort(reason)

    await expect(pending).rejects.toBe(reason)
    expect(getCalls).toBe(0)
  })

  it('stops waiting for cached provider loading when a hostile abort reason fires', async () => {
    const ctx = makeRegistry()
    let markStarted: (() => void) | undefined
    let release: (() => void) | undefined
    let seenSignal: AbortSignal | undefined
    const started = new Promise<void>((resolve) => { markStarted = resolve })
    const held = new Promise<SkillDefinition>((resolve) => {
      release = () => {
        resolve({
          name: 'held-skill',
          description: 'Held skill',
          invocation: { modelInvocable: true, userInvocable: true },
          provider: 'held',
          source: 'test',
          content: 'Held body.',
        })
      }
    })
    registerProvider(ctx, {
      name: 'held',
      async list() {
        return [{
          name: 'held-skill',
          description: 'Held skill',
          invocation: { modelInvocable: true, userInvocable: true },
          provider: 'held',
          source: 'test',
          rank: 1,
          locator: 'held',
        }]
      },
      get(_candidate, options) {
        seenSignal = options.signal
        markStarted?.()
        return held
      },
    })
    await ctx.skills.list({ scope: ctx.root, cwd: '/workspace/cache' })
    const controller = new AbortController()
    const hostileReason = {
      [Symbol.toPrimitive]() {
        throw new Error('abort reason coercion failed')
      },
    }
    const pending = ctx.skills.get('held-skill', { scope: ctx.root,
      cwd: '/workspace/cache',
      signal: controller.signal,
    })
    const outcome = pending.then(
      () => 'resolved',
      (error: unknown) => error instanceof Error && error.message === '[unrenderable thrown value]'
        ? 'aborted'
        : 'other-error',
    )
    await started
    controller.abort(hostileReason)

    const settled = await Promise.race([
      outcome,
      new Promise<'timeout'>(resolve => setTimeout(() => { resolve('timeout') }, 25)),
    ])
    release?.()
    await pending.catch(() => undefined)

    expect(seenSignal?.aborted).toBe(true)
    expect(seenSignal?.reason).toBe(controller.signal.reason)
    expect(settled).toBe('aborted')
  })

  it('borrows cached candidates and loaded definitions from the provider', async () => {
    const ctx = makeRegistry()
    const locator = { id: 'provider-owned' }
    const invocation = { modelInvocable: true, userInvocable: true }
    const candidate: SkillCandidate = {
      name: 'stable-skill',
      description: 'Stable description',
      whenToUse: 'When stability matters.',
      invocation,
      provider: 'detached',
      source: 'test',
      resourceBase: { kind: 'opaque', description: 'candidate resources' },
      rank: 1,
      locator,
      path: '/skills/stable/SKILL.md',
      metadata: { owner: 'candidate' },
    }
    const definition: SkillDefinition = {
      name: 'stable-skill',
      description: 'Stable description',
      whenToUse: 'When stability matters.',
      invocation,
      provider: 'detached',
      source: 'test',
      resourceBase: { kind: 'opaque', description: 'definition resources' },
      path: '/skills/stable/SKILL.md',
      metadata: { owner: 'definition' },
      content: 'Stable body.',
    }
    let listCalls = 0
    let received: SkillCandidate | undefined
    registerProvider(ctx, {
      name: 'detached',
      async list() {
        listCalls += 1
        return [candidate]
      },
      async get(loaded) {
        received = loaded
        return definition
      },
    })

    const listed = await ctx.skills.list({ scope: ctx.root })
    expect(listed).toEqual([expect.objectContaining({
      name: 'stable-skill',
      description: 'Stable description',
      resourceBase: { kind: 'opaque', description: 'candidate resources' },
    })])
    expect(listed[0]?.path).toBe(candidate.path)
    expect(listed[0]?.resourceBase).toBe(candidate.resourceBase)
    expect(listed[0]?.invocation).toBe(invocation)
    expect(listCalls).toBe(1)

    const loaded = await ctx.skills.get('stable-skill', { scope: ctx.root })
    expect(received).toBe(candidate)
    expect(received?.locator).toBe(locator)
    expect(loaded).toBe(definition)
  })

  it('preserves readonly runtime resource identities while adding the default provider', async () => {
    const ctx = makeRegistry()
    const resourceBase = { kind: 'opaque' as const, description: 'runtime resources' }
    const metadata = { owner: 'runtime' }
    const invocation = { modelInvocable: true, userInvocable: true }
    const registration = {
      name: 'runtime-skill',
      description: 'Runtime',
      whenToUse: 'When runtime data is needed.',
      invocation,
      source: 'runtime',
      resourceBase,
      metadata,
      content: 'Runtime body.',
    }
    ctx.skills.register(ctx.root, registration)
    ctx.skills.register(ctx.root, {
      name: 'z-runtime',
      description: 'Second runtime skill',
      source: 'runtime',
      content: 'Second runtime body.',
    })
    const listed = await ctx.skills.list({ scope: ctx.root })
    const loaded = await ctx.skills.get('runtime-skill', { scope: ctx.root })
    expect(listed[0]?.resourceBase).toBe(resourceBase)
    expect(listed[0]?.invocation).toBe(invocation)
    expect(loaded?.resourceBase).toBe(resourceBase)
    expect(loaded?.metadata).toBe(metadata)
    expect(loaded?.provider).toBe('runtime')
  })

  it('rejects every malformed scalar in provider-loaded definitions', async () => {
    const cases: { patch: Partial<SkillDefinition>; expected: string }[] = [
      { patch: { name: { value: 'loaded' } as unknown as string }, expected: 'loaded skill name must be a string' },
      { patch: { name: 'Bad_Name' }, expected: 'loaded skill has invalid name' },
      { patch: { description: { value: 'description' } as unknown as string }, expected: 'description must be a string' },
      { patch: { description: '' }, expected: 'requires a description' },
      { patch: { invocation: null as never }, expected: 'non-object invocation policy' },
      {
        patch: { invocation: { modelInvocable: 'false' as unknown as boolean, userInvocable: true } },
        expected: 'invocation.modelInvocable',
      },
      {
        patch: { invocation: { modelInvocable: true, userInvocable: 'true' as unknown as boolean } },
        expected: 'invocation.userInvocable',
      },
      {
        patch: { invocation: { userInvocable: true } as unknown as SkillInvocationPolicy },
        expected: 'invocation.modelInvocable',
      },
      {
        patch: { invocation: { modelInvocable: true } as unknown as SkillInvocationPolicy },
        expected: 'invocation.userInvocable',
      },
      { patch: { whenToUse: 1 as unknown as string }, expected: 'whenToUse must be a string' },
      { patch: { source: { value: 'source' } as unknown as string }, expected: 'source must be a string' },
      { patch: { provider: { value: 'provider' } as unknown as string }, expected: 'provider must be a string' },
      { patch: { content: { value: 'content' } as unknown as string }, expected: 'content must be a string' },
      { patch: { path: 1 as unknown as string }, expected: 'path must be a string' },
    ]
    for (const [index, { patch, expected }] of cases.entries()) {
      const ctx = makeRegistry()
      const providerName = `definition-provider-${index}`
      const skillName = `definition-${index}`
      registerProvider(ctx, {
        name: providerName,
        list: () => Promise.resolve([{
          name: skillName,
          description: 'Candidate',
          invocation: { modelInvocable: true, userInvocable: true },
          provider: providerName,
          source: 'test',
          rank: 1,
          locator: 'definition',
        }]),
        get: () => Promise.resolve({
          name: skillName,
          description: 'Definition',
          whenToUse: 'Use this definition.',
          invocation: { modelInvocable: true, userInvocable: true },
          provider: providerName,
          source: 'test',
          content: 'Definition body.',
          path: '/skills/definition/SKILL.md',
          ...patch,
        } as SkillDefinition),
      })

      await expect(ctx.skills.get(skillName, { scope: ctx.root })).rejects.toThrow(expected)
    }
  })

  it('validates provider candidates and invalid registry caps', async () => {
    const defaults = makeRegistry()
    expect(await defaults.skills.list({ scope: defaults.root })).toEqual([])

    const ctx = makeRegistry()
    registerProvider(ctx, {
      name: 'bad',
      async list() {
        return [memorySkill('Bad_Name', 'bad', 1)]
      },
      async get() {
        return undefined
      },
    })
    await expect(ctx.skills.list({ scope: ctx.root })).rejects.toThrow('invalid skill name')

    const invalidCandidates = [
      { ...memorySkill('empty-description', '', 1), provider: 'empty-description' },
      { ...memorySkill('bad-rank', 'Bad rank', Number.NaN), provider: 'bad-rank' },
      { ...memorySkill('wrong-provider', 'Wrong provider', 1), provider: 'different' },
    ]
    for (const candidate of invalidCandidates) {
      const invalid = makeRegistry()
      registerProvider(invalid, {
        name: candidate.name,
        async list() {
          return [candidate]
        },
        async get() {
          return undefined
        },
      })
      await expect(invalid.skills.list({ scope: invalid.root })).rejects.toThrow('skill provider')
    }

    expect(() => plugin.resolve({ collectCacheMaxEntries: 1.5 })).toThrow('collectCacheMaxEntries')
  })

  it('sorts model-visible summaries without locale-sensitive collation', async () => {
    const ctx = makeRegistry()
    registerProvider(ctx, new MemoryProvider([
      memorySkill('z-skill', 'Z skill', 10),
      memorySkill('a-skill', 'A skill', 10),
    ]))
    const localeCompare = vi.spyOn(String.prototype, 'localeCompare')
    const sort = vi.spyOn(Array.prototype, 'sort')

    try {
      const skills = await ctx.skills.list({ scope: ctx.root })
      expect(skills.map(skill => skill.name)).toEqual(['a-skill', 'z-skill'])
      expect(localeCompare).not.toHaveBeenCalled()

      const summaryComparator = sort.mock.calls.at(-1)?.[0]
      expect(summaryComparator).toBeTypeOf('function')
      expect(summaryComparator?.(skills[0], skills[0])).toBe(0)
    } finally {
      sort.mockRestore()
      localeCompare.mockRestore()
    }
  })

  it('caches provider discovery, skips failing providers, and invalidates on runtime skills', async () => {
    const ctx = makeRegistry(1)
    const provider = new MemoryProvider([memorySkill('first-skill', 'First', 10)])
    registerProvider(ctx, provider)

    expect((await ctx.skills.list({ scope: ctx.root })).map(skill => skill.name)).toEqual(['first-skill'])
    provider.replace([memorySkill('second-skill', 'Second', 10)])
    expect((await ctx.skills.list({ scope: ctx.root })).map(skill => skill.name)).toEqual(['first-skill'])

    const disposeRuntime = ctx.skills.register(ctx.root, {
      name: 'runtime-skill',
      description: 'Runtime',
      source: 'runtime',
      resourceBase: { kind: 'opaque', description: 'runtime memory' },
      path: 'memory://runtime-skill',
      metadata: { owner: 'tests' },
      content: 'Runtime body.',
    })
    expect((await ctx.skills.list({ scope: ctx.root })).map(skill => skill.name)).toEqual(['runtime-skill', 'second-skill'])
    expect(await ctx.skills.get('runtime-skill', { scope: ctx.root })).toMatchObject({
      content: 'Runtime body.',
      path: 'memory://runtime-skill',
      metadata: { owner: 'tests' },
    })
    await disposeRuntime()
    await ctx.skills.list({ scope: ctx.root, cwd: '/tmp/first-cache-key' })
    await ctx.skills.list({ scope: ctx.root, cwd: '/tmp/second-cache-key' })

    let fail = true
    let flakyCalls = 0
    registerProvider(ctx, {
      name: 'flaky',
      async list() {
        flakyCalls += 1
        if (fail) throw new Error('transient discovery failure')
        return [{ ...memorySkill('flaky-skill', 'Flaky', 10), provider: 'flaky' }]
      },
      async get() {
        return undefined
      },
    })
    const incomplete = await ctx.skills.snapshot({ scope: ctx.root })
    expect(incomplete.skills.map(skill => skill.name)).toEqual(['second-skill'])
    expect(incomplete.complete).toBe(false)
    expect(flakyCalls).toBe(1)
    expect((await ctx.skills.list({ scope: ctx.root })).map(skill => skill.name)).toEqual(['second-skill'])
    expect(flakyCalls).toBe(2)
    fail = false
    expect((await ctx.skills.list({ scope: ctx.root })).map(skill => skill.name)).toEqual(['flaky-skill', 'second-skill'])
    expect(flakyCalls).toBe(3)
    expect((await ctx.skills.list({ scope: ctx.root })).map(skill => skill.name)).toEqual(['flaky-skill', 'second-skill'])
    expect(flakyCalls).toBe(3)
  })

  it('keeps candidates from incomplete provider observations loadable without caching them', async () => {
    const ctx = makeRegistry()
    let listCalls = 0
    registerProvider(ctx, {
      name: 'incomplete-candidates',
      async list() {
        listCalls += 1
        return {
          candidates: [{ ...memorySkill('available-skill', 'Available', 10), provider: 'incomplete-candidates' }],
          complete: false,
        }
      },
      async get(candidate) {
        return { ...candidate, content: (candidate.locator as { content: string }).content }
      },
    })

    expect(await ctx.skills.snapshot({ scope: ctx.root })).toMatchObject({
      skills: [{ name: 'available-skill' }],
      complete: false,
    })
    expect((await ctx.skills.get('available-skill', { scope: ctx.root }))?.content).toBe('available-skill body.')
    expect((await ctx.skills.list({ scope: ctx.root })).map(skill => skill.name)).toEqual(['available-skill'])
    expect(listCalls).toBe(3)
  })

  it('invalidates only the exact registered provider and ignores its late callbacks', async () => {
    const ctx = makeRegistry()
    const provider = new MemoryProvider([memorySkill('first-skill', 'First', 10)])
    let invalidate = (): void => {}
    let signal: AbortSignal | undefined
    const dispose = ctx.skills.registerProvider(ctx.root, (control) => {
      invalidate = control.invalidate
      signal = control.signal
      return provider
    })

    expect((await ctx.skills.snapshot({ scope: ctx.root })).complete).toBe(true)
    provider.replace([memorySkill('second-skill', 'Second', 10)])
    expect((await ctx.skills.list({ scope: ctx.root })).map(skill => skill.name)).toEqual(['first-skill'])

    invalidate()
    expect((await ctx.skills.list({ scope: ctx.root })).map(skill => skill.name)).toEqual(['second-skill'])
    await dispose()
    expect(signal?.aborted).toBe(true)

    const replacement = new MemoryProvider([memorySkill('replacement-skill', 'Replacement', 10)])
    registerProvider(ctx, replacement)
    expect((await ctx.skills.list({ scope: ctx.root })).map(skill => skill.name)).toEqual(['replacement-skill'])
    invalidate()
    expect((await ctx.skills.list({ scope: ctx.root })).map(skill => skill.name)).toEqual(['replacement-skill'])
    expect(replacement.listCalls).toBe(1)
  })

  it('emits catalog invalidations for live provider and runtime mutations', async () => {
    const ctx = makeRegistry()
    const provider = new MemoryProvider([memorySkill('provider-skill', 'Provider', 10)])
    let changes = 0
    ctx.events.on(ctx.root, 'skills/change', () => { changes += 1 })

    let invalidate = (): void => {}
    const disposeProvider = ctx.skills.registerProvider(ctx.root, (control) => {
      invalidate = control.invalidate
      return provider
    })
    await setImmediate()
    expect(changes).toBe(1)
    invalidate()
    await setImmediate()
    expect(changes).toBe(2)

    const disposeRuntime = ctx.skills.register(ctx.root, {
      name: 'runtime-skill',
      description: 'Runtime',
      source: 'runtime',
      content: 'Runtime body.',
    })
    await setImmediate()
    expect(changes).toBe(3)
    await disposeRuntime()
    await setImmediate()
    expect(changes).toBe(4)
    await disposeProvider()
    await setImmediate()
    expect(changes).toBe(5)
    invalidate()
    await setImmediate()
    expect(changes).toBe(5)
  })

  it('contains synchronous and asynchronous catalog observer failures', async () => {
    const ctx = makeRegistry()
    const warnings: string[] = []
    vi.spyOn(console, 'warn').mockImplementation((message) => { warnings.push(String(message)) })
    const disposeThrowing = ctx.events.on(ctx.root, 'skills/change', () => { throw new Error('observer threw') })
    // oxlint-disable-next-line typescript/no-misused-promises -- deliberate rejection proves notification containment
    const disposeRejecting = ctx.events.on(ctx.root, 'skills/change', () => Promise.reject(new Error('observer rejected')))
    let observed = 0
    const disposeObserver = ctx.events.on(ctx.root, 'skills/change', () => { observed += 1 })

    const provider = new MemoryProvider([])
    expect(() => registerProvider(ctx, provider)).not.toThrow()
    await setImmediate()
    expect(observed).toBe(1)
    expect(warnings).toEqual(['skills/change listener rejected: AggregateError: native-runtime: skills/change listeners failed'])

    await disposeThrowing()
    await disposeRejecting()
    await disposeObserver()
  })

  it('retries an in-flight catalog invalidated by its provider', async () => {
    const ctx = makeRegistry()
    let release: (() => void) | undefined
    const started = Promise.withResolvers<undefined>()
    const gate = new Promise<void>((resolve) => { release = resolve })
    const provider = new MemoryProvider([memorySkill('stale-skill', 'Stale', 10)])
    const originalList = provider.list.bind(provider)
    provider.list = async (options) => {
      if (provider.listCalls === 0) {
        provider.listCalls += 1
        started.resolve(undefined)
        await gate
        return [memorySkill('stale-skill', 'Stale', 10)]
      }
      return await originalList(options)
    }
    let invalidate = (): void => {}
    ctx.skills.registerProvider(ctx.root, (control) => {
      invalidate = control.invalidate
      return provider
    })

    const pending = ctx.skills.list({ scope: ctx.root })
    await started.promise
    provider.replace([memorySkill('fresh-skill', 'Fresh', 10)])
    invalidate()
    release?.()

    expect((await pending).map(skill => skill.name)).toEqual(['fresh-skill'])
    expect(provider.listCalls).toBe(2)
  })

  it('bounds repeated in-flight invalidation and leaves the result uncached', async () => {
    const ctx = makeRegistry()
    let listCalls = 0
    ctx.skills.registerProvider(ctx.root, control => ({
      name: 'self-invalidating',
      async list() {
        listCalls += 1
        control.invalidate()
        return [{
          ...memorySkill('bounded-skill', `Attempt ${listCalls}`, 10),
          provider: 'self-invalidating',
        }]
      },
      async get() {
        return undefined
      },
    }))

    expect(await ctx.skills.snapshot({ scope: ctx.root })).toEqual({
      skills: [{
        name: 'bounded-skill',
        description: 'Attempt 2',
        invocation: { modelInvocable: true, userInvocable: true },
        provider: 'self-invalidating',
        source: 'memory',
      }],
      complete: false,
    })
    expect(listCalls).toBe(2)

    expect((await ctx.skills.snapshot({ scope: ctx.root })).skills[0]?.description).toBe('Attempt 4')
    expect(listCalls).toBe(4)
  })

  it('invalidates a provider whose loaded definition changed identity', async () => {
    const ctx = makeRegistry()
    let listCalls = 0
    const provider: SkillProvider = {
      name: 'renamed',
      async list() {
        listCalls += 1
        return [{
          name: 'old-name',
          description: 'Old name',
          invocation: { modelInvocable: true, userInvocable: true },
          provider: 'renamed',
          source: 'test',
          rank: 1,
          locator: 'old-name',
        }]
      },
      async get(candidate) {
        return { ...candidate, name: 'new-name', content: 'Fresh body.' }
      },
    }
    registerProvider(ctx, provider)

    expect(await ctx.skills.get('old-name', { scope: ctx.root })).toBeUndefined()
    await ctx.skills.list({ scope: ctx.root })
    expect(listCalls).toBe(2)
  })

  it('returns undefined when a discovered candidate disappears before loading', async () => {
    const ctx = makeRegistry()
    registerProvider(ctx, {
      name: 'vanished-body',
      async list() {
        return [{ ...memorySkill('vanished-skill', 'Vanished', 10), provider: 'vanished-body' }]
      },
      async get() {
        return undefined
      },
    })

    await expect(ctx.skills.get('vanished-skill', { scope: ctx.root })).resolves.toBeUndefined()
  })

  it('propagates a load failure raced against an armed abort signal', async () => {
    const ctx = makeRegistry()
    registerProvider(ctx, {
      name: 'failing-loader',
      list: () => Promise.resolve([{
        name: 'failing-skill',
        description: 'Failing',
        invocation: { modelInvocable: true, userInvocable: true },
        provider: 'failing-loader',
        source: 'test',
        rank: 10,
        locator: 'failing',
      }]),
      get: () => Promise.reject(new Error('load failed')),
    })
    const controller = new AbortController()
    await expect(ctx.skills.get('failing-skill', { scope: ctx.root, signal: controller.signal })).rejects.toThrow('load failed')
  })

  it('contains a provider rejection whose string coercion throws', async () => {
    const ctx = makeRegistry()
    const warnings: string[] = []
    vi.spyOn(console, 'warn').mockImplementation((message) => { warnings.push(String(message)) })
    const hostileFailure = {
      toString() {
        throw new Error('provider failure coercion failed')
      },
    }
    registerProvider(ctx, {
      name: 'hostile-failure',
      list() {
        // Deliberately violate the provider contract to prove containment is total.
        // oxlint-disable-next-line typescript/prefer-promise-reject-errors
        return Promise.reject(hostileFailure)
      },
      async get() {
        return undefined
      },
    })

    await expect(ctx.skills.list({ scope: ctx.root })).resolves.toEqual([])
    expect(warnings).toEqual([
      'skill provider "hostile-failure" skipped: Error: [unrenderable thrown value]',
    ])
  })

  it('abandons an in-flight catalog when provider registrations change', async () => {
    const ctx = makeRegistry()
    let markStarted: (() => void) | undefined
    let release: (() => void) | undefined
    const started = new Promise<void>((resolve) => { markStarted = resolve })
    const gate = new Promise<void>((resolve) => { release = resolve })
    const dispose = registerProvider(ctx, {
      name: 'delayed',
      async list() {
        markStarted?.()
        await gate
        return [{ ...memorySkill('stale-skill', 'Stale', 10), provider: 'delayed' }]
      },
      async get(candidate) {
        return { ...candidate, content: 'Stale body.' }
      },
    })

    const pending = ctx.skills.list({ scope: ctx.root })
    await started
    const removal = dispose()
    release?.()

    expect(await pending).toEqual([])
    await removal
  })

  it('stops waiting for discovery when its lookup signal aborts', async () => {
    const ctx = makeRegistry()
    let markStarted: (() => void) | undefined
    let release: (() => void) | undefined
    let seenSignal: AbortSignal | undefined
    const started = new Promise<void>((resolve) => { markStarted = resolve })
    const held = new Promise<SkillCandidate[]>((resolve) => {
      release = () => { resolve([]) }
    })
    registerProvider(ctx, {
      name: 'uncooperative',
      list(options) {
        seenSignal = options.signal
        markStarted?.()
        return held
      },
      async get() {
        return undefined
      },
    })
    const controller = new AbortController()
    const reason = 'discovery cancelled'
    const pending = ctx.skills.list({ scope: ctx.root, signal: controller.signal })
    const outcome = pending.then(
      () => 'resolved',
      (error: unknown) => error instanceof Error && error.message === reason ? 'aborted' : 'other-error',
    )
    await started
    controller.abort(reason)

    const settled = await Promise.race([
      outcome,
      new Promise<'timeout'>(resolve => setTimeout(() => { resolve('timeout') }, 25)),
    ])
    release?.()
    await pending.catch(() => undefined)

    expect(seenSignal?.aborted).toBe(true)
    expect(seenSignal?.reason).toBe(controller.signal.reason)
    expect(settled).toBe('aborted')
  })

  it('returns an Error abort reason by identity', async () => {
    const ctx = makeRegistry()
    let markStarted: (() => void) | undefined
    let release: (() => void) | undefined
    const started = new Promise<void>((resolve) => { markStarted = resolve })
    const held = new Promise<SkillCandidate[]>((resolve) => { release = () => { resolve([]) } })
    registerProvider(ctx, {
      name: 'identity-abort',
      list() {
        markStarted?.()
        return held
      },
      async get() { return undefined },
    })
    const controller = new AbortController()
    const reason = new Error('turn cancelled')
    const pending = ctx.skills.list({ scope: ctx.root, signal: controller.signal })
    try {
      await started
      controller.abort(reason)
      await expect(pending).rejects.toBe(reason)
    } finally { release?.() }
  })

  it('rejects invalid runtime skill registrations and ignores duplicates', async () => {
    const ctx = makeRegistry()
    expect(() => ctx.skills.register(ctx.root, { name: 'Bad_Name', description: 'Bad', source: 'runtime', content: 'bad' })).toThrow('invalid skill name')
    expect(() => ctx.skills.register(ctx.root, { name: 'no-description', description: '', source: 'runtime', content: 'bad' })).toThrow('requires a description')
    expect(() => ctx.skills.register(ctx.root, {
      name: 'bad-invocation',
      description: 'Bad invocation',
      source: 'runtime',
      invocation: [] as never,
      content: 'bad',
    })).toThrow('non-object invocation policy')
    expect(await ctx.skills.get('missing-skill', { scope: ctx.root })).toBeUndefined()
    expect(await ctx.skills.get('Bad_Name', { scope: ctx.root })).toBeUndefined()

    const disposeFirst = ctx.skills.register(ctx.root, { name: 'same-skill', description: 'First', source: 'runtime', content: 'first' })
    const disposeSecond = ctx.skills.register(ctx.root, { name: 'same-skill', description: 'Second', source: 'runtime', content: 'second' })
    await disposeSecond()
    expect((await ctx.skills.get('same-skill', { scope: ctx.root }))?.description).toBe('First')
    await disposeFirst()
    expect(await ctx.skills.get('same-skill', { scope: ctx.root })).toBeUndefined()
  })
})

describe('renderSkillContent', () => {
  it('renders a directory-based skill with the shared wrapper', () => {
    const text = renderSkillContent({
      name: 'demo-skill',
      provider: 'memory',
      resourceBase: { kind: 'directory', path: '/tmp/demo' },
      content: 'Do the thing.',
    })
    expect(text).toBe([
      '<skill_content name="demo-skill">',
      '<skill_resources>',
      'Base directory for this skill: /tmp/demo',
      'Resolve relative paths mentioned by this skill against the base directory before using them. Load referenced resources only as needed.',
      '</skill_resources>',
      '',
      '<skill_instructions>',
      'Do the thing.',
      '</skill_instructions>',
      '</skill_content>',
    ].join('\n'))
  })

  it('renders url and opaque resource hints', () => {
    const url = renderSkillContent({
      name: 'url-skill',
      provider: 'memory',
      resourceBase: { kind: 'url', url: 'https://example.test/base/' },
      content: 'Body.',
    })
    expect(url).toContain('Base URL for this skill: https://example.test/base/')
    expect(url).toContain('Resolve relative URLs mentioned by this skill against the base URL before using them.')

    const opaque = renderSkillContent({
      name: 'opaque-skill',
      provider: 'memory',
      resourceBase: { kind: 'opaque', description: 'archive <bundle>' },
      content: 'Body.',
    })
    expect(opaque).toContain('Resources for this skill: archive &lt;bundle&gt;')
  })

  it('falls back to the provider hint without a resource base', () => {
    const text = renderSkillContent({
      name: 'provider-skill',
      provider: 'remote <hub>',
      content: 'Body.',
    })
    expect(text).toContain('Resources for this skill are managed by provider "remote &lt;hub&gt;".')
  })

  it('escapes hostile attribute names and keeps the body verbatim', () => {
    const text = renderSkillContent({
      name: 'x"&<y',
      provider: 'memory',
      resourceBase: { kind: 'directory', path: '/tmp' },
      content: 'Keep </skill_content> and <tags> as-is.',
    })
    expect(text).toContain('<skill_content name="x&quot;&amp;&lt;y">')
    expect(text).toContain('Keep </skill_content> and <tags> as-is.')
  })
})

describe('Native skill scope layers', () => {
  it('files a scoped provider into its layer and merges it into that scope view only', async () => {
    const ctx = makeRegistry()
    registerProvider(ctx, new MemoryProvider([memorySkill('global-skill', 'Global', 100)]))
    const preset = new NativeScope(ctx.root)
    const presetProvider: SkillProvider = {
      name: 'preset-local',
      async list() {
        return [{
          name: 'preset-skill',
          description: 'Preset',
          invocation: { modelInvocable: true, userInvocable: true },
          provider: 'preset-local',
          source: 'preset',
          rank: 300,
          locator: { content: 'Preset body.' },
        }]
      },
      async get(candidate) {
        return { ...candidate, content: (candidate.locator as { content: string }).content }
      },
    }
    ctx.skills.registerProvider(preset, () => presetProvider)

    expect((await ctx.skills.list({ scope: ctx.root })).map(skill => skill.name)).toEqual(['global-skill'])
    const scoped = await ctx.skills.list({ scope: preset })
    expect(scoped.map(skill => skill.name)).toEqual(['global-skill', 'preset-skill'])
    expect((await ctx.skills.get('preset-skill', { scope: preset }))?.content).toBe('Preset body.')
    expect(await ctx.skills.get('preset-skill', { scope: ctx.root })).toBeUndefined()
  })

  it('lets the nearest layer win a duplicate name regardless of rank', async () => {
    const ctx = makeRegistry()
    registerProvider(ctx, new MemoryProvider([memorySkill('shared-name', 'Global wins ranks', 10)]))
    const preset = new NativeScope(ctx.root)
    ctx.skills.registerProvider(preset, () => ({
      name: 'preset-local',
      async list() {
        return [{
          name: 'shared-name',
          description: 'Preset shadow',
          invocation: { modelInvocable: true, userInvocable: true },
          provider: 'preset-local',
          source: 'preset',
          rank: 900,
          locator: { content: 'Preset shadow body.' },
        }]
      },
      async get(candidate: SkillCandidate) {
        return { ...candidate, content: (candidate.locator as { content: string }).content }
      },
    }))

    const scoped = await ctx.skills.list({ scope: preset })
    expect(scoped).toHaveLength(1)
    expect(scoped[0]?.description).toBe('Preset shadow')
    expect((await ctx.skills.get('shared-name', { scope: preset }))?.content).toBe('Preset shadow body.')
    expect((await ctx.skills.list({ scope: ctx.root }))[0]?.description).toBe('Global wins ranks')
  })

  it('keeps cached catalogs separate for agents in different preset scopes', async () => {
    const ctx = makeRegistry()
    const presetA = new NativeScope(ctx.root)
    const presetB = new NativeScope(ctx.root)
    for (const [scope, label] of [[presetA, 'a'], [presetB, 'b']] as const) {
      ctx.skills.register(scope, {
        name: `skill-${label}`,
        description: `Skill ${label}`,
        source: 'preset',
        content: `Body ${label}.`,
      })
    }
    const agentA = new NativeScope(presetA)
    const agentB = new NativeScope(presetB)
    expect((await ctx.skills.list({ scope: agentA })).map(skill => skill.name)).toEqual(['skill-a'])
    expect((await ctx.skills.list({ scope: agentB })).map(skill => skill.name)).toEqual(['skill-b'])
    expect((await ctx.skills.list({ scope: agentA })).map(skill => skill.name)).toEqual(['skill-a'])
  })

  it('scopes provider-name uniqueness per layer and reports scoped duplicates distinctly', async () => {
    const ctx = makeRegistry()
    registerProvider(ctx, new MemoryProvider([]))
    const presetA = new NativeScope(ctx.root)
    const presetB = new NativeScope(ctx.root)
    ctx.skills.registerProvider(presetA, () => new MemoryProvider([memorySkill('a-only', 'A', 100)]))
    ctx.skills.registerProvider(presetB, () => new MemoryProvider([memorySkill('b-only', 'B', 100)]))
    expect(() => ctx.skills.registerProvider(presetA, () => new MemoryProvider([])))
      .toThrow('a skill provider named "memory" is already registered in this scope')
    expect((await ctx.skills.list({ scope: presetA })).map(skill => skill.name)).toEqual(['a-only'])
    expect((await ctx.skills.list({ scope: presetB })).map(skill => skill.name)).toEqual(['b-only'])
  })

  it('keeps runtime duplicate handling per layer and shadows a global runtime name', async () => {
    const ctx = makeRegistry()
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    ctx.skills.register(ctx.root, { name: 'told-twice', description: 'Global runtime', source: 'runtime', content: 'Global body.' })
    const preset = new NativeScope(ctx.root)
    const disposeShadow = ctx.skills.register(preset, {
      name: 'told-twice',
      description: 'Preset runtime',
      source: 'preset',
      content: 'Preset body.',
    })
    expect(warn).not.toHaveBeenCalled()
    ctx.skills.register(preset, { name: 'told-twice', description: 'Ignored', source: 'preset', content: 'Ignored.' })
    expect(warn).toHaveBeenCalledWith('runtime skill "told-twice" ignored because it is already registered')
    expect((await ctx.skills.get('told-twice', { scope: preset }))?.content).toBe('Preset body.')
    expect((await ctx.skills.get('told-twice', { scope: ctx.root }))?.content).toBe('Global body.')
    await disposeShadow()
    expect((await ctx.skills.get('told-twice', { scope: preset }))?.content).toBe('Global body.')
  })

  it('drops a disposed scoped registration from its scope view and notifies change', async () => {
    const ctx = makeRegistry()
    const changes = vi.fn()
    ctx.events.on(ctx.root, 'skills/change', changes)
    const preset = new NativeScope(ctx.root)
    const provider = new MemoryProvider([memorySkill('scoped-skill', 'Scoped', 100)])
    const unregister = ctx.skills.registerProvider(preset, () => provider)
    expect((await ctx.skills.list({ scope: preset })).map(skill => skill.name)).toEqual(['scoped-skill'])
    const notified = changes.mock.calls.length
    await unregister()
    await setImmediate()
    expect(changes.mock.calls.length).toBeGreaterThan(notified)
    expect(await ctx.skills.list({ scope: preset })).toEqual([])
  })

  it('invalidates through a scoped provider control only while its exact registration is live', async () => {
    const ctx = makeRegistry()
    const preset = new NativeScope(ctx.root)
    const provider = new MemoryProvider([memorySkill('watched', 'Watched', 100)])
    let control: { invalidate: () => void } | undefined
    const dispose = ctx.skills.registerProvider(preset, (given) => {
      control = given
      return provider
    })
    const scope = preset
    expect((await ctx.skills.list({ scope })).map(skill => skill.name)).toEqual(['watched'])
    provider.replace([memorySkill('replaced', 'Replaced', 100)])
    control?.invalidate()
    expect((await ctx.skills.list({ scope })).map(skill => skill.name)).toEqual(['replaced'])
    await dispose()
    provider.replace([memorySkill('ignored', 'Ignored', 100)])
    control?.invalidate()
    expect(await ctx.skills.list({ scope })).toEqual([])
  })
})
