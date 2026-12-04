/** Native permission presets persist through the exact Program-owned Session writer. */
import { z } from 'zod'
import type { NativeActiveSessionOperations, NativeActiveSessionOwner } from '@redspark/rsh-native-session-execution'
import { brandString } from '@redspark/rsh-brand'
import type { CommandDefinitionId } from '@redspark/rsh-commands/native-types'
import type { SessionAppendInput } from '@redspark/rsh-session/native'
import type { NativePlugin } from '@redspark/rsh-native-runtime'
import { sessionApprovalPolicy } from '@redspark/rsh-approval-definition'
import type {} from '@redspark/rsh-sandbox/native-types'
import type {} from './native-definition.ts'
import type { NativePermissionPresetControls, NativePermissionPresetOperations, NativePermissionPresetSpec } from './native-definition.ts'
import { CUSTOM_PRESET, defaultPermissionPresets } from './presets.ts'
import type {} from '@redspark/rsh-sandbox/native'

const presetSpec = z.strictObject({
  sandbox: z.enum(['read-only', 'workspace-write', 'danger-full-access']),
  approval: z.enum(['ask', 'never']),
  name: z.string().optional(),
  description: z.string().optional(),
})

function resolveConfig(input: unknown): Readonly<Record<string, Readonly<NativePermissionPresetSpec>>> {
  const parsed = z.strictObject({ presets: z.record(z.string(), presetSpec).default(defaultPermissionPresets) }).parse(input ?? {})
  if (Object.keys(parsed.presets).length === 0 || 'custom' in parsed.presets) {
    throw new Error('permission-presets: native presets must be non-empty and cannot use the reserved custom id')
  }
  return Object.freeze(Object.fromEntries(Object.entries(parsed.presets).map(([id, spec]) => [id, Object.freeze(spec)])))
}

