import { render } from "./template.js";

export function welcomeEmail(user) {
  return render("Hello {{ name }}, welcome aboard! Your plan: {{plan}}.", user);
}
