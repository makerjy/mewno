import type { CSSProperties } from "react";
import candidates from "./studio-palettes.json";

const classic = {
  id: "classic",
  name: "Mew Classic",
  palette: { background: "#f5f7ef", primary: "#dce9cc", secondary: "#86a76d", darkTone: "#3f5936" },
};
export const palettes = [classic, ...candidates];

const coats: Record<string, { name: string; fur: string; patch: string; muzzle: string }> = {
  classic: { name: "삼색", fur: "#fff1d9", patch: "#e8a264", muzzle: "#fffaf1" },
  "lavender-gray": { name: "라일락", fur: "#c8b5b8", patch: "#aa979d", muzzle: "#dfced0" },
  "mint-gray": { name: "크림 앤 화이트", fur: "#fff3de", patch: "#ebcf9f", muzzle: "#fffcf5" },
  "sky-gray": { name: "블루 그레이", fur: "#adb7c4", patch: "#7b899d", muzzle: "#c5ced7" },
  "lavender-mint": { name: "희석 삼색", fur: "#f1e8db", patch: "#a8a7b2", muzzle: "#fff6e9" },
  monochrome: { name: "턱시도", fur: "#51515b", patch: "#34343c", muzzle: "#f6f4f2" },
};

export function coatName(id: string) {
  return (coats[id] ?? coats.classic).name;
}

export function appearanceStyle(id: string, dark: boolean): CSSProperties {
  const { background, primary, secondary, darkTone } = (
    palettes.find((item) => item.id === id) ?? classic
  ).palette;
  const coat = coats[id] ?? coats.classic;
  return {
    "--bg": dark ? "#18191d" : "#fbfaf7",
    "--sidebar": dark ? "#202126" : "#f3f1eb",
    "--panel": dark ? "#23252b" : "#ffffff",
    "--surface-muted": dark ? "#1c1e23" : "#f6f5f1",
    "--text": dark ? "#f4f2f1" : "#25262b",
    "--muted": dark ? "#bcbec8" : "#5e606b",
    "--secondary": dark ? "#d1d2da" : "#454754",
    "--line": dark ? "#3d4049" : "#e1e0db",
    "--sage": dark ? primary : secondary,
    "--green": dark ? primary : darkTone,
    "--soft-green": dark ? `color-mix(in oklch, ${primary} 17%, #23252b)` : background,
    "--button": dark ? primary : darkTone,
    "--button-text": dark ? "#22242b" : "#ffffff",
    "--button-hover": dark
      ? `color-mix(in oklch, ${primary} 88%, white)`
      : `color-mix(in oklch, ${darkTone} 91%, black)`,
    "--drop-bg": dark ? "#1c1e23" : "#f8f7f3",
    "--drop-line": dark ? "#666876" : "#b3b2ac",
    "--wave-system": dark ? primary : darkTone,
    "--wave-mic": dark ? primary : darkTone,
    "--cat-fur": coat.fur,
    "--cat-patch": coat.patch,
    "--cat-muzzle": coat.muzzle,
    "--cat-line": dark ? "#292634" : "#403542",
    "--cat-ear": "#dbaba7",
    "--cat-nose": id === "monochrome" ? "#885c65" : "#95616a",
    "--cat-note": dark ? "#ebe9ed" : "#fffdf8",
    "--cat-rule": id === "lavender-mint" ? "#a18cc5" : "#aba3aa",
    "--cat-accent": id === "lavender-mint" ? "#399274" : darkTone,
  } as CSSProperties;
}
