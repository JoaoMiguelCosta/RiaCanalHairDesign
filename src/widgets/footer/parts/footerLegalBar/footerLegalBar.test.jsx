// Copyright com o ano atual (calculado no render, não fixo no código).
import { afterEach, describe, expect, test, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import FooterLegalBar from "./footerLegalBar.jsx";

const renderBar = () =>
  render(
    <MemoryRouter>
      <FooterLegalBar />
    </MemoryRouter>
  );

afterEach(() => {
  vi.useRealTimers();
});

describe("FooterLegalBar — copyright", () => {
  test.each([2026, 2031])("mostra o ano do relógio do sistema (%i)", (year) => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date(`${year}-03-15T12:00:00Z`));
    renderBar();
    expect(
      screen.getByText(`© ${year} Ria Canal Hair Design. Todos os direitos reservados.`)
    ).toBeInTheDocument();
  });

  test("os links legais mantêm-se", () => {
    renderBar();
    const nav = screen.getByRole("navigation", { name: "Links legais" });
    expect(nav).toHaveTextContent("Termos & Condições");
    expect(nav).toHaveTextContent("Política de Privacidade");
  });

  test("o nome do programador liga ao site pessoal, num separador seguro", () => {
    renderBar();
    const dev = screen.getByRole("link", { name: "João Miguel Costa" });
    expect(dev).toHaveAttribute("href", "https://joaomiguelcosta.pt/");
    expect(dev).toHaveAttribute("target", "_blank");
    expect(dev).toHaveAttribute("rel", "noopener noreferrer");
  });
});
