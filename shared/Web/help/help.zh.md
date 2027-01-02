# quikan 帮助

按 <mac>**⌘O**</mac><!--win:**Ctrl+O**--> 打开文件，或按 <mac>**⌘N**</mac><!--win:**Ctrl+N**--> 新建笔记。按 <mac>**⌘E**</mac><!--win:**Ctrl+E**--> 就能在预览旁编辑源码。把下面的示例复制到笔记里，看看预览如何变化。

<mac>网络驱动器上</mac><!--win:网络驱动器或 WSL 里-->的文件不能直接保存修改。请用<mac>“存储为”</mac><!--win:“另存为”-->在这台电脑上存一份。

## 定位和搜索

- 按 <mac>**⌃⌘S**</mac><!--win:**Ctrl+Shift+L**--> 打开边栏，输入关键词筛选标题。按 <mac>**⌥↓**</mac><!--win:**Alt+↓**--> 或 <mac>**⌥↑**</mac><!--win:**Alt+↑**--> 跳到下一节或上一节。大纲打开且没有在输入文字时，按 **1** 到 **9** 跳到前九个标题。
- 点一下预览，再按 <mac>**⌘F**</mac><!--win:**Ctrl+F**--> 搜索显示的文字。要找 Markdown 标记，先点编辑区。按 <mac>**⌥⌘F**</mac><!--win:**Ctrl+H**--> 打开查找和替换。
- 按 <mac>**⌘K**</mac><!--win:**Ctrl+K**--> 打开命令面板。可以输入<mac></mac><!--win:最近的文件、-->主题名，也可以搜索“导出为 HTML”等命令。

在笔记里跳转后，点工具栏上的左右箭头，或按 <mac>**⌘[** 和 **⌘]**</mac><!--win:**Alt+←** 和 **Alt+→**--> 后退和前进。<mac></mac><!--win:也可以按鼠标的后退键返回。-->

默认情况下，重新打开文件时，quikan 会回到上次读到的位置。<mac>这台 Mac</mac><!--win:这台电脑--> 最多记住 200 个文件的阅读位置。通过指向标题的链接打开文件时，会直接跳到那个标题。

## 打开文件夹

按 <mac>**⌥⌘O**</mac><!--win:**Ctrl+Shift+O**--> 打开文件夹，边栏会列出其中的 Markdown 文件。点一下就能打开<mac>，按住 **⌘** 点则在新标签页中打开</mac><!--win:-->。

- 按 <mac>**⇧⌘O**</mac><!--win:**Ctrl+P**-->，输入文件名或路径中的几个字母就能找到文件。
- 按 <mac>**⇧⌘F**</mac><!--win:**Ctrl+Shift+F**--> 搜索文件夹里所有文件的正文。点一条结果就会跳到那一行。超过 2 MiB 的文件会跳过。

搜索读取的是磁盘上的文件，所以请先保存修改。回到这个窗口时，列表会显示期间新增或删除的文件。

## 标题和目录

在行首输入一到六个 `#`，再加一个空格。边栏会列出这些标题。要在正文中插入目录，把 `[TOC]` 单独放在一段里。

```
# 拍摄笔记

[TOC]

## 相机设置

### 曝光时间
```

在编辑区按 <mac>**⌘1**</mac><!--win:**Ctrl+1**--> 到 <mac>**⌘6**</mac><!--win:**Ctrl+6**--> 可以设置或取消对应级别的标题。要插入水平分隔线，单独写一行 `---`，前后各留一个空行。

要在预览中折叠一个章节，把鼠标移到标题上，再点左侧的箭头。从目录、链接或查找结果跳到折叠的内容时，章节会自动展开。打印和导出始终包含全文。

### 文件头信息

文件开头用两行 `---` 包住的元数据只保留在源码中。要在正文上方以表格显示，请在 **设置 > Markdown 与导出** 中打开 **显示文件头信息**。把这段放在新笔记的最开头试试。

```
---
title: 拍摄笔记
tags: [星空, 湖畔]
---

# 山脊上的夜晚
```

## 文字和表情

