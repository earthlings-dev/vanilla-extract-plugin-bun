import { describe, expect, test } from 'bun:test'

import plugin from '../src/eslint-plugin'

interface Case {
  code: string
  filename?: string
  options?: unknown[]
}

interface ExpectedMessage {
  messageId: string
  suggestions?: { messageId: string; output: string }[]
}

interface InvalidCase extends Case {
  errors: ExpectedMessage[]
  output: string | null
}

interface Edit {
  range: [number, number]
  text: string
}

interface Diagnostic {
  ruleId: string
  messageId: string
  fix?: Edit
  suggestions?: { messageId: string; fix: Edit }[]
}

const executable = process.env['BUN_LINT'] ?? process.execPath
const hasLinter = Bun.spawnSync([executable, '--help']).stdout.toString().includes('  lint ')

function applyEdit(code: string, edit: Edit) {
  return code.slice(0, edit.range[0]) + edit.text + code.slice(edit.range[1])
}

function lint(code: string, filename: string, options: string[]) {
  const result = Bun.spawnSync(
    [
      executable,
      'lint',
      '--no-script',
      '--stdin',
      '--stdin-filename',
      filename,
      '--no-type-aware',
      '--format',
      'json',
      ...options,
    ],
    { stdin: Buffer.from(code) },
  )
  if (result.exitCode !== 0 && result.exitCode !== 1) throw new Error(result.stderr.toString())
  const [report] = JSON.parse(result.stdout.toString()) as {
    messages: Diagnostic[]
    fatalErrorCount: number
  }[]
  if (!report) throw new Error('Bun returned no lint report')
  expect(report.fatalErrorCount).toBe(0)
  return report.messages
}

export function checkWorkerImports() {
  test.skipIf(!hasLinter)('the shared evaluator can import the adapter but cannot import the plugin', () => {
    const messages = lint('import "./adapter"\nimport "./index"', 'src/evaluateModule.ts', [])
    const restricted = messages.filter((message) => message.ruleId === 'import/no-restricted-paths')
    expect(restricted).toHaveLength(1)
    expect(restricted[0]).toMatchObject({ line: 2 })
  })
}

function checkRule(rule: string, example: Case | InvalidCase) {
  const { code, filename = 'example.ts', options = [] } = example
  const setting = JSON.stringify(['error', ...options])
  const messages = lint(code, filename, ['--rule', `${rule}: ${setting}`]).filter(
    (message) => message.ruleId === rule,
  )
  if (!('errors' in example)) {
    expect(messages).toEqual([])
    return
  }
  expect(messages.map((message) => message.messageId)).toEqual(example.errors.map((error) => error.messageId))
  for (const [index, message] of messages.entries()) {
    const suggestions = message.suggestions?.map(({ messageId, fix }) => ({
      messageId,
      output: applyEdit(code, fix),
    }))
    expect(suggestions ?? []).toEqual(example.errors[index]?.suggestions ?? [])
    expect(message.fix ? applyEdit(code, message.fix) : null).toBe(example.output)
  }
}

export function createRuleTester() {
  return {
    run(
      title: string,
      definition: (typeof plugin.rules)[keyof typeof plugin.rules],
      cases: { valid: Case[]; invalid: InvalidCase[] },
    ) {
      const name = Object.keys(plugin.rules).find(
        (key) => plugin.rules[key as keyof typeof plugin.rules] === definition,
      )
      if (!name) throw new Error(`Unregistered rule for ${title}`)
      describe(title, () => {
        for (const example of [...cases.valid, ...cases.invalid]) {
          test.skipIf(!hasLinter)(`${example.code} ${JSON.stringify(example.options ?? [])}`, () => {
            checkRule(`vanilla-extract/${name}`, example)
          })
        }
      })
    },
  }
}
