/** Ordered, reversible prompt-section contributions for native applications. */
import { NativeContributions, type NativeScope } from '@redspark/rsh-native-runtime'
import type { ToolSdkSchema } from '@redspark/rsh-native-tools/sdk-typescript'

/** Session constraints and captured tool declarations used while rendering prompt contributions. */
export interface NativePromptRenderContext {
  readonly allowedTools?: readonly string[]
  /** Exact PTC bindings for an operation; prompt sections must not re-read a replacement Registry catalog. */
  readonly programSchemas?: readonly ToolSdkSchema[]
  /**
   * Strict `{{variable}}` values for this render, matching the Cordis prompt registry.
   *
   * A section that references an unregistered name fails instead of reaching the model with
   * literal braces, so a caller that omits this map may only render variable-free sections.
   */
  readonly variables?: Readonly<Record<string, string | undefined>>
}

/** Valid variable names: how they are written between the braces. */
const VARIABLE_NAME = /^[a-z][a-z0-9_]*$/

/** A complete `{{...}}` reference group at the scan position (validated after). */
const GROUP_AT = /^\{\{([^{}]*)\}\}/

/**
 * Interpolate strict `{{variable}}` references in one section's text.
 *
 * Mirrors the Cordis prompt registry: malformed, unknown, or undefined references throw, a lone
 * `{{` without any later `}}` is literal prose, and substituted values are not scanned again.
 * @param name - section name used in diagnostics.
 * @param text - the section text carrying zero or more references.
 * @param variables - registered values for this render.
 * @returns the interpolated text.
 */
export function interpolatePromptText(
  name: string,
  text: string,
  variables: Readonly<Record<string, string | undefined>>,
): string {
  if (!text.includes('{{')) return text
  let result = ''
  let last = 0
  for (let open = text.indexOf('{{'); open >= 0; open = text.indexOf('{{', last)) {
    const group = GROUP_AT.exec(text.slice(open))
    if (group === null) {
      if (text.indexOf('}}', open + 2) >= 0) {
        throw new Error(`malformed prompt variable reference at "${text.slice(open, open + 16)}…" in section "${name}" (references are complete simple {{name}} groups)`)
      }
      result += text.slice(last, open + 2)
      last = open + 2
      continue
    }
    const variable = group[0].slice(2, -2)
    if (!VARIABLE_NAME.test(variable)) {
      throw new Error(`malformed prompt variable reference "{{${variable}}}" in section "${name}" (variable names match ${String(VARIABLE_NAME)})`)
    }
    if (!Object.hasOwn(variables, variable)) {
      const known = Object.keys(variables)
      throw new Error(`unknown prompt variable "{{${variable}}}" in section "${name}"; registered variables: ${known.length > 0 ? known.join(', ') : '(none)'}`)
    }
    const value = variables[variable]
    if (value === undefined) {
      throw new Error(`prompt variable "{{${variable}}}" has no value for this assembly (section "${name}")`)
    }
    result += text.slice(last, open) + value
    last = open + group[0].length
  }
  return result + text.slice(last)
}

/** One named section whose text is resolved before the model-visible message is logged. */
export interface NativePromptSection {
  readonly name: string
  readonly order: number
  /**
   * When true, this section is the only rendered text for its scope.
   * More than one visible complete section fails rendering.
   */
  readonly complete?: boolean
  /**
   * @param scope - exact consuming Agent scope.
   * @param context - Session tool allowlist constraint, when supplied.
   * @returns text logged by the Program before its request.
   */
  text(scope: NativeScope, context?: NativePromptRenderContext): string | Promise<string>
}

/** Native system-prompt registry; applications own final assembly and Session logging. */
export class NativePromptRegistry {
  private readonly sections: NativeContributions<NativePromptSection>
  private readonly runtimeContextSuppressors: NativeContributions<true>
  private readonly legacyRootSections = new Map<string, NativePromptSection>()

  /** @param scope - Provider scope containing its contributions and consuming Agents. */
  constructor(private readonly scope: NativeScope) {
    this.sections = new NativeContributions(scope)
    this.runtimeContextSuppressors = new NativeContributions(scope)
  }

  /**
   * Register one section and return its exact disposer.
   * @param section - named text contribution and render order.
   * @param scope - contribution scope, defaulting to the Provider scope.
   * @returns a disposer for this exact section.
   */
  register(section: NativePromptSection, scope?: NativeScope): () => void {
    if (!Number.isFinite(section.order)) throw new Error(`native-prompt: invalid order for ${section.name}`)
    return this.sections.register(section.name, section, scope)
  }

