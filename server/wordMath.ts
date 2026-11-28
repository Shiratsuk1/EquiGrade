const MATH_NAMESPACE = /^https?:\/\/(?:schemas\.openxmlformats\.org\/officeDocument\/2006|purl\.oclc\.org\/ooxml\/officeDocument)\/math$/;

export function isWordMath(element: Element): boolean {
  return MATH_NAMESPACE.test(element.namespaceURI ?? "");
}

export function childElements(element: Element): Element[] {
  return Array.from(element.childNodes).filter((node): node is Element => node.nodeType === 1);
}

export function namespacedAttribute(element: Element, namespace: RegExp, name: string): string | undefined {
  return Array.from(element.attributes).find((attribute) =>
    attribute.localName === name && namespace.test(attribute.namespaceURI ?? "")
  )?.value;
}

const symbols: Record<string, string> = {
  "−": "-", "×": "\\times ", "·": "\\cdot ", "⋅": "\\cdot ", "÷": "\\div ",
  "±": "\\pm ", "∓": "\\mp ", "≤": "\\le ", "≥": "\\ge ", "≠": "\\ne ",
  "≈": "\\approx ", "≡": "\\equiv ", "∝": "\\propto ", "∞": "\\infty ",
  "′": "'", "″": "''", "°": "^{\\circ}", "℃": "^{\\circ}\\mathrm{C}",
  "→": "\\to ", "←": "\\leftarrow ", "↔": "\\leftrightarrow ",
  "⇒": "\\Rightarrow ", "⇐": "\\Leftarrow ", "⇔": "\\Leftrightarrow ",
  "⇌": "\\rightleftharpoons ", "⇄": "\\rightleftharpoons ",
  "↑": "\\uparrow ", "↓": "\\downarrow ",
  "∈": "\\in ", "∉": "\\notin ", "⊂": "\\subset ", "⊃": "\\supset ",
  "⊆": "\\subseteq ", "⊇": "\\supseteq ", "∪": "\\cup ", "∩": "\\cap ",
  "∅": "\\emptyset ", "∀": "\\forall ", "∃": "\\exists ",
  "∠": "\\angle ", "⊥": "\\perp ", "∥": "\\parallel ", "∴": "\\therefore ", "∵": "\\because ",
  "²": "^{2}", "³": "^{3}",
  "∑": "\\sum", "∏": "\\prod", "∫": "\\int", "∬": "\\iint", "∮": "\\oint",
  "∂": "\\partial ", "∇": "\\nabla ", "…": "\\ldots ",
  "α": "\\alpha ", "β": "\\beta ", "γ": "\\gamma ", "δ": "\\delta ", "ε": "\\varepsilon ",
  "θ": "\\theta ", "ϑ": "\\vartheta ", "λ": "\\lambda ", "μ": "\\mu ", "ν": "\\nu ",
  "ξ": "\\xi ", "π": "\\pi ", "ρ": "\\rho ", "σ": "\\sigma ", "τ": "\\tau ",
  "φ": "\\varphi ", "ϕ": "\\phi ", "χ": "\\chi ", "ψ": "\\psi ", "ω": "\\omega ",
  "Γ": "\\Gamma ", "Δ": "\\Delta ", "Θ": "\\Theta ", "Λ": "\\Lambda ", "Π": "\\Pi ",
  "Σ": "\\Sigma ", "Φ": "\\Phi ", "Ψ": "\\Psi ", "Ω": "\\Omega ",
  "\\": "\\backslash ", "{": "\\{", "}": "\\}", "$": "\\$", "#": "\\#", "%": "\\%",
  "&": "\\&", "_": "\\_", "^": "\\textasciicircum ", "~": "\\sim "
};

function mathText(text: string): string {
  return Array.from(text, (character) => symbols[character] ?? character).join("");
}

function delimiter(value: string): string {
  const delimiters: Record<string, string> = {
    "": ".", "‖": "\\Vert ", "⟨": "\\langle ", "⟩": "\\rangle ",
    "⌊": "\\lfloor ", "⌋": "\\rfloor ", "⌈": "\\lceil ", "⌉": "\\rceil "
  };
  const result = delimiters[value];
  if (result !== undefined) return result;
  if (!/^[()[\]{}|]$/.test(value)) throw new Error("Unsupported Word math delimiter");
  return mathText(value);
}

