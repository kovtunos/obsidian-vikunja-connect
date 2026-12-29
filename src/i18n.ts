let language: "en" | "ru" = "en";

export function setLanguage(locale: string): void {
  language = /^ru(?:[-_]|$)/i.test(locale) ? "ru" : "en";
}

export function uiLanguage(): "en" | "ru" {
  return language;
}

export function text(english: string, russian: string): string {
  return language === "ru" ? russian : english;
}
