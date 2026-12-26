// Ordem no DOM dos blocos Sabrina (Estética) e Mary (Unhas): pessoa → serviços
// em ambos, para que a coluna única (≤967.98px), a leitura e o foco sigam a
// mesma sequência. A Mary só troca as colunas visualmente em 2 colunas
// (classe .othersInverted); a geometria é verificada nos E2E
// (tests/e2e/responsive.spec.js).
import { describe, expect, test } from "vitest";
import { render, screen } from "@testing-library/react";
import TeamAndServices from "./teamAndServices.jsx";
import TeamMembers from "@content/teamMembers/teamMembers.js";

/** Grelha do bloco: o 1.º antepassado da foto que contém o botão do portefólio. */
function blockOf(photo) {
  let el = photo.parentElement;
  while (el && !el.querySelector("button")) el = el.parentElement;
  return el;
}

describe("TeamAndServices — blocos Sabrina e Mary", () => {
  const people = [
    ["Sabrina", TeamMembers.sabrina, false],
    ["Mary", TeamMembers.mary, true],
  ];

  test.each(people)("%s: foto e nome antes do botão e dos serviços no DOM", (_label, person) => {
    render(<TeamAndServices />);
    const photo = screen.getByRole("img", { name: `${person.name} — ${person.legend}` });
    const block = blockOf(photo);
    expect(block.children).toHaveLength(2);
    const [first, second] = block.children;
    expect(first).toContainElement(photo);
    expect(first).toHaveTextContent(person.name);
    expect(second).toContainElement(screen.getAllByRole("button", { name: "VER PORTFÓLIO" }).find((b) => second.contains(b)));
    expect(second.querySelector("button")).toHaveTextContent("VER PORTFÓLIO");
  });

  test.each(people)("%s: variante invertida só na Mary (troca visual, não no DOM)", (_label, person, inverted) => {
    render(<TeamAndServices />);
    const block = blockOf(screen.getByRole("img", { name: `${person.name} — ${person.legend}` }));
    expect(/othersInverted/.test(block.className)).toBe(inverted);
  });
});
