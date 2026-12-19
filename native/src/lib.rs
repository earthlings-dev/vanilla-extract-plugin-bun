//! Keep the Oxc AST in Rust for plain module-level style calls.
//! More complex expressions return control to the full TypeScript visitor before any edits escape.
use std::collections::HashSet;

use napi_derive::napi;
use oxc_allocator::Allocator;
use oxc_ast::ast::Argument;
use oxc_ast::ast::BindingPattern;
use oxc_ast::ast::Declaration;
use oxc_ast::ast::Expression;
use oxc_ast::ast::ImportDeclarationSpecifier;
use oxc_ast::ast::ModuleExportName;
use oxc_ast::ast::Statement;
use oxc_parser::Parser;
use oxc_span::GetSpan as _;
use oxc_span::SourceType;

/// The caller needs the names and original lines even when it does not request a source map.
#[napi(object)]
#[derive(Debug, Default, PartialEq, Eq)]
pub struct Labels {
  /// The original module with debug arguments inserted at Oxc byte offsets.
  pub code:  String,
  /// Local binding names in source order.
  pub names: Vec<String>,
  /// Zero-based line of each corresponding call.
  pub lines: Vec<u32>,
}

/// Count line feeds in adjacent spans. Other line endings need the general visitor.
#[forbid(unsafe_code)]
fn advance(line: u32, text: &str) -> Option<u32> {
  if text.contains(['\r', '\u{2028}', '\u{2029}']) {
    return None;
  }
  line.checked_add(u32::try_from(text.matches('\n').count()).ok()?)
}

/// Resolve the local names before visiting calls. An import can follow its first use.
#[allow(
  clippy::single_call_fn,
  reason = "This pass rejects unsupported imports before the visitor can edit a declaration."
)]
#[forbid(unsafe_code)]
fn style_aliases<'ast>(statements: &'ast [Statement<'_>]) -> Option<HashSet<&'ast str>> {
  let mut aliases = HashSet::new();
  for statement in statements {
    let Statement::ImportDeclaration(ref import) = *statement else {
      continue;
    };
    if import.with_clause.is_some() || import.import_kind.is_type() {
      return None;
    }
    match import.source.value.as_str()? {
      "@vanilla-extract/recipes" => return None,
      "@vanilla-extract/css" => {}
      _ => continue,
    }
    for spec in import.specifiers.as_ref()? {
      let ImportDeclarationSpecifier::ImportSpecifier(ref binding) = *spec else {
        return None;
      };
      let ModuleExportName::IdentifierName(ref name) = binding.imported else {
        return None;
      };
      if name.name != "style" || binding.import_kind.is_type() || !aliases.insert(binding.local.name.as_str()) {
        return None;
      }
    }
  }
  if aliases.is_empty() {
    return None;
  }
  Some(aliases)
}

/// Transform plain TypeScript bindings to the CSS package's `style` export.
///
/// Return `None` for unsupported syntax so the caller can process the entire original module.
#[must_use]
#[allow(
  clippy::single_call_fn,
  reason = "Bun invokes the exported visitor through the generated Node-API wrapper for each eligible module."
)]
#[napi]
#[forbid(unsafe_code)]
pub fn label_styles(source: String) -> Option<Labels> {
  let arena = Allocator::default();
  let ast = Parser::new(&arena, &source, SourceType::ts()).parse();
  if !ast.diagnostics.is_empty() {
    return None;
  }
  let aliases = style_aliases(&ast.program.body)?;
  let mut output = None;
  let mut cursor = 0;
  let mut line = 0;
  for statement in &ast.program.body {
    if matches!(*statement, Statement::ImportDeclaration(_) | Statement::EmptyStatement(_)) {
      continue;
    }
    let vars = if let Statement::ExportDeclaration(ref export) = *statement {
      let Declaration::VariableDeclaration(ref declarations) = export.declaration else {
        return None;
      };
      declarations
    } else if let Statement::VariableDeclaration(ref declarations) = *statement {
      declarations
    } else {
      return None;
    };
    for decl in &vars.declarations {
      let BindingPattern::BindingIdentifier(ref binding) = decl.id else {
        return None;
      };
      let Some(Expression::CallExpression(ref call)) = decl.init else {
        return None;
      };
      let Expression::Identifier(ref reference) = call.callee else {
        return None;
      };
      if !aliases.contains(reference.name.as_str()) || call.optional {
        continue;
      }
      let [ref arg] = *call.arguments.as_slice() else {
        continue;
      };
      if matches!(*arg, Argument::SpreadElement(_)) {
        continue;
      }
      let start = usize::try_from(call.span.start).ok()?;
      let end = usize::try_from(arg.span().end).ok()?;
      let prefix = source.get(cursor..start)?;
      line = advance(line, prefix)?;
      // Allocate the output only when the first call needs a label.
      let labels = output.get_or_insert_with(|| Labels {
        code: String::with_capacity(source.len()),
        ..Labels::default()
      });
      labels.lines.push(line);
      labels.names.push(binding.name.to_string());
      let body = source.get(start..end)?;
      line = advance(line, body)?;
      labels.code.push_str(prefix);
      labels.code.push_str(body);
      labels.code.push_str(", \"");
      labels.code.push_str(binding.name.as_str());
      labels.code.push('"');
      cursor = end;
    }
  }
  let Some(mut labels) = output else {
    return Some(Labels {
      code: source,
      ..Labels::default()
    });
  };
  labels.code.push_str(source.get(cursor..)?);
  Some(labels)
}

