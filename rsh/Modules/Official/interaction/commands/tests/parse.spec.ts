import { expect, it } from 'vitest'
import { parseCommand } from '../src/parse.ts'

it.each([
  ['/goal', { name: 'goal', rawInput: '' }],
  ['/goal create the thing', { name: 'goal', rawInput: ' create the thing' }],
  ['/goal\ncreate the thing', { name: 'goal', rawInput: '\ncreate the thing' }],
  ['/goal_name-2\t x ', { name: 'goal_name-2', rawInput: '\t x ' }],
] as const)('preserves separator whitespace in %j', (line, expected) => {
  expect(parseCommand(line)).toEqual(expected)
})

it.each(['goal', ' /goal', '/', '/Goal', '/goal/path', '/goal🔥'])('rejects non-command input %j', (line) => {
  expect(parseCommand(line)).toBeUndefined()
})
