/**
 * What a definition looks like in each language COMU maps, as tree-sitter queries.
 *
 * Each pattern captures the whole definition as `@definition.<kind>` and its name as `@name`. The
 * name's line is the line shown in the map, so a Java method under an annotation, or a Python
 * function under a decorator, is shown by its signature and not by the line above it.
 *
 * References are not queried pattern by pattern. Every identifier-like leaf counts as a use of the
 * name it spells, imports, calls, types and values alike, which is what matters for ranking: a file
 * that names a symbol another file defines depends on that file. Names reached through another
 * (`a.b`) are counted apart, since they are far less precise. A local variable that happens to share
 * a name with a definition adds a little noise; names defined in many files are damped for that.
 *
 * The grammars are the ones VS Code itself ships (@vscode/tree-sitter-wasm). C files are parsed with
 * the C++ grammar, which reads C well enough for definitions.
 */

export type SymbolKind = "class" | "interface" | "type" | "enum" | "function" | "method" | "field" | "constant" | "module" | "macro" | "impl";

export interface LanguageSpec {
  id: string;
  /** The grammar's file in @vscode/tree-sitter-wasm's wasm folder. */
  grammar: string;
  extensions: string[];
  definitions: string;
  /** Leaf node types that spell a name: each one is a reference to that name. */
  identifiers: string[];
  /**
   * Names reached through something else (`a.b`, `a::b`, `obj->m()`), captured as `@member`. Such a
   * name says less about which definition is meant: `items.push` is not a use of a `push` method
   * defined somewhere in the repository. Ranking weighs them less, and only they can reach a method.
   */
  members: string;
}

/**
 * A version for everything here: bump it when a query changes, so tags cached under the old queries
 * are not mistaken for tags under the new ones.
 */
export const QUERY_VERSION = 2;

/** The grammars' package version, pinned exactly in package.json, for the same reason. */
export const GRAMMAR_VERSION = "0.3.1";

const TS_DEFINITIONS = `
(function_declaration name: (identifier) @name) @definition.function
(generator_function_declaration name: (identifier) @name) @definition.function
(function_signature name: (identifier) @name) @definition.function
(class_declaration name: (type_identifier) @name) @definition.class
(abstract_class_declaration name: (type_identifier) @name) @definition.class
(interface_declaration name: (type_identifier) @name) @definition.interface
(type_alias_declaration name: (type_identifier) @name) @definition.type
(enum_declaration name: (identifier) @name) @definition.enum
(internal_module name: (identifier) @name) @definition.module
(method_definition name: (property_identifier) @name) @definition.method
(method_signature name: (property_identifier) @name) @definition.method
(abstract_method_signature name: (property_identifier) @name) @definition.method
(public_field_definition name: (property_identifier) @name value: [(arrow_function) (function_expression)]) @definition.method
(lexical_declaration (variable_declarator name: (identifier) @name value: [(arrow_function) (function_expression)])) @definition.function
(variable_declaration (variable_declarator name: (identifier) @name value: [(arrow_function) (function_expression)])) @definition.function
(program (lexical_declaration (variable_declarator name: (identifier) @name)) @definition.constant)
(program (export_statement declaration: (lexical_declaration (variable_declarator name: (identifier) @name)) @definition.constant))
`;

const JS_DEFINITIONS = `
(function_declaration name: (identifier) @name) @definition.function
(generator_function_declaration name: (identifier) @name) @definition.function
(class_declaration name: (identifier) @name) @definition.class
(method_definition name: (property_identifier) @name) @definition.method
(field_definition property: (property_identifier) @name value: [(arrow_function) (function_expression)]) @definition.method
(lexical_declaration (variable_declarator name: (identifier) @name value: [(arrow_function) (function_expression)])) @definition.function
(variable_declaration (variable_declarator name: (identifier) @name value: [(arrow_function) (function_expression)])) @definition.function
(expression_statement (assignment_expression left: (member_expression property: (property_identifier) @name) right: [(arrow_function) (function_expression)])) @definition.function
(program (lexical_declaration (variable_declarator name: (identifier) @name)) @definition.constant)
(program (export_statement declaration: (lexical_declaration (variable_declarator name: (identifier) @name)) @definition.constant))
`;

const PYTHON_DEFINITIONS = `
(function_definition name: (identifier) @name) @definition.function
(class_definition name: (identifier) @name) @definition.class
(module (expression_statement (assignment left: (identifier) @name)) @definition.constant)
`;

