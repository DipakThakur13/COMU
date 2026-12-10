/** Fills `{{ name }}` placeholders in a template from `data`. */
export function render(template, data) {
  return template.replace(/{{\s*(\w+)\s*}}/g, (_match, name) => String(data[name]));
}
