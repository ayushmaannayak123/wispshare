import { useEffect, useRef, useState } from "react";
import * as Y from "yjs";
import { EditorState, Compartment } from "@codemirror/state";
import {
  EditorView,
  keymap,
  lineNumbers,
  highlightActiveLine,
  highlightActiveLineGutter,
  drawSelection,
  placeholder,
} from "@codemirror/view";
import { defaultKeymap, indentWithTab } from "@codemirror/commands";
import { syntaxHighlighting, HighlightStyle, bracketMatching, indentOnInput } from "@codemirror/language";
import { closeBrackets } from "@codemirror/autocomplete";
import { tags as t } from "@lezer/highlight";
import { yCollab, yUndoManagerKeymap } from "y-codemirror.next";

// Languages load on demand so plain-text rooms don't download every grammar.
export const LANGUAGES = {
  plain: { label: "Plain text" },
  javascript: { label: "JavaScript", load: () => import("@codemirror/lang-javascript").then((m) => m.javascript({ jsx: true })) },
  typescript: { label: "TypeScript", load: () => import("@codemirror/lang-javascript").then((m) => m.javascript({ jsx: true, typescript: true })) },
  python: { label: "Python", load: () => import("@codemirror/lang-python").then((m) => m.python()) },
  java: { label: "Java", load: () => import("@codemirror/lang-java").then((m) => m.java()) },
  cpp: { label: "C / C++", load: () => import("@codemirror/lang-cpp").then((m) => m.cpp()) },
  html: { label: "HTML", load: () => import("@codemirror/lang-html").then((m) => m.html()) },
  css: { label: "CSS", load: () => import("@codemirror/lang-css").then((m) => m.css()) },
  json: { label: "JSON", load: () => import("@codemirror/lang-json").then((m) => m.json()) },
  markdown: { label: "Markdown", load: () => import("@codemirror/lang-markdown").then((m) => m.markdown()) },
  sql: { label: "SQL", load: () => import("@codemirror/lang-sql").then((m) => m.sql()) },
};

const theme = EditorView.theme(
  {
    "&": { backgroundColor: "var(--ink-2)", color: "var(--paper)", height: "100%", fontSize: "0.92rem" },
    ".cm-scroller": { fontFamily: "var(--font-mono)", lineHeight: "1.6", overflow: "auto" },
    ".cm-content": { padding: "1rem 0", caretColor: "var(--signal)" },
    ".cm-line": { padding: "0 1rem" },
    "&.cm-focused": { outline: "2px solid var(--signal)", outlineOffset: "2px" },
    ".cm-gutters": { backgroundColor: "var(--ink-2)", color: "var(--muted)", border: "none", borderRight: "1px solid var(--line)" },
    ".cm-activeLine": { backgroundColor: "#ffffff06" },
    ".cm-activeLineGutter": { backgroundColor: "#ffffff08", color: "var(--paper)" },
    ".cm-selectionBackground, &.cm-focused .cm-selectionBackground, ::selection": { backgroundColor: "#a179d955 !important" },
    ".cm-cursor": { borderLeftColor: "var(--signal)" },
    ".cm-placeholder": { color: "var(--muted)" },
    ".cm-matchingBracket": { backgroundColor: "#a179d933", outline: "none" },
    ".cm-ySelectionInfo": { fontFamily: "var(--font-mono)", fontSize: "0.7rem", padding: "1px 4px", opacity: 1 },
  },
  { dark: true }
);

const highlight = HighlightStyle.define([
  { tag: [t.keyword, t.controlKeyword, t.moduleKeyword, t.operatorKeyword], color: "#c4a1f0" },
  { tag: [t.string, t.special(t.string), t.regexp], color: "#9fd3a0" },
  { tag: [t.number, t.bool, t.null, t.atom], color: "#e0b46a" },
  { tag: [t.comment, t.lineComment, t.blockComment], color: "#7d7690", fontStyle: "italic" },
  { tag: [t.function(t.variableName), t.function(t.propertyName)], color: "#8ec5f0" },
  { tag: [t.typeName, t.className, t.tagName], color: "#e899b8" },
  { tag: [t.propertyName, t.attributeName], color: "#d8cfe8" },
  { tag: [t.heading], color: "#c4a1f0", fontWeight: "700" },
  { tag: [t.link, t.url], color: "#8ec5f0", textDecoration: "underline" },
  { tag: [t.emphasis], fontStyle: "italic" },
  { tag: [t.strong], fontWeight: "700" },
  { tag: [t.invalid], color: "var(--danger)" },
]);

export default function Editor({ sync, placeholderText }) {
  const hostRef = useRef(null);
  const viewRef = useRef(null);
  const languageSlot = useRef(new Compartment());
  const gutterSlot = useRef(new Compartment());
  const [language, setLanguage] = useState(() => sync.meta.get("language") || "plain");

  // Build the editor once per RoomSync.
  useEffect(() => {
    const undoManager = new Y.UndoManager(sync.text);
    const view = new EditorView({
      parent: hostRef.current,
      state: EditorState.create({
        doc: sync.text.toString(),
        extensions: [
          gutterSlot.current.of([]),
          highlightActiveLine(),
          drawSelection(),
          bracketMatching(),
          closeBrackets(),
          indentOnInput(),
          EditorView.lineWrapping,
          placeholder(placeholderText),
          keymap.of([...yUndoManagerKeymap, indentWithTab, ...defaultKeymap]),
          syntaxHighlighting(highlight),
          theme,
          languageSlot.current.of([]),
          yCollab(sync.text, sync.awareness, { undoManager }),
          EditorView.contentAttributes.of({ "aria-label": "Shared text", spellcheck: "false" }),
        ],
      }),
    });
    view.dom.classList.add("ph-no-capture");
    viewRef.current = view;
    return () => {
      view.destroy();
      undoManager.destroy();
      viewRef.current = null;
    };
  }, [sync, placeholderText]);

  // Follow the shared language setting (stored in the Yjs doc, so it syncs).
  useEffect(() => {
    const onChange = () => setLanguage(sync.meta.get("language") || "plain");
    sync.meta.observe(onChange);
    onChange();
    return () => sync.meta.unobserve(onChange);
  }, [sync]);

  useEffect(() => {
    let cancelled = false;
    const entry = LANGUAGES[language] || LANGUAGES.plain;
    const isCode = language !== "plain";
    (entry.load ? entry.load() : Promise.resolve([])).then((ext) => {
      const view = viewRef.current;
      if (cancelled || !view) return;
      view.dispatch({
        effects: [
          languageSlot.current.reconfigure(ext),
          gutterSlot.current.reconfigure(isCode ? [lineNumbers(), highlightActiveLineGutter()] : []),
        ],
      });
    });
    return () => {
      cancelled = true;
    };
  }, [language, sync]);

  return (
    <div className="editor-shell">
      <div className="editor-toolbar">
        <label className="mono small muted" htmlFor="language-select">
          mode
        </label>
        <select
          id="language-select"
          className="mini-select"
          value={language}
          onChange={(e) => sync.meta.set("language", e.target.value)}
        >
          {Object.entries(LANGUAGES).map(([value, { label }]) => (
            <option key={value} value={value}>
              {label}
            </option>
          ))}
        </select>
      </div>
      <div className="editor-host" ref={hostRef} />
    </div>
  );
}
