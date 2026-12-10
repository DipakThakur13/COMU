import { test } from "node:test";
import assert from "node:assert/strict";
import { render } from "../src/template.js";
import { welcomeEmail } from "../src/emails.js";

test("plain placeholders, with or without spaces", () => {
  assert.equal(render("{{name}}-{{ name }}-{{   name   }}", { name: "a" }), "a-a-a");
  assert.equal(welcomeEmail({ name: "Ann", plan: "Pro" }), "Hello Ann, welcome aboard! Your plan: Pro.");
});

test("dotted paths into nested objects", () => {
  const data = { user: { name: "Ann", address: { city: "Oslo" } }, n: 2 };
  assert.equal(render("{{ user.name }} from {{ user.address.city }}", data), "Ann from Oslo");
  assert.equal(render("[{{ user.phone.home }}]", data), "[]");
  assert.equal(render("[{{ a.b }}]", { a: null }), "[]");
  assert.equal(render("[{{ nope.at.all }}]", {}), "[]");
});

test("missing and null print nothing; 0 and false print", () => {
  assert.equal(render("{{a}}|{{b}}|{{c}}|{{d}}|{{e}}", { b: null, c: 0, d: false, e: "" }), "||0|false|");
});

test("values are escaped", () => {
  assert.equal(render("{{ x }}", { x: `<a href="x">Tom & 'Jerry'</a>` }), "&lt;a href=&quot;x&quot;&gt;Tom &amp; &#39;Jerry&#39;&lt;/a&gt;");
  assert.equal(render("<p>{{ user.bio }}</p>", { user: { bio: "a<b" } }), "<p>a&lt;b</p>");
});

test("three braces insert the value as it is", () => {
  assert.equal(render("{{{ x }}}|{{{x}}}", { x: "<b>&</b>" }), "<b>&</b>|<b>&</b>");
  assert.equal(render("{{{ a.b }}}", { a: { b: "<i>" } }), "<i>");
  assert.equal(render("[{{{ none }}}]", {}), "[]");
});

test("filters run left to right, before escaping", () => {
  assert.equal(render("{{ name | upper }}", { name: "ann" }), "ANN");
  assert.equal(render("{{ name|lower }}", { name: "ANN" }), "ann");
  assert.equal(render("[{{ name | trim | upper }}]", { name: "  ann  " }), "[ANN]");
  assert.equal(render("{{ x | upper }}", { x: "<b>" }), "&lt;B&gt;");
  assert.equal(render("{{{ x | upper }}}", { x: "<b>" }), "<B>");
  assert.equal(render("[{{ nope | upper }}]", {}), "[]");
  assert.equal(render("{{ n | upper }}", { n: 0 }), "0");
});

test("an unknown filter throws", () => {
  assert.throws(() => render("{{ name | shout }}", { name: "a" }), { message: "unknown filter: shout" });
  assert.throws(() => render("{{ name | upper | wave }}", { name: "a" }), { message: "unknown filter: wave" });
});

test("a backslash before {{ prints {{", () => {
  assert.equal(render("\\{{ name }} is {{ name }}", { name: "x" }), "{{ name }} is x");
  assert.equal(render("use \\{{ and }}", {}), "use {{ and }}");
});
