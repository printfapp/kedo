// One-line fields hold names, emails, addresses, times and quick-add lines
// (`Buy milk 20m @alex #errands`), where the system's typing help gets in the
// way: in the desktop app (WebKit) macOS capitalises "aa" into "Aa" with its
// correction bubble, and fixes words it doesn't know. Every one-line field
// gets autocorrect, auto-capitals and spell-check off when it gains focus,
// before anything is typed. Text areas (notes) keep them. A field that wants
// them sets spellcheck="true".
const PLAIN = new Set(["text", "email", "password", "url", "search", "tel"]);

export function installPlainInputs() {
  document.addEventListener(
    "focusin",
    (e) => {
      const el = e.target;
      if (!(el instanceof HTMLInputElement) || !PLAIN.has(el.type)) return;
      if (el.getAttribute("spellcheck") === "true") return;
      el.setAttribute("autocorrect", "off");
      el.setAttribute("autocapitalize", "off");
      el.spellcheck = false;
    },
    true,
  );
}
