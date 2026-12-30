/**
 * Declared names in a chunk of source text.
 *
 * A pattern-based stand-in until tree-sitter lands (DESIGN.md §6). It only has
 * to be good enough to rank the place something is defined above the places it
 * is mentioned; it is never shown to the user as fact.
 */

const DECLARATIONS: readonly RegExp[] = [
  // function foo( / function &foo( / async function* foo(
  /\bfunction\s*[&*]?\s*([A-Za-z_$][\w$]*)\s*[(<]/g,
  /\b(?:class|interface|trait|enum|struct)\s+([A-Za-z_$][\w$]*)/g,
  /\b(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*=\s*(?:async\s*)?(?:function\b|\([^)]*\)\s*(?::[^=]+)?=>|[A-Za-z_$][\w$]*\s*=>)/g,
  /^\s*(?:export\s+)?type\s+([A-Za-z_$][\w$]*)\s*[=<]/gm,
  // Python and Ruby
  /^\s*(?:async\s+)?def\s+([A-Za-z_]\w*)/gm,
];

export function extractSymbols(text: string): string[] {
  const found = new Set<string>();
  for (const pattern of DECLARATIONS) {
    for (const match of text.matchAll(pattern)) found.add(match[1] as string);
  }
  return [...found];
}