| Markdown | 预览 |
| --- | --- |
| `*湖面*` 或 `_湖面_` | *湖面* |
| `**山脊**` 或 `__山脊__` | **山脊** |
| `***月亮***` | ***月亮*** |
| `~~多云~~` | ~~多云~~ |
| `==检查对焦==` | ==检查对焦== |
| `x^2^` 和 `H~2~O` | x^2^ 和 H~2~O |
| `:crescent_moon:` | :crescent_moon: |

按 <mac>**⌘B**</mac><!--win:**Ctrl+B**--> 加粗，按 <mac>**⌘I**</mac><!--win:**Ctrl+I**--> 切换斜体。上下标中不能有空格。`20~25` 这样的范围会保留原样。代码和公式中的表情短码也会保留原样。

## 链接和图片

先保存笔记。下面的示例假设 `ridge.svg` 和笔记在同一目录，`Camera.md` 在子目录 `notes` 里。

```
![湖上月升](ridge.svg)
[相机笔记](notes/Camera.md)
[Mermaid](https://mermaid.js.org)
```

<mac>在编辑区选中文字，按 **⌘K**，选择“插入链接”。</mac><!--win:-->网页链接会在浏览器里打开。预览包含网络图片的笔记时，应用可能会向图片所在的服务器发出请求。

### Wiki 链接