const GO_DEFINITIONS = `
(function_declaration name: (identifier) @name) @definition.function
(method_declaration name: (field_identifier) @name) @definition.method
(type_spec name: (type_identifier) @name) @definition.type
(method_elem name: (field_identifier) @name) @definition.method
(source_file (const_declaration (const_spec name: (identifier) @name) @definition.constant))
(source_file (var_declaration (var_spec name: (identifier) @name) @definition.constant))
`;

const RUST_DEFINITIONS = `
(function_item name: (identifier) @name) @definition.function
(function_signature_item name: (identifier) @name) @definition.method
(struct_item name: (type_identifier) @name) @definition.class
(union_item name: (type_identifier) @name) @definition.class
(enum_item name: (type_identifier) @name) @definition.enum
(trait_item name: (type_identifier) @name) @definition.interface
(type_item name: (type_identifier) @name) @definition.type
(mod_item name: (identifier) @name) @definition.module
(macro_definition name: (identifier) @name) @definition.macro
(const_item name: (identifier) @name) @definition.constant
(static_item name: (identifier) @name) @definition.constant
(impl_item type: (type_identifier) @name) @definition.impl
(impl_item type: (generic_type type: (type_identifier) @name)) @definition.impl
`;

const JAVA_DEFINITIONS = `
(class_declaration name: (identifier) @name) @definition.class
(interface_declaration name: (identifier) @name) @definition.interface
(enum_declaration name: (identifier) @name) @definition.enum
(record_declaration name: (identifier) @name) @definition.class
(annotation_type_declaration name: (identifier) @name) @definition.interface
(method_declaration name: (identifier) @name) @definition.method
(constructor_declaration name: (identifier) @name) @definition.method
`;

const CSHARP_DEFINITIONS = `
(class_declaration name: (identifier) @name) @definition.class
(interface_declaration name: (identifier) @name) @definition.interface
(struct_declaration name: (identifier) @name) @definition.class
(record_declaration name: (identifier) @name) @definition.class
(enum_declaration name: (identifier) @name) @definition.enum
(delegate_declaration name: (identifier) @name) @definition.type
(method_declaration name: (identifier) @name) @definition.method
(constructor_declaration name: (identifier) @name) @definition.method
(property_declaration name: (identifier) @name) @definition.field
`;

const CPP_DEFINITIONS = `
(function_definition declarator: (function_declarator declarator: (identifier) @name)) @definition.function
(function_definition declarator: (pointer_declarator declarator: (function_declarator declarator: (identifier) @name))) @definition.function
(function_definition declarator: (reference_declarator (function_declarator declarator: (identifier) @name))) @definition.function
(function_definition declarator: (function_declarator declarator: (field_identifier) @name)) @definition.method
(function_definition declarator: (function_declarator declarator: (qualified_identifier name: (identifier) @name))) @definition.method
(function_definition declarator: (pointer_declarator declarator: (function_declarator declarator: (qualified_identifier name: (identifier) @name)))) @definition.method
(declaration declarator: (function_declarator declarator: (identifier) @name)) @definition.function
(declaration declarator: (pointer_declarator declarator: (function_declarator declarator: (identifier) @name))) @definition.function
(field_declaration declarator: (function_declarator declarator: (field_identifier) @name)) @definition.method
(class_specifier name: (type_identifier) @name body: (_)) @definition.class
(struct_specifier name: (type_identifier) @name body: (_)) @definition.class
(union_specifier name: (type_identifier) @name body: (_)) @definition.class
(enum_specifier name: (type_identifier) @name body: (_)) @definition.enum
(type_definition declarator: (type_identifier) @name) @definition.type
(alias_declaration name: (type_identifier) @name) @definition.type
`;

const RUBY_DEFINITIONS = `
(method name: (_) @name) @definition.method
(singleton_method name: (_) @name) @definition.method
(class name: (constant) @name) @definition.class
(class name: (scope_resolution name: (constant) @name)) @definition.class
(module name: (constant) @name) @definition.module
(module name: (scope_resolution name: (constant) @name)) @definition.module
(program (assignment left: (constant) @name) @definition.constant)
`;

