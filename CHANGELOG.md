# Changelog

All notable changes to the **Java Graph** extension will be documented in this file.


## [1.1.0] - 2026-12-02

### Added
- **Dependencies**: Added support for `import` statements to be displayed as dependencies.


## [1.0.0] - 2026-12-01

### Added
- **Java Type Support**: Full parsing for `class`, `interface`, `enum`, `record`, and `@interface` declarations.
- **UML Field Visibility & Syntax Coloring**: Displays `+`, `-`, `#`, `~` access modifiers with Java syntax colors adapting to the active VS Code theme.
- **Relationships**: Detects `extends`, `implements`, field `association` (including multi-type generics such as `Map<K, V>`), wildcard imports (`import pkg.*;`), and optional constructor/method `dependency` (`uses`) edges.
- **Package Clustering & Edge Aggregation**: Groups types by package with Dagre compound layouts and merges parallel associations between the same two types.
- **Interactive Toolbar & Focus Mode**:
  - Custom-styled **Find type** searchable dropdown and **Package** filter dropdown matching the VS Code theme.
  - Pill toggles for **Associations**, **Dependencies**, **Hide isolated**, and **Packages**.
  - Click any node to highlight its card in orange and connected relationships in blue; double-click (or `Ctrl/Cmd + click`) to open the source file at the type declaration.
  - Unified `viewBox` pan/zoom with a true **Fit** to screen and 4-direction **Re-layout** (`BT`, `LR`, `TB`, `RL`).
- **Workflow & Export**: Reusable diagram panels, manual **Refresh** + auto-refresh on `.java` save, **Mermaid** (`classDiagram`) clipboard copy, and standalone **SVG** export.
- **Folder Scoping**: Right-clicking a folder in the Explorer now scopes the diagram to that folder.
