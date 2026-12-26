// src/shared/ui/signatureMark/signatureMark.jsx
import LogoComponent from "@shared/ui/logo/logoComponent.jsx";
import TagLine from "@shared/ui/tagLine/tagLine.jsx";
import styles from "./signatureMark.module.css";

/**
 * Marca do header (logo + nome). É também o regresso ao início da Home
 * (substitui a antiga opção "Início" dos menus): link nativo para o hero
 * (#Start), como o logo do footer e os restantes itens do menu — o browser
 * trata do scroll (scroll-padding sob o header sticky) e do histórico.
 * O header só existe na Home.
 */
const SignatureMark = () => {
  return (
    <a
      href="#Start"
      className={styles.container}
      aria-label="Ria Canal Hairdesign — voltar ao início"
    >
      {/* Logo decorativo: o aria-label do link inclui o texto visível da TagLine (WCAG 2.5.3) */}
      <LogoComponent
        className={styles.logoWrapper}
        imgClassName={styles.logoImg}
        alt=""
        ariaHidden
      />
      <TagLine />
    </a>
  );
};

export default SignatureMark;