const PHP_DEFINITIONS = `
(function_definition name: (name) @name) @definition.function
(class_declaration name: (name) @name) @definition.class
(interface_declaration name: (name) @name) @definition.interface
(trait_declaration name: (name) @name) @definition.interface
(enum_declaration name: (name) @name) @definition.enum
(method_declaration name: (name) @name) @definition.method
`;

export const LANGUAGES: LanguageSpec[] = [
  {
    id: "typescript",
    grammar: "tree-sitter-typescript.wasm",
    extensions: [".ts", ".mts", ".cts"],
    definitions: TS_DEFINITIONS,
    identifiers: ["identifier", "type_identifier", "shorthand_property_identifier"],
    members: "(member_expression property: (property_identifier) @member)"
  },
  {
    id: "tsx",
    grammar: "tree-sitter-tsx.wasm",
    extensions: [".tsx"],
    definitions: TS_DEFINITIONS,
    identifiers: ["identifier", "type_identifier", "shorthand_property_identifier"],
    members: "(member_expression property: (property_identifier) @member)"
  },
  {
    id: "javascript",
    grammar: "tree-sitter-javascript.wasm",
    extensions: [".js", ".jsx", ".mjs", ".cjs"],
    definitions: JS_DEFINITIONS,
    identifiers: ["identifier", "shorthand_property_identifier"],
    members: "(member_expression property: (property_identifier) @member)"
  },
  { id: "python", grammar: "tree-sitter-python.wasm", extensions: [".py", ".pyi"], definitions: PYTHON_DEFINITIONS, identifiers: ["identifier"],
    members: "(attribute attribute: (identifier) @member)" },
  {
    id: "go",
    grammar: "tree-sitter-go.wasm",
    extensions: [".go"],
    definitions: GO_DEFINITIONS,
    identifiers: ["identifier", "type_identifier", "package_identifier"],
    members: "(selector_expression field: (field_identifier) @member)"
  },
  { id: "rust", grammar: "tree-sitter-rust.wasm", extensions: [".rs"], definitions: RUST_DEFINITIONS, identifiers: ["identifier", "type_identifier"],
    members: "(field_expression field: (field_identifier) @member) (scoped_identifier name: (identifier) @member)" },
  { id: "java", grammar: "tree-sitter-java.wasm", extensions: [".java"], definitions: JAVA_DEFINITIONS, identifiers: ["identifier", "type_identifier"],
    members: "(method_invocation name: (identifier) @member) (field_access field: (identifier) @member)" },
  { id: "csharp", grammar: "tree-sitter-c-sharp.wasm", extensions: [".cs"], definitions: CSHARP_DEFINITIONS, identifiers: ["identifier"],
    members: "(member_access_expression name: (identifier) @member)" },
  {
    id: "cpp",
    grammar: "tree-sitter-cpp.wasm",
    extensions: [".c", ".h", ".cc", ".cpp", ".cxx", ".hpp", ".hh", ".hxx"],
    definitions: CPP_DEFINITIONS,
    identifiers: ["identifier", "type_identifier", "namespace_identifier"],
    members: "(field_expression field: (field_identifier) @member) (qualified_identifier name: (identifier) @member)"
  },
  { id: "ruby", grammar: "tree-sitter-ruby.wasm", extensions: [".rb"], definitions: RUBY_DEFINITIONS, identifiers: ["identifier", "constant"],
    members: "(call method: (identifier) @member)" },
  { id: "php", grammar: "tree-sitter-php.wasm", extensions: [".php"], definitions: PHP_DEFINITIONS, identifiers: ["name"],
    members: "(member_call_expression name: (name) @member) (member_access_expression name: (name) @member) (scoped_call_expression name: (name) @member)" }
];

const BY_EXTENSION = new Map<string, LanguageSpec>(LANGUAGES.flatMap(l => l.extensions.map(e => [e, l] as const)));

export function languageFor(file: string): LanguageSpec | undefined {
  const lower = file.toLowerCase();
  // `.d.ts` is TypeScript; the generic lookup below handles it. Minified bundles are not source.
  if (/\.min\.(js|mjs|cjs)$/.test(lower)) return undefined;
  const dot = lower.lastIndexOf(".");
  return dot === -1 ? undefined : BY_EXTENSION.get(lower.slice(dot));
}

/** Definitions that hold others: a function inside one of these is a method. */
export const CONTAINER_KINDS = new Set<SymbolKind>(["class", "interface", "impl", "module", "enum"]);
