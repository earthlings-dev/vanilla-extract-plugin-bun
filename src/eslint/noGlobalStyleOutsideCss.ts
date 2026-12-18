import type * as Rule from './rule'
import { VANILLA_EXTRACT_SOURCE } from './vanillaExtractImports'

type MessageIds = 'noGlobalOutsideCss'

const isCssFile = (filename: string) => filename.endsWith('.css.ts') || filename.endsWith('.css.tsx')

export const noGlobalStyleOutsideCss: Rule.RuleModule<MessageIds> = {
  meta: {
    type: 'problem',
    schema: [],
    messages: {
      noGlobalOutsideCss: 'globalStyle/globalFontFace should only be used in *.css.ts(x) files.',
    },
  },
  create(context: Rule.RuleContext<MessageIds, []>) {
    const filename = context.filename
    const shouldCheck = filename !== '<input>' && !isCssFile(filename)

    return {
      ImportSpecifier(node: Rule.ImportSpecifier) {
        if (!shouldCheck) return
        if (node.imported.type !== 'Identifier') return
        if (!['globalFontFace', 'globalStyle'].includes(node.imported.name)) return
        if (node.parent.type !== 'ImportDeclaration') return
        if (node.parent.source.value !== VANILLA_EXTRACT_SOURCE) return

        context.report({
          node,
          messageId: 'noGlobalOutsideCss',
        })
      },
    }
  },
}
