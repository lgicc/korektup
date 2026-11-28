export const within = (p: string, roots: string[]) => roots.some((r) => r === "/" || p === r || p.startsWith(r + "/"));

export const overlaps = (a: string, b: string) =>
  a === b || a === "/" || b === "/" || a.startsWith(b + "/") || b.startsWith(a + "/");
