# Semantic Selection for Fresh

Expand a selection through enclosing text ranges and shrink it through the same steps. It works offline in Fresh's terminal editor and recognizes subwords, quoted strings, bracket pairs, indentation, and shell keyword blocks.

## Install

Requires Fresh 0.5.13 or newer. Open the command palette with **Ctrl+P**, run **Package: Install from URL**. Enter the repository URL.

```text
https://github.com/sp0rk/fresh-semantic-selection
```

## Use

Run **Semantic Expand Selection** or **Semantic Shrink Selection** from the command palette. To bind them to keys, add these entries to the existing `keybindings` array in `~/.config/fresh/config.json`.

```json
[
  { "key": "w", "modifiers": ["ctrl"], "action": "semantic_selection_expand" },
  { "key": "w", "modifiers": ["ctrl", "shift"], "action": "semantic_selection_shrink" }
]
```

These shortcuts override any existing bindings for those keys in your editing context. The terminal must pass the shifted shortcut through to Fresh.

Try the included [Compose example](test/compose.yaml). Put the caret inside `Route` in `labels: ["café", "myRoute:blue"]`. Expansion goes from `Route` to `myRoute`, the string contents, the quoted string, the list contents, and the bracketed list. Shrinking walks back to the original caret. Editing the buffer or moving the caret clears the history.

Semantic selection supports one cursor in a source view, with one view showing the buffer. Its text rules are heuristic. Expect useful ranges in YAML, Bash, Zsh, JSON, and plain text, with behavior that depends on the surrounding text.

## Development

Run `npm test` with Node.js 24 to check range ordering, UTF-8 offsets, and selection history. To test local changes, run **Package: Install from URL** with the checkout's absolute path and try the Compose example. After selecting the full list and shrinking once, type `X`. The line should become `labels: [X]`.

The plugin is based on the behavior of the Lite XL `selectionexpand` plugin. It also relates to Fresh's request for native expand and shrink selection. [Fresh issue #1211](https://github.com/sinelaw/fresh/issues/1211)

Distributed under the [MIT License](LICENSE).
