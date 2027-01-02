# quikan Help

Open a note with <mac>**⌘O**</mac><!--win:**Ctrl+O**--> or start one with <mac>**⌘N**</mac><!--win:**Ctrl+N**-->. Press <mac>**⌘E**</mac><!--win:**Ctrl+E**--> to edit beside the preview. Copy an example from this page into your note to try it.

Changes to a file <mac>on a network drive</mac><!--win:on a network drive or in WSL--> cannot be saved in place. Use Save As to keep them in a copy on this computer.

## Find your place

- <mac>**⌃⌘S**</mac><!--win:**Ctrl+Shift+L**--> shows the outline. Filter it by heading or press <mac>**⌥↓**</mac><!--win:**Alt+↓**--> and <mac>**⌥↑**</mac><!--win:**Alt+↑**--> to move between sections. While it is open and you are not typing, **1** to **9** jump to the first nine headings.
- Click the preview and press <mac>**⌘F**</mac><!--win:**Ctrl+F**--> to search what you see. Click the editor first to find Markdown punctuation too. <mac>**⌥⌘F**</mac><!--win:**Ctrl+H**--> opens Find and Replace.
- <mac>**⌘K**</mac><!--win:**Ctrl+K**--> opens the command palette. Type <mac>a theme name</mac><!--win:a recent file, a theme name--> or a command such as `Export as HTML`.

After a jump within a note, use the toolbar arrows or <mac>**⌘[** and **⌘]**</mac><!--win:**Alt+←** and **Alt+→**--> to go back and forward.<mac></mac><!--win: You can also use the back button on your mouse.-->

By default, quikan returns to your last reading position when you reopen a file. It remembers up to 200 files on <mac>this Mac</mac><!--win:this PC-->. A link to a heading opens at that heading instead.

## Open a folder

Press <mac>**⌥⌘O**</mac><!--win:**Ctrl+Shift+O**--> to list the Markdown files of a folder in the sidebar. Click a file to open it<mac>, or hold **⌘** and click to open it in a new tab</mac><!--win:-->.

- <mac>**⇧⌘O**</mac><!--win:**Ctrl+P**--> finds a file by a few letters of its name or path.
- <mac>**⇧⌘F**</mac><!--win:**Ctrl+Shift+F**--> searches the text of every file in the folder. Click a result to go to its line. Files over 2 MiB are skipped.

quikan searches files as they are on disk, so save your edits first. When you come back to the window, the list shows files that were added or removed in the meantime.

## Headings and contents

Start a heading with one to six `#` characters and a space. The sidebar follows your headings. Put `[TOC]` in its own paragraph to include the outline in the page.

```
# Field notes

[TOC]

## Camera settings

### Exposure time
```

In the editor, <mac>**⌘1**</mac><!--win:**Ctrl+1**--> through <mac>**⌘6**</mac><!--win:**Ctrl+6**--> toggle heading levels. To draw a horizontal rule, put `---` on a line between blank lines.

To fold a section in the preview, point at its heading and click the arrow on the left. The outline, links and search open a folded section again when they lead into it. Print and export always show the whole text.

### Front matter

A closed metadata block at the very start of a file stays in the source and disappears from the preview. To see it as a table above the text, turn on **Show front matter** in **Settings > Markdown & Export**. Try this at the top of a new note.

```
---
title: Field notes
tags: [sky, lake]
---

# A night on the ridge
```

## Text and emoji

| Markdown | Preview |
| --- | --- |
| `*lake*` or `_lake_` | *lake* |
| `**ridge**` or `__ridge__` | **ridge** |
| `***moon***` | ***moon*** |
| `~~cloudy~~` | ~~cloudy~~ |
| `==check focus==` | ==check focus== |
| `x^2^` and `H~2~O` | x^2^ and H~2~O |
| `:crescent_moon:` | :crescent_moon: |

Use <mac>**⌘B**</mac><!--win:**Ctrl+B**--> for bold and <mac>**⌘I**</mac><!--win:**Ctrl+I**--> for italic. Leave spaces out of superscripts and subscripts. Ranges such as `20~25` stay as typed. Emoji names inside code or math stay literal.

## Links and images

Save the note first. Put `ridge.svg` next to it and keep `Camera.md` in the `notes` subfolder for this example.

```
![Moonrise over the lake](ridge.svg)
[Camera notes](notes/Camera.md)
[Mermaid](https://mermaid.js.org)
```

<mac>In the editor, select a phrase, press **⌘K** and choose **Insert Link**. </mac><!--win:-->Web links open in your browser. A remote image can contact its host when the preview loads.

