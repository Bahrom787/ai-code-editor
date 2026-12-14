"use client";

import { loader, type Monaco } from "@monaco-editor/react";

// Load Monaco from our own server (copied to /public by scripts/copy-monaco.mjs), not a CDN.
loader.config({ paths: { vs: "/monaco/vs" } });

let configured = false;

export function configureMonaco(monaco: Monaco) {
  if (configured) return;
  configured = true;

  monaco.editor.defineTheme("ace-dark", {
    base: "vs-dark",
    inherit: true,
    rules: [
      { token: "comment", foreground: "6b7080", fontStyle: "italic" },
      { token: "keyword", foreground: "b39cff" },
      { token: "string", foreground: "9fd39a" },
      { token: "number", foreground: "e8b57a" },
      { token: "type", foreground: "7fc7e8" },
      { token: "delimiter", foreground: "9aa0ad" },
    ],
    colors: {
      "editor.background": "#1a1b20",
      "editor.foreground": "#e6e7eb",
      "editorLineNumber.foreground": "#4a4d57",
      "editorLineNumber.activeForeground": "#a6a9b3",
      "editor.lineHighlightBackground": "#202128",
      "editor.lineHighlightBorder": "#00000000",
      "editor.selectionBackground": "#3a4370",
      "editor.inactiveSelectionBackground": "#2c3150",
      "editorCursor.foreground": "#8b9cff",
      "editorIndentGuide.background1": "#26282f",
      "editorIndentGuide.activeBackground1": "#3a3d47",
      "editorWidget.background": "#24252c",
      "editorWidget.border": "#3a3d47",
      "editorSuggestWidget.selectedBackground": "#2c3150",
      "scrollbarSlider.background": "#3a3d4766",
      "scrollbarSlider.hoverBackground": "#3a3d47aa",
      "diffEditor.insertedTextBackground": "#5cc98a22",
      "diffEditor.removedTextBackground": "#f07a7222",
      "diffEditor.insertedLineBackground": "#17301f99",
      "diffEditor.removedLineBackground": "#3a1d1c99",
    },
  });
  monaco.editor.defineTheme("ace-light", {
    base: "vs",
    inherit: true,
    rules: [
      { token: "comment", foreground: "8a8f9c", fontStyle: "italic" },
      { token: "keyword", foreground: "5b3fc4" },
      { token: "string", foreground: "1f7a45" },
      { token: "number", foreground: "a35a00" },
    ],
    colors: {
      "editor.background": "#ffffff",
      "editor.lineHighlightBackground": "#f3f4f7",
      "editor.lineHighlightBorder": "#00000000",
      "editorLineNumber.foreground": "#b5bac5",
      "editorLineNumber.activeForeground": "#5b606c",
      "editorCursor.foreground": "#4b5bd7",
      "editor.selectionBackground": "#d6dbff",
      "editorIndentGuide.background1": "#eceef2",
      "diffEditor.insertedLineBackground": "#e3f4ea",
      "diffEditor.removedLineBackground": "#fbe6e4",
    },
  });

  // Syntax errors only: without node_modules semantic checks would flag every import.
  const ts = (monaco.languages as unknown as { typescript?: { typescriptDefaults: { setDiagnosticsOptions: (o: object) => void; setCompilerOptions: (o: object) => void }; javascriptDefaults: { setDiagnosticsOptions: (o: object) => void } } }).typescript;
  if (ts) {
    ts.typescriptDefaults.setDiagnosticsOptions({ noSemanticValidation: true, noSyntaxValidation: false });
    ts.javascriptDefaults.setDiagnosticsOptions({ noSemanticValidation: true, noSyntaxValidation: false });
    ts.typescriptDefaults.setCompilerOptions({ jsx: 4, allowJs: true, target: 99, allowNonTsExtensions: true });
  }
}

export function monacoTheme(resolved: string | undefined) {
  return resolved === "light" ? "ace-light" : "ace-dark";
}