#[cfg(test)]
mod tests {
  use super::Labels;
  use super::label_styles;

  /// Identify which part of the label transform failed.
  #[derive(Debug)]
  enum Failure {
    MissedBinding,
    IncorrectEdit,
    ChangedTwice,
    PartialTransform,
  }

  #[test]
  fn unsupported_imports_send_the_entire_module_to_the_general_visitor() -> Result<(), (Failure, &'static str)> {
    for dependency in [
      "import type {style as StyleFn} from '@vanilla-extract/css';",
      "import {type style as StyleFn} from '@vanilla-extract/css';",
      "import tokens from './tokens.json' with {type:'json'}; export const card=style(tokens);",
      "import {recipe as make} from '@vanilla-extract/recipes'; export const chip=make({base:{}});",
      "import {createVar as token} from '@vanilla-extract/css'; export const color=token();",
    ] {
      let source = format!("import {{style}} from '@vanilla-extract/css'; export const badge=style({{}});\n{dependency}");
      if label_styles(source).is_some() {
        return Err((Failure::PartialTransform, dependency));
      }
    }
    Ok(())
  }

  #[test]
  fn labels_each_binding_in_source_order_across_multiline_calls() -> Result<(), Failure> {
    let input = "const base=make({\n  padding: 4\n});\nimport {style as make, style} from '@vanilla-extract/css';\nconst named=make({}, \
                 'custom');\nexport const card=style([base, named]);";
    let output = label_styles(String::from(input)).ok_or(Failure::MissedBinding)?;
    if output.names != ["base", "card"] || output.lines != [0, 5] {
      return Err(Failure::IncorrectEdit);
    }
    Ok(())
  }

  #[test]
  fn follows_the_import_across_reordering_and_aliases() -> Result<(), Failure> {
    for (local, other) in [("a", "style"), ("style", "a")] {
      let input = format!(
        "/* \u{1F331} */import {{style as {local}}} from '@vanilla-extract/css'; import {{style as {other}}} from 'other';\nexport const \
         badge={local}({{}}, /*keep*/); const decoy={other}({{}});"
      );
      let expected = Labels {
        code:  input.replace(", /*keep*/", ", \"badge\", /*keep*/"),
        names: vec![String::from("badge")],
        lines: vec![1],
      };
      let output = label_styles(input).ok_or(Failure::MissedBinding)?;
      if output != expected {
        return Err(Failure::IncorrectEdit);
      }
      let repeated = label_styles(output.code).ok_or(Failure::ChangedTwice)?;
      if repeated.code != expected.code || !repeated.names.is_empty() || !repeated.lines.is_empty() {
        return Err(Failure::ChangedTwice);
      }
    }
    Ok(())
  }

  #[test]
  fn unsupported_syntax_keeps_the_full_module_for_the_general_visitor() -> Result<(), Failure> {
    for code in ["style({});", "export default style({})", "const o={a:style({})}", "const x=;"] {
      if label_styles(format!(
        "import {{style}} from '@vanilla-extract/css';const first=style({{}});{code}"
      ))
      .is_some()
      {
        return Err(Failure::PartialTransform);
      }
    }
    Ok(())
  }
}