/** Native host preset Provider. */
export const plugin: NativePlugin = {
  apiVersion: 1,
  name: '@redspark/rsh-permission-presets',
  targets: ['host'],
  requires: ['activeSessions', 'agents', 'sandboxPolicy', 'approval'],
  optional: ['commands'],
  provides: ['permissionPresets'],
  resolve(input) {
    const presets = resolveConfig(input)
    return async (context) => {
      const active: NativeActiveSessionOperations = context.require('activeSessions')
      const agents = context.require('agents')
      const sandboxPolicy = context.require('sandboxPolicy')
      const approval = context.require('approval')
      const assertOwner = (owner: NativeActiveSessionOwner, signal: AbortSignal): void => {
        signal.throwIfAborted()
        if (owner.invocation !== 'root' || !owner.writerAvailable || agents.get(owner.agent.id) !== owner.agent
          || active.owner(owner.agent, owner.session) !== owner) {
          throw new Error('permission-presets: exact writable root owner is unavailable')
        }
      }
      const currentValue = (owner: NativeActiveSessionOwner, events: Awaited<ReturnType<NativeActiveSessionOwner['readEvents']>>): string => {
        const sandbox = events.findLast(event => event.type === 'sandbox/mode')
        const sandboxMode = sandbox?.type === 'sandbox/mode'
          ? sandbox.data.mode : sandboxPolicy.resolve({ session: owner.session }).mode
        const approvalPolicy = sessionApprovalPolicy(owner.session) ?? approval.policy
        const matches = (spec: NativePermissionPresetSpec): boolean =>
          spec.sandbox === sandboxMode && spec.approval === approvalPolicy
        const selected = events.findLast(event => event.type === 'permission/preset')
        const name = selected?.type === 'permission/preset' ? selected.data.preset : undefined
        const spec = name === undefined || !Object.hasOwn(presets, name) ? undefined : presets[name]
        return name !== undefined && spec !== undefined && matches(spec)
          ? name : Object.entries(presets).find(([, spec]) => matches(spec))?.[0] ?? CUSTOM_PRESET
      }
      const controls = async (owner: NativeActiveSessionOwner, signal: AbortSignal): Promise<NativePermissionPresetControls> => {
        assertOwner(owner, signal)
        const events = await owner.readEvents({ signal })
        assertOwner(owner, signal)
        const selectedValue = currentValue(owner, events)
        return { currentValue: selectedValue, options: [
          ...Object.entries(presets).map(([value, spec]) => ({ value, name: spec.name ?? value,
            ...spec.description === undefined ? {} : { description: spec.description } })),
          ...selectedValue === CUSTOM_PRESET ? [{ value: CUSTOM_PRESET, name: 'Custom',
            description: 'Current sandbox and approval settings do not match a preset.' }] : [],
        ] }
      }
      const service: NativePermissionPresetOperations = {
        controls,
        resolve(name) {
          const spec = Object.hasOwn(presets, name) ? presets[name] : undefined
          if (spec === undefined) throw new Error(`permission-presets: unknown native preset ${JSON.stringify(name)}`)
          return spec
        },
        async apply(owner, name, signal) {
          assertOwner(owner, signal)
          const spec = service.resolve(name)
          const currentEvents = await owner.readEvents({ signal })
          const currentPreset = currentEvents.findLast(event => event.type === 'permission/preset')
          assertOwner(owner, signal)
          const pending: SessionAppendInput[] = []
          if (currentPreset?.type !== 'permission/preset' || currentPreset.data.preset !== name) {
            pending.push({ type: 'permission/preset', data: { preset: name } })
          }
          const currentSandbox = currentEvents.findLast(event => event.type === 'sandbox/mode')
          if (currentSandbox?.type !== 'sandbox/mode' || currentSandbox.data.mode !== spec.sandbox) {
            pending.push({ type: 'sandbox/mode', data: { mode: spec.sandbox } })
          }
          if (sessionApprovalPolicy(owner.session) !== spec.approval) {
            pending.push({ type: 'approval/policy', data: { policy: spec.approval } })
          }
          if (pending.length > 0) owner.appendBatch(pending)
          assertOwner(owner, signal)
          await owner.flush()
          assertOwner(owner, signal)
        },
      }
      const claimedSeeds = new WeakMap<NativeActiveSessionOwner, Promise<void>>()
      const writeInitialFacts = async (owner: NativeActiveSessionOwner): Promise<void> => {
        const signal = context.signal
        const events = await owner.readEvents({ signal })
        assertOwner(owner, signal)
        const loggedSandbox = events.findLast(event => event.type === 'sandbox/mode')
        const loggedApproval = events.findLast(event => event.type === 'approval/policy')
        const loggedPreset = events.findLast(event => event.type === 'permission/preset')
        const pending: SessionAppendInput[] = []
        const name = currentValue(owner, events)
        if (loggedPreset === undefined && name !== CUSTOM_PRESET) {
          pending.push({ type: 'permission/preset', data: { preset: name } })
        }
        if (loggedSandbox === undefined) {
          pending.push({ type: 'sandbox/mode', data: { mode: sandboxPolicy.resolve({ session: owner.session }).mode } })
        }
        if (loggedApproval === undefined) pending.push({ type: 'approval/policy', data: { policy: approval.policy } })
        if (pending.length === 0) return
        owner.appendBatch(pending)
        await owner.flush()
      }
      const seed = async (owner: NativeActiveSessionOwner): Promise<void> => {
        if (owner.invocation !== 'root' || !owner.writerAvailable) return
        const existing = claimedSeeds.get(owner)
        if (existing !== undefined) {  await existing; return }
        const operation = writeInitialFacts(owner)
        claimedSeeds.set(owner, operation)
        try {
          await operation
        } catch (error: unknown) {
          claimedSeeds.delete(owner)
          throw error
        }
      }
      context.effect(active.onAttached(seed))
      await Promise.all(active.owners().map(seed))

      const commands = context.optional('commands')
      if (commands !== undefined) {
        const names = Object.keys(presets)
        context.effect(commands.register({
          definitionId: brandString<CommandDefinitionId>('@redspark/rsh-permission-presets'),
          name: 'permission',
          description: 'Switch the permission preset (sandbox mode + approval policy)',
          input: { hint: '<preset>' },
          async handler({ owner, rawInput, signal }) {
            const name = rawInput.trim()
            if (name === '') {
              const { currentValue } = await controls(owner, signal)
              return { kind: 'success', text: `current preset ${currentValue} (available: ${names.join(', ')})` }
            }
            if (!Object.hasOwn(presets, name)) {
              return { kind: 'error', text: `unknown preset "${name}" (available: ${names.join(', ')})` }
            }
            await service.apply(owner, name, signal)
            return { kind: 'success', text: `preset ${name}` }
          },
        }, context.scope))
      }
      context.provide('permissionPresets', service)
    }
  },
}

export type { NativePermissionPresetControls, NativePermissionPresetOperations, NativePermissionPresetOption,
  NativePermissionPresetSpec } from './native-definition.ts'