`[[Camera]]` 指向同目录下的 `Camera.md`。写成 `[[notes/Camera#镜头|我的镜头]]` 可以指定章节，也能自定义显示文字。要跳到本页的另一个标题，试试 [[#表格|表格示例]]。

## 列表

用 `- ` 开始无序列表，用 `1. ` 开始有序列表。缩进可以创建子项。在短横线后加上 `[ ]` 或 `[x]` 就能列出待办事项。

把下面的示例复制到可编辑的笔记中。保持编辑区打开，点预览里“备用电池”前的方框，源码会变成 `- [x] 备用电池`。再点一次可以取消勾选，也可以在编辑区按 <mac>**⌘Z**</mac><!--win:**Ctrl+Z**--> 撤销。保存笔记后，改动才会写入文件。只阅读时，方框不可点。

```
1. 选好机位。
   - 确认地平线没有遮挡。
2. 取出相机。

- [x] 三脚架
- [ ] 备用电池
```

1. 选好机位。
   - 确认地平线没有遮挡。
2. 取出相机。

- [x] 三脚架
- [ ] 备用电池

### 定义列表

术语与第一条释义之间不要留空行。每条释义以英文冒号和空格开头。要让行首的冒号按原样显示，写成 `\:`。

```
蓝调时刻
: 日落后或日出前，天空泛蓝的那段时间。
```

蓝调时刻
: 日落后或日出前，天空泛蓝的那段时间。

## 引用和提示框

每行引用以 `>` 开头。在第一行写上 `[!TIP]` 就能生成提示框。其他类型还有 `[!NOTE]`、`[!IMPORTANT]`、`[!WARNING]` 和 `[!CAUTION]`。

```
> 湖里映出了另一片星空。

> [!TIP]
> 对准一颗亮星合焦，再切换到手动对焦。
```

> 湖里映出了另一片星空。

> [!TIP]
> 对准一颗亮星合焦，再切换到手动对焦。

## 表格

分隔行里的冒号决定对齐方式。把冒号放在右边，数字就会靠右对齐。

```
| 镜头 | 曝光时间 |
| :--- | ---: |
| 14 mm | 20 秒 |
| 24 mm | 10 秒 |
```

| 镜头 | 曝光时间 |
| :--- | ---: |
| 14 mm | 20 秒 |
| 24 mm | 10 秒 |

## 脚注和缩写

点击脚注编号跳到页尾，再点 ↩ 返回。脚注按首次引用的顺序编号。把鼠标移到示例中的 ISO 上可以查看释义。缩写区分大小写。

```
先把 ISO 设为 1600。[^test]

[^test]: 拍一张试片，查看噪点。

*[ISO]: 相机感光度设置
```

先把 ISO 设为 1600。[^test]

[^test]: 拍一张试片，查看噪点。

*[ISO]: 相机感光度设置

## 代码

用反引号包住行内代码。比如 `` `let iso = 1600` `` 会显示为 `let iso = 1600`。在代码块首行注明语言即可启用语法高亮。把鼠标移到代码块上可以复制代码。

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

## 公式

行内公式 `$t = 300 / f$` 会显示为 $t = 300 / f$。用一对 `$$` 让公式单独成行，公式中间不要留空行。

```
$$
t = \frac{300}{24} = 12.5\,\mathrm{s}
$$
```

$$
t = \frac{300}{24} = 12.5\,\mathrm{s}
$$

要使用 LaTeX 分隔符，请在“设置 > Markdown 与导出”中开启 `\(` `\)` 和 `\[` `\]` 选项。此选项默认关闭。开启后，写成 `\\(` 仍能显示原来的左分隔符。

## Mermaid 图表

把完整示例复制到笔记里，保留首尾的反引号。代码块里的第一行决定图表类型。

### 流程图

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

### 时序图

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

### 类图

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

### 状态图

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

### 实体关系图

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

### 甘特图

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

### 饼图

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

### 用户旅程图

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

### 思维导图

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

### 时间线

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

## 其他应用修改了文件时

开启自动重新载入后，磁盘文件发生变化时，预览会自动刷新。如果你还有未保存的修改，quikan 会先让你选择如何处理。

- 要保留两个版本，点<mac>“保留我的版本”</mac><!--win:“保留我的修改”-->，再按 <mac>**⌥⇧⌘S**</mac><!--win:**Ctrl+Shift+S**--> 换个文件名保存。
- 要放弃未保存的修改，改用磁盘上的版本，点<mac>“放弃并重新载入”</mac><!--win:“重新载入磁盘版本”-->。

## 阅读和导出

在“设置 > 通用”中选择打开文档时使用的模式。选择“上次使用的模式”后，quikan 会记住你上次手动切换到的阅读或编辑模式。新建文档会直接进入编辑模式。

在“阅读”中调整正文行高、段落间距和代码块自动换行。这些选项只影响屏幕预览。还可以限制目录显示的标题层级。搜索目录时仍能找到更深层的标题。

关闭“记住阅读位置”后，quikan 会暂停保存和恢复阅读位置。选择“清除阅读位置…”可删除已保存的位置，最近文件列表会保留。

在“编辑器”中选择字体、单独设置字号或开启自动换行。自动换行不会在源文件中插入换行符。关闭同步滚动后，可以让预览停在一处，同时编辑另一处。

在“设置 > 外观”中调整<mac>“页面最大宽度”</mac><!--win:“页面宽度”-->。遇到宽表格时，选中“不限宽”，取消勾选后就会恢复原来的宽度。

<mac>打开笔记后，选“在文档旁调整外观”，就能对照页面试用不同的字体和宽度。改动会应用到所有文档。点“恢复调整前的外观”可撤销本次调整，点“完成”可收起面板。</mac><!--win:改动会应用到所有文档。点“恢复调整前的外观”，可撤销这次打开设置后对外观的改动。-->在工具栏或命令面板中选择的主题只对当前窗口生效。选“使用设置中的主题”可恢复默认选择。

按 <mac>**⌘S**</mac><!--win:**Ctrl+S**--> 保存 Markdown 源文件。<mac>要分享排版后的页面，在“文件 > 导出”中选择 PDF（**⇧⌘P**）或 HTML（**⇧⌘E**）。</mac><!--win:要分享排版后的页面，按 **Ctrl+Shift+P** 导出为 PDF，按 **Ctrl+Shift+E** 导出为 HTML。导出后，点“打开”或“在文件夹中显示”就能找到新文件。-->在“设置 > Markdown 与导出”中可以选择 PDF 纸张大小。

<mac>“帮助 > 检查更新…”会向 GitHub 查询最新版本。quikan 不会自动安装更新。</mac><!--win:如果文件在上次阅读后有改动，新增或改过的段落旁会有一条竖线，删掉内容的地方有一个短横。按 **F7** 或 **Shift+F7** 在改动之间跳转。离开文件前，标记会一直保留。所有改动都在屏幕上出现过，就算读过了。想马上清除标记，在命令面板里选择“标为已读”。为此，quikan 会在这台电脑上保存最多 200 份快照。超过 2 MiB 的文件不保留快照。在“设置 > 阅读”中关闭改动跟踪后，副本会被删除。-->