function render(element: Element): string {
  const children = childElements(element).filter(isWordMath);
  const named = (name: string) => children.filter((child) => child.localName === name);
  const argument = (name: string) => named(name).map(render).join("");
  const property = (name: string) => {
    const properties = named(`${element.localName}Pr`)[0];
    return properties && childElements(properties).find((child) => isWordMath(child) && child.localName === name);
  };
  const value = (name: string) => {
    const entry = property(name);
    return entry && namespacedAttribute(entry, MATH_NAMESPACE, "val");
  };
  const enabled = (name: string) => Boolean(property(name)) && !/^(0|off|false)$/.test(value(name) ?? "");

  switch (element.localName) {
    case "t": return mathText(element.textContent ?? "");
    case "r": {
      const text = argument("t");
      return enabled("nor") ? `\\text{${text}}` : text;
    }
    case "oMath": case "e": case "num": case "den": case "deg":
    case "sub": case "sup": case "lim": case "fName":
      return children.filter((child) => !child.localName.endsWith("Pr")).map(render).join("");
    case "f": {
      const numerator = argument("num");
      const denominator = argument("den");
      switch (value("type")) {
        case "noBar": return `{\\genfrac{}{}{0pt}{}{${numerator}}{${denominator}}}`;
        case "lin": return `{${numerator}}/{${denominator}}`;
        case "skw": return `{}^{${numerator}}\\!/{ }_{${denominator}}`;
        default: return `\\frac{${numerator}}{${denominator}}`;
      }
    }
    case "rad": {
      const index = enabled("degHide") ? "" : argument("deg");
      return `\\sqrt${index ? `[{${index}}]` : ""}{${argument("e")}}`;
    }
    case "sSub": return `{${argument("e")}}_{${argument("sub")}}`;
    case "sSup": return `{${argument("e")}}^{${argument("sup")}}`;
    case "sSubSup": return `{${argument("e")}}_{${argument("sub")}}^{${argument("sup")}}`;
    case "sPre": return `{}_{${argument("sub")}}^{${argument("sup")}}{${argument("e")}}`;
    case "d": {
      const separator = value("sepChr") ?? "|";
      const between = separator === "|" ? "\\middle|" : mathText(separator);
      return `\\left${delimiter(value("begChr") ?? "(")}${named("e").map(render).join(between)}\\right${delimiter(value("endChr") ?? ")")}`;
    }
    case "acc": {
      const accent = value("chr") ?? "̂";
      const commands: Record<string, string> = {
        "̂": "hat", "̌": "check", "̃": "tilde", "̄": "bar", "̆": "breve", "̇": "dot",
        "̈": "ddot", "⃗": "vec", "→": "vec", "⃖": "overleftarrow", "⃡": "overleftrightarrow"
      };
      const command = commands[accent];
      if (!command) throw new Error("Unsupported Word math accent");
      return `\\${command}{${argument("e")}}`;
    }
    case "bar": return `\\${value("pos") === "bot" ? "underline" : "overline"}{${argument("e")}}`;
    case "groupChr": {
      const character = value("chr") ?? "⏟";
      const command = character === "⏞" ? "overbrace" : character === "⏟" ? "underbrace" : "";
      if (!command) throw new Error("Unsupported Word math grouping character");
      return `\\${command}{${argument("e")}}`;
    }
    case "box": return argument("e");
    case "borderBox": return `\\boxed{${argument("e")}}`;
    case "func": return `\\operatorname{${argument("fName")}}{${argument("e")}}`;
    case "limLow": return `\\underset{${argument("lim")}}{${argument("e")}}`;
    case "limUpp": return `\\overset{${argument("lim")}}{${argument("e")}}`;
    case "nary": {
      const operator = value("chr") ?? "∫";
      const lower = enabled("subHide") ? "" : `_{${argument("sub")}}`;
      const upper = enabled("supHide") ? "" : `^{${argument("sup")}}`;
      return `{${mathText(operator)}${value("limLoc") === "undOvr" ? "\\limits" : ""}${lower}${upper}}{${argument("e")}}`;
    }
    case "m": return `\\begin{matrix}${named("mr").map(render).join("\\\\")}\\end{matrix}`;
    case "mr": return named("e").map(render).join("&");
    case "eqArr": return `\\begin{gathered}${named("e").map(render).join("\\\\")}\\end{gathered}`;
    default: throw new Error("Unsupported Word math structure");
  }
}

export function wordMathToLatex(element: Element): string {
  const latex = render(element).trim();
  if (!latex) throw new Error("Empty Word math");
  return latex;
}
