import { style } from '@vanilla-extract/css'
import { addFunctionSerializer } from '@vanilla-extract/css/functionSerializer'

const baseClass = style({ padding: '4px' })

// B1: addFunctionSerializer — attaches serialization metadata to a function,
// enabling the production build to serialize it as a static import statement.
// This is the mechanism used by recipe() and createSprinkles() internally.
function myCustomFn(variant: string): string {
  return `${baseClass} variant-${variant}`
}

addFunctionSerializer(myCustomFn, {
  importPath: 'my-custom-lib',
  importName: 'myCustomFn',
  args: [{ base: baseClass }],
})

export { myCustomFn }
