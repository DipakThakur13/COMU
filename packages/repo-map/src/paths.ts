/** Tests and their helpers: worth knowing about, rarely what a map should spend its room on. */
export function isTestFile(file: string): boolean {
  return (
    /(^|\/)(tests?|__tests__|specs?|e2e)\//i.test(file) ||
    /\.(test|spec)\.[^./]+$/i.test(file) ||
    /(_test\.(go|py|rb|exs?)|_spec\.rb)$/i.test(file) ||
    /(^|\/)test_[^/]+\.py$/i.test(file) ||
    /Tests?\.(java|cs|kt)$/.test(file)
  );
}