  /**
   * Remember a section that older profiles rendered from the Provider root.
   * Admission can render it for a scope that no longer sees the scoped registration.
   * @param section - the same section object registered in its installing scope.
   * @returns removal of this exact remembered section.
   */
  retainLegacyRootSection(section: NativePromptSection): () => void {
    const current = this.legacyRootSections.get(section.name)
    if (current !== undefined && current !== section) {
      throw new Error(`native-prompt: duplicate legacy root section ${section.name}`)
    }
    this.legacyRootSections.set(section.name, section)
    return () => {
      if (this.legacyRootSections.get(section.name) === section) this.legacyRootSections.delete(section.name)
    }
  }

  /**
   * Legacy root sections that this scope does not already see.
   * @param scope - consuming Agent scope.
   * @returns sections to include in one exact historical render.
   */
  legacyRootAdditions(scope: NativeScope = this.scope): readonly NativePromptSection[] {
    const visible = this.sections.visible(scope)
    return [...this.legacyRootSections.values()].filter(section => !visible.has(section.name))
  }

  /**
   * Stop system-prompt runtime-context snapshots for one scope and its descendants.
   * @param scope - installation scope, defaulting to the Provider scope.
   * @returns removal of this exact suppressor.
   */
  suppressRuntimeContext(scope = this.scope): () => void {
    return this.runtimeContextSuppressors.register('runtime-context', true, scope)
  }

  /**
   * Report whether system-prompt runtime-context snapshots are suppressed here.
   * @param scope - consuming Agent scope.
   * @returns whether this scope or an ancestor suppressed runtime-context snapshots.
   */
  runtimeContextSuppressed(scope = this.scope): boolean {
    return this.runtimeContextSuppressors.visible(scope).has('runtime-context')
  }

  /**
   * Report whether one visible section replaces every other section.
   * @param scope - consuming Agent scope.
   * @returns whether one visible section replaces every other section.
   * @throws when more than one visible section is complete.
   */
  hasCompleteSection(scope = this.scope): boolean {
    return this.selected(scope).some(section => section.complete === true)
  }

  /**
   * Render current sections in stable order, omitting empty text.
   * A single visible complete section is the entire result.
   * @param scope - consuming scope, defaulting to the Provider scope for diagnostics.
   * @param context - Session tool allowlist constraint, when available.
   * @param additional - extra sections included when this scope does not already show the same name. Defaults to none.
   * @returns assembled system-prompt additions.
   * @throws when more than one visible section is complete.
   */
  async render(
    scope = this.scope,
    context?: NativePromptRenderContext,
    additional: readonly NativePromptSection[] = [],
  ): Promise<string> {
    const ordered = this.selected(scope, additional)
    const text = await Promise.all(ordered.map(async section => section.text(scope, context)))
    const variables = context?.variables ?? {}
    return text
      .map((part, index) => interpolatePromptText(ordered[index]?.name ?? '', part, variables))
      .filter(part => part.length > 0)
      .join('\n\n')
  }

  /** Remove all contributions during Provider teardown. */
  clear(): void {
    this.sections.clear()
    this.runtimeContextSuppressors.clear()
    this.legacyRootSections.clear()
  }

  private selected(scope: NativeScope, additional: readonly NativePromptSection[] = []): NativePromptSection[] {
    const visible = this.sections.visible(scope)
    for (const section of additional) {
      if (!visible.has(section.name)) visible.set(section.name, section)
    }
    const ordered = [...visible.values()].sort((left, right) => left.order - right.order
      || (left.name < right.name ? -1 : left.name > right.name ? 1 : 0))
    const complete = ordered.filter(section => section.complete === true)
    if (complete.length > 1) {
      throw new Error(`native-prompt: multiple complete sections are active: ${complete.map(section => JSON.stringify(section.name)).join(', ')}`)
    }
    return complete.length === 1 ? complete : ordered
  }
}

export {
  type Config,
  PERSONA_PREFIX_ORDER,
  PERSONA_PREFIX_SECTION,
  PERSONA_SUFFIX_ORDER,
  PERSONA_SUFFIX_SECTION,
} from './config.ts'
export { plugin } from './native.ts'