### Wikilinks

`[[Camera]]` opens a neighboring `Camera.md`. Use `[[notes/Camera#Lens|my lens]]` to show a shorter label and jump to a heading. Within this page, try [[#Tables|the table example]].

## Lists

Start a bullet with `- ` or a numbered step with `1. `. Indent a child item under its parent. For a checklist, add `[ ]` or `[x]` after the bullet.

Copy the example into a writable note. With the editor open, click the box next to **Spare battery** in the preview. The source changes to `- [x] Spare battery`. Click again to clear it, or undo in the editor with <mac>**⌘Z**</mac><!--win:**Ctrl+Z**-->. Save the note to keep the change. In reading view the boxes are locked.

```
1. Pick a spot.
   - Look for a clear horizon.
2. Unpack the camera.

- [x] Tripod
- [ ] Spare battery
```

1. Pick a spot.
   - Look for a clear horizon.
2. Unpack the camera.

- [x] Tripod
- [ ] Spare battery

### Definitions

Put a term directly above its first definition. Start each definition with a colon and a space. Escape an ordinary leading colon with `\:`.

```
Blue hour
: The interval of blue light just after sunset or before sunrise.
```

Blue hour
: The interval of blue light just after sunset or before sunrise.

## Quotes and callouts

Start each quoted line with `>`. For a callout, put `[!TIP]` on the first line. You can also use `[!NOTE]`, `[!IMPORTANT]`, `[!WARNING]` or `[!CAUTION]`.

```
> The lake held a second sky.

> [!TIP]
> Focus on a bright star, then switch to manual focus.
```

> The lake held a second sky.

> [!TIP]
> Focus on a bright star, then switch to manual focus.

## Tables

Use the separator row to align columns. A colon on the right lines up the numbers.

```
| Lens | Exposure |
| :--- | ---: |
| 14 mm | 20 s |
| 24 mm | 10 s |
```

| Lens | Exposure |
| :--- | ---: |
| 14 mm | 20 s |
| 24 mm | 10 s |

## Footnotes and abbreviations

A footnote links to the end of the page. Click ↩ there to come back. Footnotes follow the order of their first references. Hover over ISO in the example for its definition. Abbreviations match case.

```
Start at ISO 1600.[^test]

[^test]: Check the first frame for noise.

*[ISO]: Camera sensitivity setting
```

Start at ISO 1600.[^test]

[^test]: Check the first frame for noise.

*[ISO]: Camera sensitivity setting

## Code

Wrap short snippets in backticks. `` `let iso = 1600` `` becomes `let iso = 1600`. For a block, name the language after the opening fence. Hover over the block to copy it.

````
```swift
let frames = 30
print(frames * 10)
```
````

```swift
let frames = 30
print(frames * 10)
```

## Math

Write `$t = 300 / f$` for inline math, $t = 300 / f$. Use paired `$$` for a separate line. Keep the formula together without a blank line.

```
$$
t = \frac{300}{24} = 12.5\,\mathrm{s}
$$
```

$$
t = \frac{300}{24} = 12.5\,\mathrm{s}
$$

For LaTeX delimiters, open **Settings > Markdown & Export** and enable `\(` `\)` and `\[` `\]`. The default setting treats brackets as text. With the option on, write `\\(` for a literal opening delimiter.

## Mermaid diagrams

Copy the whole block, including the fences, into a note. The first line inside the block selects the diagram type.

### Flowchart

````
```mermaid
flowchart LR
    A[Focus] --> B[Capture] --> C{Sharp?}
    C -->|Yes| D[Keep]
    C -->|No| A
```
````

```mermaid
flowchart LR
    A[Focus] --> B[Capture] --> C{Sharp?}
    C -->|Yes| D[Keep]
    C -->|No| A
```

### Sequence diagram

````
```mermaid
sequenceDiagram
    Photographer->>Camera: Start timer
    Camera-->>Photographer: Exposure complete
```
````

```mermaid
sequenceDiagram
    Photographer->>Camera: Start timer
    Camera-->>Photographer: Exposure complete
```

### Class diagram

````
```mermaid
classDiagram
    Camera --> Lens
    class Lens {
        +int focalLength
    }
```
````

```mermaid
classDiagram
    Camera --> Lens
    class Lens {
        +int focalLength
    }
```

### State diagram

````
```mermaid
stateDiagram-v2
    [*] --> Ready
    Ready --> Exposing: press shutter
    Exposing --> Ready: save frame
```
````

```mermaid
stateDiagram-v2
    [*] --> Ready
    Ready --> Exposing: press shutter
    Exposing --> Ready: save frame
```

### Entity relationship diagram

````
```mermaid
erDiagram
    SESSION ||--o{ PHOTO : contains
    CAMERA ||--o{ PHOTO : captures
```
````

```mermaid
erDiagram
    SESSION ||--o{ PHOTO : contains
    CAMERA ||--o{ PHOTO : captures
```

### Gantt chart

````
```mermaid
gantt
    dateFormat HH:mm
    axisFormat %H:%M
    Setup   :a, 20:30, 15m
    Capture :b, after a, 30m
```
````

```mermaid
gantt
    dateFormat HH:mm
    axisFormat %H:%M
    Setup   :a, 20:30, 15m
    Capture :b, after a, 30m
```

### Pie chart

````
```mermaid
pie title Frames
    "Sharp" : 24
    "Blurred" : 6
```
````

```mermaid
pie title Frames
    "Sharp" : 24
    "Blurred" : 6
```

### User journey

````
```mermaid
journey
    title Night photography
    section At the lake
      Carry tripod: 2: Photographer
      See the stars: 5: Photographer
```
````

```mermaid
journey
    title Night photography
    section At the lake
      Carry tripod: 2: Photographer
      See the stars: 5: Photographer
```

### Mind map

````
```mermaid
mindmap
  root((Gear))
    Camera
      Lens
      Battery
    Tripod
```
````

```mermaid
mindmap
  root((Gear))
    Camera
      Lens
      Battery
    Tripod
```

### Timeline

````
```mermaid
timeline
    title At the lake
    Dusk : Set up the tripod
    Night : Photograph the stars
    Dawn : Pack up
```
````

```mermaid
timeline
    title At the lake
    Dusk : Set up the tripod
    Night : Photograph the stars
    Dawn : Pack up
```

## If another app saves the file

With auto-reload on, the preview refreshes when the file changes on disk. If you have unsaved edits, choose how to handle them.

- To keep both versions, choose <mac>**Keep My Version**</mac><!--win:**Keep my changes**-->, then use **Save As** (<mac>**⌥⇧⌘S**</mac><!--win:**Ctrl+Shift+S**-->) and pick a different name.
- To replace your unsaved edits with the file on disk, choose <mac>**Discard and Reload**</mac><!--win:**Reload from disk**-->.

## Reading and exporting

In **Settings > General**, choose how to open documents. **Last used mode** remembers the last time you switched between reading and editing. New documents open in the editor.

In **Reading**, adjust line height and paragraph spacing or wrap long lines in code blocks. These options affect the preview only. Limit the outline to the heading levels you need. Searching the outline still finds deeper headings.

Turn off **Remember reading positions** to stop saving and restoring positions. **Clear Reading Positions…** removes saved positions and keeps your recent files.

In **Editor**, pick a font, set a separate size, or wrap long lines without adding line breaks to the file. Turn off synchronized scrolling to keep the preview on one section while editing another.

In **Settings > Appearance**, adjust <mac>**Maximum Page Width**</mac><!--win:**Page Width**--> or choose **Unlimited** for a wide table. Turn **Unlimited** off to restore your previous width.

<mac>With a note open, choose **Adjust Beside Document** to try fonts and widths next to the page. These settings affect all documents. Choose **Revert Appearance** to undo the adjustments or **Done** to close the panel.</mac><!--win:These settings affect all documents. Choose **Revert Appearance** to undo what you changed there since you opened Settings.--> A theme picked in the toolbar or command palette applies only to that window. Choose **Use Settings Theme** to follow your preferences again.

Press <mac>**⌘S**</mac><!--win:**Ctrl+S**--> to save the Markdown source. <mac>To share the rendered page, choose **File > Export** and select PDF (**⇧⌘P**) or HTML (**⇧⌘E**).</mac><!--win:To share the rendered page, press **Ctrl+Shift+P** for PDF or **Ctrl+Shift+E** for HTML. Then choose **Open** or **Show in Folder** to go to the new file.--> Set the PDF paper size in **Settings > Markdown & Export**.

<mac>**Help > Check for Updates…** asks GitHub for the latest release. quikan leaves installation to you.</mac><!--win:When a file changed since you last read it, a line marks each new or edited block, and a small dash shows where text was removed. Press **F7** or **Shift+F7** to move between the changes. The marks stay until you leave the file. Once every change has been on screen, the file counts as read. Choose `Mark as Read` in the command palette to clear the marks at once. For this, quikan keeps up to 200 snapshots on this PC. Files over 2 MiB have no snapshot. Turn change tracking off in **Settings > Reading** to delete them.-->
