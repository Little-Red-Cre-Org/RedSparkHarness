/** Composer menu grouping, localized labels, descriptions, and icons. */
import type { ComponentType } from 'react'
import {
  IconCompactOutline16, IconDownloadOutline16, IconGoalOutline16, IconPlanOutline14, IconSendOutline16,
  IconShieldOutline16,
} from '@redspark/rsh-client-ui-primitives'
import type { IconProps } from '@redspark/rsh-client-ui-primitives'
import type { TranslateNS } from '@redspark/rsh-client-ui-slots'
import type { CommandDescriptor } from '@redspark/rsh-commands/facts'
import type { CommandKey } from './locales.ts'
import { builtinCommandName } from './resolution.ts'
import type { BuiltinCommandName } from './resolution.ts'

/** The menu's two sections. */
export type MenuSection = 'add' | 'commands'

/** One menu row as a trigger source publishes it. */
export interface MenuRow {
  /** Command name without the leading slash. */
  readonly name: string
  /** Localized title; the name when the row keeps its catalog text. */
  readonly label?: string
  readonly description?: string
  /** Free-form input hint advertised by a capable Host command. */
  readonly hint?: string
  /** Visual heading shared by adjacent rows. */
  readonly section?: string
}

/** A menu row that may carry a glyph component from the shared icon set. */
export interface MenuRowWithIcon extends MenuRow {
  readonly icon?: ComponentType<IconProps>
}

/** Row names per section, highest usage first; rows outside both lists close the Commands section in catalog order. */
const SECTION_ROWS: Readonly<Record<MenuSection, readonly string[]>> = {
  add: ['file', 'goal', 'plan', 'feedback'],
  commands: ['compact', 'permission', 'model', 'export', 'context'],
}

/** The dictionary keys and glyph of one built-in Host command's client face. */
interface HostFace {
  readonly label: CommandKey
  readonly description: CommandKey
  readonly icon: ComponentType<IconProps>
}

/** One built-in Host command's face, keyed by its dictionary entries. */
function hostFace(name: BuiltinCommandName, icon: ComponentType<IconProps>): readonly [BuiltinCommandName, HostFace] {
  return [name, {
    label: `label.${name}`,
    description: `description.${name}`,
    icon,
  }]
}

/** Built-in Host commands whose client face this package owns. */
const HOST_FACES: ReadonlyMap<BuiltinCommandName, HostFace> = new Map([
  hostFace('goal', IconGoalOutline16),
  hostFace('plan', IconPlanOutline14),
  hostFace('feedback', IconSendOutline16),
  hostFace('compact', IconCompactOutline16),
  hostFace('context', IconCompactOutline16),
  hostFace('permission', IconShieldOutline16),
  hostFace('export', IconDownloadOutline16),
])

/**
 * The localized menu face of a catalog row.
 * @param descriptor - effective Host command descriptor.
 * @param t - the `command` namespace translator.
 * @returns title, description, and glyph for a built-in command; undefined
 * for any other row, which keeps its catalog description.
 */
export function builtinRowFace(
  descriptor: CommandDescriptor,
  t: TranslateNS<'command'>,
): Pick<MenuRowWithIcon, 'label' | 'description' | 'icon'> | undefined {
  const name = builtinCommandName(descriptor)
  const face = name === undefined ? undefined : HOST_FACES.get(name)
  return face === undefined ? undefined : { label: t(face.label), description: t(face.description), icon: face.icon }
}

/**
 * Arrange the empty-query menu: the Add section, then the Commands section,
 * each in usage order, with unlisted rows closing Commands in their input
 * order; each row carries its section heading.
 * @param rows - the visible candidates in catalog-then-contribution order.
 * @param t - the `command` namespace translator.
 * @returns the sectioned rows.
 */
export function sectionRows(rows: readonly MenuRow[], t: TranslateNS<'command'>): readonly MenuRow[] {
  const listed = new Set([...SECTION_ROWS.add, ...SECTION_ROWS.commands])
  const byName = new Map(rows.map(row => [row.name, row]))
  const pick = (names: readonly string[]): MenuRow[] =>
    names.flatMap((name) => {
      const row = byName.get(name)
      return row === undefined ? [] : [row]
    })
  const add = pick(SECTION_ROWS.add).map(row => ({ ...row, section: t('section.add') }))
  const commands = [...pick(SECTION_ROWS.commands), ...rows.filter(row => !listed.has(row.name))]
    .map(row => ({ ...row, section: t('section.commands') }))
  return [...add, ...commands]
}
